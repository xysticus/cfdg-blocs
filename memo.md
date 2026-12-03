Les dessins sont tracés dans un <canvas> en WebGL 2, écrit à la main, sans bibliothèque. Le code est dans web/rendu_gl.js.

Chaîne de rendu

moteur.js développe la description (formes, répétitions, symétries, récursions, graine) en une liste de « tours ». Une tour est une similitude (échelle, rotation, position), plus la couleur et le z.
Les tours sont rangées dans une texture de flottants, avec 7 texels par tour.
Le rendu instancié dessine chaque couple (tour, étage) comme une instance. Le nuanceur de sommets relit la tour dans la texture. Il calcule la matrice M · Tᵏ · P et la couleur après k ajustements relatifs, selon la formule fermée de CFDG. Un seul appel de dessin peut ainsi produire des centaines de milliers de formes, sans recréer de géométrie côté JavaScript.
Ordre de dessin : le tampon de profondeur reçoit le z (test LEQUAL), et les instances partent dans l'ordre de création. Cela suffit pour les formes opaques. Dès qu'une forme est transparente, toutes les instances sont triées.
Option « comme Context Free »
CFDG peint avec AGG, qui mélange chaque forme au pixel selon la part qu'elle couvre, l'une après l'autre. Le code imite ce mélange pour obtenir un rendu fidèle :

une forme de moins de SEUIL_CF pixels devient une tache de 2×2 pixels, dont l'opacité vaut sa surface ;
une forme plus grande reçoit une couverture calculée d'après la distance au bord ;
l'arithmétique est celle d'AGG sur 8 bits, avec couleur prémultipliée et mélange p ← q + p(1−α) ;
à z égal, la plus grande forme est dessinée d'abord, comme dans Context Free.
Autour du canvas

interface.js recopie le rendu WebGL dans un canvas 2D avec drawImage pour les captures.
Le contexte WebGL est créé avec preserveDrawingBuffer: true pour que le canvas reste lisible après le rendu.