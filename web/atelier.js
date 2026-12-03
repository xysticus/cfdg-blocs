// Atelier visuel natif pour Context Free (CFDG) :
// 1. Arbre hiérarchique dépliable des règles depuis startshape (avec miniatures WebGL isolées)
// 2. Barre de probabilités proportionnelle interactive sur les règles à variantes
// 3. Planche géométrique SVG manipulable à la souris/doigt (translation, rotation, échelle,
//    fantômes de répétitions/symétries et cascades récursives T^k)
// 4. Sélecteur graphique de primitives aux proportions exactes
// 5. Studio couleur visuel (spectre H + carré S/B + opacité + rampe dégradée d'étages CFDG).

import { formaterCFDG, formaterExpr, parserExpression } from './cfdg.js';
import { compilerEtDevelopper, ajusterCanal, ajusterTeinte, hsbVersRgb } from './moteur.js';
import { RenduGL } from './rendu_gl.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PRIMITIVES = new Set(['TRIANGLE', 'CIRCLE', 'SQUARE']);
const MOTS_RESERVES = new Set([
  'TRIANGLE', 'CIRCLE', 'SQUARE',
  'startshape', 'background', 'rule', 'shape', 'loop', 'CF',
  'rand', 'randint', 'select', 'sin', 'cos', 'tan', 'abs', 'sqrt',
  'floor', 'ceil', 'min', 'max', 'mod', 'pi', 'PI',
]);

// Renomme une règle dans tout l'AST CFDG (définition, startshape, appels et récursions) en gardant l'ordre des règles
export function renommerRegleAST(prog, ancienNom, brutNouveau) {
  if (!prog || !prog.regles[ancienNom]) return null;
  let nouv = String(brutNouveau ?? '').trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (/^[0-9]/.test(nouv)) nouv = `_${nouv}`;
  if (!nouv || nouv === ancienNom) return null;
  if (MOTS_RESERVES.has(nouv) || prog.regles[nouv] || prog.fonctions?.[nouv] || prog.constantes?.[nouv]) {
    return null;
  }

  // Conserver l'ordre exact des clés dans prog.regles
  const nouvellesRegles = Object.create(null);
  for (const [k, v] of Object.entries(prog.regles)) {
    nouvellesRegles[k === ancienNom ? nouv : k] = v;
  }
  prog.regles = nouvellesRegles;

  if (prog.startshape?.nom === ancienNom) {
    prog.startshape.nom = nouv;
  }

  function remplacerDansCorps(corps) {
    for (const st of corps) {
      if (st.type === 'appel' && st.nom === ancienNom) {
        st.nom = nouv;
      } else if (st.type === 'boucle') {
        remplacerDansCorps(st.corps);
      }
    }
  }

  for (const r of Object.values(prog.regles)) {
    for (const v of r.variantes) {
      remplacerDansCorps(v.corps);
    }
  }
  return nouv;
}
const INV_SQRT3 = 1 / Math.sqrt(3);
const DEMI_INV_SQRT3 = 0.5 / Math.sqrt(3);

function cloner(o) {
  return JSON.parse(JSON.stringify(o));
}

function el(tag, attrs, ...enfants) {
  const n = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'style' && v && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) {
          if (sk.startsWith('--')) n.style.setProperty(sk, sv);
          else n.style[sk] = sv;
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        n.addEventListener(k.slice(2), v);
      } else if (v !== undefined && v !== null) {
        n.setAttribute(k, String(v));
      }
    }
  }
  for (const enf of enfants) {
    if (enf === null || enf === undefined) continue;
    n.append(typeof enf === 'string' ? document.createTextNode(enf) : enf);
  }
  return n;
}

function svgEl(tag, attrs, ...enfants) {
  const n = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) n.setAttribute(k, String(v));
    }
  }
  for (const enf of enfants) {
    if (enf) n.append(enf);
  }
  return n;
}

// ---- Utilitaires de lecture/écriture sur les blocs d'ajustements AST ----
function lireNombre(expr) {
  if (!expr) return null;
  if (expr.type === 'num') return expr.val;
  if (expr.type === 'unaire' && expr.op === '-' && expr.expr?.type === 'num') return -expr.expr.val;
  return null;
}

function exprNombre(v) {
  const n = Number(Number(v).toFixed(6));
  if (Object.is(n, -0) || Math.abs(n) < 1e-9) return { type: 'num', val: 0 };
  if (n < 0) return { type: 'unaire', op: '-', expr: { type: 'num', val: -n } };
  return { type: 'num', val: n };
}

// Valeur numérique approximative pour prévisualiser dans le gizmo SVG même s'il y a une formule
function estimerValeurApercu(expr, prog, defaut = 0) {
  const direct = lireNombre(expr);
  if (direct !== null) return direct;
  if (!expr) return defaut;
  if (expr.type === 'appel_fn') {
    if (expr.nom === 'select' && expr.args.length >= 2) {
      return estimerValeurApercu(expr.args[1], prog, defaut);
    }
    if (expr.nom === 'rand') {
      if (expr.args.length === 1) return estimerValeurApercu(expr.args[0], prog, 1) * 0.4;
      if (expr.args.length >= 2) return (estimerValeurApercu(expr.args[0], prog, 0) + estimerValeurApercu(expr.args[1], prog, 1)) * 0.5;
      return 0.5;
    }
    if (prog?.fonctions?.[expr.nom]) {
      return estimerValeurApercu(prog.fonctions[expr.nom].expr, prog, defaut);
    }
  }
  if (expr.type === 'binop') {
    const g = estimerValeurApercu(expr.gauche, prog, 0);
    const d = estimerValeurApercu(expr.droite, prog, 0);
    if (expr.op === '+') return g + d;
    if (expr.op === '-') return g - d;
    if (expr.op === '*') return g * d;
    if (expr.op === '/') return d !== 0 ? g / d : 0;
  }
  return defaut;
}

function trouverOp(ajust, nomOp) {
  if (!ajust || !ajust.ops) return null;
  return ajust.ops.find((o) => o.op === nomOp) || null;
}

function lireAjust(ajust, nomOp, defaut = 0, prog = null) {
  const op = trouverOp(ajust, nomOp);
  if (!op || !op.args.length) return { val: defaut, expr: null, present: false, estFormule: false };
  const num = lireNombre(op.args[0]);
  if (num !== null) return { val: num, expr: op.args[0], present: true, estFormule: false };
  return {
    val: estimerValeurApercu(op.args[0], prog, defaut),
    expr: op.args[0],
    present: true,
    estFormule: true,
  };
}

function lireEchelle(ajust, prog = null) {
  const op = trouverOp(ajust, 's');
  if (!op || !op.args.length) {
    return { sx: 1, sy: 1, uniforme: true, estFormule: false, expr0: null };
  }
  const n0 = lireNombre(op.args[0]);
  const estFormule0 = n0 === null;
  const sx = n0 !== null ? n0 : estimerValeurApercu(op.args[0], prog, 1);
  if (op.args.length === 1) {
    return { sx, sy: sx, uniforme: true, estFormule: estFormule0, expr0: op.args[0] };
  }
  const n1 = lireNombre(op.args[1]);
  const sy = n1 !== null ? n1 : estimerValeurApercu(op.args[1], prog, sx);
  return { sx, sy, uniforme: false, estFormule: estFormule0 || n1 === null, expr0: op.args[0] };
}

function ecrireAjust(ajust, nomOp, val, seuilNeutre = 0) {
  if (!ajust.ops) ajust.ops = [];
  const idx = ajust.ops.findIndex((o) => o.op === nomOp);
  if (Math.abs(val - seuilNeutre) < 1e-7) {
    if (idx >= 0) ajust.ops.splice(idx, 1);
    return;
  }
  const e = exprNombre(val);
  if (idx >= 0) {
    ajust.ops[idx].args = [e];
  } else {
    ajust.ops.push({ op: nomOp, args: [e] });
  }
}

function ecrireEchelle(ajust, sx, sy = null) {
  if (!ajust.ops) ajust.ops = [];
  const idx = ajust.ops.findIndex((o) => o.op === 's');
  const unif = sy === null || Math.abs(sx - sy) < 1e-6;
  if (unif && Math.abs(sx - 1) < 1e-6) {
    if (idx >= 0) ajust.ops.splice(idx, 1);
    return;
  }
  const args = unif ? [exprNombre(sx)] : [exprNombre(sx), exprNombre(sy)];
  if (idx >= 0) ajust.ops[idx].args = args;
  else ajust.ops.push({ op: 's', args });
}

function hsbaVersCss(h, s, b, a = 1) {
  const [r, g, bl] = hsbVersRgb(h, s, b);
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(bl * 255)}, ${a.toFixed(3)})`;
}

function calculerCouleurFond(bg) {
  const h = ajusterTeinte(0, lireAjust(bg, 'h', 0).val);
  const s = ajusterCanal(0, lireAjust(bg, 'sat', 0).val);
  const b = ajusterCanal(1, lireAjust(bg, 'b', 0).val);
  const a = ajusterCanal(1, lireAjust(bg, 'a', 0).val);
  return { h, s, b, a };
}

// Résumé sobre d'un bloc d'ajustements pour une ligne d'arbre
function resumerAjust(ajust, estEchelleDefaut1 = true) {
  if (!ajust || !ajust.ops || !ajust.ops.length) return '';
  const morceaux = [];
  for (const o of ajust.ops) {
    const a0 = formaterExpr(o.args[0], false);
    if (o.op === 's') {
      if (o.args.length >= 2) morceaux.push(`×(${a0}, ${formaterExpr(o.args[1], false)})`);
      else if (!estEchelleDefaut1 || a0 !== '1') morceaux.push(`×${a0}`);
    } else if (o.op === 'r') morceaux.push(`${a0}°`);
    else if (o.op === 'x') morceaux.push(`x ${a0}`);
    else if (o.op === 'y') morceaux.push(`y ${a0}`);
    else if (o.op === 'z') morceaux.push(`z ${a0}`);
    else if (o.op === 'f') morceaux.push(`sym ${a0}°`);
  }
  return morceaux.slice(0, 4).join(' · ');
}

function aDeriveCouleur(ajust) {
  if (!ajust || !ajust.ops) return false;
  return ajust.ops.some((o) => o.op === 'h' || o.op === 'sat' || o.op === 'b' || o.op === 'a');
}

// Crée une mini-rampe CSS (dégradé linéaire) représentant k=0..N pas d'ajustement couleur CFDG
function creerStyleRampeCouleur(ajust, baseHSBA = { h: 0, s: 0, b: 0.25, a: 1 }, nbPas = 24) {
  const dh = lireAjust(ajust, 'h', 0).val;
  const ds = lireAjust(ajust, 'sat', 0).val;
  const db = lireAjust(ajust, 'b', 0).val;
  const da = lireAjust(ajust, 'a', 0).val;

  // Si tous les deltas sont faibles (ex: tour b 0.02), étaler sur ~80 étages pour bien voir l'évolution
  const mag = Math.max(Math.abs(db), Math.abs(ds), Math.abs(da), Math.abs(dh) / 360);
  const maxK = mag > 0 && mag < 0.06 ? 90 : 12;

  let h = baseHSBA.h;
  let s = Math.abs(dh) > 0 && baseHSBA.s < 0.15 && Math.abs(ds) < 1e-6 ? 0.8 : baseHSBA.s;
  let b = db < 0 && baseHSBA.b < 0.2 ? 0.95 : baseHSBA.b;
  let a = da > 0 && baseHSBA.a > 0.95 ? 0.05 : baseHSBA.a;

  const stops = [];
  const N = 8;
  for (let i = 0; i <= N; i++) {
    const kCible = Math.round((i / N) * maxK);
    let hk = h, sk = s, bk = b, ak = a;
    for (let k = 0; k < kCible; k++) {
      hk = ajusterTeinte(hk, dh);
      sk = ajusterCanal(sk, ds);
      bk = ajusterCanal(bk, db);
      ak = ajusterCanal(ak, da);
    }
    stops.push(`${hsbaVersCss(hk, sk, bk, Math.max(0.15, ak))} ${Math.round((i / N) * 100)}%`);
  }
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

// Icône SVG géométrique fidèle d'une primitive (proportions CFDG exactes)
function creerIconePrimitiveSVG(nom, taille = 18, sx = 1, sy = 1) {
  const svg = svgEl('svg', {
    width: taille,
    height: taille,
    viewBox: '-0.75 -0.75 1.5 1.5',
    class: 'at-icone-svg',
  });
  const maxS = Math.max(Math.abs(sx), Math.abs(sy), 1e-3);
  const nx = (sx / maxS) * 0.95;
  const ny = (sy / maxS) * 0.95;
  const g = svgEl('g', { transform: `scale(${nx}, ${-ny})` }); // Y vers le haut comme CFDG

  if (nom === 'CIRCLE') {
    g.append(svgEl('circle', { cx: 0, cy: 0, r: 0.5, fill: 'currentColor', 'fill-opacity': '0.28', stroke: 'currentColor', 'stroke-width': '0.11' }));
  } else if (nom === 'SQUARE') {
    g.append(svgEl('rect', { x: -0.5, y: -0.5, width: 1, height: 1, fill: 'currentColor', 'fill-opacity': '0.28', stroke: 'currentColor', 'stroke-width': '0.11' }));
  } else {
    const pts = `0,${INV_SQRT3} -0.5,${-DEMI_INV_SQRT3} 0.5,${-DEMI_INV_SQRT3}`;
    g.append(svgEl('polygon', { points: pts, fill: 'currentColor', 'fill-opacity': '0.28', stroke: 'currentColor', 'stroke-width': '0.11', 'stroke-linejoin': 'round' }));
  }
  svg.append(g);
  return svg;
}

// ---- Moteur de miniatures hors écran (WebGL 2 -> Canvas 2D 28×28) ----
function creerGenerateurVignettes() {
  try {
    if (typeof document === 'undefined') return null;
    const cOff = document.createElement('canvas');
    if (typeof cOff.getContext !== 'function') return null;
    cOff.width = 64;
    cOff.height = 64;
    const rendu = new RenduGL(cOff);
    return {
      rendreDans(canvas2D, prog, nomRegle, graine) {
        const regle = prog.regles[nomRegle];
        if (!regle) return;
        const fondC = calculerCouleurFond(prog.background);
        // Si le fond est très sombre (ex: noir dans TableauFroid2) et que la règle assombrit (b < 0),
        // initialiser la miniature avec b = 0.9 pour que le motif isolé soit bien lisible !
        let bInit = 0;
        if (fondC.b < 0.25) {
          bInit = 0.85;
        }
        const progIso = {
          version: prog.version,
          startshape: {
            nom: nomRegle,
            args: (regle.params || []).map(() => ({ type: 'num', val: 3 })),
            ajust: {
              ordonne: false,
              ops: bInit > 0 ? [{ op: 'b', args: [{ type: 'num', val: bInit }] }] : [],
            },
          },
          background: prog.background,
          fonctions: prog.fonctions,
          constantes: prog.constantes,
          regles: prog.regles,
        };
        try {
          const sc = compilerEtDevelopper(progIso, {
            graine,
            tailleCible: 64,
            seuilPx: 0.9,
            maxTours: 1800,
            maxInstances: 45000,
            maxProfondeur: 60,
          });
          rendu.chargerScene(sc, false);
          rendu.dessiner({ modeCF: false, marge: 0.86 });
          const ctx = canvas2D.getContext('2d');
          if (ctx) {
            ctx.clearRect(0, 0, canvas2D.width, canvas2D.height);
            ctx.drawImage(cOff, 0, 0, canvas2D.width, canvas2D.height);
          }
        } catch (_e) {
          // Ignorer silencieusement si la règle isolée dépend d'une variable externe
        }
      },
    };
  } catch (_e) {
    return null;
  }
}

// ---- Composant champ numérique fin (glisser sur l'étiquette + saisie précise) ----
function creerChampNombreFin(label, val, { pas = 0.01, min = -Infinity, max = Infinity, formule = null }, surModif, surModifFormule = null) {
  if (formule && surModifFormule) {
    const inpF = el('input', {
      type: 'text',
      class: 'at-num-input at-formule-input',
      value: formaterExpr(formule, false),
      spellcheck: 'false',
      title: 'Expression CFDG (ex: rand(360), taille(), 0.85)',
    });
    inpF.addEventListener('change', () => surModifFormule(parserExpression(inpF.value)));
    return el('div', { class: 'at-champ-fin' },
      el('span', { class: 'at-champ-label' }, label),
      el('span', { class: 'at-badge-fn', title: 'Formule dynamique' }, 'ƒ'),
      inpF
    );
  }

  const inp = el('input', {
    type: 'number',
    step: pas,
    value: Number(Number(val).toFixed(6)),
    class: 'at-num-input',
  });

  const appliquer = (v, final) => {
    const c = Math.max(min, Math.min(max, v));
    if (!Number.isFinite(c)) return;
    inp.value = Number(c.toFixed(6));
    surModif(c, final);
  };

  inp.addEventListener('input', () => {
    const v = parseFloat(inp.value);
    if (Number.isFinite(v)) surModif(Math.max(min, Math.min(max, v)), false);
  });
  inp.addEventListener('change', () => {
    const v = parseFloat(inp.value);
    if (Number.isFinite(v)) appliquer(v, true);
  });

  const lbl = el('span', {
    class: 'at-champ-label at-scrub',
    title: 'Glisser horizontalement pour ajuster (Maj = précis ×0.1)',
  }, label);

  lbl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const x0 = e.clientX;
    const v0 = parseFloat(inp.value) || 0;
    lbl.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = ev.clientX - x0;
      const mult = ev.shiftKey ? 0.1 : 1;
      const nv = v0 + Math.round(dx / 3) * pas * mult;
      appliquer(nv, false);
    };
    const up = () => {
      lbl.removeEventListener('pointermove', move);
      lbl.removeEventListener('pointerup', up);
      lbl.removeEventListener('pointercancel', up);
      const v = parseFloat(inp.value);
      if (Number.isFinite(v)) surModif(v, true);
    };
    lbl.addEventListener('pointermove', move);
    lbl.addEventListener('pointerup', up);
    lbl.addEventListener('pointercancel', up);
  });

  return el('div', { class: 'at-champ-fin' }, lbl, inp);
}

// ============================================================================
// MONTAGE PRINCIPAL DE L'ATELIER CFDG
// ============================================================================
export function monterAtelier(conteneur, progInitial, graineInitiale, surChangement) {
  let prog = progInitial;
  let graine = graineInitiale || 'CFDG';

  // État d'interface persistant
  const deplies = new Set(); // clés de nœuds dépliés dans l'arbre
  const varianteActiveParRegle = Object.create(null); // nomRegle -> index de variante sélectionnée
  let selection = { type: 'regle', nomRegle: prog.startshape?.nom || Object.keys(prog.regles)[0] };

  const vignettes = creerGenerateurVignettes();
  let timerVignettes = null;
  let canvasesVignettes = []; // [{ canvas, nomRegle }]

  let zoneArbreDOM = null;
  let zoneInspecteurDOM = null;

  function initArbreParDefaut() {
    deplies.clear();
    for (const k of Object.keys(varianteActiveParRegle)) delete varianteActiveParRegle[k];
    const noms = Object.keys(prog.regles);
    for (const nm of noms) varianteActiveParRegle[nm] = 0;

    // Déplier intelligemment les 3 premiers niveaux à partir de startshape
    const racine = prog.startshape?.nom;
    if (racine) {
      deplies.add(`r:${racine}`);
      const r0 = prog.regles[racine];
      if (r0 && r0.variantes[0]) {
        parcourirAppelsDirects(r0.variantes[0].corps, (cible, chemin) => {
          deplies.add(chemin);
          deplies.add(`r:${racine}>${cible}`);
        });
      }
      selection = { type: 'regle', nomRegle: racine };
    }
  }

  function parcourirAppelsDirects(corps, fn, prefixe = 'root') {
    corps.forEach((st, idx) => {
      const ch = `${prefixe}.${idx}`;
      if (st.type === 'boucle') {
        fn(null, `b:${ch}`);
        parcourirAppelsDirects(st.corps, fn, ch);
      } else if (st.type === 'appel' && !PRIMITIVES.has(st.nom)) {
        fn(st.nom, ch);
      }
    });
  }

  function notifier(final = true, rafraichirArbre = false) {
    const code = formaterCFDG(prog);
    surChangement(code, prog, final);
    if (rafraichirArbre) {
      rendreArbre();
    }
    planifierVignettes();
  }

  function planifierVignettes() {
    if (!vignettes) return;
    clearTimeout(timerVignettes);
    timerVignettes = setTimeout(() => {
      for (const item of canvasesVignettes) {
        vignettes.rendreDans(item.canvas, prog, item.nomRegle, graine);
      }
    }, 90);
  }

  let renommageArbre = null; // { cle } : règle en cours de renommage en place dans l'arbre
  let dernierClicRegle = { nom: null, t: 0 };

  // Renomme une règle partout (AST) et conserve dépliage, variante active et sélection
  function appliquerRenommage(nom, valeur) {
    const nouv = renommerRegleAST(prog, nom, valeur);
    if (!nouv) {
      rendreArbre();
      return false;
    }
    varianteActiveParRegle[nouv] = varianteActiveParRegle[nom] ?? 0;
    delete varianteActiveParRegle[nom];
    const nouvDeplies = new Set();
    for (const cle of deplies) {
      nouvDeplies.add(cle.replaceAll(`r:${nom}`, `r:${nouv}`).replaceAll(`>${nom}`, `>${nouv}`));
    }
    deplies.clear();
    for (const c of nouvDeplies) deplies.add(c);
    selection = { type: 'regle', nomRegle: nouv };
    rendreArbre();
    rendreInspecteur();
    notifier(true);
    return true;
  }

  function selectionner(nouvelleSel) {
    selection = nouvelleSel;
    rendreArbre();
    rendreInspecteur();
  }

  function estMemeSelection(a, b) {
    if (!a || !b || a.type !== b.type) return false;
    if (a.type === 'fond' || a.type === 'depart') return true;
    if (a.type === 'fn') return a.nomFn === b.nomFn;
    if (a.type === 'regle') return a.nomRegle === b.nomRegle;
    if (a.type === 'stmt') return a.stmt === b.stmt;
    return false;
  }

  // ---- Barre d'accès rapide « Grille » (idéal smartphone & PC) ----
  function rendreBarreRapideGrille() {
    // Détecte les boucles de translation X/Y ou l'argument startshape (ex: grille(4))
    const bouclesXY = [];
    for (const [nomRegle, regle] of Object.entries(prog.regles)) {
      const v0 = regle.variantes[0];
      if (!v0) continue;
      function scan(corps) {
        for (const st of corps) {
          if (st.type === 'boucle') {
            const ax = st.ajust.ops.some((o) => o.op === 'x');
            const ay = st.ajust.ops.some((o) => o.op === 'y');
            if (ax || ay) {
              bouclesXY.push({ nomRegle, st, label: ay && !ax ? 'Lignes' : ax && !ay ? 'Colonnes' : 'Répét.' });
            }
            scan(st.corps);
          }
        }
      }
      scan(v0.corps);
    }

    const argsNum = (prog.startshape?.args || []).map((a, i) => ({ a, i, v: lireNombre(a) })).filter((x) => x.v !== null);
    if (bouclesXY.length === 0 && argsNum.length === 0) return null;

    const barre = el('div', { class: 'at-barre-rapide' });
    let affiche = false;

    for (const arg of argsNum) {
      affiche = true;
      barre.append(
        creerChampNombreFin('Grille', arg.v, { pas: 1, min: 1, max: 16 }, (nv, fin) => {
          prog.startshape.args[arg.i] = exprNombre(Math.round(nv));
          notifier(fin, fin);
        })
      );
      if (bouclesXY.some((b) => b.st.count?.type === 'var')) {
        barre.append(
          el('button', {
            type: 'button',
            class: 'at-btn-sobre',
            title: 'Permet de régler le nombre de lignes et de colonnes indépendamment',
            onclick: () => {
              const vInit = Math.round(lireNombre(prog.startshape.args[0]) || 4);
              for (const b of bouclesXY) {
                if (b.st.count?.type === 'var') b.st.count = exprNombre(vInit);
              }
              const rS = prog.regles[prog.startshape.nom];
              if (rS) rS.params = [];
              prog.startshape.args = [];
              rendreArbre();
              rendreInspecteur();
              notifier(true);
            },
          }, '⇄ Lignes ≠ Colonnes')
        );
      }
    }

    for (const b of bouclesXY) {
      const n = lireNombre(b.st.count);
      if (n !== null) {
        affiche = true;
        barre.append(
          creerChampNombreFin(b.label, n, { pas: 1, min: 1, max: 16 }, (nv, fin) => {
            b.st.count = exprNombre(Math.round(nv));
            notifier(fin, fin);
          })
        );
      }
    }

    return affiche ? barre : null;
  }

  // ==========================================================================
  // PARTIE 1 : ARBRE HIÉRARCHIQUE DÉPLIABLE DES RÈGLES
  // ==========================================================================
  function rendreArbre() {
    if (!zoneArbreDOM) return;
    zoneArbreDOM.innerHTML = '';
    canvasesVignettes = [];

    // Barre d'outils sobre en haut de l'arbre
    const barreOutilsArbre = el('div', { class: 'at-entete-arbre' },
      el('span', { class: 'at-titre-section' }, 'Arbre des règles'),
      el('div', { class: 'at-groupe-btns' },
        el('button', {
          type: 'button',
          class: 'at-btn-sobre',
          title: 'Créer une nouvelle règle vide',
          onclick: () => {
            let i = 1;
            while (prog.regles[`motif_${i}`]) i++;
            const nom = `motif_${i}`;
            prog.regles[nom] = {
              params: [],
              variantes: [{
                poids: 1,
                corps: [{ type: 'appel', nom: 'TRIANGLE', args: [], ajust: { ordonne: false, ops: [] } }],
              }],
            };
            varianteActiveParRegle[nom] = 0;
            deplies.add(`r:${nom}`);
            selectionner({ type: 'regle', nomRegle: nom });
            notifier(true);
          },
        }, '+ Règle'),
        el('button', {
          type: 'button',
          class: 'at-btn-sobre',
          title: 'Créer une nouvelle tour dégradée récursive',
          onclick: () => {
            let i = 1;
            while (prog.regles[`tour_${i}`]) i++;
            const nom = `tour_${i}`;
            prog.regles[nom] = {
              params: [],
              variantes: [{
                poids: 1,
                corps: [
                  { type: 'appel', nom: 'TRIANGLE', args: [], ajust: { ordonne: false, ops: [] } },
                  {
                    type: 'appel',
                    nom,
                    args: [],
                    ajust: {
                      ordonne: false,
                      ops: [
                        { op: 'z', args: [{ type: 'num', val: 1 }] },
                        { op: 's', args: [{ type: 'num', val: 0.985 }] },
                        { op: 'b', args: [{ type: 'num', val: 0.035 }] },
                      ],
                    },
                  },
                ],
              }],
            };
            varianteActiveParRegle[nom] = 0;
            deplies.add(`r:${nom}`);
            selectionner({ type: 'regle', nomRegle: nom });
            notifier(true);
          },
        }, '+ Tour')
      )
    );
    zoneArbreDOM.append(barreOutilsArbre);

    const barreGrille = rendreBarreRapideGrille();
    if (barreGrille) zoneArbreDOM.append(barreGrille);

    const listeArbre = el('div', { class: 'at-arbre-liste' });

    // 1. Ligne FOND
    if (!prog.background) prog.background = { ordonne: false, ops: [] };
    const cFond = calculerCouleurFond(prog.background);
    const selFond = { type: 'fond' };
    listeArbre.append(
      el('div', {
        class: `at-noeud-ligne ${estMemeSelection(selection, selFond) ? 'actif' : ''}`,
        onclick: () => selectionner(selFond),
      },
        el('span', { class: 'at-fleche-vide' }),
        el('span', {
          class: 'at-vignette-fond',
          style: { background: hsbaVersCss(cFond.h, cFond.s, cFond.b, cFond.a) },
        }),
        el('span', { class: 'at-noeud-nom' }, 'Fond'),
        el('span', { class: 'at-noeud-meta' }, `T ${Math.round(cFond.h)}° · S ${cFond.s.toFixed(2)} · L ${cFond.b.toFixed(2)}`)
      )
    );

    // 2. Arbre récursif à partir de startshape
    const reglesVisitees = new Set();
    const nomDepart = prog.startshape?.nom;
    if (nomDepart && prog.regles[nomDepart]) {
      listeArbre.append(
        rendreNoeudRegle(nomDepart, `r:${nomDepart}`, new Set([nomDepart]), reglesVisitees, true)
      );
    }

    // 3. Règles non encore affichées (orphelines ou secondaires) + Fonctions globales
    for (const nom of Object.keys(prog.regles)) {
      if (!reglesVisitees.has(nom)) {
        listeArbre.append(rendreNoeudRegle(nom, `r:${nom}`, new Set([nom]), reglesVisitees, false));
      }
    }

    const fns = Object.entries(prog.fonctions || {});
    if (fns.length > 0) {
      for (const [nomFn, fnObj] of fns) {
        const selFn = { type: 'fn', nomFn };
        listeArbre.append(
          el('div', {
            class: `at-noeud-ligne ${estMemeSelection(selection, selFn) ? 'actif' : ''}`,
            onclick: () => selectionner(selFn),
          },
            el('span', { class: 'at-fleche-vide' }),
            el('span', { class: 'at-icone-fn' }, 'ƒ'),
            el('span', { class: 'at-noeud-nom' }, `${nomFn}(${fnObj.params.join(', ')})`),
            el('span', { class: 'at-noeud-meta' }, formaterExpr(fnObj.expr, false))
          )
        );
      }
    }

    zoneArbreDOM.append(listeArbre);
    planifierVignettes();
  }

  function rendreBarreProbabilites(nomRegle, regle) {
    const vActif = Math.min(varianteActiveParRegle[nomRegle] ?? 0, regle.variantes.length - 1);
    varianteActiveParRegle[nomRegle] = vActif;

    const total = regle.variantes.reduce((s, v) => s + Math.max(0.0001, v.poids), 0);
    const barre = el('div', { class: 'at-proba-barre' });

    regle.variantes.forEach((v, idx) => {
      const part = Math.max(0.0001, v.poids) / total;
      const pct = Math.round((Math.max(0, v.poids) / total) * 100);
      const seg = el('div', {
        class: `at-proba-seg ${idx === vActif ? 'actif' : ''} ${v.poids <= 0 ? 'inactif' : ''}`,
        style: { flexGrow: String(Math.max(0.04, part)) },
        title: `Variante #${idx + 1} — poids ${Number(v.poids.toFixed(2))} (${pct}%)`,
        onclick: (e) => {
          e.stopPropagation();
          varianteActiveParRegle[nomRegle] = idx;
          selectionner({ type: 'regle', nomRegle });
        },
      }, el('span', { class: 'at-proba-txt' }, pct >= 9 ? `#${idx + 1} · ${pct}%` : `#${idx + 1}`));

      barre.append(seg);

      // Poignée glissable entre le segment idx et idx+1 pour doser leurs poids respectifs !
      if (idx + 1 < regle.variantes.length) {
        const poignee = el('div', {
          class: 'at-proba-diviseur',
          title: 'Glisser pour répartir la probabilité entre ces deux variantes',
        });
        poignee.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          e.preventDefault();
          const x0 = e.clientX;
          const rect = barre.getBoundingClientRect();
          const pA0 = Math.max(0, regle.variantes[idx].poids);
          const pB0 = Math.max(0, regle.variantes[idx + 1].poids);
          const sommeAB = pA0 + pB0;
          if (sommeAB <= 0 || rect.width <= 0) return;

          poignee.setPointerCapture(e.pointerId);
          const move = (ev) => {
            const deltaRatio = (ev.clientX - x0) / rect.width;
            const deltaPoids = deltaRatio * total;
            const nA = Math.max(0.05, Math.min(sommeAB - 0.05, pA0 + deltaPoids));
            const nB = Math.max(0.05, sommeAB - nA);
            regle.variantes[idx].poids = Number(nA.toFixed(2));
            regle.variantes[idx + 1].poids = Number(nB.toFixed(2));
            rendreArbre();
            if (selection.type === 'regle' && selection.nomRegle === nomRegle) rendreInspecteur();
            notifier(false);
          };
          const up = () => {
            poignee.removeEventListener('pointermove', move);
            poignee.removeEventListener('pointerup', up);
            poignee.removeEventListener('pointercancel', up);
            notifier(true);
          };
          poignee.addEventListener('pointermove', move);
          poignee.addEventListener('pointerup', up);
          poignee.addEventListener('pointercancel', up);
        });
        barre.append(poignee);
      }
    });

    const btnPlusVar = el('button', {
      type: 'button',
      class: 'at-proba-plus',
      title: `Dupliquer la variante courante de « ${nomRegle} »`,
      onclick: (e) => {
        e.stopPropagation();
        const src = regle.variantes[vActif] || regle.variantes[0];
        regle.variantes.push(src ? cloner(src) : { poids: 1, corps: [] });
        varianteActiveParRegle[nomRegle] = regle.variantes.length - 1;
        selectionner({ type: 'regle', nomRegle });
        notifier(true);
      },
    }, '+');

    return el('div', { class: 'at-proba-conteneur' }, barre, btnPlusVar);
  }

  function rendreNoeudRegle(nomRegle, cleNoeud, ancetres, reglesVisitees, estDepart = false) {
    reglesVisitees.add(nomRegle);
    const regle = prog.regles[nomRegle];
    if (!regle) return null;

    const ouvert = deplies.has(cleNoeud);
    const vIdx = Math.min(varianteActiveParRegle[nomRegle] ?? 0, regle.variantes.length - 1);
    varianteActiveParRegle[nomRegle] = vIdx;
    const variante = regle.variantes[vIdx];

    const selRegle = { type: 'regle', nomRegle };
    const cVignette = el('canvas', { width: 28, height: 28, class: 'at-vignette' });
    canvasesVignettes.push({ canvas: cVignette, nomRegle });

    const fleche = el('button', {
      type: 'button',
      class: 'at-fleche',
      title: ouvert ? 'Replier' : 'Déplier',
      onclick: (e) => {
        e.stopPropagation();
        if (ouvert) deplies.delete(cleNoeud);
        else deplies.add(cleNoeud);
        rendreArbre();
      },
    }, ouvert ? '▾' : '▸');

    const badges = [];
    if (estDepart) badges.push('départ');
    if (regle.variantes.length > 1) badges.push(`${regle.variantes.length} var.`);

    let nomSpan;
    if (renommageArbre && renommageArbre.cle === cleNoeud) {
      nomSpan = el('input', {
        type: 'text',
        class: 'at-input-renommer at-input-renommer-arbre',
        value: nomRegle,
        spellcheck: 'false',
      });
      let termine = false;
      const finir = (valider) => {
        if (termine) return;
        termine = true;
        renommageArbre = null;
        if (valider) appliquerRenommage(nomRegle, nomSpan.value);
        else rendreArbre();
      };
      nomSpan.addEventListener('click', (e) => e.stopPropagation());
      nomSpan.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finir(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finir(false); }
      });
      nomSpan.addEventListener('blur', () => finir(true));
      setTimeout(() => { nomSpan.focus(); nomSpan.select(); }, 0);
    } else {
      nomSpan = el('span', {
        class: 'at-noeud-nom',
        title: 'Double-clic pour renommer cette règle',
      }, nomRegle);
    }

    const ligne = el('div', {
      class: `at-noeud-ligne ${estMemeSelection(selection, selRegle) ? 'actif' : ''}`,
      onclick: () => {
        // Le 1er clic reconstruit l'arbre : on détecte nous-mêmes le double-clic
        const maintenant = Date.now();
        if (dernierClicRegle.nom === nomRegle && maintenant - dernierClicRegle.t < 450) {
          dernierClicRegle = { nom: null, t: 0 };
          renommageArbre = { cle: cleNoeud };
          selectionner(selRegle);
          return;
        }
        dernierClicRegle = { nom: nomRegle, t: maintenant };
        selectionner(selRegle);
      },
    },
      fleche,
      cVignette,
      nomSpan,
      el('span', { class: 'at-noeud-meta' }, badges.join(' · '))
    );

    const bloc = el('div', { class: 'at-noeud-bloc' }, ligne);

    if (ouvert && variante) {
      const enfantsWrap = el('div', { class: 'at-enfants' });
      if (regle.variantes.length > 1) {
        enfantsWrap.append(rendreBarreProbabilites(nomRegle, regle));
      }
      enfantsWrap.append(rendreListeInstructionsArbre(variante.corps, nomRegle, vIdx, cleNoeud, ancetres, reglesVisitees));
      bloc.append(enfantsWrap);
    }

    return bloc;
  }

  function rendreListeInstructionsArbre(corps, nomRegleParente, vIdxParente, clePrefixe, ancetres, reglesVisitees) {
    const cont = el('div', { class: 'at-liste-stmts' });

    corps.forEach((stmt, idx) => {
      const cleStmt = `${clePrefixe}.${idx}`;
      const selStmt = {
        type: 'stmt',
        stmt,
        listeParente: corps,
        index: idx,
        nomRegleParente,
        vIdxParente,
      };

      // A. BOUCLE / RÉPÉTITION / SYMÉTRIE
      if (stmt.type === 'boucle') {
        const cleBoucle = `b:${cleStmt}`;
        const ouvert = deplies.has(cleBoucle) || stmt.corps.length <= 2;
        const estSym = stmt.ajust.ops.some((o) => o.op === 'r') && !stmt.ajust.ops.some((o) => o.op === 'x' || o.op === 'y');
        const icone = estSym ? '✳' : '⊞';
        const resume = `${formaterExpr(stmt.count, false)}×  ${resumerAjust(stmt.ajust)}`;

        const fleche = el('button', {
          type: 'button',
          class: 'at-fleche',
          onclick: (e) => {
            e.stopPropagation();
            if (deplies.has(cleBoucle)) deplies.delete(cleBoucle);
            else deplies.add(cleBoucle);
            rendreArbre();
          },
        }, deplies.has(cleBoucle) || ouvert ? '▾' : '▸');

        const ligneB = el('div', {
          class: `at-noeud-ligne ${estMemeSelection(selection, selStmt) ? 'actif' : ''}`,
          onclick: () => selectionner(selStmt),
        },
          fleche,
          el('span', { class: 'at-icone-symbole' }, icone),
          el('span', { class: 'at-noeud-nom at-nom-secondaire' }, estSym ? 'Symétrie' : 'Répétition'),
          el('span', { class: 'at-noeud-meta' }, resume)
        );

        const wrapB = el('div', { class: 'at-noeud-bloc' }, ligneB);
        if (deplies.has(cleBoucle) || stmt.corps.length <= 2) {
          wrapB.append(
            el('div', { class: 'at-enfants' },
              rendreListeInstructionsArbre(stmt.corps, nomRegleParente, vIdxParente, cleStmt, ancetres, reglesVisitees)
            )
          );
        }
        cont.append(wrapB);
        return;
      }

      // B. VARIABLE LOCALE
      if (stmt.type === 'affect') {
        cont.append(
          el('div', {
            class: `at-noeud-ligne ${estMemeSelection(selection, selStmt) ? 'actif' : ''}`,
            onclick: () => selectionner(selStmt),
          },
            el('span', { class: 'at-fleche-vide' }),
            el('span', { class: 'at-icone-fn' }, '𝑥'),
            el('span', { class: 'at-noeud-nom at-nom-secondaire' }, stmt.nom),
            el('span', { class: 'at-noeud-meta' }, `= ${formaterExpr(stmt.expr, false)}`)
          )
        );
        return;
      }

      // C. PRIMITIVE (TRIANGLE, CIRCLE, SQUARE)
      if (PRIMITIVES.has(stmt.nom)) {
        const ech = lireEchelle(stmt.ajust, prog);
        const rampe = aDeriveCouleur(stmt.ajust)
          ? el('span', { class: 'at-mini-rampe', style: { background: creerStyleRampeCouleur(stmt.ajust) } })
          : null;

        cont.append(
          el('div', {
            class: `at-noeud-ligne ${estMemeSelection(selection, selStmt) ? 'actif' : ''}`,
            onclick: () => selectionner(selStmt),
          },
            el('span', { class: 'at-fleche-vide' }),
            creerIconePrimitiveSVG(stmt.nom, 18, ech.sx, ech.sy),
            el('span', { class: 'at-noeud-nom' }, stmt.nom === 'TRIANGLE' ? 'Triangle' : stmt.nom === 'CIRCLE' ? 'Cercle' : 'Carré'),
            rampe,
            el('span', { class: 'at-noeud-meta' }, resumerAjust(stmt.ajust))
          )
        );
        return;
      }

      // D. RÉCURSION (appel à un ancêtre du chemin courant -> pas de cycle infini !)
      if (ancetres.has(stmt.nom)) {
        const rampe = aDeriveCouleur(stmt.ajust)
          ? el('span', { class: 'at-mini-rampe', style: { background: creerStyleRampeCouleur(stmt.ajust) } })
          : null;

        cont.append(
          el('div', {
            class: `at-noeud-ligne ${estMemeSelection(selection, selStmt) ? 'actif' : ''}`,
            onclick: () => selectionner(selStmt),
          },
            el('span', { class: 'at-fleche-vide' }),
            el('span', { class: 'at-icone-symbole at-icone-rec' }, '↺'),
            el('span', { class: 'at-noeud-nom at-nom-rec' }, stmt.nom),
            rampe,
            el('span', { class: 'at-noeud-meta' }, resumerAjust(stmt.ajust))
          )
        );
        return;
      }

      // E. APPEL D'UNE AUTRE RÈGLE (dépliable en sous-arbre sur place !)
      const cleAppel = `r:${nomRegleParente}>${stmt.nom}:${cleStmt}`;
      const regleCible = prog.regles[stmt.nom];
      const ouvert = Boolean(regleCible) && deplies.has(cleAppel);
      reglesVisitees.add(stmt.nom);

      const cVig = el('canvas', { width: 22, height: 22, class: 'at-vignette at-vignette-petite' });
      if (regleCible) canvasesVignettes.push({ canvas: cVig, nomRegle: stmt.nom });

      const fleche = regleCible
        ? el('button', {
            type: 'button',
            class: 'at-fleche',
            title: ouvert ? `Replier ${stmt.nom}` : `Déplier la définition de ${stmt.nom}`,
            onclick: (e) => {
              e.stopPropagation();
              if (ouvert) deplies.delete(cleAppel);
              else deplies.add(cleAppel);
              rendreArbre();
            },
          }, ouvert ? '▾' : '▸')
        : el('span', { class: 'at-fleche-vide' });

      const rampe = aDeriveCouleur(stmt.ajust)
        ? el('span', { class: 'at-mini-rampe', style: { background: creerStyleRampeCouleur(stmt.ajust) } })
        : null;

      const ligneAppel = el('div', {
        class: `at-noeud-ligne ${estMemeSelection(selection, selStmt) ? 'actif' : ''}`,
        onclick: () => selectionner(selStmt),
      },
        fleche,
        cVig,
        el('span', { class: 'at-noeud-nom' }, stmt.nom),
        rampe,
        el('span', { class: 'at-noeud-meta' }, resumerAjust(stmt.ajust))
      );

      const blocAppel = el('div', { class: 'at-noeud-bloc' }, ligneAppel);
      if (ouvert && regleCible) {
        const nouveauxAncetres = new Set(ancetres);
        nouveauxAncetres.add(stmt.nom);
        const vCibleIdx = Math.min(varianteActiveParRegle[stmt.nom] ?? 0, regleCible.variantes.length - 1);
        const vCible = regleCible.variantes[vCibleIdx];

        const sousZone = el('div', { class: 'at-enfants at-def-imbriquee' });
        if (regleCible.variantes.length > 1) {
          sousZone.append(rendreBarreProbabilites(stmt.nom, regleCible));
        }
        if (vCible) {
          sousZone.append(rendreListeInstructionsArbre(vCible.corps, stmt.nom, vCibleIdx, cleAppel, nouveauxAncetres, reglesVisitees));
        }
        blocAppel.append(sousZone);
      }

      cont.append(blocAppel);
    });

    return cont;
  }

  // ==========================================================================
  // PARTIE 2 : PLANCHE GÉOMÉTRIQUE INTERACTIVE (GIZMO 2D SVG)
  // ==========================================================================
  function creerPlancheGeometriqueSVG(corpsContexte, stmtCible, nomRegleContexte) {
    const TAILLE_PX = 216;
    const svg = svgEl('svg', {
      width: TAILLE_PX,
      height: TAILLE_PX,
      viewBox: '-1.35 -1.35 2.7 2.7',
      class: 'at-gizmo-svg',
    });

    // Calculer une échelle de vue adaptée si un déplacement dépasse [-1, 1]
    let rayonVue = 1.25;
    if (stmtCible && stmtCible.ajust) {
      const tx = Math.abs(lireAjust(stmtCible.ajust, 'x', 0, prog).val);
      const ty = Math.abs(lireAjust(stmtCible.ajust, 'y', 0, prog).val);
      const ech = lireEchelle(stmtCible.ajust, prog);
      const portée = Math.max(tx, ty) + Math.max(Math.abs(ech.sx), Math.abs(ech.sy)) * 0.6;
      if (portée > 1.05) rayonVue = Math.min(8, portée * 1.35);
    }

    const mettreAJourViewBox = () => {
      svg.setAttribute('viewBox', `${-rayonVue} ${-rayonVue} ${rayonVue * 2} ${rayonVue * 2}`);
    };
    mettreAJourViewBox();

    const gMonde = svgEl('g', { transform: 'scale(1, -1)' }); // Y vers le haut comme dans Context Free !
    svg.append(gMonde);

    // Forme unitaire de référence d'un appel pour le gizmo
    function tracerFormeLocale(nomCible, attrs) {
      if (nomCible === 'CIRCLE') {
        return svgEl('circle', { cx: 0, cy: 0, r: 0.5, ...attrs });
      }
      if (nomCible === 'SQUARE') {
        return svgEl('rect', { x: -0.5, y: -0.5, width: 1, height: 1, ...attrs });
      }
      if (nomCible === 'TRIANGLE') {
        const pts = `0,${INV_SQRT3} -0.5,${-DEMI_INV_SQRT3} 0.5,${-DEMI_INV_SQRT3}`;
        return svgEl('polygon', { points: pts, 'stroke-linejoin': 'round', ...attrs });
      }
      // Pour un appel de règle composée : repère orienté (cercle + flèche haut) pour bien lire l'angle et l'échelle
      const g = svgEl('g', {});
      g.append(
        svgEl('circle', { cx: 0, cy: 0, r: 0.48, ...attrs }),
        svgEl('polygon', { points: '0,0.52 -0.14,0.24 0.14,0.24', fill: attrs.stroke || '#94a3b8', opacity: '0.85' })
      );
      return g;
    }

    function devinerFormeDominante(nom) {
      if (PRIMITIVES.has(nom)) return nom;
      const r = prog.regles[nom];
      const v0 = r?.variantes?.[0];
      if (!v0) return 'RULE';
      for (const s of v0.corps) {
        if (s.type === 'appel' && PRIMITIVES.has(s.nom)) return s.nom;
      }
      return 'RULE';
    }

    function redessinerGizmo() {
      gMonde.innerHTML = '';
      const traitFin = rayonVue * 0.011;

      // 1. Grille et repère unitaire [-0.5, 0.5]
      gMonde.append(
        svgEl('line', { x1: -rayonVue, y1: 0, x2: rayonVue, y2: 0, stroke: '#263040', 'stroke-width': traitFin }),
        svgEl('line', { x1: 0, y1: -rayonVue, x2: 0, y2: rayonVue, stroke: '#263040', 'stroke-width': traitFin }),
        svgEl('circle', {
          cx: 0, cy: 0, r: 0.5,
          fill: 'none', stroke: '#334155', 'stroke-width': traitFin,
          'stroke-dasharray': `${traitFin * 3} ${traitFin * 3}`,
        }),
        svgEl('rect', {
          x: -0.5, y: -0.5, width: 1, height: 1,
          fill: 'none', stroke: '#283548', 'stroke-width': traitFin * 0.9,
        })
      );

      // 2. Tracer les frères de la règle en filigrane pour voir l'assemblage complet (ex: quatre_sommets)
      if (corpsContexte) {
        for (const frere of corpsContexte) {
          if (frere === stmtCible) continue;
          if (frere.type === 'appel') {
            const fx = lireAjust(frere.ajust, 'x', 0, prog).val;
            const fy = lireAjust(frere.ajust, 'y', 0, prog).val;
            const fr = lireAjust(frere.ajust, 'r', 0, prog).val;
            const fe = lireEchelle(frere.ajust, prog);
            const forme = devinerFormeDominante(frere.nom);
            const gF = svgEl('g', {
              transform: `translate(${fx}, ${fy}) rotate(${fr}) scale(${fe.sx}, ${fe.sy})`,
            });
            gF.append(tracerFormeLocale(forme, {
              fill: 'rgba(148, 163, 184, 0.06)',
              stroke: 'rgba(148, 163, 184, 0.35)',
              'stroke-width': String(traitFin / Math.max(0.15, Math.hypot(fe.sx, fe.sy) * 0.7)),
            }));
            gMonde.append(gF);
          }
        }
      }

      if (!stmtCible || !stmtCible.ajust) return;

      const ajust = stmtCible.ajust;
      const tx = lireAjust(ajust, 'x', 0, prog).val;
      const ty = lireAjust(ajust, 'y', 0, prog).val;
      const rot = lireAjust(ajust, 'r', 0, prog).val;
      const ech = lireEchelle(ajust, prog);
      const formeCible = stmtCible.type === 'appel' ? devinerFormeDominante(stmtCible.nom) : 'SQUARE';

      // 3. Fantômes de BOUCLE (grille / symétrie) ou de RÉCURSION (cascade T^1..T^6)
      const estBoucle = stmtCible.type === 'boucle';
      const estRec = stmtCible.type === 'appel' && stmtCible.nom === nomRegleContexte;

      if (estBoucle || estRec) {
        const nbPas = estBoucle
          ? Math.min(12, Math.max(1, Math.round(estimerValeurApercu(stmtCible.count, prog, 4))))
          : 7;

        let m = [1, 0, 0, 0, 1, 0];
        const rad = (rot * Math.PI) / 180;
        const ca = Math.cos(rad), sa = Math.sin(rad);
        const stepMat = [
          ca * ech.sx, -sa * ech.sy, tx,
          sa * ech.sx,  ca * ech.sy, ty,
        ];

        for (let k = 1; k < (estBoucle ? nbPas : nbPas + 1); k++) {
          m = [
            m[0] * stepMat[0] + m[1] * stepMat[3],
            m[0] * stepMat[1] + m[1] * stepMat[4],
            m[0] * stepMat[2] + m[1] * stepMat[5] + m[2],
            m[3] * stepMat[0] + m[4] * stepMat[3],
            m[3] * stepMat[1] + m[4] * stepMat[4],
            m[3] * stepMat[2] + m[4] * stepMat[5] + m[5],
          ];
          const opac = Math.max(0.14, 0.62 - k * 0.07);
          const echelleMoy = Math.max(0.08, Math.hypot(m[0], m[3]));
          const gGhost = svgEl('g', {
            transform: `matrix(${m[0]} ${m[3]} ${m[1]} ${m[4]} ${m[2]} ${m[5]})`,
          });
          gGhost.append(tracerFormeLocale(formeCible, {
            fill: 'none',
            stroke: '#7dd3fc',
            'stroke-opacity': String(opac),
            'stroke-width': String(traitFin / echelleMoy),
          }));
          gMonde.append(gGhost);
        }
      }

      // 4. Vecteur de translation (0,0) -> (tx, ty)
      if (Math.hypot(tx, ty) > 1e-3) {
        gMonde.append(
          svgEl('line', {
            x1: 0, y1: 0, x2: tx, y2: ty,
            stroke: '#94a3b8',
            'stroke-width': traitFin * 1.1,
            'stroke-dasharray': `${traitFin * 2.5} ${traitFin * 2}`,
          })
        );
      }

      // 5. Secteur visuel d'angle de rotation autour de (tx, ty)
      if (Math.abs(rot) > 0.5) {
        const rArc = Math.min(rayonVue * 0.34, Math.max(0.22, Math.abs(ech.sx) * 0.42));
        const aClamp = Math.max(-359.9, Math.min(359.9, rot));
        const radFin = (aClamp * Math.PI) / 180;
        const xFin = tx + rArc * Math.cos(radFin);
        const yFin = ty + rArc * Math.sin(radFin);
        const grandArc = Math.abs(aClamp) > 180 ? 1 : 0;
        const sens = aClamp >= 0 ? 1 : 0;
        const dArc = `M ${tx} ${ty} L ${tx + rArc} ${ty} A ${rArc} ${rArc} 0 ${grandArc} ${sens} ${xFin} ${yFin} Z`;
        gMonde.append(
          svgEl('path', {
            d: dArc,
            fill: 'rgba(125, 211, 252, 0.14)',
            stroke: 'rgba(125, 211, 252, 0.55)',
            'stroke-width': traitFin,
          })
        );
      }

      // 6. Élément sélectionné principal + 3 poignées interactives
      const echelleVis = Math.max(0.12, Math.hypot(ech.sx, ech.sy) * 0.7);
      const gSel = svgEl('g', {
        transform: `translate(${tx}, ${ty}) rotate(${rot}) scale(${ech.sx}, ${ech.sy})`,
        class: 'at-gizmo-cible',
      });
      gSel.append(tracerFormeLocale(formeCible, {
        fill: 'rgba(226, 232, 240, 0.13)',
        stroke: '#e2e8f0',
        'stroke-width': String((traitFin * 1.5) / echelleVis),
      }));
      gMonde.append(gSel);

      // Coordonnées monde des poignées de rotation et d'échelle
      const radR = (rot * Math.PI) / 180;
      const cosR = Math.cos(radR), sinR = Math.sin(radR);
      const distRot = Math.max(0.26, Math.abs(ech.sy) * 0.62);
      // Poignée de rotation au sommet local (0, distRot)
      const rx = tx - sinR * distRot;
      const ry = ty + cosR * distRot;
      // Poignée d'échelle sur le côté droit local (ech.sx * 0.5, 0)
      const distScale = Math.max(0.12, Math.abs(ech.sx) * 0.5);
      const sxPos = tx + cosR * distScale;
      const syPos = ty + sinR * distScale;

      const rPoignee = rayonVue * 0.048;

      // Tige + bouton de ROTATION
      gMonde.append(
        svgEl('line', { x1: tx, y1: ty, x2: rx, y2: ry, stroke: '#94a3b8', 'stroke-width': traitFin })
      );

      const poigneeCentre = svgEl('circle', {
        cx: tx, cy: ty, r: rPoignee * 1.05,
        fill: '#f8fafc', stroke: '#0f172a', 'stroke-width': traitFin * 1.2,
        class: 'at-poignee-move',
      });
      const poigneeRot = svgEl('circle', {
        cx: rx, cy: ry, r: rPoignee,
        fill: '#7dd3fc', stroke: '#0f172a', 'stroke-width': traitFin * 1.2,
        class: 'at-poignee-rot',
      });
      const poigneeScale = svgEl('rect', {
        x: sxPos - rPoignee * 0.85,
        y: syPos - rPoignee * 0.85,
        width: rPoignee * 1.7,
        height: rPoignee * 1.7,
        fill: '#cbd5e1', stroke: '#0f172a', 'stroke-width': traitFin * 1.2,
        class: 'at-poignee-scale',
      });

      gMonde.append(poigneeScale, poigneeRot, poigneeCentre);

      // Conversion coordonnées pointeur -> repère monde du gizmo
      const ptrVersGizmo = (ev) => {
        const rect = svg.getBoundingClientRect();
        const nx = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
        const ny = 1 - ((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2;
        return { x: nx * rayonVue, y: ny * rayonVue };
      };

      // Interaction 1 : GLISSER LE CENTRE / LA FORME -> TRANSLATION (x, y)
      const demarrerTranslation = (e) => {
        e.stopPropagation();
        e.preventDefault();
        const p0 = ptrVersGizmo(e);
        const xInit = lireAjust(ajust, 'x', 0, prog).val;
        const yInit = lireAjust(ajust, 'y', 0, prog).val;
        svg.setPointerCapture(e.pointerId);

        const move = (ev) => {
          const p = ptrVersGizmo(ev);
          let nx = xInit + (p.x - p0.x);
          let ny = yInit + (p.y - p0.y);
          if (ev.shiftKey) {
            nx = Math.round(nx * 20) / 20;
            ny = Math.round(ny * 20) / 20;
          }
          ecrireAjust(ajust, 'x', Number(nx.toFixed(4)), 0);
          ecrireAjust(ajust, 'y', Number(ny.toFixed(4)), 0);
          redessinerGizmo();
          majChampsNumeriques();
          notifier(false);
        };
        const up = () => {
          svg.removeEventListener('pointermove', move);
          svg.removeEventListener('pointerup', up);
          svg.removeEventListener('pointercancel', up);
          rendreArbre();
          notifier(true);
        };
        svg.addEventListener('pointermove', move);
        svg.addEventListener('pointerup', up);
        svg.addEventListener('pointercancel', up);
      };
      poigneeCentre.addEventListener('pointerdown', demarrerTranslation);
      gSel.addEventListener('pointerdown', demarrerTranslation);

      // Interaction 2 : POIGNÉE DE ROTATION -> ANGLE r (°)
      poigneeRot.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const cx = lireAjust(ajust, 'x', 0, prog).val;
        const cy = lireAjust(ajust, 'y', 0, prog).val;
        svg.setPointerCapture(e.pointerId);

        const move = (ev) => {
          const p = ptrVersGizmo(ev);
          // La poignée est à l'axe +Y local, donc angle = atan2(-dx, dy)
          let deg = (Math.atan2(-(p.x - cx), p.y - cy) * 180) / Math.PI;
          if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
          else deg = Math.round(deg * 2) / 2;
          ecrireAjust(ajust, 'r', deg, 0);
          redessinerGizmo();
          majChampsNumeriques();
          notifier(false);
        };
        const up = () => {
          svg.removeEventListener('pointermove', move);
          svg.removeEventListener('pointerup', up);
          svg.removeEventListener('pointercancel', up);
          rendreArbre();
          notifier(true);
        };
        svg.addEventListener('pointermove', move);
        svg.addEventListener('pointerup', up);
        svg.addEventListener('pointercancel', up);
      });

      // Interaction 3 : POIGNÉE D'ÉCHELLE -> TAILLE s
      poigneeScale.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const cx = lireAjust(ajust, 'x', 0, prog).val;
        const cy = lireAjust(ajust, 'y', 0, prog).val;
        const echInit = lireEchelle(ajust, prog);
        const ratioY = echInit.sx !== 0 ? echInit.sy / echInit.sx : 1;
        svg.setPointerCapture(e.pointerId);

        const move = (ev) => {
          const p = ptrVersGizmo(ev);
          let ns = Math.max(0.04, Math.hypot(p.x - cx, p.y - cy) * 2);
          if (ev.shiftKey) ns = Math.round(ns * 20) / 20;
          else ns = Number(ns.toFixed(3));
          if (echInit.uniforme) ecrireEchelle(ajust, ns, null);
          else ecrireEchelle(ajust, ns, Number((ns * ratioY).toFixed(3)));
          redessinerGizmo();
          majChampsNumeriques();
          notifier(false);
        };
        const up = () => {
          svg.removeEventListener('pointermove', move);
          svg.removeEventListener('pointerup', up);
          svg.removeEventListener('pointercancel', up);
          rendreArbre();
          notifier(true);
        };
        svg.addEventListener('pointermove', move);
        svg.addEventListener('pointerup', up);
        svg.addEventListener('pointercancel', up);
      });
    }

    // Molette sur le gizmo : zoomer/dézoomer l'aperçu local
    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      rayonVue = Math.max(0.4, Math.min(12, rayonVue * (e.deltaY < 0 ? 1 / 1.15 : 1.15)));
      mettreAJourViewBox();
      redessinerGizmo();
    }, { passive: false });

    let majChampsNumeriques = () => {};
    redessinerGizmo();
    return {
      svg,
      redessinerGizmo,
      lierMajChamps(fn) { majChampsNumeriques = fn; },
    };
  }

  // ==========================================================================
  // PARTIE 3 : STUDIO COULEUR VISUEL (Carré S/B + Spectre H + Rampe d'étages)
  // ==========================================================================
  function creerEditeurCouleurFond(bg) {
    let etat = calculerCouleurFond(bg);

    const ecrireVersFond = (final) => {
      // Pour le fond CFDG (départ blanc h=0, s=0, b=1, a=1) :
      // h_fin = h, s_fin = sat, b_fin = 1 + db => db = b_fin - 1, a_fin = 1 + da => da = a_fin - 1
      ecrireAjust(bg, 'h', Number(etat.h.toFixed(1)), 0);
      ecrireAjust(bg, 'sat', Number(etat.s.toFixed(4)), 0);
      ecrireAjust(bg, 'b', Number((etat.b - 1).toFixed(4)), 0);
      ecrireAjust(bg, 'a', Number((etat.a - 1).toFixed(4)), 0);
      majVisuel();
      notifier(final, final);
    };

    // Carré 2D Saturation (X: 0..1) × Luminosité (Y: 1..0)
    const carreSB = el('div', { class: 'at-carre-sb' });
    const curseurSB = el('div', { class: 'at-curseur-sb' });
    carreSB.append(curseurSB);

    // Barre spectrale de Teinte (0..360°)
    const barreH = el('div', { class: 'at-barre-teinte' });
    const curseurH = el('div', { class: 'at-curseur-barre' });
    barreH.append(curseurH);

    const apercu = el('div', { class: 'at-apercu-couleur-large' });

    const majVisuel = () => {
      const [rPur, gPur, bPur] = hsbVersRgb(etat.h, 1, 1);
      carreSB.style.backgroundColor = `rgb(${Math.round(rPur * 255)}, ${Math.round(gPur * 255)}, ${Math.round(bPur * 255)})`;
      curseurSB.style.left = `${etat.s * 100}%`;
      curseurSB.style.top = `${(1 - etat.b) * 100}%`;
      curseurH.style.left = `${(etat.h / 360) * 100}%`;
      apercu.style.background = hsbaVersCss(etat.h, etat.s, etat.b, etat.a);
      apercu.textContent = `Teinte ${Math.round(etat.h)}° · Sat ${(etat.s * 100).toFixed(0)}% · Lum ${(etat.b * 100).toFixed(0)}%`;
    };

    // Glisser dans le carré S/B
    carreSB.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      carreSB.setPointerCapture(e.pointerId);
      const appliquer = (ev, fin) => {
        const rect = carreSB.getBoundingClientRect();
        etat.s = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
        etat.b = Math.max(0, Math.min(1, 1 - (ev.clientY - rect.top) / Math.max(1, rect.height)));
        ecrireVersFond(fin);
      };
      appliquer(e, false);
      const move = (ev) => appliquer(ev, false);
      const up = (ev) => {
        carreSB.removeEventListener('pointermove', move);
        carreSB.removeEventListener('pointerup', up);
        carreSB.removeEventListener('pointercancel', up);
        appliquer(ev, true);
      };
      carreSB.addEventListener('pointermove', move);
      carreSB.addEventListener('pointerup', up);
      carreSB.addEventListener('pointercancel', up);
    });

    // Glisser sur le spectre de Teinte
    barreH.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      barreH.setPointerCapture(e.pointerId);
      const appliquer = (ev, fin) => {
        const rect = barreH.getBoundingClientRect();
        etat.h = Math.max(0, Math.min(360, ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 360));
        ecrireVersFond(fin);
      };
      appliquer(e, false);
      const move = (ev) => appliquer(ev, false);
      const up = (ev) => {
        barreH.removeEventListener('pointermove', move);
        barreH.removeEventListener('pointerup', up);
        barreH.removeEventListener('pointercancel', up);
        appliquer(ev, true);
      };
      barreH.addEventListener('pointermove', move);
      barreH.addEventListener('pointerup', up);
      barreH.addEventListener('pointercancel', up);
    });

    majVisuel();
    return el('div', { class: 'at-studio-couleur' }, apercu, carreSB, barreH);
  }

  // Éditeur de couleur relatif avec RAMPE D'ÉTAGES VISUELLE (pour appels, tours et récursions)
  function creerEditeurRampeCouleur(ajust) {
    const rampeBar = el('div', { class: 'at-rampe-large' });
    const majRampe = () => {
      rampeBar.style.background = creerStyleRampeCouleur(ajust);
    };
    majRampe();

    const hInfo = lireAjust(ajust, 'h', 0, prog);
    const sInfo = lireAjust(ajust, 'sat', 0, prog);
    const bInfo = lireAjust(ajust, 'b', 0, prog);
    const aInfo = lireAjust(ajust, 'a', 0, prog);

    const grilleChamps = el('div', { class: 'at-grille-2col' },
      creerChampNombreFin(
        'Δ Teinte°', hInfo.val,
        { pas: 1, min: -360, max: 360, formule: hInfo.estFormule ? hInfo.expr : null },
        (v, fin) => { ecrireAjust(ajust, 'h', v, 0); majRampe(); notifier(fin, fin); },
        (e) => { ecrireAjust(ajust, 'h', 1, 0); trouverOp(ajust, 'h').args = [e]; majRampe(); notifier(true, true); }
      ),
      creerChampNombreFin(
        'Δ Sat', sInfo.val,
        { pas: 0.01, min: -1, max: 1, formule: sInfo.estFormule ? sInfo.expr : null },
        (v, fin) => { ecrireAjust(ajust, 'sat', v, 0); majRampe(); notifier(fin, fin); },
        (e) => { ecrireAjust(ajust, 'sat', 1, 0); trouverOp(ajust, 'sat').args = [e]; majRampe(); notifier(true, true); }
      ),
      creerChampNombreFin(
        'Δ Lum', bInfo.val,
        { pas: 0.005, min: -1, max: 1, formule: bInfo.estFormule ? bInfo.expr : null },
        (v, fin) => { ecrireAjust(ajust, 'b', v, 0); majRampe(); notifier(fin, fin); },
        (e) => { ecrireAjust(ajust, 'b', 1, 0); trouverOp(ajust, 'b').args = [e]; majRampe(); notifier(true, true); }
      ),
      creerChampNombreFin(
        'Δ Opac', aInfo.val,
        { pas: 0.005, min: -1, max: 1, formule: aInfo.estFormule ? aInfo.expr : null },
        (v, fin) => { ecrireAjust(ajust, 'a', v, 0); majRampe(); notifier(fin, fin); },
        (e) => { ecrireAjust(ajust, 'a', 1, 0); trouverOp(ajust, 'a').args = [e]; majRampe(); notifier(true, true); }
      )
    );

    return el('div', { class: 'at-bloc-rampe' },
      el('div', { class: 'at-sous-legende' }, 'Évolution chromatique (étage 0 → N)'),
      rampeBar,
      grilleChamps
    );
  }

  // ==========================================================================
  // PARTIE 4 : INSPECTEUR CONTEXTUEL DE LA SÉLECTION
  // ==========================================================================
  function rendreInspecteur() {
    if (!zoneInspecteurDOM) return;
    zoneInspecteurDOM.innerHTML = '';

    // CAS 1 : FOND DU TABLEAU
    if (selection.type === 'fond') {
      if (!prog.background) prog.background = { ordonne: false, ops: [] };
      zoneInspecteurDOM.append(
        el('div', { class: 'at-insp-entete' }, el('span', { class: 'at-insp-titre' }, 'Fond du tableau')),
        creerEditeurCouleurFond(prog.background)
      );
      return;
    }

    // CAS 2 : FONCTION GLOBALE (ex: taille(), angle())
    if (selection.type === 'fn') {
      const fnObj = prog.fonctions[selection.nomFn];
      if (!fnObj) return;
      const inp = el('input', {
        type: 'text',
        class: 'at-num-input at-pleine-largeur',
        value: formaterExpr(fnObj.expr, false),
        spellcheck: 'false',
      });
      inp.addEventListener('change', () => {
        fnObj.expr = parserExpression(inp.value);
        notifier(true, true);
      });
      zoneInspecteurDOM.append(
        el('div', { class: 'at-insp-entete' }, el('span', { class: 'at-insp-titre' }, `Fonction ${selection.nomFn}()`)),
        el('div', { class: 'at-sous-legende' }, 'Expression évaluée à chaque appel'),
        inp
      );
      return;
    }

    // CAS 3 : RÈGLE / VARIANTE SÉLECTIONNÉE
    if (selection.type === 'regle') {
      const nom = selection.nomRegle;
      const regle = prog.regles[nom];
      if (!regle) return;
      const vIdx = Math.min(varianteActiveParRegle[nom] ?? 0, regle.variantes.length - 1);
      const variante = regle.variantes[vIdx];
      if (!variante) return;

      const nomsRegles = Object.keys(prog.regles);
      const peutSuppr = regle.variantes.length > 1 || (nomsRegles.length > 1 && prog.startshape.nom !== nom);

      const inpRenommer = el('input', {
        type: 'text',
        class: 'at-input-renommer',
        value: nom,
        spellcheck: 'false',
        title: 'Renommer cette règle partout où elle est appelée',
      });
      const validerRenommage = () => {
        if (!appliquerRenommage(nom, inpRenommer.value)) inpRenommer.value = nom;
      };
      inpRenommer.addEventListener('change', validerRenommage);
      inpRenommer.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); inpRenommer.blur(); }
        if (e.key === 'Escape') { inpRenommer.value = nom; inpRenommer.blur(); }
      });

      const entete = el('div', { class: 'at-insp-entete' },
        el('div', { class: 'at-titre-renommable' },
          inpRenommer,
          regle.variantes.length > 1
            ? el('span', { class: 'at-sous-legende' }, `variante #${vIdx + 1}`)
            : null
        ),
        el('div', { class: 'at-groupe-btns' },
          prog.startshape.nom !== nom
            ? el('button', {
                type: 'button',
                class: 'at-btn-sobre',
                title: 'Définir cette règle comme forme de départ (startshape)',
                onclick: () => {
                  prog.startshape.nom = nom;
                  prog.startshape.args = (regle.params || []).map(() => ({ type: 'num', val: 4 }));
                  rendreArbre();
                  rendreInspecteur();
                  notifier(true);
                },
              }, 'Départ')
            : null,
          peutSuppr
            ? el('button', {
                type: 'button',
                class: 'at-btn-sobre at-btn-danger',
                title: regle.variantes.length > 1 ? 'Supprimer cette variante' : 'Supprimer cette règle',
                onclick: () => {
                  if (regle.variantes.length > 1) {
                    regle.variantes.splice(vIdx, 1);
                    varianteActiveParRegle[nom] = Math.max(0, vIdx - 1);
                  } else {
                    delete prog.regles[nom];
                    selection = { type: 'regle', nomRegle: prog.startshape.nom };
                  }
                  rendreArbre();
                  rendreInspecteur();
                  notifier(true);
                },
              }, 'Suppr.')
            : null
        )
      );
      zoneInspecteurDOM.append(entete);

      // Poids de la variante si multiple
      if (regle.variantes.length > 1) {
        zoneInspecteurDOM.append(
          creerChampNombreFin('Poids proba', variante.poids, { pas: 0.1, min: 0, max: 20 }, (nv, fin) => {
            variante.poids = nv;
            notifier(fin, true);
          })
        );
      }

      // Aperçu géométrique global de tous les enfants de la variante + barre d'ajout d'enfants !
      const premierAppel = variante.corps.find((s) => s.type === 'appel' || s.type === 'boucle') || null;
      const planche = creerPlancheGeometriqueSVG(variante.corps, premierAppel, nom);

      const barreAjoutEnfant = el('div', { class: 'at-ajout-enfants' },
        el('span', { class: 'at-sous-legende' }, 'Ajouter dans cette règle :'),
        el('div', { class: 'at-groupe-btns' },
          el('button', {
            type: 'button',
            class: 'at-btn-sobre',
            onclick: () => {
              const nv = { type: 'appel', nom: 'TRIANGLE', args: [], ajust: { ordonne: false, ops: [] } };
              variante.corps.push(nv);
              deplies.add(`r:${nom}`);
              selectionner({ type: 'stmt', stmt: nv, listeParente: variante.corps, index: variante.corps.length - 1, nomRegleParente: nom, vIdxParente: vIdx });
              notifier(true);
            },
          }, '+ Forme'),
          el('button', {
            type: 'button',
            class: 'at-btn-sobre',
            onclick: () => {
              const cible = nomsRegles.find((n) => n !== nom) || nom;
              const nv = { type: 'appel', nom: cible, args: [], ajust: { ordonne: false, ops: [] } };
              variante.corps.push(nv);
              deplies.add(`r:${nom}`);
              selectionner({ type: 'stmt', stmt: nv, listeParente: variante.corps, index: variante.corps.length - 1, nomRegleParente: nom, vIdxParente: vIdx });
              notifier(true);
            },
          }, '+ Appel'),
          el('button', {
            type: 'button',
            class: 'at-btn-sobre',
            onclick: () => {
              const nv = {
                type: 'boucle',
                count: { type: 'num', val: 4 },
                ajust: { ordonne: false, ops: [{ op: 'r', args: [{ type: 'num', val: 30 }] }] },
                corps: [{ type: 'appel', nom: 'TRIANGLE', args: [], ajust: { ordonne: false, ops: [] } }],
              };
              variante.corps.push(nv);
              deplies.add(`r:${nom}`);
              selectionner({ type: 'stmt', stmt: nv, listeParente: variante.corps, index: variante.corps.length - 1, nomRegleParente: nom, vIdxParente: vIdx });
              notifier(true);
            },
          }, '+ Répétition / Symétrie'),
          el('button', {
            type: 'button',
            class: 'at-btn-sobre',
            onclick: () => {
              const nv = {
                type: 'appel',
                nom,
                args: [],
                ajust: {
                  ordonne: false,
                  ops: [
                    { op: 'z', args: [{ type: 'num', val: 10 }] },
                    { op: 's', args: [{ type: 'num', val: 0.82 }] },
                    { op: 'r', args: [{ type: 'num', val: 15 }] },
                  ],
                },
              };
              variante.corps.push(nv);
              deplies.add(`r:${nom}`);
              selectionner({ type: 'stmt', stmt: nv, listeParente: variante.corps, index: variante.corps.length - 1, nomRegleParente: nom, vIdxParente: vIdx });
              notifier(true);
            },
          }, '+ Récursion ↺')
        )
      );

      zoneInspecteurDOM.append(
        el('div', { class: 'at-gizmo-cadre' }, planche.svg),
        barreAjoutEnfant
      );
      return;
    }

    // CAS 4 : INSTRUCTION SÉLECTIONNÉE (Primitive, Appel, Récursion, Boucle, Variable)
    if (selection.type === 'stmt') {
      const { stmt, listeParente, index, nomRegleParente } = selection;
      const nomsRegles = Object.keys(prog.regles);

      const barreActions = el('div', { class: 'at-groupe-btns' },
        el('button', {
          type: 'button',
          class: 'at-btn-sobre',
          title: 'Dupliquer cet élément',
          onclick: () => {
            const copie = cloner(stmt);
            listeParente.splice(index + 1, 0, copie);
            selectionner({ ...selection, stmt: copie, index: index + 1 });
            notifier(true);
          },
        }, 'Dupliquer'),
        el('button', {
          type: 'button',
          class: 'at-btn-sobre at-btn-danger',
          title: 'Supprimer cet élément',
          onclick: () => {
            listeParente.splice(index, 1);
            selectionner({ type: 'regle', nomRegle: nomRegleParente });
            notifier(true);
          },
        }, 'Suppr.')
      );

      // Variable locale
      if (stmt.type === 'affect') {
        const inpVal = el('input', {
          type: 'text',
          class: 'at-num-input at-pleine-largeur',
          value: formaterExpr(stmt.expr, false),
          spellcheck: 'false',
        });
        inpVal.addEventListener('change', () => {
          stmt.expr = parserExpression(inpVal.value);
          notifier(true, true);
        });
        zoneInspecteurDOM.append(
          el('div', { class: 'at-insp-entete' },
            el('span', { class: 'at-insp-titre' }, `Variable « ${stmt.nom} »`),
            barreActions
          ),
          inpVal
        );
        return;
      }

      // Appel ou Boucle : Planche géométrique interactive + contrôles précis + rampe couleur
      const titreInsp = stmt.type === 'boucle'
        ? `Répétition dans « ${nomRegleParente} »`
        : PRIMITIVES.has(stmt.nom)
          ? `Primitive dans « ${nomRegleParente} »`
          : stmt.nom === nomRegleParente
            ? `Récursion ↺ « ${stmt.nom} »`
            : `Appel « ${stmt.nom} » dans « ${nomRegleParente} »`;

      zoneInspecteurDOM.append(
        el('div', { class: 'at-insp-entete' },
          el('span', { class: 'at-insp-titre' }, titreInsp),
          barreActions
        )
      );

      // Sélecteur graphique de forme (3 boutons géométriques ▲ ● ■ + sélecteur de règle)
      if (stmt.type === 'appel') {
        const barreFormes = el('div', { class: 'at-choix-formes' });
        for (const [codeF, nomFr] of [['TRIANGLE', 'Triangle'], ['CIRCLE', 'Cercle'], ['SQUARE', 'Carré']]) {
          barreFormes.append(
            el('button', {
              type: 'button',
              class: `at-btn-forme ${stmt.nom === codeF ? 'actif' : ''}`,
              onclick: () => {
                stmt.nom = codeF;
                rendreArbre();
                rendreInspecteur();
                notifier(true);
              },
            }, creerIconePrimitiveSVG(codeF, 16), nomFr)
          );
        }

        const selRegleCible = el('select', { class: 'at-select-regle' },
          el('option', { value: '' }, '— ou règle —'),
          ...nomsRegles.map((nm) => {
            const o = el('option', { value: nm }, nm === nomRegleParente ? `↺ ${nm}` : nm);
            if (stmt.nom === nm) o.selected = true;
            return o;
          })
        );
        selRegleCible.addEventListener('change', () => {
          if (!selRegleCible.value) return;
          stmt.nom = selRegleCible.value;
          rendreArbre();
          rendreInspecteur();
          notifier(true);
        });
        barreFormes.append(selRegleCible);
        zoneInspecteurDOM.append(barreFormes);
      }

      // Planche géométrique SVG + champs numériques synchronisés côte à côte
      const planche = creerPlancheGeometriqueSVG(listeParente, stmt, nomRegleParente);
      const zoneChampsGeom = el('div', { class: 'at-champs-geom' });

      const construireChampsGeom = () => {
        zoneChampsGeom.innerHTML = '';
        const aj = stmt.ajust;

        if (stmt.type === 'boucle') {
          const nNum = lireNombre(stmt.count);
          zoneChampsGeom.append(
            creerChampNombreFin(
              'Nombre ×',
              estimerValeurApercu(stmt.count, prog, 4),
              { pas: 1, min: 1, max: 64, formule: nNum === null ? stmt.count : null },
              (nv, fin) => { stmt.count = exprNombre(Math.round(nv)); planche.redessinerGizmo(); notifier(fin, fin); },
              (e) => { stmt.count = e; planche.redessinerGizmo(); notifier(true, true); }
            )
          );
        }

        const xI = lireAjust(aj, 'x', 0, prog);
        const yI = lireAjust(aj, 'y', 0, prog);
        const rI = lireAjust(aj, 'r', 0, prog);
        const zI = lireAjust(aj, 'z', 0, prog);
        const fI = lireAjust(aj, 'f', 0, prog);
        const ech = lireEchelle(aj, prog);

        zoneChampsGeom.append(
          creerChampNombreFin('Gliss. X', xI.val, { pas: 0.02, formule: xI.estFormule ? xI.expr : null },
            (v, fin) => { ecrireAjust(aj, 'x', v, 0); planche.redessinerGizmo(); notifier(fin, fin); },
            (e) => { ecrireAjust(aj, 'x', 1, 0); trouverOp(aj, 'x').args = [e]; planche.redessinerGizmo(); notifier(true, true); }
          ),
          creerChampNombreFin('Gliss. Y', yI.val, { pas: 0.02, formule: yI.estFormule ? yI.expr : null },
            (v, fin) => { ecrireAjust(aj, 'y', v, 0); planche.redessinerGizmo(); notifier(fin, fin); },
            (e) => { ecrireAjust(aj, 'y', 1, 0); trouverOp(aj, 'y').args = [e]; planche.redessinerGizmo(); notifier(true, true); }
          ),
          creerChampNombreFin('Rotation°', rI.val, { pas: 1, formule: rI.estFormule ? rI.expr : null },
            (v, fin) => { ecrireAjust(aj, 'r', v, 0); planche.redessinerGizmo(); notifier(fin, fin); },
            (e) => { ecrireAjust(aj, 'r', 1, 0); trouverOp(aj, 'r').args = [e]; planche.redessinerGizmo(); notifier(true, true); }
          ),
          creerChampNombreFin(ech.uniforme ? 'Échelle' : 'Échelle X', ech.sx, { pas: 0.01, min: 0.01, max: 20, formule: ech.estFormule ? ech.expr0 : null },
            (v, fin) => { ecrireEchelle(aj, v, ech.uniforme ? null : ech.sy); planche.redessinerGizmo(); notifier(fin, fin); },
            (e) => { ecrireEchelle(aj, 0.5, null); trouverOp(aj, 's').args = [e]; planche.redessinerGizmo(); notifier(true, true); }
          )
        );

        if (!ech.uniforme) {
          zoneChampsGeom.append(
            creerChampNombreFin('Échelle Y', ech.sy, { pas: 0.01, min: 0.01, max: 20 },
              (v, fin) => { ecrireEchelle(aj, ech.sx, v); planche.redessinerGizmo(); notifier(fin, fin); }
            )
          );
        }

        zoneChampsGeom.append(
          creerChampNombreFin('Profond. Z', zI.val, { pas: 1, formule: zI.estFormule ? zI.expr : null },
            (v, fin) => { ecrireAjust(aj, 'z', v, 0); notifier(fin, fin); },
            (e) => { ecrireAjust(aj, 'z', 1, 0); trouverOp(aj, 'z').args = [e]; notifier(true, true); }
          )
        );

        if (fI.present) {
          zoneChampsGeom.append(
            creerChampNombreFin('Miroir°', fI.val, { pas: 5 },
              (v, fin) => { ecrireAjust(aj, 'f', v, -9999); notifier(fin, fin); }
            )
          );
        }
      };

      planche.lierMajChamps(construireChampsGeom);
      construireChampsGeom();

      zoneInspecteurDOM.append(
        el('div', { class: 'at-ligne-gizmo' },
          el('div', { class: 'at-gizmo-cadre' },
            planche.svg,
            el('div', { class: 'at-legende-gizmo' }, 'Centre : déplacer · Rond : tourner · Carré : échelle (Maj = aimant)')
          ),
          zoneChampsGeom
        ),
        creerEditeurRampeCouleur(stmt.ajust)
      );
    }
  }

  // ---- Assemblage initial de la colonne Atelier ----
  function monter() {
    conteneur.innerHTML = '';
    zoneArbreDOM = el('div', { class: 'at-zone-arbre' });
    zoneInspecteurDOM = el('div', { class: 'at-zone-inspecteur' });
    conteneur.append(zoneArbreDOM, zoneInspecteurDOM);

    initArbreParDefaut();
    rendreArbre();
    rendreInspecteur();
  }

  function trouverCheminStmt(corps, cible) {
    for (let i = 0; i < corps.length; i++) {
      if (corps[i] === cible) return [i];
      if (corps[i].type === 'boucle') {
        const sous = trouverCheminStmt(corps[i].corps, cible);
        if (sous) return [i, ...sous];
      }
    }
    return null;
  }

  function resoudreCheminStmt(corps, chemin) {
    let liste = corps;
    for (let k = 0; k < chemin.length - 1; k++) {
      const n = liste[chemin[k]];
      if (!n || n.type !== 'boucle') return null;
      liste = n.corps;
    }
    const idx = chemin[chemin.length - 1];
    if (idx < 0 || idx >= liste.length) return null;
    return { listeParente: liste, index: idx, stmt: liste[idx] };
  }

  // Met à jour l'AST (ex: Undo/Redo ou édition Source) SANS refermer l'arbre ni perdre la sélection
  function mettreAJourAST(nouveauProg, nouvelleGraine = null) {
    let cheminSel = null;
    if (selection?.type === 'stmt' && prog?.regles?.[selection.nomRegleParente]) {
      const vOld = prog.regles[selection.nomRegleParente].variantes[selection.vIdxParente];
      if (vOld) cheminSel = trouverCheminStmt(vOld.corps, selection.stmt);
    }

    prog = nouveauProg;
    if (nouvelleGraine !== null) graine = nouvelleGraine;

    // Rebrancher la sélection sur le nouvel AST
    if (selection?.type === 'stmt') {
      const rNew = prog.regles[selection.nomRegleParente];
      const vIdx = rNew ? Math.min(selection.vIdxParente, rNew.variantes.length - 1) : -1;
      const vNew = vIdx >= 0 ? rNew.variantes[vIdx] : null;
      const resolu = vNew && cheminSel ? resoudreCheminStmt(vNew.corps, cheminSel) : null;
      if (resolu) {
        selection = {
          type: 'stmt',
          stmt: resolu.stmt,
          listeParente: resolu.listeParente,
          index: resolu.index,
          nomRegleParente: selection.nomRegleParente,
          vIdxParente: vIdx,
        };
      } else if (rNew) {
        selection = { type: 'regle', nomRegle: selection.nomRegleParente };
      } else {
        selection = { type: 'regle', nomRegle: prog.startshape?.nom || Object.keys(prog.regles)[0] };
      }
    } else if (selection?.type === 'regle' && !prog.regles[selection.nomRegle]) {
      selection = { type: 'regle', nomRegle: prog.startshape?.nom || Object.keys(prog.regles)[0] };
    } else if (selection?.type === 'fn' && !prog.fonctions?.[selection.nomFn]) {
      selection = { type: 'regle', nomRegle: prog.startshape?.nom || Object.keys(prog.regles)[0] };
    }

    rendreArbre();
    rendreInspecteur();
  }

  function chargerAST(nouveauProg, nouvelleGraine = null) {
    prog = nouveauProg;
    if (nouvelleGraine !== null) graine = nouvelleGraine;
    initArbreParDefaut();
    rendreArbre();
    rendreInspecteur();
  }

  function definirGraine(nouvelleGraine) {
    graine = nouvelleGraine;
    planifierVignettes();
  }

  monter();
  return { chargerAST, mettreAJourAST, definirGraine, reconstruire: () => { rendreArbre(); rendreInspecteur(); } };
}
