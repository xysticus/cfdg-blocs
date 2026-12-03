# cfdg-blocs

Atelier de création générative par règles géométriques et par texte, dessiné en WebGL 2 dans le navigateur (Firefox sur ordinateur, visualiseur et édition sur téléphone), fidèle à [Context Free](https://www.contextfreeart.org/) (CFDG).

Page : https://xysticus.github.io/cfdg-blocs/

<p align="center"><img src="exemples/imgs/full_3174.jpg" alt="Flocons alignés 5 : seize figures cristallines" width="420"></p>

## Ce qu'on peut faire

- **Deux vues synchronisées en direct** :
  - **L'Atelier graphique CFDG** : arbre dépliable des règles depuis `startshape` avec miniatures isolées en direct, barre de probabilités proportionnelle sur les règles à variantes, planche géométrique SVG manipulable à la souris ou au doigt (translation, rotation, échelle, copies fantômes des boucles/symétries et cascades récursives), choix visuel des primitives (`TRIANGLE`, `CIRCLE`, `SQUARE`) et studio couleur (carré saturation/luminosité, spectre de teinte et rampe dégradée d'étages).
  - **La Source CFDG** : édition directe du code dans un sous-ensemble compatible CFDG v2 et v3 (`startshape`, `background` / `CF::Background`, `rule`, `shape`, poids, `N * {}`, `loop`, variables et fonctions `rand` / `randint` / `select`).
- **Rendu fidèle à Context Free** : couleurs relatives HSBA, ordre de dessin par `z`, arrêt à 0,35 pixel, tampon flottant 16 bits pour les transparences fines, et option **« Comme Context Free »** imitant le mélange prémultiplié d'AGG, les taches 2×2 sous le pixel et le tri par aire décroissante à `z` égal.
- **Historique et sauvegarde** : annuler / rétablir (`Ctrl+Z` / `Ctrl+Y`), sauvegarde automatique des brouillons dans le navigateur, enregistrement dans *Mes créations*, import/export de fichiers `.cfdg` et capture PNG.

## Les œuvres d'origine et les exemples

Les six œuvres publiées dans la galerie de Context Free (le bouton **Référence** affiche l'image originale à côté) :

| œuvre | fichier d'origine |
|---|---|
| Flocons alignés 5 (galerie n° 3174) | `exemples/cfdg/FloconsAlignes5.cfdg` |
| Tableau froid (n° 1550) | `exemples/cfdg/TableauFroid.cfdg` |
| Flocons ronds & triangles (n° 3175) | `exemples/cfdg/FloconsAlignes5(1).cfdg` |
| Tableau froid 2 (n° 3182) | `exemples/cfdg/TableauFroid2.cfdg` |
| Fleurs des champs 2 (n° 3189) | `exemples/cfdg/FleursDesChamps2.cfdg` |
| Seashellove en négatif (n° 3200) | `exemples/cfdg/seashellovePyramixNegative.cfdg` |

Ainsi que deux exemples additionnels :
- `exemples/cfdg/FloconBranches.cfdg` : grille 3×3 de cristaux dendritiques à 6 branches symétriques.
- `exemples/cfdg/ArbreEclair.cfdg` : arbre-éclair stylisé en 3 règles.

Le principe des tours vient de *Voronoi*, par AK (galerie Context Free n° 1288) ; 3200 est une variation sur *seashelllove*, par minimaleye (n° 3197).

## Comment c'est fait

Voir [memo.md](memo.md) :
- `web/cfdg.js` : analyseur syntaxique et formateur CFDG v2 / v3.
- `web/moteur.js` : développement par file de priorité à graine déterministe, détection automatique des « tours » (récursions terminales à similitude) et empaquetage en texture flottante à 7 texels par tour.
- `web/rendu_gl.js` : rendu WebGL 2 instancié écrit à la main, sans bibliothèque ($M \cdot T^k \cdot P$ et couleur fermée dans le nuanceur de sommets).
- `web/atelier.js`, `web/historique.js`, `web/interface.js` : arbre dépliable, planche géométrique SVG, studio couleur, historique et persistance.

## Lancer en local

```
python3 -m http.server 8765 -d web     # puis http://localhost:8765/
node --test tests/*.test.js            # tests du parseur, du moteur, de l'historique et de l'atelier
```

## Licences

Code sous licence MIT, œuvres et textes sous licence CC BY 4.0 : voir [LICENCES.md](LICENCES.md).
