/* =====================================================================
   panneau.js — le panneau à onglets en bas de l'écran
   ---------------------------------------------------------------------
   Un seul panneau, 5 onglets : on change le contenu sans changer de page.
   Chaque onglet est un petit module (dans js/ui/onglets/) qui sait :
     - rendre(conteneur) : se dessiner dans le panneau ;
     - (optionnel) redimensionne() : se redessiner si le panneau change de taille.
   Quand le projet change, on redessine l'onglet ouvert.
   ===================================================================== */

import { surChangement } from '../etat/etat.js';

// Onglets pas encore codés : un texte qui explique ce qu'ils contiendront
const A_VENIR = {
  effets: 'Les effets arrivent à l\'étape 5.',
  autotune: 'L\'autotune arrive à l\'étape 6.',
  notes: 'L\'éditeur de notes arrive à l\'étape 7.',
  mixage: 'Le mixage arrive à l\'étape 9.',
  export: 'L\'export arrive à l\'étape 9.',
};

export class Panneau {
  constructor(modules = {}) {
    this.contenu = document.getElementById('panneau-contenu');
    this.onglets = document.querySelectorAll('.onglet');
    this.modules = modules;
    this.actuel = 'effets';

    this.onglets.forEach((onglet) => {
      onglet.addEventListener('click', () => this.ouvrir(onglet.dataset.onglet));
    });
    surChangement((type, details) => {
      // On ne redessine pas pendant qu'on tourne un bouton (sinon il perdrait la souris)
      if (type === 'projet' && details?.leger) return;
      if (this.geleJusqua > performance.now()) return;
      if (['projet', 'charge', 'selection', 'traitement'].includes(type)) this.rendre();
    });
    this.geleJusqua = 0;
    this.ouvrir('effets');
  }

  /** Ajoute (ou remplace) le module d'un onglet. */
  enregistrer(nom, module) {
    this.modules[nom] = module;
    if (nom === this.actuel) this.rendre();
  }

  /** Empêche de redessiner pendant un court moment (pendant un glisser de bouton). */
  geler(ms = 300) {
    this.geleJusqua = performance.now() + ms;
  }

  ouvrir(nom) {
    this.actuel = nom;
    this.onglets.forEach((onglet) => {
      onglet.setAttribute('aria-selected', String(onglet.dataset.onglet === nom));
    });
    this.rendre();
  }

  rendre() {
    const module = this.modules[this.actuel];
    if (module) {
      // On retient l'élément qui avait le focus (clavier) pour le lui rendre après le redessin
      const actif = document.activeElement;
      const libelle = this.contenu.contains(actif) ? actif.getAttribute('aria-label') : null;
      const defilement = this.contenu.scrollTop; // on garde l'endroit où on avait fait défiler
      module.rendre(this.contenu);
      this.contenu.scrollTop = defilement;
      if (libelle) this.contenu.querySelector(`[aria-label="${CSS.escape(libelle)}"]`)?.focus();
    } else {
      this.contenu.innerHTML = '<p class="texte-aide"></p>';
      this.contenu.firstChild.textContent = A_VENIR[this.actuel];
    }
  }

  redimensionne() {
    this.modules[this.actuel]?.redimensionne?.();
  }
}
