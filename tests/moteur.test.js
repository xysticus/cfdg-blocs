import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { parserCFDG, formaterCFDG, parserExpression } from '../web/cfdg.js';
import { compilerEtDevelopper } from '../web/moteur.js';
import { EXEMPLES } from '../web/exemples.js';
import { Historique, StockageAtelier } from '../web/historique.js';
import { renommerRegleAST } from '../web/atelier.js';

test('les 8 exemples compilent et supportent un aller-retour AST -> CFDG exact', () => {
  assert.equal(EXEMPLES.length, 8);
  for (const ex of EXEMPLES) {
    const chemin = path.resolve('web', ex.fichierCFDG);
    assert.ok(fs.existsSync(chemin), `fichier manquant : ${chemin}`);
    if (ex.imageRef) {
      assert.ok(fs.existsSync(path.resolve('web', ex.imageRef)), `image manquante : ${ex.imageRef}`);
    }

    const src = fs.readFileSync(chemin, 'utf8');
    const s1 = compilerEtDevelopper(src, { graine: ex.graineDefaut, tailleCible: 600 });
    assert.ok(s1.nbTours > 0, `aucune tour produite pour ${ex.id}`);
    assert.ok(s1.nbInstances > 0, `aucune forme produite pour ${ex.id}`);

    const reformate = formaterCFDG(parserCFDG(src));
    const s2 = compilerEtDevelopper(reformate, { graine: ex.graineDefaut, tailleCible: 600 });
    assert.equal(s1.nbTours, s2.nbTours, `écart de tours après reformatage sur ${ex.id}`);
  }
});

test('déterminisme de la graine et sensibilité au changement de graine', () => {
  const src = fs.readFileSync('exemples/cfdg/FloconsAlignes5.cfdg', 'utf8');
  const a = compilerEtDevelopper(src, { graine: 'ALPHA', tailleCible: 500 });
  const b = compilerEtDevelopper(src, { graine: 'ALPHA', tailleCible: 500 });
  const c = compilerEtDevelopper(src, { graine: 'BETA', tailleCible: 500 });
  assert.deepEqual(a.donneesTex, b.donneesTex);
  assert.notDeepEqual(a.donneesTex, c.donneesTex);
});

test('parseur d’expressions isolées', () => {
  const e = parserExpression('angle() + angleinit * 0.5');
  assert.equal(e.type, 'binop');
  assert.equal(e.op, '+');
});

test('Historique (annuler / rétablir / troncature)', () => {
  const h = new Historique(10);
  h.initialiser('a', 'G1');
  assert.equal(h.peutAnnuler, false);
  h.pousser('b', 'G1');
  h.pousser('c', 'G2');
  assert.deepEqual(h.annuler(), { source: 'b', graine: 'G1' });
  assert.deepEqual(h.retablir(), { source: 'c', graine: 'G2' });
  h.annuler();
  h.pousser('d', 'G3');
  assert.equal(h.peutRetablir, false);
});

test('StockageAtelier (brouillons et créations personnelles)', () => {
  const map = new Map();
  const mem = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  const st = new StockageAtelier(mem);
  st.ecrireBrouillon('tableau-froid', 'code', 'S1');
  assert.equal(st.aBrouillon('tableau-froid'), true);
  st.effacerBrouillon('tableau-froid');
  assert.equal(st.aBrouillon('tableau-froid'), false);

  const c = st.sauverCreation({ titre: 'Essai', source: 'startshape X\nrule X { CIRCLE {} }', graine: 'K1' });
  assert.equal(st.listerCreations().length, 1);
  st.supprimerCreation(c.id);
  assert.equal(st.listerCreations().length, 0);
});

test('renommerRegleAST met à jour startshape, les appels, les récursions et garde le rendu identique', () => {
  const src = fs.readFileSync('exemples/cfdg/ArbreEclair.cfdg', 'utf8');
  const avant = compilerEtDevelopper(src, { graine: 'FOUDRE', tailleCible: 400 });

  const ast = parserCFDG(src);
  assert.equal(renommerRegleAST(ast, 'eclair', 'SQUARE'), null); // mot réservé refusé
  assert.equal(renommerRegleAST(ast, 'eclair', 'depart'), null); // collision refusée
  const nouv = renommerRegleAST(ast, 'eclair', 'branche_foudre');
  assert.equal(nouv, 'branche_foudre');
  assert.deepEqual(Object.keys(ast.regles), ['depart', 'branche_foudre', 'segment']);

  assert.equal(renommerRegleAST(ast, 'depart', 'racine'), 'racine');
  assert.equal(ast.startshape.nom, 'racine');

  const apres = compilerEtDevelopper(formaterCFDG(ast), { graine: 'FOUDRE', tailleCible: 400 });
  assert.deepEqual(avant.donneesTex, apres.donneesTex);
});
