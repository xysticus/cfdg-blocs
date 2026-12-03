// Parseur CFDG (sous-ensemble v2 et v3 compatible Context Free)
// Gère : startshape, background / CF::Background, rule / shape avec poids,
// répétitions (N * {} et loop N []), variables locales, fonctions (select, randint, rand, etc.),
// ajustements géométriques (x, y, z, r, s, f, skew) et couleur HSBA (h, sat, b, a).

const AJUST_MOTS = new Set([
  'x', 'y', 'z',
  'r', 'rotate',
  's', 'size',
  'f', 'flip',
  'skew',
  'h', 'hue',
  'sat', 'saturation',
  'b', 'brightness',
  'a', 'alpha',
]);

export function tokeniser(source) {
  const tokens = [];
  let i = 0;
  let ligne = 1;
  let col = 1;
  const n = source.length;

  const avancer = () => {
    const ch = source[i++];
    if (ch === '\n') { ligne++; col = 1; }
    else { col++; }
    return ch;
  };

  while (i < n) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      avancer();
      continue;
    }
    // Commentaires // ou #
    if ((ch === '/' && source[i + 1] === '/') || ch === '#') {
      while (i < n && source[i] !== '\n') avancer();
      continue;
    }
    // Commentaires /* ... */
    if (ch === '/' && source[i + 1] === '*') {
      avancer(); avancer();
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) avancer();
      if (i < n) { avancer(); avancer(); }
      continue;
    }

    const startLigne = ligne;
    const startCol = col;

    // Double crochets [[ et ]]
    if (ch === '[' && source[i + 1] === '[') {
      avancer(); avancer();
      tokens.push({ type: '[[', val: '[[', ligne: startLigne, col: startCol });
      continue;
    }
    if (ch === ']' && source[i + 1] === ']') {
      avancer(); avancer();
      tokens.push({ type: ']]', val: ']]', ligne: startLigne, col: startCol });
      continue;
    }
    // Double deux-points ::
    if (ch === ':' && source[i + 1] === ':') {
      avancer(); avancer();
      tokens.push({ type: '::', val: '::', ligne: startLigne, col: startCol });
      continue;
    }

    // Ponctuation / opérateurs simples
    if ('{}[](),=+-*/^|'.includes(ch)) {
      avancer();
      tokens.push({ type: ch, val: ch, ligne: startLigne, col: startCol });
      continue;
    }

    // Nombres (.5, 0.99, 182.4, 1e-3)
    if ((ch >= '0' && ch <= '9') || (ch === '.' && source[i + 1] >= '0' && source[i + 1] <= '9')) {
      let s = '';
      while (i < n && ((source[i] >= '0' && source[i] <= '9') || source[i] === '.')) {
        s += avancer();
      }
      if (i < n && (source[i] === 'e' || source[i] === 'E')) {
        s += avancer();
        if (i < n && (source[i] === '+' || source[i] === '-')) s += avancer();
        while (i < n && source[i] >= '0' && source[i] <= '9') s += avancer();
      }
      tokens.push({ type: 'NUM', val: parseFloat(s), ligne: startLigne, col: startCol });
      continue;
    }

    // Identifiants
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      let s = '';
      while (i < n && (
        (source[i] >= 'a' && source[i] <= 'z') ||
        (source[i] >= 'A' && source[i] <= 'Z') ||
        (source[i] >= '0' && source[i] <= '9') ||
        source[i] === '_'
      )) {
        s += avancer();
      }
      tokens.push({ type: 'ID', val: s, ligne: startLigne, col: startCol });
      continue;
    }

    throw new Error(`Caractère inattendu '${ch}' (ligne ${startLigne}, col ${startCol})`);
  }

  tokens.push({ type: 'EOF', val: '', ligne, col });
  return tokens;
}

export function parserCFDG(source) {
  const tokens = tokeniser(source);
  let pos = 0;

  const peek = (k = 0) => tokens[Math.min(pos + k, tokens.length - 1)];
  const next = () => tokens[pos++];
  const expect = (type) => {
    const t = peek();
    if (t.type !== type) {
      throw new Error(`Attendu '${type}', trouvé '${t.val || t.type}' (ligne ${t.ligne}, col ${t.col})`);
    }
    return next();
  };

  // Détecter si le fichier est en syntaxe v3 (présence de 'shape' ou 'CF::')
  let version = 2;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type === 'ID' && (tokens[i].val === 'shape' || tokens[i].val === 'CF' || tokens[i].val === 'loop')) {
      version = 3;
      break;
    }
  }

  const prog = {
    version,
    startshape: null,
    background: null,
    fonctions: Object.create(null), // nom -> { params, expr }
    constantes: Object.create(null), // nom -> expr
    regles: Object.create(null), // nom -> { params, variantes: [{ poids, corps }] }
  };

  let derniereShape = null;

  function ajouterRegle(nom, params, poids, corps) {
    if (!prog.regles[nom]) {
      prog.regles[nom] = { params: params || [], variantes: [] };
    } else if (params && params.length && prog.regles[nom].params.length === 0) {
      prog.regles[nom].params = params;
    }
    prog.regles[nom].variantes.push({ poids, corps });
  }

  // ---- Expressions ----
  function estDebutExprDansAjust() {
    const t = peek();
    if (t.type === 'NUM' || t.type === '(' || t.type === '-' || t.type === '+') return true;
    if (t.type === 'ID' && !AJUST_MOTS.has(t.val)) return true;
    return false;
  }

  function parserExpr() {
    let gauche = parserTerme();
    while (peek().type === '+' || peek().type === '-') {
      const op = next().type;
      const droite = parserTerme();
      gauche = { type: 'binop', op, gauche, droite };
    }
    return gauche;
  }

  function parserTerme() {
    let gauche = parserPuissance();
    while (peek().type === '*' || peek().type === '/') {
      const op = next().type;
      const droite = parserPuissance();
      gauche = { type: 'binop', op, gauche, droite };
    }
    return gauche;
  }

  function parserPuissance() {
    let base = parserUnaire();
    if (peek().type === '^') {
      next();
      const exp = parserPuissance();
      return { type: 'binop', op: '^', gauche: base, droite: exp };
    }
    return base;
  }

  function parserUnaire() {
    if (peek().type === '-') {
      next();
      return { type: 'unaire', op: '-', expr: parserUnaire() };
    }
    if (peek().type === '+') {
      next();
      return parserUnaire();
    }
    return parserAtome();
  }

  function parserAtome() {
    const t = peek();
    if (t.type === 'NUM') {
      next();
      return { type: 'num', val: t.val };
    }
    if (t.type === '(') {
      next();
      const e = parserExpr();
      expect(')');
      return e;
    }
    if (t.type === 'ID') {
      next();
      if (peek().type === '(') {
        next();
        const args = [];
        if (peek().type !== ')') {
          args.push(parserExpr());
          while (peek().type === ',') {
            next();
            args.push(parserExpr());
          }
        }
        expect(')');
        return { type: 'appel_fn', nom: t.val, args };
      }
      return { type: 'var', nom: t.val };
    }
    throw new Error(`Expression inattendue '${t.val || t.type}' (ligne ${t.ligne}, col ${t.col})`);
  }

  // ---- Bloc d'ajustements ----
  // Dans un ajustement (ex: `s .5 r 30` ou `r (angle() + angleinit)`),
  // un argument est une valeur atomique (avec signe éventuel) ou parenthésée,
  // pour éviter que `x 1 -1` ou `s 12 .2` ne consomme trop loin, mais gère aussi
  // les opérations arithmétiques si elles ne sont pas un second argument d'un opérateur multi-args.
  function parserArgAjust() {
    // Dans CFDG, les arguments d'ajustement sans parenthèses peuvent être des nombres signés,
    // variables, appels de fonctions, ou expressions parenthésées.
    // On accepte aussi a*b / a/b si pas ambigu, mais pour `s 12 -.2`, `-` est le signe du 2e arg
    // uniquement s'il suit un espace — ici `parserAtome` / `parserUnaire` gère parfaitement
    // `s 12 .2`, `r angleinit`, `r (angle() + angleinit)`, `h couleur`, `b -.9`.
    return parserUnaire();
  }

  function parserBlocAjustements() {
    const t = peek();
    let fin, ordonne;
    if (t.type === '{') {
      next();
      fin = '}';
      ordonne = false;
    } else if (t.type === '[[') {
      next();
      fin = ']]';
      ordonne = true;
    } else if (t.type === '[') {
      next();
      fin = ']';
      // En v2 : [...] est ordonné ; en v3 : [...] est non ordonné
      ordonne = (version === 2);
    } else {
      throw new Error(`Bloc d'ajustements attendu (ligne ${t.ligne}, col ${t.col})`);
    }

    const ops = [];
    while (peek().type !== fin && peek().type !== 'EOF') {
      const k = expect('ID').val;
      const nom = normaliserAjust(k);
      if (!nom) {
        throw new Error(`Ajustement inconnu '${k}' (ligne ${t.ligne})`);
      }
      if (nom === 's') {
        const a1 = parserArgAjust();
        let a2 = null, a3 = null;
        if (estDebutExprDansAjust()) {
          a2 = parserArgAjust();
          if (estDebutExprDansAjust()) {
            a3 = parserArgAjust();
          }
        }
        ops.push({ op: 's', args: a3 ? [a1, a2, a3] : a2 ? [a1, a2] : [a1] });
      } else if (nom === 'skew') {
        const a1 = parserArgAjust();
        const a2 = parserArgAjust();
        ops.push({ op: 'skew', args: [a1, a2] });
      } else {
        const a1 = parserArgAjust();
        ops.push({ op: nom, args: [a1] });
      }
    }
    expect(fin);
    return { ordonne, ops };
  }

  function normaliserAjust(k) {
    switch (k) {
      case 'x': return 'x';
      case 'y': return 'y';
      case 'z': return 'z';
      case 'r': case 'rotate': return 'r';
      case 's': case 'size': return 's';
      case 'f': case 'flip': return 'f';
      case 'skew': return 'skew';
      case 'h': case 'hue': return 'h';
      case 'sat': case 'saturation': return 'sat';
      case 'b': case 'brightness': return 'b';
      case 'a': case 'alpha': return 'a';
      default: return null;
    }
  }

  // ---- Instructions dans un corps de règle ----
  function parserCorps() {
    expect('{');
    const stmts = [];
    while (peek().type !== '}' && peek().type !== 'EOF') {
      stmts.push(parserInstruction());
    }
    expect('}');
    return stmts;
  }

  function parserInstruction() {
    const t = peek();

    // Boucle v3 : loop N [ajust] instr_ou_bloc
    if (t.type === 'ID' && t.val === 'loop') {
      next();
      const count = parserUnaire();
      const ajust = parserBlocAjustements();
      const corps = peek().type === '{' ? parserCorps() : [parserInstruction()];
      return { type: 'boucle', count, ajust, corps };
    }

    // Répétition v2 : N * {ajust} instr_ou_bloc
    if (t.type === 'NUM' && peek(1).type === '*') {
      const count = { type: 'num', val: next().val };
      next(); // '*'
      const ajust = parserBlocAjustements();
      const corps = peek().type === '{' ? parserCorps() : [parserInstruction()];
      return { type: 'boucle', count, ajust, corps };
    }

    // Affectation locale : nom = expr
    if (t.type === 'ID' && peek(1).type === '=') {
      const nom = next().val;
      next(); // '='
      const expr = parserExpr();
      return { type: 'affect', nom, expr };
    }

    // Appel de forme : NOM [ (args) ] [ajust]
    if (t.type === 'ID') {
      const nom = next().val;
      const args = [];
      if (peek().type === '(') {
        next();
        if (peek().type !== ')') {
          args.push(parserExpr());
          while (peek().type === ',') {
            next();
            args.push(parserExpr());
          }
        }
        expect(')');
      }
      const ajust = parserBlocAjustements();
      return { type: 'appel', nom, args, ajust };
    }

    throw new Error(`Instruction inattendue '${t.val || t.type}' (ligne ${t.ligne}, col ${t.col})`);
  }

  // ---- Niveau racine ----
  while (peek().type !== 'EOF') {
    const t = peek();

    // startshape NOM [(args)] [ajust]
    if (t.type === 'ID' && t.val === 'startshape') {
      next();
      const nom = expect('ID').val;
      const args = [];
      if (peek().type === '(') {
        next();
        if (peek().type !== ')') {
          args.push(parserExpr());
          while (peek().type === ',') {
            next();
            args.push(parserExpr());
          }
        }
        expect(')');
      }
      let ajust = { ordonne: false, ops: [] };
      if (peek().type === '{' || peek().type === '[' || peek().type === '[[') {
        ajust = parserBlocAjustements();
      }
      prog.startshape = { nom, args, ajust };
      derniereShape = null;
      continue;
    }

    // background { ... } (v2)
    if (t.type === 'ID' && t.val === 'background') {
      next();
      prog.background = parserBlocAjustements();
      derniereShape = null;
      continue;
    }

    // CF::Background = [...] (v3)
    if (t.type === 'ID' && t.val === 'CF' && peek(1).type === '::') {
      next(); next();
      const prop = expect('ID').val;
      expect('=');
      if (prop === 'Background') {
        prog.background = parserBlocAjustements();
      } else {
        // Ignorer d'autres directives CF:: (ex: CF::Size, CF::Symmetry...)
        if (peek().type === '[' || peek().type === '[[' || peek().type === '{') {
          parserBlocAjustements();
        } else {
          parserExpr();
        }
      }
      derniereShape = null;
      continue;
    }

    // shape NOM [(params)] { corps } (v3)
    if (t.type === 'ID' && t.val === 'shape') {
      next();
      const nom = expect('ID').val;
      const params = [];
      if (peek().type === '(') {
        next();
        while (peek().type !== ')' && peek().type !== 'EOF') {
          // Ex: `natural dimension` ou `number x` ou juste `x`
          const a = expect('ID').val;
          if (peek().type === 'ID') {
            const paramNom = next().val; // a était le type (natural/number)
            params.push(paramNom);
          } else {
            params.push(a);
          }
          if (peek().type === ',') next();
        }
        expect(')');
      }
      derniereShape = nom;
      if (peek().type === '{') {
        const corps = parserCorps();
        ajouterRegle(nom, params, 1, corps);
      } else {
        // `shape nom` suivi uniquement de `rule ...`
        if (!prog.regles[nom]) prog.regles[nom] = { params, variantes: [] };
      }
      continue;
    }

    // rule ... (v2: `rule NOM [poids] { ... }` ; v3: `rule [poids] { ... }`)
    if (t.type === 'ID' && t.val === 'rule') {
      next();
      if (peek().type === 'ID') {
        // Syntaxe v2 : `rule nom [poids] { ... }`
        const nom = next().val;
        let poids = 1;
        if (peek().type === 'NUM') {
          poids = next().val;
        }
        const corps = parserCorps();
        ajouterRegle(nom, [], poids, corps);
        derniereShape = nom;
      } else {
        // Syntaxe v3 : `rule [poids] { ... }` rattachée à derniereShape
        if (!derniereShape) {
          throw new Error(`'rule' sans 'shape' précédente (ligne ${t.ligne})`);
        }
        let poids = 1;
        if (peek().type === 'NUM') {
          poids = next().val;
        }
        const corps = parserCorps();
        ajouterRegle(derniereShape, null, poids, corps);
      }
      continue;
    }

    // Définition de fonction globale : nom(p1, p2) = expr
    if (t.type === 'ID' && peek(1).type === '(') {
      const nom = next().val;
      next(); // '('
      const params = [];
      if (peek().type !== ')') {
        params.push(expect('ID').val);
        while (peek().type === ',') {
          next();
          params.push(expect('ID').val);
        }
      }
      expect(')');
      expect('=');
      const expr = parserExpr();
      prog.fonctions[nom] = { params, expr };
      derniereShape = null;
      continue;
    }

    // Constante globale : nom = expr
    if (t.type === 'ID' && peek(1).type === '=') {
      const nom = next().val;
      next(); // '='
      prog.constantes[nom] = parserExpr();
      derniereShape = null;
      continue;
    }

    throw new Error(`Élément racine inattendu '${t.val || t.type}' (ligne ${t.ligne}, col ${t.col})`);
  }

  if (!prog.startshape) {
    throw new Error('Directive startshape manquante');
  }
  return prog;
}

// ---- Parse une expression isolée (ex: saisie dans une pilule Scratch) ----
export function parserExpression(texte) {
  const s = String(texte ?? '').trim();
  if (!s) return { type: 'num', val: 0 };
  const tokens = tokeniser(s);
  let pos = 0;
  const peek = () => tokens[Math.min(pos, tokens.length - 1)];
  const next = () => tokens[pos++];

  function expr() {
    let g = terme();
    while (peek().type === '+' || peek().type === '-') {
      const op = next().type;
      g = { type: 'binop', op, gauche: g, droite: terme() };
    }
    return g;
  }
  function terme() {
    let g = puiss();
    while (peek().type === '*' || peek().type === '/') {
      const op = next().type;
      g = { type: 'binop', op, gauche: g, droite: puiss() };
    }
    return g;
  }
  function puiss() {
    const b = unaire();
    if (peek().type === '^') {
      next();
      return { type: 'binop', op: '^', gauche: b, droite: puiss() };
    }
    return b;
  }
  function unaire() {
    if (peek().type === '-') { next(); return { type: 'unaire', op: '-', expr: unaire() }; }
    if (peek().type === '+') { next(); return unaire(); }
    return atome();
  }
  function atome() {
    const t = peek();
    if (t.type === 'NUM') { next(); return { type: 'num', val: t.val }; }
    if (t.type === '(') {
      next();
      const e = expr();
      if (peek().type === ')') next();
      return e;
    }
    if (t.type === 'ID') {
      next();
      if (peek().type === '(') {
        next();
        const args = [];
        if (peek().type !== ')') {
          args.push(expr());
          while (peek().type === ',') { next(); args.push(expr()); }
        }
        if (peek().type === ')') next();
        return { type: 'appel_fn', nom: t.val, args };
      }
      return { type: 'var', nom: t.val };
    }
    return { type: 'num', val: 0 };
  }
  return expr();
}

// ---- Sérialisation AST -> texte CFDG propre (v2 ou v3) ----
function fmtNum(v) {
  if (Object.is(v, -0) || Math.abs(v) < 1e-12) return '0';
  return Number(v.toFixed(6)).toString();
}

export function formaterExpr(expr, dansAjust = false) {
  if (!expr) return '0';
  switch (expr.type) {
    case 'num': return fmtNum(expr.val);
    case 'var': return expr.nom;
    case 'unaire': return `${expr.op}${formaterExpr(expr.expr, false)}`;
    case 'binop': {
      const s = `${formaterExpr(expr.gauche, false)} ${expr.op} ${formaterExpr(expr.droite, false)}`;
      return dansAjust ? `(${s})` : s;
    }
    case 'appel_fn':
      return `${expr.nom}(${expr.args.map((a) => formaterExpr(a, false)).join(', ')})`;
  }
  return '0';
}

function formaterAjust(ajust, version) {
  const ouv = ajust.ordonne ? (version === 3 ? '[[' : '[') : (version === 3 ? '[' : '{');
  const ferm = ajust.ordonne ? (version === 3 ? ']]' : ']') : (version === 3 ? ']' : '}');
  if (!ajust || !ajust.ops || ajust.ops.length === 0) return `${ouv}${ferm}`;
  const parts = ajust.ops.map((o) => {
    const args = o.args.map((a) => formaterExpr(a, true)).join(' ');
    return `${o.op} ${args}`;
  });
  return `${ouv} ${parts.join(' ')} ${ferm}`;
}

function formaterInstructions(corps, version, indent) {
  const lignes = [];
  for (const stmt of corps) {
    if (stmt.type === 'affect') {
      lignes.push(`${indent}${stmt.nom} = ${formaterExpr(stmt.expr, false)}`);
    } else if (stmt.type === 'boucle') {
      const nStr = formaterExpr(stmt.count, true);
      const ajStr = formaterAjust(stmt.ajust, version);
      const entete = version === 3
        ? `${indent}loop ${nStr} ${ajStr}`
        : `${indent}${nStr} * ${ajStr}`;
      if (stmt.corps.length === 1 && stmt.corps[0].type !== 'affect') {
        const sub = formaterInstructions(stmt.corps, version, '');
        if (!sub.includes('\n')) {
          lignes.push(`${entete} ${sub}`);
          continue;
        }
      }
      lignes.push(`${entete} {`);
      const inner = formaterInstructions(stmt.corps, version, indent + '  ');
      if (inner) lignes.push(inner);
      lignes.push(`${indent}}`);
    } else if (stmt.type === 'appel') {
      const argsStr = stmt.args && stmt.args.length
        ? `(${stmt.args.map((a) => formaterExpr(a, false)).join(', ')})`
        : '';
      const ajStr = formaterAjust(stmt.ajust, version);
      lignes.push(`${indent}${stmt.nom}${argsStr} ${ajStr}`);
    }
  }
  return lignes.join('\n');
}

export function formaterCFDG(prog) {
  const v = prog.version || 2;
  const lignes = [];

  // startshape
  const ss = prog.startshape;
  const ssArgs = ss.args && ss.args.length ? `(${ss.args.map((a) => formaterExpr(a, false)).join(', ')})` : '';
  const ssAj = ss.ajust && ss.ajust.ops && ss.ajust.ops.length ? ` ${formaterAjust(ss.ajust, v)}` : '';
  lignes.push(`startshape ${ss.nom}${ssArgs}${ssAj}`);
  lignes.push('');

  // background
  if (prog.background) {
    const ajBg = formaterAjust(prog.background, v);
    lignes.push(v === 3 ? `CF::Background = ${ajBg}` : `background ${ajBg}`);
    lignes.push('');
  }

  // constantes & fonctions globales
  for (const [nom, expr] of Object.entries(prog.constantes || {})) {
    lignes.push(`${nom} = ${formaterExpr(expr, false)}`);
  }
  for (const [nom, fn] of Object.entries(prog.fonctions || {})) {
    lignes.push(`${nom}(${fn.params.join(', ')}) = ${formaterExpr(fn.expr, false)}`);
  }
  if (Object.keys(prog.constantes || {}).length || Object.keys(prog.fonctions || {}).length) {
    lignes.push('');
  }

  // règles / shapes
  for (const [nom, regle] of Object.entries(prog.regles)) {
    const paramsStr = regle.params && regle.params.length
      ? `(${regle.params.map((p) => `natural ${p}`).join(', ')})`
      : '';

    regle.variantes.forEach((variante, idx) => {
      const poidsStr = Math.abs(variante.poids - 1) < 1e-6 ? '' : ` ${fmtNum(variante.poids)}`;
      if (v === 3) {
        if (idx === 0) {
          if (poidsStr) {
            lignes.push(`shape ${nom}${paramsStr}`);
            lignes.push(`rule${poidsStr} {`);
          } else {
            lignes.push(`shape ${nom}${paramsStr} {`);
          }
        } else {
          lignes.push(`rule${poidsStr} {`);
        }
      } else {
        lignes.push(`rule ${nom}${poidsStr} {`);
      }
      const corpsStr = formaterInstructions(variante.corps, v, '  ');
      if (corpsStr) lignes.push(corpsStr);
      lignes.push('}');
      if (v === 2 || idx === regle.variantes.length - 1) lignes.push('');
    });
  }

  return lignes.join('\n').trimEnd() + '\n';
}
