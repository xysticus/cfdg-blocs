// Moteur CFDG : évaluation déterministe à graine, détection automatique des « tours »,
// développement en liste de tours, calcul de la boîte englobante et empaquetage
// en texture flottante (7 texels RGBA32F par tour) pour web/rendu_gl.js.

import { parserCFDG } from './cfdg.js';

export const FORME_CARRE = 0;
export const FORME_CERCLE = 1;
export const FORME_TRIANGLE = 2;

const NOM_VERS_FORME = {
  SQUARE: FORME_CARRE,
  CIRCLE: FORME_CERCLE,
  TRIANGLE: FORME_TRIANGLE,
};

export const AIRE_BASE = [
  1.0,                       // SQUARE : 1×1
  Math.PI * 0.25,            // CIRCLE : diamètre 1
  Math.sqrt(3) * 0.25,       // TRIANGLE équilatéral de côté 1
];

const INV_SQRT3 = 1 / Math.sqrt(3);
const DEMI_INV_SQRT3 = 0.5 / Math.sqrt(3);

// Sommets locaux des primitives pour le calcul exact de boîte englobante
const SOMMETS_CARRE = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
const SOMMETS_TRIANGLE = [[0, INV_SQRT3], [-0.5, -DEMI_INV_SQRT3], [0.5, -DEMI_INV_SQRT3]];

export const TOURS_PAR_LIGNE = 256;
export const TEXELS_PAR_TOUR = 7;

// ---- PRNG déterministe (FNV-1a + Mulberry32) ----
export function hacherGraine(graine) {
  if (typeof graine === 'number' && Number.isFinite(graine)) {
    return (graine | 0) >>> 0;
  }
  const s = String(graine ?? 'CFDG');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function creerPRNG(graine) {
  let etat = hacherGraine(graine) || 0x9e3779b9;
  return function alea() {
    etat = (etat + 0x6D2B79F5) >>> 0;
    let t = Math.imul(etat ^ (etat >>> 15), 1 | etat);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Matrices affines 2D [a, b, e, c, d, f] ----
// | a b e |
// | c d f |
// | 0 0 1 |
export function matIdentite() {
  return [1, 0, 0, 0, 1, 0];
}

export function mulMat(A, B) {
  return [
    A[0] * B[0] + A[1] * B[3],
    A[0] * B[1] + A[1] * B[4],
    A[0] * B[2] + A[1] * B[5] + A[2],
    A[3] * B[0] + A[4] * B[3],
    A[3] * B[1] + A[4] * B[4],
    A[3] * B[2] + A[4] * B[5] + A[5],
  ];
}

export function detMat(M) {
  return M[0] * M[4] - M[1] * M[3];
}

function matTranslation(tx, ty) {
  return [1, 0, tx, 0, 1, ty];
}

function matRotation(deg) {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, -s, 0, s, c, 0];
}

function matEchelle(sx, sy) {
  return [sx, 0, 0, 0, sy, 0];
}

function matCisaillement(axDeg, ayDeg) {
  const tx = Math.tan((axDeg * Math.PI) / 180);
  const ty = Math.tan((ayDeg * Math.PI) / 180);
  return [1, tx, 0, ty, 1, 0];
}

function matSymetrie(deg) {
  const rad = (2 * deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, 0, s, -c, 0];
}

// ---- Couleur HSBA selon Context Free ----
export function ajusterCanal(val, delta) {
  if (delta === 0) return val;
  const res = delta > 0 ? val + delta * (1 - val) : val + delta * val;
  return res < 0 ? 0 : res > 1 ? 1 : res;
}

export function ajusterTeinte(h, dh) {
  let r = (h + dh) % 360;
  if (r < 0) r += 360;
  return r;
}

export function hsbVersRgb(h, s, v) {
  let hp = ((h % 360) + 360) % 360 / 60;
  const c = v * s;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (hp < 1) { r = c; g = x; }
  else if (hp < 2) { r = x; g = c; }
  else if (hp < 3) { g = c; b = x; }
  else if (hp < 4) { g = x; b = c; }
  else if (hp < 5) { r = x; b = c; }
  else { r = c; b = x; }
  return [r + m, g + m, b + m];
}

// ---- Évaluation d'expressions ----
function evaluerExpr(expr, prog, env, alea) {
  if (!expr) return 0;
  switch (expr.type) {
    case 'num':
      return expr.val;
    case 'var': {
      if (env && expr.nom in env) return env[expr.nom];
      if (expr.nom in prog.constantes) return evaluerExpr(prog.constantes[expr.nom], prog, env, alea);
      if (expr.nom === 'pi' || expr.nom === 'PI') return Math.PI;
      throw new Error(`Variable inconnue '${expr.nom}'`);
    }
    case 'unaire':
      return expr.op === '-' ? -evaluerExpr(expr.expr, prog, env, alea) : evaluerExpr(expr.expr, prog, env, alea);
    case 'binop': {
      const g = evaluerExpr(expr.gauche, prog, env, alea);
      const d = evaluerExpr(expr.droite, prog, env, alea);
      switch (expr.op) {
        case '+': return g + d;
        case '-': return g - d;
        case '*': return g * d;
        case '/': return d === 0 ? 0 : g / d;
        case '^': return Math.pow(g, d);
      }
      return 0;
    }
    case 'appel_fn': {
      const nom = expr.nom;
      const args = expr.args.map((a) => evaluerExpr(a, prog, env, alea));
      switch (nom) {
        case 'rand':
          if (args.length === 0) return alea();
          if (args.length === 1) return alea() * args[0];
          return args[0] + alea() * (args[1] - args[0]);
        case 'randint':
          if (args.length === 1) return Math.floor(alea() * args[0]);
          return Math.floor(args[0] + alea() * (args[1] - args[0]));
        case 'select': {
          const n = args.length - 1;
          if (n <= 0) return 0;
          let idx = Math.floor(args[0]);
          if (idx < 0) idx = 0;
          if (idx >= n) idx = n - 1;
          return args[idx + 1];
        }
        case 'sin': return Math.sin((args[0] * Math.PI) / 180);
        case 'cos': return Math.cos((args[0] * Math.PI) / 180);
        case 'tan': return Math.tan((args[0] * Math.PI) / 180);
        case 'abs': return Math.abs(args[0]);
        case 'sqrt': return Math.sqrt(Math.max(0, args[0]));
        case 'floor': return Math.floor(args[0]);
        case 'ceil': return Math.ceil(args[0]);
        case 'min': return Math.min(...args);
        case 'max': return Math.max(...args);
        case 'mod': return ((args[0] % args[1]) + args[1]) % args[1];
        default: {
          const fn = prog.fonctions[nom];
          if (!fn) throw new Error(`Fonction inconnue '${nom}'`);
          const localEnv = Object.create(env || null);
          for (let i = 0; i < fn.params.length; i++) {
            localEnv[fn.params[i]] = args[i] ?? 0;
          }
          return evaluerExpr(fn.expr, prog, localEnv, alea);
        }
      }
    }
  }
  return 0;
}

// Vérifie si une expression est purement constante (sans aléa ni variable locale)
function estExprConstante(expr, prog) {
  if (!expr) return true;
  if (expr.type === 'num') return true;
  if (expr.type === 'unaire') return estExprConstante(expr.expr, prog);
  if (expr.type === 'binop') return estExprConstante(expr.gauche, prog) && estExprConstante(expr.droite, prog);
  if (expr.type === 'var') return expr.nom === 'pi' || expr.nom === 'PI' || (expr.nom in prog.constantes && estExprConstante(prog.constantes[expr.nom], prog));
  if (expr.type === 'appel_fn') {
    if (expr.nom === 'rand' || expr.nom === 'randint') return false;
    if (prog.fonctions[expr.nom]) {
      return estExprConstante(prog.fonctions[expr.nom].expr, prog) && expr.args.every((a) => estExprConstante(a, prog));
    }
    return expr.args.every((a) => estExprConstante(a, prog));
  }
  return false;
}

function estBlocConstant(ajust, prog) {
  return ajust.ops.every((o) => o.args.every((a) => estExprConstante(a, prog)));
}

// Évalue un bloc d'ajustements en { mat, dz, sz, dh, ds, db, da }
function evaluerAjustements(ajust, prog, env, alea) {
  let dz = 0;
  let sz = 1;
  let dh = 0, ds = 0, db = 0, da = 0;
  let mat;

  if (ajust.ordonne) {
    mat = matIdentite();
    for (const item of ajust.ops) {
      const vals = item.args.map((a) => evaluerExpr(a, prog, env, alea));
      switch (item.op) {
        case 'x': mat = mulMat(mat, matTranslation(vals[0], 0)); break;
        case 'y': mat = mulMat(mat, matTranslation(0, vals[0])); break;
        case 'z': dz += vals[0] * sz; break;
        case 'r': mat = mulMat(mat, matRotation(vals[0])); break;
        case 's': {
          const sx = vals[0];
          const sy = vals.length >= 2 ? vals[1] : sx;
          const scz = vals.length >= 3 ? vals[2] : 1;
          mat = mulMat(mat, matEchelle(sx, sy));
          sz *= scz;
          break;
        }
        case 'skew': mat = mulMat(mat, matCisaillement(vals[0], vals[1])); break;
        case 'f': mat = mulMat(mat, matSymetrie(vals[0])); break;
        case 'h': dh += vals[0]; break;
        case 'sat': ds = combinerDelta(ds, vals[0]); break;
        case 'b': db = combinerDelta(db, vals[0]); break;
        case 'a': da = combinerDelta(da, vals[0]); break;
      }
    }
  } else {
    // Ordre canonique Context Free : translation -> rotation -> échelle -> cisaillement -> symétrie
    let tx = 0, ty = 0, rot = 0, sx = 1, sy = 1;
    let hasSkew = false, skx = 0, sky = 0;
    let hasFlip = false, flipAng = 0;

    for (const item of ajust.ops) {
      const vals = item.args.map((a) => evaluerExpr(a, prog, env, alea));
      switch (item.op) {
        case 'x': tx += vals[0]; break;
        case 'y': ty += vals[0]; break;
        case 'z': dz += vals[0]; break;
        case 'r': rot += vals[0]; break;
        case 's': {
          const a = vals[0];
          const b = vals.length >= 2 ? vals[1] : a;
          const c = vals.length >= 3 ? vals[2] : 1;
          sx *= a;
          sy *= b;
          sz *= c;
          break;
        }
        case 'skew': hasSkew = true; skx += vals[0]; sky += vals[1]; break;
        case 'f': hasFlip = true; flipAng = vals[0]; break;
        case 'h': dh += vals[0]; break;
        case 'sat': ds = combinerDelta(ds, vals[0]); break;
        case 'b': db = combinerDelta(db, vals[0]); break;
        case 'a': da = combinerDelta(da, vals[0]); break;
      }
    }

    mat = matIdentite();
    if (tx !== 0 || ty !== 0) mat = mulMat(mat, matTranslation(tx, ty));
    if (rot !== 0) mat = mulMat(mat, matRotation(rot));
    if (sx !== 1 || sy !== 1) mat = mulMat(mat, matEchelle(sx, sy));
    if (hasSkew) mat = mulMat(mat, matCisaillement(skx, sky));
    if (hasFlip) mat = mulMat(mat, matSymetrie(flipAng));
  }

  return { mat, dz, sz, dh, ds, db, da };
}

function combinerDelta(d1, d2) {
  if (d1 === 0) return d2;
  if (d2 === 0) return d1;
  // Si même signe, composition exacte ; sinon approximation séquentielle (rare dans un même bloc)
  if (d1 > 0 && d2 > 0) return 1 - (1 - d1) * (1 - d2);
  if (d1 < 0 && d2 < 0) return (1 + d1) * (1 + d2) - 1;
  return d1 + d2;
}

function appliquerEtat(etat, aj) {
  return {
    mat: mulMat(etat.mat, aj.mat),
    z: etat.z + aj.dz * etat.sz,
    sz: etat.sz * aj.sz,
    h: ajusterTeinte(etat.h, aj.dh),
    s: ajusterCanal(etat.s, aj.ds),
    b: ajusterCanal(etat.b, aj.db),
    a: ajusterCanal(etat.a, aj.da),
  };
}

// ---- Détection automatique des règles « tours » (récursion terminale à similitude) ----
function analyserTours(prog) {
  const toursDef = Object.create(null);

  for (const nom of Object.keys(prog.regles)) {
    const regle = prog.regles[nom];
    if (regle.variantes.length !== 1 || regle.params.length > 0) continue;

    const corps = regle.variantes[0].corps;
    const primitives = [];
    let appelRec = null;
    let valide = true;

    for (const stmt of corps) {
      if (stmt.type !== 'appel' || stmt.args.length > 0 || !estBlocConstant(stmt.ajust, prog)) {
        valide = false;
        break;
      }
      if (stmt.nom in NOM_VERS_FORME) {
        primitives.push({
          forme: NOM_VERS_FORME[stmt.nom],
          aj: evaluerAjustements(stmt.ajust, prog, null, () => 0),
        });
      } else if (stmt.nom === nom && !appelRec) {
        appelRec = evaluerAjustements(stmt.ajust, prog, null, () => 0);
      } else {
        valide = false;
        break;
      }
    }

    if (!valide || !appelRec || primitives.length === 0) continue;
    if (Math.abs(appelRec.sz - 1) > 1e-6) continue;

    // Vérifier que T = appelRec.mat est une similitude directe contractante (0 < s < 1)
    const M = appelRec.mat;
    const a = M[0], b = M[1], tx = M[2], c = M[3], d = M[4], ty = M[5];
    const estSimilitudeDirecte = Math.abs(a - d) < 1e-6 && Math.abs(b + c) < 1e-6;
    if (!estSimilitudeDirecte) continue;

    const stepScale = Math.hypot(a, c);
    if (!(stepScale > 0.01 && stepScale < 0.999999)) continue;

    const stepAngle = Math.atan2(c, a);
    // Point fixe de T(v) = s R(theta) v + t : c = (I - s R(theta))^-1 t
    const u = 1 - a;
    const v = c;
    const denom = u * u + v * v;
    const cx = denom > 1e-12 ? (u * tx - v * ty) / denom : 0;
    const cy = denom > 1e-12 ? (v * tx + u * ty) / denom : 0;

    toursDef[nom] = {
      primitives,
      stepScale,
      stepAngle,
      cx,
      cy,
      dz: appelRec.dz,
      dh: appelRec.dh,
      ds: appelRec.ds,
      db: appelRec.db,
      da: appelRec.da,
    };
  }

  return toursDef;
}

// ---- Boîte englobante d'une primitive / tour ----
function etendreBBoxForme(bbox, mat, forme) {
  if (forme === FORME_CERCLE) {
    const hx = 0.5 * Math.hypot(mat[0], mat[1]);
    const hy = 0.5 * Math.hypot(mat[3], mat[4]);
    const cx = mat[2];
    const cy = mat[5];
    if (cx - hx < bbox.minX) bbox.minX = cx - hx;
    if (cx + hx > bbox.maxX) bbox.maxX = cx + hx;
    if (cy - hy < bbox.minY) bbox.minY = cy - hy;
    if (cy + hy > bbox.maxY) bbox.maxY = cy + hy;
    return;
  }
  const sommets = forme === FORME_CARRE ? SOMMETS_CARRE : SOMMETS_TRIANGLE;
  for (let i = 0; i < sommets.length; i++) {
    const x = sommets[i][0];
    const y = sommets[i][1];
    const wx = mat[0] * x + mat[1] * y + mat[2];
    const wy = mat[3] * x + mat[4] * y + mat[5];
    if (wx < bbox.minX) bbox.minX = wx;
    if (wx > bbox.maxX) bbox.maxX = wx;
    if (wy < bbox.minY) bbox.minY = wy;
    if (wy > bbox.maxY) bbox.maxY = wy;
  }
}

function choisirVariante(variantes, alea) {
  if (variantes.length === 1) return variantes[0];
  let total = 0;
  for (let i = 0; i < variantes.length; i++) total += variantes[i].poids;
  let r = alea() * total;
  for (let i = 0; i < variantes.length; i++) {
    r -= variantes[i].poids;
    if (r <= 0) return variantes[i];
  }
  return variantes[variantes.length - 1];
}

// Tas binaire max (plus grande tailleMonde d'abord ; à égalité, ordre de création croissant)
class FilePrioriteFormes {
  constructor() {
    this.donnees = [];
  }
  get length() {
    return this.donnees.length;
  }
   comparer(a, b) {
    if (Math.abs(a.cle - b.cle) > 1e-12) return a.cle > b.cle;
    return a.seq < b.seq;
  }
  pousser(item) {
    const d = this.donnees;
    d.push(item);
    let i = d.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.comparer(d[i], d[p])) break;
      const tmp = d[p]; d[p] = d[i]; d[i] = tmp;
      i = p;
    }
  }
  extraire() {
    const d = this.donnees;
    const sommet = d[0];
    const fin = d.pop();
    if (d.length > 0) {
      d[0] = fin;
      let i = 0;
      const n = d.length;
      while (true) {
        let meilleur = i;
        const g = i * 2 + 1;
        const dr = g + 1;
        if (g < n && this.comparer(d[g], d[meilleur])) meilleur = g;
        if (dr < n && this.comparer(d[dr], d[meilleur])) meilleur = dr;
        if (meilleur === i) break;
        const tmp = d[i]; d[i] = d[meilleur]; d[meilleur] = tmp;
        i = meilleur;
      }
    }
    return sommet;
  }
}

// ---- Développement principal en liste de tours ----
export function compilerEtDevelopper(source, options = {}) {
  const {
    graine = 'CFDG',
    tailleCible = 800,
    seuilPx = 0.35,
    maxTours = 160000,
    maxInstances = 2200000,
    maxProfondeur = 600,
    maxEtagesTour = 1200,
  } = options;

  const prog = typeof source === 'string' ? parserCFDG(source) : source;
  const toursDef = analyserTours(prog);

  // Couleur de fond (défaut Context Free : blanc h=0 s=0 b=1 a=1)
  let fondHSBA = { h: 0, s: 0, b: 1, a: 1 };
  if (prog.background) {
    const ajFond = evaluerAjustements(prog.background, prog, null, creerPRNG(graine));
    fondHSBA = {
      h: ajusterTeinte(0, ajFond.dh),
      s: ajusterCanal(0, ajFond.ds),
      b: ajusterCanal(1, ajFond.db),
      a: ajusterCanal(1, ajFond.da),
    };
  }
  const fondRGB = hsbVersRgb(fondHSBA.h, fondHSBA.s, fondHSBA.b);

  // Passe 1 : sonde BFS rapide pour estimer la boîte englobante globale
  const bboxSonde = sonderBBox(prog, toursDef, graine);
  const dimSonde = Math.max(bboxSonde.maxX - bboxSonde.minX, bboxSonde.maxY - bboxSonde.minY, 1e-4);
  const pxParUniteEstime = (tailleCible * 0.92) / dimSonde;
  const seuilMonde = seuilPx / pxParUniteEstime;

  // Passe 2 : développement par file de priorité (plus grandes formes d'abord, comme Context Free)
  const alea = creerPRNG(graine);
  const tours = [];
  const fileAttente = new FilePrioriteFormes();
  let seqCompteur = 0;
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

  const etatInit = {
    mat: matIdentite(),
    z: 0,
    sz: 1,
    h: 0,
    s: 0,
    b: 0,
    a: 1,
  };

  function emettreTour(m, p, forme, etat, stepScale, stepAngle, cx, cy, dz, dh, ds, db, da, mode, estTourRec) {
    const mp = mulMat(m, p);
    // Toujours inclure dans la boîte englobante (même si alpha = 0, ex: marges TableauFroid)
    etendreBBoxForme(bbox, mp, forme);

    // Ne pas dessiner une tour totalement invisible sur tous ses étages
    if (etat.a <= 1e-6 && da <= 0) return;

    if (tours.length >= maxTours) return;

    tours.push({
      m,
      p,
      forme,
      stepScale,
      stepAngle,
      cx,
      cy,
      mode,
      h0: etat.h,
      s0: etat.s,
      b0: etat.b,
      a0: etat.a,
      dh,
      ds,
      db,
      da,
      z0: etat.z,
      dz,
      estTourRec,
      etages: 1,
      baseDet: Math.abs(detMat(mp)),
    });
  }

  function planifierRegle(regle, argVals, etat, prof, tailleMonde) {
    if (fileAttente.length >= maxTours * 2) return;
    fileAttente.pousser({
      cle: tailleMonde,
      seq: seqCompteur++,
      regle,
      argVals,
      etat,
      prof,
    });
  }

  function executerCorps(corps, etat, env, prof) {
    for (let i = 0; i < corps.length; i++) {
      if (tours.length >= maxTours) return;
      const stmt = corps[i];
      if (stmt.type === 'affect') {
        env[stmt.nom] = evaluerExpr(stmt.expr, prog, env, alea);
      } else if (stmt.type === 'boucle') {
        const n = Math.max(0, Math.floor(evaluerExpr(stmt.count, prog, env, alea)));
        let etatCourant = etat;
        for (let k = 0; k < n; k++) {
          if (tours.length >= maxTours) return;
          executerCorps(stmt.corps, etatCourant, env, prof);
          if (k + 1 < n) {
            const aj = evaluerAjustements(stmt.ajust, prog, env, alea);
            etatCourant = appliquerEtat(etatCourant, aj);
          }
        }
      } else if (stmt.type === 'appel') {
        const aj = evaluerAjustements(stmt.ajust, prog, env, alea);
        const nouvelEtat = appliquerEtat(etat, aj);

        if (stmt.nom in NOM_VERS_FORME) {
          emettreTour(
            nouvelEtat.mat,
            matIdentite(),
            NOM_VERS_FORME[stmt.nom],
            nouvelEtat,
            1, 0, 0, 0,
            0, 0, 0, 0, 0,
            0,
            false
          );
          continue;
        }

        // Vérifier la taille minimale (coupure récursive CFDG)
        const tailleMonde = Math.sqrt(Math.abs(detMat(nouvelEtat.mat)));
        if (tailleMonde < seuilMonde || prof >= maxProfondeur) continue;

        // Règle détectée comme tour ?
        const tDef = toursDef[stmt.nom];
        if (tDef) {
          for (let j = 0; j < tDef.primitives.length; j++) {
            const prim = tDef.primitives[j];
            const etatPrim = {
              h: ajusterTeinte(nouvelEtat.h, prim.aj.dh),
              s: ajusterCanal(nouvelEtat.s, prim.aj.ds),
              b: ajusterCanal(nouvelEtat.b, prim.aj.db),
              a: ajusterCanal(nouvelEtat.a, prim.aj.da),
              z: nouvelEtat.z + prim.aj.dz * nouvelEtat.sz,
            };
            emettreTour(
              nouvelEtat.mat,
              prim.aj.mat,
              prim.forme,
              etatPrim,
              tDef.stepScale,
              tDef.stepAngle,
              tDef.cx,
              tDef.cy,
              tDef.dz * nouvelEtat.sz,
              tDef.dh,
              tDef.ds,
              tDef.db,
              tDef.da,
              0,
              true
            );
          }
          continue;
        }

        const regle = prog.regles[stmt.nom];
        if (!regle) throw new Error(`Forme ou règle inconnue '${stmt.nom}'`);
        const argVals = stmt.args.map((a) => evaluerExpr(a, prog, env, alea));
        planifierRegle(regle, argVals, nouvelEtat, prof + 1, tailleMonde);
      }
    }
  }

  // Lancement depuis startshape
  const ss = prog.startshape;
  const ajStart = evaluerAjustements(ss.ajust, prog, null, alea);
  const etatStart = appliquerEtat(etatInit, ajStart);
  const startArgs = ss.args.map((a) => evaluerExpr(a, prog, null, alea));

  if (ss.nom in NOM_VERS_FORME) {
    emettreTour(etatStart.mat, matIdentite(), NOM_VERS_FORME[ss.nom], etatStart, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, false);
  } else {
    const regleStart = prog.regles[ss.nom];
    if (!regleStart) throw new Error(`startshape '${ss.nom}' introuvable`);
    const taille0 = Math.sqrt(Math.abs(detMat(etatStart.mat)));
    planifierRegle(regleStart, startArgs, etatStart, 0, taille0);
  }

  while (fileAttente.length > 0 && tours.length < maxTours) {
    const tache = fileAttente.extraire();
    const variante = choisirVariante(tache.regle.variantes, alea);
    const localEnv = Object.create(null);
    for (let i = 0; i < tache.regle.params.length; i++) {
      localEnv[tache.regle.params[i]] = tache.argVals[i] ?? 0;
    }
    executerCorps(variante.corps, tache.etat, localEnv, tache.prof);
  }

  // Boîte englobante par défaut si scène vide
  if (!Number.isFinite(bbox.minX)) {
    bbox.minX = -1; bbox.maxX = 1; bbox.minY = -1; bbox.maxY = 1;
  }

  // Calcul final de pxParUnite et du nombre d'étages exact de chaque tour (avec plafond adaptatif d'instances)
  const largeur = Math.max(bbox.maxX - bbox.minX, 1e-6);
  const hauteur = Math.max(bbox.maxY - bbox.minY, 1e-6);
  const pxParUnite = (tailleCible * 0.92) / Math.max(largeur, hauteur);

  function calculerEtagesAvecSeuil(seuilTest) {
    let total = 0;
    for (let i = 0; i < tours.length; i++) {
      const t = tours[i];
      if (t.estTourRec) {
        const taillePx0 = Math.sqrt(t.baseDet * AIRE_BASE[t.forme]) * pxParUnite;
        if (taillePx0 <= seuilTest) {
          t.etages = 1;
        } else {
          const kMax = Math.floor(Math.log(seuilTest / taillePx0) / Math.log(t.stepScale)) + 1;
          t.etages = Math.max(1, Math.min(maxEtagesTour, kMax));
        }
      } else {
        t.etages = 1;
      }
      total += t.etages;
    }
    return total;
  }

  let seuilEffectif = seuilPx;
  let nbInstances = calculerEtagesAvecSeuil(seuilEffectif);
  while (nbInstances > maxInstances && seuilEffectif < 4.0) {
    seuilEffectif *= 1.35;
    nbInstances = calculerEtagesAvecSeuil(seuilEffectif);
  }

  let aTransparence = false;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < tours.length; i++) {
    const t = tours[i];
    const zFin = t.z0 + (t.etages - 1) * t.dz;
    const zLo = Math.min(t.z0, zFin);
    const zHi = Math.max(t.z0, zFin);
    if (zLo < minZ) minZ = zLo;
    if (zHi > maxZ) maxZ = zHi;

    if (t.a0 < 0.9999 || t.da < -1e-6) {
      aTransparence = true;
    }
  }

  if (!Number.isFinite(minZ)) { minZ = 0; maxZ = 1; }
  if (maxZ <= minZ) maxZ = minZ + 1;

  // Empaquetage en texture flottante RGBA32F (7 texels par tour)
  const nbTours = tours.length;
  const texLargeur = TOURS_PAR_LIGNE * TEXELS_PAR_TOUR;
  const texHauteur = Math.max(1, Math.ceil(nbTours / TOURS_PAR_LIGNE));
  const donneesTex = new Float32Array(texLargeur * texHauteur * 4);

  for (let i = 0; i < nbTours; i++) {
    const t = tours[i];
    const ligne = Math.floor(i / TOURS_PAR_LIGNE);
    const col0 = (i % TOURS_PAR_LIGNE) * TEXELS_PAR_TOUR;
    const base = (ligne * texLargeur + col0) * 4;

    // Texel 0 : m00, m01, m02, m10
    donneesTex[base + 0] = t.m[0];
    donneesTex[base + 1] = t.m[1];
    donneesTex[base + 2] = t.m[2];
    donneesTex[base + 3] = t.m[3];
    // Texel 1 : m11, m12, p00, p01
    donneesTex[base + 4] = t.m[4];
    donneesTex[base + 5] = t.m[5];
    donneesTex[base + 6] = t.p[0];
    donneesTex[base + 7] = t.p[1];
    // Texel 2 : p02, p10, p11, p12
    donneesTex[base + 8] = t.p[2];
    donneesTex[base + 9] = t.p[3];
    donneesTex[base + 10] = t.p[4];
    donneesTex[base + 11] = t.p[5];
    // Texel 3 : stepScale, stepAngle, cx, cy
    donneesTex[base + 12] = t.stepScale;
    donneesTex[base + 13] = t.stepAngle;
    donneesTex[base + 14] = t.cx;
    donneesTex[base + 15] = t.cy;
    // Texel 4 : h0, s0, b0, a0
    donneesTex[base + 16] = t.h0;
    donneesTex[base + 17] = t.s0;
    donneesTex[base + 18] = t.b0;
    donneesTex[base + 19] = t.a0;
    // Texel 5 : dh, ds, db, da
    donneesTex[base + 20] = t.dh;
    donneesTex[base + 21] = t.ds;
    donneesTex[base + 22] = t.db;
    donneesTex[base + 23] = t.da;
    // Texel 6 : z0, dz, forme, mode
    donneesTex[base + 24] = t.z0;
    donneesTex[base + 25] = t.dz;
    donneesTex[base + 26] = t.forme;
    donneesTex[base + 27] = t.mode;
  }

  return {
    tours,
    nbTours,
    nbInstances,
    aTransparence,
    bbox,
    minZ,
    maxZ,
    fondRGB,
    fondHSBA,
    texLargeur,
    texHauteur,
    donneesTex,
  };
}

// Sonde BFS légère pour connaître l'emprise globale de la scène (grilles, spirales...)
function sonderBBox(prog, toursDef, graine) {
  const alea = creerPRNG(graine);
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const file = [];

  const ss = prog.startshape;
  const etatInit = { mat: matIdentite(), z: 0, sz: 1, h: 0, s: 0, b: 0, a: 1 };
  const ajStart = evaluerAjustements(ss.ajust, prog, null, alea);
  const etatStart = appliquerEtat(etatInit, ajStart);
  const startArgs = ss.args.map((a) => evaluerExpr(a, prog, null, alea));

  if (ss.nom in NOM_VERS_FORME) {
    etendreBBoxForme(bbox, etatStart.mat, NOM_VERS_FORME[ss.nom]);
    return bbox;
  }
  const rStart = prog.regles[ss.nom];
  if (!rStart) return { minX: -1, maxX: 1, minY: -1, maxY: 1 };
  file.push({ regle: rStart, args: startArgs, etat: etatStart, prof: 0 });

  let visites = 0;
  const MAX_SONDE = 400;

  function traiterCorps(corps, etat, env, prof) {
    for (let i = 0; i < corps.length; i++) {
      const stmt = corps[i];
      if (stmt.type === 'affect') {
        env[stmt.nom] = evaluerExpr(stmt.expr, prog, env, alea);
      } else if (stmt.type === 'boucle') {
        const n = Math.max(0, Math.min(100, Math.floor(evaluerExpr(stmt.count, prog, env, alea))));
        let ec = etat;
        for (let k = 0; k < n; k++) {
          traiterCorps(stmt.corps, ec, env, prof);
          if (k + 1 < n) {
            ec = appliquerEtat(ec, evaluerAjustements(stmt.ajust, prog, env, alea));
          }
        }
      } else if (stmt.type === 'appel') {
        const aj = evaluerAjustements(stmt.ajust, prog, env, alea);
        const ne = appliquerEtat(etat, aj);
        if (stmt.nom in NOM_VERS_FORME) {
          etendreBBoxForme(bbox, ne.mat, NOM_VERS_FORME[stmt.nom]);
        } else if (toursDef[stmt.nom]) {
          const td = toursDef[stmt.nom];
          for (let j = 0; j < td.primitives.length; j++) {
            etendreBBoxForme(bbox, mulMat(ne.mat, td.primitives[j].aj.mat), td.primitives[j].forme);
          }
        } else if (prog.regles[stmt.nom] && prof < 40 && file.length < MAX_SONDE * 2) {
          const argVals = stmt.args.map((a) => evaluerExpr(a, prog, env, alea));
          file.push({ regle: prog.regles[stmt.nom], args: argVals, etat: ne, prof: prof + 1 });
        }
      }
    }
  }

  while (file.length > 0 && visites < MAX_SONDE) {
    visites++;
    const item = file.shift();
    const v = choisirVariante(item.regle.variantes, alea);
    const localEnv = Object.create(null);
    for (let i = 0; i < item.regle.params.length; i++) {
      localEnv[item.regle.params[i]] = item.args[i] ?? 0;
    }
    traiterCorps(v.corps, item.etat, localEnv, item.prof);
  }

  if (!Number.isFinite(bbox.minX)) {
    return { minX: -1, maxX: 1, minY: -1, maxY: 1 };
  }
  return bbox;
}
