/* =====================================================================
   transport.js — lecture, pause, stop, position et tempo
   ---------------------------------------------------------------------
   Le "transport", dans un studio, c'est ce qui fait avancer le temps :
   les boutons lecture / pause / stop et le compteur.

   Idée clé : on ne compte PAS le temps nous-mêmes avec des minuteries
   (setTimeout), car elles sont imprécises. On utilise l'horloge du moteur
   audio (contexte.currentTime), précise à l'échantillon près.

   La position de lecture se calcule ainsi :
       position = positionAuDepart + (heureActuelle - heureDuDepart)
   ===================================================================== */

import { obtenirContexte, reveillerAudio } from './moteur.js';

export const TEMPS_PAR_MESURE = 4; // mesure en 4/4 : 4 temps par mesure (le cas du rap et de la plupart des sons)

export class Transport {
  constructor() {
    this.bpm = 92;               // battements (temps) par minute
    this.nbMesures = 32;         // longueur du projet affichée sur la timeline
    this.enLecture = false;
    this.positionDepart = 0;     // en secondes : où on était quand on a appuyé sur Lecture
    this.heureDepart = 0;        // l'heure de l'horloge audio à ce moment-là
    this.ecouteurs = {};         // les fonctions à prévenir quand quelque chose change
  }

  /* ---------- Petit système d'événements ----------
     Les autres parties de l'appli (métronome, compteur, timeline…) peuvent
     dire "préviens-moi quand la lecture démarre" avec :
         transport.on('lecture', maFonction)
  */
  on(evenement, fonction) {
    (this.ecouteurs[evenement] ??= []).push(fonction);
  }
  emettre(evenement) {
    for (const fonction of this.ecouteurs[evenement] ?? []) fonction(this);
  }

  /* ---------- Calculs de temps ---------- */

  /** Durée d'un temps en secondes (à 92 BPM : 60 / 92 ≈ 0,65 s). */
  dureeTemps() {
    return 60 / this.bpm;
  }

  /** Durée totale du projet en secondes. */
  dureeTotale() {
    return this.nbMesures * TEMPS_PAR_MESURE * this.dureeTemps();
  }

  /** Position actuelle de lecture, en secondes. */
  position() {
    if (!this.enLecture) return this.positionDepart;
    const ecoule = obtenirContexte().currentTime - this.heureDepart;
    return this.positionDepart + ecoule;
  }

  /** Transforme une position en secondes en "mesure X, temps Y" (on compte à partir de 1). */
  mesureEtTemps(secondes = this.position()) {
    const tempsEcoules = Math.floor(secondes / this.dureeTemps() + 1e-6);
    return {
      mesure: Math.floor(tempsEcoules / TEMPS_PAR_MESURE) + 1,
      temps: (tempsEcoules % TEMPS_PAR_MESURE) + 1,
    };
  }

  /* ---------- Les boutons ---------- */

  async lecture() {
    if (this.enLecture) return;
    const ctx = await reveillerAudio(); // le son a besoin d'un clic pour démarrer
    // Si on était arrivé au bout, on repart du début
    if (this.positionDepart >= this.dureeTotale()) this.positionDepart = 0;
    this.heureDepart = ctx.currentTime;
    this.enLecture = true;
    this.emettre('lecture');
  }

  pause() {
    if (!this.enLecture) return;
    // On "fige" la position actuelle pour pouvoir reprendre au même endroit
    this.positionDepart = this.position();
    this.enLecture = false;
    this.emettre('pause');
  }

  /** Lecture si on est à l'arrêt, pause si on joue (utile pour la touche Espace). */
  basculer() {
    return this.enLecture ? this.pause() : this.lecture();
  }

  stop() {
    this.enLecture = false;
    this.positionDepart = 0;
    this.emettre('stop');
  }

  /** Déplace la tête de lecture (par exemple quand on clique sur la règle). */
  allerA(secondes) {
    const cible = Math.max(0, Math.min(secondes, this.dureeTotale()));
    this.positionDepart = cible;
    if (this.enLecture) this.heureDepart = obtenirContexte().currentTime;
    this.emettre('saut');
  }

  /**
   * Change le tempo. On garde la même position MUSICALE :
   * si on était "mesure 3, temps 2", on y reste, même si en secondes ça change.
   */
  changerBpm(nouveauBpm) {
    const bpm = Math.round(Math.max(40, Math.min(240, nouveauBpm)));
    if (!Number.isFinite(bpm) || bpm === this.bpm) return;
    const positionEnTemps = this.position() / this.dureeTemps();
    this.bpm = bpm;
    this.positionDepart = positionEnTemps * this.dureeTemps();
    if (this.enLecture) this.heureDepart = obtenirContexte().currentTime;
    this.emettre('tempo');
  }

  /** À appeler régulièrement : arrête la lecture quand on arrive au bout du projet. */
  verifierFin() {
    if (this.enLecture && this.position() >= this.dureeTotale()) {
      this.pause();
      this.positionDepart = this.dureeTotale();
      this.emettre('fin');
    }
  }
}
