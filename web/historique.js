// Gestionnaire d'historique (Undo / Redo) et de persistance locale (brouillons auto-sauvés,
// créations enregistrées dans localStorage, import/export de fichiers .cfdg).

const CLE_CREATIONS = 'cfdg_atelier_creations_v1';
const CLE_DERNIER_DOC = 'cfdg_atelier_dernier_doc_v1';
const PREFIXE_BROUILLON = 'cfdg_atelier_brouillon_v1:';
const MAX_ETAPES = 120;

export class Historique {
  constructor(maxEtapes = MAX_ETAPES) {
    this.maxEtapes = maxEtapes;
    this.pile = [];
    this.index = -1;
  }

  initialiser(source, graine) {
    this.pile = [{ source: String(source), graine: String(graine) }];
    this.index = 0;
  }

  pousser(source, graine) {
    const s = String(source);
    const g = String(graine);
    const courant = this.pile[this.index];
    if (courant && courant.source === s && courant.graine === g) {
      return false;
    }
    // Tronquer le futur si on avait annulé des étapes
    if (this.index < this.pile.length - 1) {
      this.pile.length = this.index + 1;
    }
    this.pile.push({ source: s, graine: g });
    if (this.pile.length > this.maxEtapes) {
      this.pile.shift();
    }
    this.index = this.pile.length - 1;
    return true;
  }

  get peutAnnuler() {
    return this.index > 0;
  }

  get peutRetablir() {
    return this.index >= 0 && this.index < this.pile.length - 1;
  }

  annuler() {
    if (!this.peutAnnuler) return null;
    this.index--;
    return { ...this.pile[this.index] };
  }

  retablir() {
    if (!this.peutRetablir) return null;
    this.index++;
    return { ...this.pile[this.index] };
  }
}

// ---- Persistance dans localStorage (avec repli mémoire si indisponible) ----
function lireJSON(storage, cle, defaut) {
  try {
    if (!storage) return defaut;
    const brut = storage.getItem(cle);
    return brut ? JSON.parse(brut) : defaut;
  } catch (_e) {
    return defaut;
  }
}

function ecrireJSON(storage, cle, val) {
  try {
    if (!storage) return false;
    storage.setItem(cle, JSON.stringify(val));
    return true;
  } catch (_e) {
    return false;
  }
}

export class StockageAtelier {
  constructor(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    this.storage = storage;
  }

  // Dernier document ouvert
  lireDernierDoc() {
    return lireJSON(this.storage, CLE_DERNIER_DOC, null);
  }

  ecrireDernierDoc(docId) {
    ecrireJSON(this.storage, CLE_DERNIER_DOC, docId);
  }

  // Brouillons auto-sauvés par identifiant d'exemple
  lireBrouillon(exempleId) {
    return lireJSON(this.storage, PREFIXE_BROUILLON + exempleId, null);
  }

  ecrireBrouillon(exempleId, source, graine) {
    ecrireJSON(this.storage, PREFIXE_BROUILLON + exempleId, {
      source: String(source),
      graine: String(graine),
      date: Date.now(),
    });
  }

  effacerBrouillon(exempleId) {
    try {
      if (this.storage) this.storage.removeItem(PREFIXE_BROUILLON + exempleId);
    } catch (_e) { /* ignore */ }
  }

  aBrouillon(exempleId) {
    return Boolean(this.lireBrouillon(exempleId));
  }

  // Créations personnelles nommées
  listerCreations() {
    const liste = lireJSON(this.storage, CLE_CREATIONS, []);
    return Array.isArray(liste) ? liste : [];
  }

  sauverCreation({ id = null, titre, source, graine }) {
    const liste = this.listerCreations();
    const maintenant = Date.now();
    const propreTitre = String(titre || 'Sans titre').trim() || 'Sans titre';

    if (id) {
      const idx = liste.findIndex((c) => c.id === id);
      if (idx >= 0) {
        liste[idx] = { ...liste[idx], titre: propreTitre, source: String(source), graine: String(graine), date: maintenant };
        ecrireJSON(this.storage, CLE_CREATIONS, liste);
        return liste[idx];
      }
    }

    const nouvId = `perso-${maintenant.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const entree = {
      id: nouvId,
      titre: propreTitre,
      source: String(source),
      graine: String(graine),
      date: maintenant,
    };
    liste.unshift(entree);
    ecrireJSON(this.storage, CLE_CREATIONS, liste);
    return entree;
  }

  supprimerCreation(id) {
    const liste = this.listerCreations().filter((c) => c.id !== id);
    ecrireJSON(this.storage, CLE_CREATIONS, liste);
  }
}
