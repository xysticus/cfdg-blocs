// Orchestration de l'interface :
// - Chargement des 7 exemples depuis exemples/cfdg/*.cfdg + créations personnelles (localStorage)
// - Historique complet Annuler / Rétablir (Ctrl+Z / Ctrl+Y / Ctrl+Maj+Z)
// - Auto-sauvegarde de brouillon + Sauver dans Mes créations (Ctrl+S) + Exporter / Ouvrir .cfdg
// - Synchronisation bidirectionnelle Atelier CFDG <-> Source CFDG et rendu WebGL 2.

import { parserCFDG } from './cfdg.js';
import { compilerEtDevelopper } from './moteur.js';
import { RenduGL } from './rendu_gl.js';
import { EXEMPLES } from './exemples.js';
import { monterAtelier } from './atelier.js';
import { Historique, StockageAtelier } from './historique.js';

const ALPHABET_GRAINE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function genererGraineAlea() {
  let s = '';
  for (let i = 0; i < 6; i++) {
    s += ALPHABET_GRAINE[Math.floor(Math.random() * ALPHABET_GRAINE.length)];
  }
  return s;
}

function nettoyerNomFichier(s) {
  return String(s || 'creation')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'creation';
}

class Application {
  constructor() {
    this.stockage = new StockageAtelier();
    this.historique = new Historique();

    this.docCourant = null; // { type: 'exemple', ex } | { type: 'perso', creation }
    this.graine = 'FLOCON5';
    this.modeCF = false;
    this.voirRef = false;
    this.zoom = 1;
    this.decalageX = 0;
    this.decalageY = 0;
    this.scene = null;
    this.ongletActif = 'atelier';

    this._rafPlanifie = null;
    this._enGlisser = false;
    this._dernierPtr = null;
    this._cacheSources = new Map();
    this._saleAtelier = false;
    this._timerStatutSauv = null;

    this._recupererDOM();
    this.rendu = new RenduGL(this.canvasGL);
    this._lierEvenements();
    this._activerOnglet('atelier');
    this._ouvrirDocumentInitial();
  }

  _recupererDOM() {
    this.canvasGL = document.getElementById('canvas-gl');
    this.zoneCanvas = document.getElementById('zone-canvas');
    this.imgRef = document.getElementById('img-ref');
    this.legendeRef = document.getElementById('legende-ref');
    this.panneauRef = document.getElementById('panneau-ref');

    this.selectExemple = document.getElementById('select-exemple');
    this.btnSauver = document.getElementById('btn-sauver');
    this.btnSupprCreation = document.getElementById('btn-suppr-creation');
    this.btnExporterCFDG = document.getElementById('btn-exporter-cfdg');
    this.btnImporterCFDG = document.getElementById('btn-importer-cfdg');
    this.inputFichierCFDG = document.getElementById('input-fichier-cfdg');
    this.etatSauvegarde = document.getElementById('etat-sauvegarde');

    this.btnUndo = document.getElementById('btn-undo');
    this.btnRedo = document.getElementById('btn-redo');

    this.inputGraine = document.getElementById('input-graine');
    this.btnAlea = document.getElementById('btn-alea');
    this.chkModeCF = document.getElementById('chk-mode-cf');
    this.btnRef = document.getElementById('btn-ref');
    this.btnResetVue = document.getElementById('btn-reset-vue');
    this.btnCapture = document.getElementById('btn-capture');
    this.btnResetProjet = document.getElementById('btn-reset-projet');

    this.ongletAtelier = document.getElementById('onglet-atelier');
    this.ongletSource = document.getElementById('onglet-source');
    this.vueAtelier = document.getElementById('vue-atelier');
    this.vueSource = document.getElementById('vue-source');

    this.conteneurAtelier = document.getElementById('conteneur-atelier');
    this.editeurSource = document.getElementById('editeur-source');

    this.barreErreur = document.getElementById('barre-erreur');
    this.infosStats = document.getElementById('infos-stats');
    this.espace = document.querySelector('.espace');
    this.separateur = document.getElementById('separateur');
  }

  _afficherMessageSauvegarde(texte) {
    if (!this.etatSauvegarde) return;
    this.etatSauvegarde.textContent = texte;
    clearTimeout(this._timerStatutSauv);
    this._timerStatutSauv = setTimeout(() => {
      this.etatSauvegarde.textContent = '';
    }, 2200);
  }

  _majBoutonsHistorique() {
    this.btnUndo.disabled = !this.historique.peutAnnuler;
    this.btnRedo.disabled = !this.historique.peutRetablir;
  }

  _remplirMenuDocuments(valeurActive = null) {
    const val = valeurActive ?? this.selectExemple.value;
    this.selectExemple.innerHTML = '';

    // 1. Mes créations personnelles (si présentes)
    const creations = this.stockage.listerCreations();
    if (creations.length > 0) {
      const grpPerso = document.createElement('optgroup');
      grpPerso.label = 'Mes créations';
      for (const c of creations) {
        const opt = document.createElement('option');
        opt.value = `perso:${c.id}`;
        opt.textContent = `★ ${c.titre}`;
        grpPerso.append(opt);
      }
      this.selectExemple.append(grpPerso);
    }

    // 2. Exemples intégrés (avec pastille ● si un brouillon modifié existe)
    const grpEx = document.createElement('optgroup');
    grpEx.label = 'Exemples';
    for (const ex of EXEMPLES) {
      const opt = document.createElement('option');
      opt.value = `ex:${ex.id}`;
      const modifie = this.stockage.aBrouillon(ex.id);
      opt.textContent = modifie ? `● ${ex.titre}` : ex.titre;
      grpEx.append(opt);
    }
    this.selectExemple.append(grpEx);

    if (val) {
      this.selectExemple.value = val;
    }
  }

  _ouvrirDocumentInitial() {
    const dernier = this.stockage.lireDernierDoc();
    if (dernier && dernier.startsWith('perso:')) {
      const id = dernier.slice(6);
      const cr = this.stockage.listerCreations().find((c) => c.id === id);
      if (cr) {
        this._chargerCreationPerso(cr);
        return;
      }
    }
    if (dernier && dernier.startsWith('ex:')) {
      const id = dernier.slice(3);
      const ex = EXEMPLES.find((e) => e.id === id);
      if (ex) {
        this._chargerExemple(ex, true);
        return;
      }
    }
    this._chargerExemple(EXEMPLES[0], true);
  }

  async _lireSourceExemple(ex) {
    if (this._cacheSources.has(ex.id)) {
      return this._cacheSources.get(ex.id);
    }
    const resp = await fetch(encodeURI(ex.fichierCFDG));
    if (!resp.ok) {
      throw new Error(`Impossible de charger ${ex.fichierCFDG} (${resp.status})`);
    }
    const texte = await resp.text();
    this._cacheSources.set(ex.id, texte);
    return texte;
  }

  async _chargerExemple(ex, utiliserBrouillon = true) {
    this.docCourant = { type: 'exemple', ex };
    const cleSelect = `ex:${ex.id}`;
    this.stockage.ecrireDernierDoc(cleSelect);
    this._remplirMenuDocuments(cleSelect);

    this.btnSupprCreation.hidden = true;
    this.btnResetProjet.hidden = false;

    this.zoom = 1;
    this.decalageX = 0;
    this.decalageY = 0;
    this._saleAtelier = false;

    if (ex.imageRef) {
      this.btnRef.hidden = false;
      this.imgRef.src = ex.imageRef;
      this.imgRef.alt = `Référence Context Free : ${ex.titre}`;
      this.legendeRef.textContent = ex.cfdgId
        ? `Œuvre originale Context Free Gallery (#${ex.cfdgId})`
        : ex.titre;
    } else {
      this.btnRef.hidden = true;
      if (this.voirRef) {
        this.voirRef = false;
        this.panneauRef.hidden = true;
        this.btnRef.classList.remove('actif');
      }
    }

    try {
      const sourceOrigine = await this._lireSourceExemple(ex);
      const brouillon = utiliserBrouillon ? this.stockage.lireBrouillon(ex.id) : null;

      const sourceActive = brouillon ? brouillon.source : sourceOrigine;
      this.graine = brouillon ? brouillon.graine : ex.graineDefaut;
      this.inputGraine.value = this.graine;
      this.editeurSource.value = sourceActive;

      this.historique.initialiser(sourceActive, this.graine);
      this._majBoutonsHistorique();

      const ast = parserCFDG(sourceActive);
      if (!this.atelier) {
        this.atelier = monterAtelier(
          this.conteneurAtelier,
          ast,
          this.graine,
          (code, _ast, final) => this._surModifDepuisAtelier(code, final)
        );
      } else {
        this.atelier.chargerAST(ast, this.graine);
      }

      this._redimensionnerCanvas();
      this._recompilerEtDessiner(true);
    } catch (err) {
      this.barreErreur.hidden = false;
      this.barreErreur.textContent = err.message || String(err);
    }
  }

  _chargerCreationPerso(creation) {
    this.docCourant = { type: 'perso', creation };
    const cleSelect = `perso:${creation.id}`;
    this.stockage.ecrireDernierDoc(cleSelect);
    this._remplirMenuDocuments(cleSelect);

    this.btnSupprCreation.hidden = false;
    this.btnResetProjet.hidden = true;
    this.btnRef.hidden = true;
    if (this.voirRef) {
      this.voirRef = false;
      this.panneauRef.hidden = true;
      this.btnRef.classList.remove('actif');
    }

    this.zoom = 1;
    this.decalageX = 0;
    this.decalageY = 0;
    this._saleAtelier = false;

    this.graine = creation.graine || 'CFDG';
    this.inputGraine.value = this.graine;
    this.editeurSource.value = creation.source;

    this.historique.initialiser(creation.source, this.graine);
    this._majBoutonsHistorique();

    try {
      const ast = parserCFDG(creation.source);
      if (!this.atelier) {
        this.atelier = monterAtelier(
          this.conteneurAtelier,
          ast,
          this.graine,
          (code, _ast, final) => this._surModifDepuisAtelier(code, final)
        );
      } else {
        this.atelier.chargerAST(ast, this.graine);
      }
      this._redimensionnerCanvas();
      this._recompilerEtDessiner(true);
    } catch (err) {
      this.barreErreur.hidden = false;
      this.barreErreur.textContent = err.message || String(err);
    }
  }

  // Enregistre une étape dans l'historique + auto-sauvegarde le brouillon courant
  _enregistrerEtatFinal() {
    const source = this.editeurSource.value;
    this.historique.pousser(source, this.graine);
    this._majBoutonsHistorique();
    this._autoSauverCourant(source, this.graine);
  }

  _autoSauverCourant(source, graine) {
    if (!this.docCourant) return;
    if (this.docCourant.type === 'exemple') {
      const ex = this.docCourant.ex;
      const orig = this._cacheSources.get(ex.id);
      if (orig && orig === source && graine === ex.graineDefaut) {
        this.stockage.effacerBrouillon(ex.id);
      } else {
        this.stockage.ecrireBrouillon(ex.id, source, graine);
      }
      this._remplirMenuDocuments(`ex:${ex.id}`);
    } else if (this.docCourant.type === 'perso') {
      const maj = this.stockage.sauverCreation({
        id: this.docCourant.creation.id,
        titre: this.docCourant.creation.titre,
        source,
        graine,
      });
      this.docCourant.creation = maj;
    }
  }

  // ---- Annuler / Rétablir ----
  _appliquerSnapshotHistorique(snap) {
    if (!snap) return;
    this.editeurSource.value = snap.source;
    this.graine = snap.graine;
    this.inputGraine.value = this.graine;
    this._majBoutonsHistorique();
    this._autoSauverCourant(snap.source, snap.graine);

    if (this.atelier) {
      try {
        const ast = parserCFDG(snap.source);
        this.atelier.mettreAJourAST(ast, this.graine);
        this._saleAtelier = false;
      } catch (_e) {
        this._saleAtelier = true;
      }
    }
    this._recompilerEtDessiner(true);
  }

  annuler() {
    this._appliquerSnapshotHistorique(this.historique.annuler());
  }

  retablir() {
    this._appliquerSnapshotHistorique(this.historique.retablir());
  }

  // ---- Sauver dans Mes créations / Exporter / Importer ----
  _sauverDansMesCreations(forcerNouvelleCopie = false) {
    const source = this.editeurSource.value;
    if (this.docCourant?.type === 'perso' && !forcerNouvelleCopie) {
      const maj = this.stockage.sauverCreation({
        id: this.docCourant.creation.id,
        titre: this.docCourant.creation.titre,
        source,
        graine: this.graine,
      });
      this.docCourant.creation = maj;
      this._remplirMenuDocuments(`perso:${maj.id}`);
      this._afficherMessageSauvegarde('✓ Sauvé');
      return;
    }

    const baseNom = this.docCourant?.type === 'exemple'
      ? `${this.docCourant.ex.titre.replace(/\s*\(#\d+\)/, '')} — copie`
      : `${this.docCourant?.creation?.titre || 'Création'} — copie`;

    const nomChoisi = window.prompt('Nom de la création à enregistrer :', baseNom);
    if (!nomChoisi) return;

    const entree = this.stockage.sauverCreation({
      titre: nomChoisi,
      source,
      graine: this.graine,
    });
    this._chargerCreationPerso(entree);
    this._afficherMessageSauvegarde('✓ Enregistré dans Mes créations');
  }

  _exporterFichierCFDG() {
    const titre = this.docCourant?.type === 'perso'
      ? this.docCourant.creation.titre
      : this.docCourant?.ex?.id || 'creation';
    const blob = new Blob([this.editeurSource.value], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${nettoyerNomFichier(titre)}.cfdg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this._afficherMessageSauvegarde('✓ .cfdg exporté');
  }

  _importerContenuCFDG(nomFichier, contenu) {
    const titre = String(nomFichier || 'Import').replace(/\.cfdg$/i, '');
    const entree = this.stockage.sauverCreation({
      titre,
      source: contenu,
      graine: this.graine,
    });
    this._chargerCreationPerso(entree);
    this._afficherMessageSauvegarde(`✓ « ${titre} » importé`);
  }

  async _revenirOrigineExemple() {
    if (this.docCourant?.type !== 'exemple') return;
    const ex = this.docCourant.ex;
    const orig = await this._lireSourceExemple(ex);
    this.stockage.effacerBrouillon(ex.id);

    this.editeurSource.value = orig;
    this.graine = ex.graineDefaut;
    this.inputGraine.value = this.graine;

    // Pousser dans l'historique pour pouvoir même annuler un clic accidentel sur Origine !
    this.historique.pousser(orig, this.graine);
    this._majBoutonsHistorique();
    this._remplirMenuDocuments(`ex:${ex.id}`);

    const ast = parserCFDG(orig);
    if (this.atelier) this.atelier.chargerAST(ast, this.graine);
    this._recompilerEtDessiner(true);
    this._afficherMessageSauvegarde('✓ Origine restaurée');
  }

  _surModifDepuisAtelier(nouveauCode, final) {
    this.editeurSource.value = nouveauCode;
    this._saleAtelier = false;
    if (final) {
      this._enregistrerEtatFinal();
    }
    this._planifierRendu(final);
  }

  _activerOnglet(nom) {
    this.ongletActif = nom;
    this.ongletAtelier.classList.toggle('actif', nom === 'atelier');
    this.ongletSource.classList.toggle('actif', nom === 'source');
    this.vueAtelier.hidden = nom !== 'atelier';
    this.vueSource.hidden = nom !== 'source';

    if (nom === 'atelier' && this._saleAtelier && this.atelier) {
      try {
        this.atelier.mettreAJourAST(parserCFDG(this.editeurSource.value), this.graine);
        this._saleAtelier = false;
      } catch (_e) { /* erreur affichée par barreErreur */ }
    }
  }

  _planifierRendu(qualiteFinale) {
    if (this._rafPlanifie) cancelAnimationFrame(this._rafPlanifie);
    this._rafPlanifie = requestAnimationFrame(() => {
      this._rafPlanifie = null;
      this._recompilerEtDessiner(qualiteFinale);
    });
  }

  _recompilerEtDessiner(qualiteFinale = true) {
    const source = this.editeurSource.value;
    const tailleCanvas = Math.max(this.canvasGL.width, this.canvasGL.height, 600);
    const seuilPx = qualiteFinale ? 0.35 : 0.9;

    const t0 = performance.now();
    try {
      const scene = compilerEtDevelopper(source, {
        graine: this.graine,
        tailleCible: tailleCanvas,
        seuilPx,
      });
      const tComp = performance.now();

      this.scene = scene;
      this.rendu.chargerScene(scene, this.modeCF);
      this.rendu.dessiner({
        modeCF: this.modeCF,
        zoom: this.zoom,
        decalageX: this.decalageX,
        decalageY: this.decalageY,
      });
      const tFin = performance.now();

      this.barreErreur.hidden = true;
      const modeTxt = this.modeCF
        ? 'AGG (CF)'
        : scene.aTransparence
          ? 'Transparence 16 bits'
          : 'Profondeur GL';
      this.infosStats.textContent =
        `${scene.nbTours.toLocaleString('fr-FR')} tours · ` +
        `${scene.nbInstances.toLocaleString('fr-FR')} formes · ` +
        `${modeTxt} · ${(tComp - t0).toFixed(0)}+${(tFin - tComp).toFixed(0)} ms`;
    } catch (err) {
      this.barreErreur.hidden = false;
      this.barreErreur.textContent = err.message || String(err);
    }
  }

  _redessinerSeulement() {
    if (!this.scene) return;
    const t0 = performance.now();
    this.rendu.dessiner({
      modeCF: this.modeCF,
      zoom: this.zoom,
      decalageX: this.decalageX,
      decalageY: this.decalageY,
    });
    const dt = performance.now() - t0;
    const s = this.scene;
    const modeTxt = this.modeCF ? 'AGG (CF)' : s.aTransparence ? 'Transparence 16 bits' : 'Profondeur GL';
    this.infosStats.textContent =
      `${s.nbTours.toLocaleString('fr-FR')} tours · ` +
      `${s.nbInstances.toLocaleString('fr-FR')} formes · ` +
      `${modeTxt} · rendu ${dt.toFixed(0)} ms`;
  }

  _redimensionnerCanvas() {
    const rect = this.zoneCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cote = Math.max(300, Math.min(1200, Math.floor(Math.min(rect.width, rect.height) * dpr)));
    if (this.canvasGL.width !== cote || this.canvasGL.height !== cote) {
      this.canvasGL.width = cote;
      this.canvasGL.height = cote;
    }
  }

  _capturerPNG() {
    const c2d = document.createElement('canvas');
    c2d.width = this.canvasGL.width;
    c2d.height = this.canvasGL.height;
    const ctx = c2d.getContext('2d');
    ctx.drawImage(this.canvasGL, 0, 0);

    const base = this.docCourant?.type === 'perso'
      ? nettoyerNomFichier(this.docCourant.creation.titre)
      : this.docCourant?.ex?.id || 'cfdg';
    const lien = document.createElement('a');
    lien.download = `${base}_${this.graine}.png`;
    lien.href = c2d.toDataURL('image/png');
    lien.click();
  }

  _lierEvenements() {
    // Sélecteur de document (Exemples + Mes créations)
    this.selectExemple.addEventListener('change', () => {
      const val = this.selectExemple.value;
      if (val.startsWith('perso:')) {
        const id = val.slice(6);
        const cr = this.stockage.listerCreations().find((c) => c.id === id);
        if (cr) this._chargerCreationPerso(cr);
      } else if (val.startsWith('ex:')) {
        const id = val.slice(3);
        const ex = EXEMPLES.find((e) => e.id === id);
        if (ex) this._chargerExemple(ex, true);
      }
    });

    // Boutons Sauver / Supprimer création / Exporter / Importer
    this.btnSauver.addEventListener('click', (e) => {
      this._sauverDansMesCreations(e.shiftKey);
    });

    this.btnSupprCreation.addEventListener('click', () => {
      if (this.docCourant?.type !== 'perso') return;
      const cr = this.docCourant.creation;
      if (!window.confirm(`Supprimer la création « ${cr.titre} » ?`)) return;
      this.stockage.supprimerCreation(cr.id);
      this._chargerExemple(EXEMPLES[0], true);
    });

    this.btnExporterCFDG.addEventListener('click', () => this._exporterFichierCFDG());
    this.btnImporterCFDG.addEventListener('click', () => this.inputFichierCFDG.click());

    this.inputFichierCFDG.addEventListener('change', () => {
      const f = this.inputFichierCFDG.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => this._importerContenuCFDG(f.name, String(reader.result || ''));
      reader.readAsText(f);
      this.inputFichierCFDG.value = '';
    });

    // Glisser-déposer d'un fichier .cfdg directement sur la fenêtre
    window.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    });
    window.addEventListener('drop', (e) => {
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      e.preventDefault();
      const reader = new FileReader();
      reader.onload = () => this._importerContenuCFDG(f.name, String(reader.result || ''));
      reader.readAsText(f);
    });

    // Boutons Annuler / Rétablir + raccourcis clavier globaux (Ctrl+Z, Ctrl+Y, Ctrl+Maj+Z, Ctrl+S)
    this.btnUndo.addEventListener('click', () => this.annuler());
    this.btnRedo.addEventListener('click', () => this.retablir());

    window.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();

      if (k === 's') {
        e.preventDefault();
        this._sauverDansMesCreations(e.shiftKey);
        return;
      }

      // Laisser le textarea Source gérer son propre Ctrl+Z si le focus est dedans ?
      // Non : en unifiant l'historique (sauf pendant une frappe non encore validée), Ctrl+Z fonctionne partout !
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        this.annuler();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        this.retablir();
      }
    });

    // Graine
    let timerGraine = null;
    this.inputGraine.addEventListener('input', () => {
      this.graine = this.inputGraine.value.trim() || 'CFDG';
      if (this.atelier) this.atelier.definirGraine(this.graine);
      this._planifierRendu(true);
      clearTimeout(timerGraine);
      timerGraine = setTimeout(() => this._enregistrerEtatFinal(), 400);
    });

    this.btnAlea.addEventListener('click', () => {
      this.graine = genererGraineAlea();
      this.inputGraine.value = this.graine;
      if (this.atelier) this.atelier.definirGraine(this.graine);
      this._enregistrerEtatFinal();
      this._recompilerEtDessiner(true);
    });

    this.chkModeCF.addEventListener('change', () => {
      this.modeCF = this.chkModeCF.checked;
      this._redessinerSeulement();
    });

    this.btnRef.addEventListener('click', () => {
      this.voirRef = !this.voirRef;
      this.panneauRef.hidden = !this.voirRef;
      this.btnRef.classList.toggle('actif', this.voirRef);
      requestAnimationFrame(() => {
        this._redimensionnerCanvas();
        this._redessinerSeulement();
      });
    });

    this.btnResetVue.addEventListener('click', () => {
      this.zoom = 1;
      this.decalageX = 0;
      this.decalageY = 0;
      this._redessinerSeulement();
    });

    this.btnCapture.addEventListener('click', () => this._capturerPNG());
    this.btnResetProjet.addEventListener('click', () => this._revenirOrigineExemple());

    this.ongletAtelier.addEventListener('click', () => this._activerOnglet('atelier'));
    this.ongletSource.addEventListener('click', () => this._activerOnglet('source'));

    let timerSource = null;
    let timerHistSource = null;
    this.editeurSource.addEventListener('input', () => {
      this._saleAtelier = true;
      clearTimeout(timerSource);
      timerSource = setTimeout(() => this._recompilerEtDessiner(true), 220);
      clearTimeout(timerHistSource);
      timerHistSource = setTimeout(() => this._enregistrerEtatFinal(), 550);
    });

    // Zoom molette + déplacement sur le canvas WebGL
    this.canvasGL.addEventListener('wheel', (e) => {
      e.preventDefault();
      const facteur = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoom = Math.max(0.2, Math.min(40, this.zoom * facteur));
      this._redessinerSeulement();
    }, { passive: false });

    this.canvasGL.addEventListener('dblclick', () => {
      this.zoom = 1;
      this.decalageX = 0;
      this.decalageY = 0;
      this._redessinerSeulement();
    });

    this.canvasGL.addEventListener('pointerdown', (e) => {
      this._enGlisser = true;
      this._dernierPtr = { x: e.clientX, y: e.clientY };
      this.canvasGL.setPointerCapture(e.pointerId);
    });

    this.canvasGL.addEventListener('pointermove', (e) => {
      if (!this._enGlisser || !this._dernierPtr) return;
      const dpr = this.canvasGL.width / Math.max(1, this.canvasGL.clientWidth);
      this.decalageX += (e.clientX - this._dernierPtr.x) * dpr;
      this.decalageY += (e.clientY - this._dernierPtr.y) * dpr;
      this._dernierPtr = { x: e.clientX, y: e.clientY };
      this._redessinerSeulement();
    });

    const finGlisser = () => {
      this._enGlisser = false;
      this._dernierPtr = null;
    };
    this.canvasGL.addEventListener('pointerup', finGlisser);
    this.canvasGL.addEventListener('pointercancel', finGlisser);

    let timerResize = null;
    window.addEventListener('resize', () => {
      clearTimeout(timerResize);
      timerResize = setTimeout(() => {
        this._redimensionnerCanvas();
        this._redessinerSeulement();
      }, 120);
    });

    if (this.separateur && this.espace) {
      this.separateur.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.separateur.setPointerCapture(e.pointerId);
        this.separateur.classList.add('actif');
        const surMove = (ev) => {
          const rect = this.espace.getBoundingClientRect();
          const pct = Math.max(26, Math.min(72, ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100));
          this.espace.style.gridTemplateColumns = `${pct.toFixed(1)}% 5px 1fr`;
          this._redimensionnerCanvas();
          this._redessinerSeulement();
        };
        const surUp = () => {
          this.separateur.removeEventListener('pointermove', surMove);
          this.separateur.removeEventListener('pointerup', surUp);
          this.separateur.removeEventListener('pointercancel', surUp);
          this.separateur.classList.remove('actif');
        };
        this.separateur.addEventListener('pointermove', surMove);
        this.separateur.addEventListener('pointerup', surUp);
        this.separateur.addEventListener('pointercancel', surUp);
      });
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.appCFDG = new Application();
});
