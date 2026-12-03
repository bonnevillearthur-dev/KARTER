/* =====================================================================
   timeline.js — la règle des mesures, les pistes et la tête de lecture
   ---------------------------------------------------------------------
   À l'étape 1, la timeline affiche :
     - la règle avec les numéros de mesure (cliquable pour se déplacer) ;
     - une piste "Instru" vide et un message pour inviter à importer ;
     - la tête de lecture qui avance pendant la lecture.
   Les vraies pistes de voix arrivent à l'étape 4.
   ===================================================================== */

import { TEMPS_PAR_MESURE } from '../audio/transport.js';

export class Timeline {
  constructor(transport) {
    this.transport = transport;
    this.regle = document.getElementById('regle');
    this.pistes = document.getElementById('pistes');
    this.teteLecture = document.getElementById('tete-lecture');

    this.construireRegle();
    this.construirePistes();

    // Clic sur la règle = on déplace la tête de lecture à cet endroit
    this.regle.addEventListener('click', (evenement) => {
      const zone = this.regle.getBoundingClientRect();
      const ratio = (evenement.clientX - zone.left) / zone.width; // entre 0 (début) et 1 (fin)
      // On "aimante" au temps le plus proche, pour rester calé sur le tempo
      const tempsTotal = this.transport.nbMesures * TEMPS_PAR_MESURE;
      const temps = Math.round(ratio * tempsTotal);
      this.transport.allerA(temps * this.transport.dureeTemps());
    });
  }

  /** Une case par mesure, avec son numéro. */
  construireRegle() {
    this.regle.innerHTML = '';
    for (let i = 1; i <= this.transport.nbMesures; i++) {
      const mesure = document.createElement('span');
      // On n'écrit qu'un numéro sur deux pour que ça reste lisible sur un PC portable
      mesure.textContent = i % 2 === 1 ? String(i) : '';
      this.regle.appendChild(mesure);
    }
  }

  construirePistes() {
    const piste = document.createElement('div');
    piste.className = 'piste';
    piste.innerHTML = `
      <div class="piste-entete">
        <span class="piste-couleur" style="background:#8E88A6"></span>
        <div>
          <div class="piste-nom">Instru</div>
          <div class="piste-sous-titre">Aucun fichier</div>
        </div>
      </div>
      <div class="piste-zone"></div>`;
    this.pistes.insertBefore(piste, this.teteLecture);

    const vide = document.createElement('div');
    vide.className = 'timeline-vide';
    vide.innerHTML = `
      <strong>Commence par importer une instru</strong>
      <span>Glisse un fichier MP3 ou WAV ici, ou utilise « + Importer une instru » à gauche.<br>
      En attendant, appuie sur <b>Espace</b> pour tester le métronome.</span>`;
    this.pistes.appendChild(vide);
  }

  /** Place la tête de lecture selon la position actuelle (appelé ~60 fois par seconde). */
  mettreAJour() {
    const ratio = Math.min(1, this.transport.position() / this.transport.dureeTotale());
    // La tête part après la colonne des noms de pistes (--largeur-entete-piste)
    this.teteLecture.style.left =
      `calc(var(--largeur-entete-piste) + (100% - var(--largeur-entete-piste)) * ${ratio})`;
  }
}
