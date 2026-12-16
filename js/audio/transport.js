/* =====================================================================
   transport.js — lecture, pause, stop, position, boucle
   ---------------------------------------------------------------------
   Le "transport", dans un studio, c'est ce qui fait avancer le temps :
   les boutons lecture / pause / stop et le compteur.

   Idée clé : on ne compte PAS le temps nous-mêmes avec des minuteries
   (setTimeout), car elles sont imprécises. On utilise l'horloge du moteur
   audio (contexte.currentTime), précise à l'échantillon près :
       position = positionDepart + (heureActuelle - heureDepart)

   La BOUCLE : quand la lecture approche de la fin de la boucle, on
   "programme" le retour au début à l'heure exacte de la fin. Le son
   repart ainsi sans le moindre trou.
   ===================================================================== */

import { obtenirContexte, reveillerAudio } from './moteur.js';
import { etat } from '../etat/etat.js';
import { dureeProjet, TEMPS_PAR_MESURE } from '../etat/projet.js';

const MARGE = 0.03; // petite avance (s) pour que tous les sons démarrent bien ensemble

export class Transport {
  constructor() {
    this.enLecture = false;
    this.positionDepart = 0;   // en secondes : la position au moment heureDepart
    this.heureDepart = 0;      // l'heure de l'horloge audio correspondante
    this.sansFin = false;      // pendant un enregistrement, on peut dépasser la fin du projet
    this.ignorerBoucle = false; // pendant un punch, la zone de boucle sert de zone à refaire : on ne boucle pas
    this.silencePunch = null;   // pendant un punch : { pisteId, debut, fin } = l'ancienne prise est coupée dans la zone
    this.ecouteurs = {};
    this.surveillance = null;
  }

  /* ---------- Petit système d'événements ----------
     Les autres parties de l'appli peuvent dire "préviens-moi quand la
     lecture démarre" avec : transport.on('lecture', maFonction)
     Événements : lecture, pause, stop, saut, fin, tour-boucle */
  on(evenement, fonction) {
    (this.ecouteurs[evenement] ??= []).push(fonction);
  }
  emettre(evenement, details) {
    for (const fonction of this.ecouteurs[evenement] ?? []) fonction(details);
  }

  /* ---------- Calculs de temps ---------- */

  get bpm() { return etat.projet.bpm; }
  dureeTemps() { return 60 / this.bpm; }
  dureeTotale() { return dureeProjet(etat.projet, etat.buffers); }

  /** Position actuelle de lecture, en secondes. */
  position() {
    if (!this.enLecture) return this.positionDepart;
    return this.positionDepart + (obtenirContexte().currentTime - this.heureDepart);
  }

  /** Position → "mesure X, temps Y" (on compte à partir de 1). */
  mesureEtTemps(secondes = this.position()) {
    const tempsEcoules = Math.floor(Math.max(0, secondes) / this.dureeTemps() + 1e-6);
    return {
      mesure: Math.floor(tempsEcoules / TEMPS_PAR_MESURE) + 1,
      temps: (tempsEcoules % TEMPS_PAR_MESURE) + 1,
    };
  }

  /* ---------- Les boutons ---------- */

  /**
   * Démarre la lecture.
   * @param {number|null} heure  heure de l'horloge audio où démarrer (pour le décompte)
   */
  async lecture(heure = null) {
    if (this.enLecture) return;
    const ctx = await reveillerAudio(); // le son a besoin d'un clic pour démarrer
    if (!this.sansFin && this.positionDepart >= this.dureeTotale() - 0.01) this.positionDepart = 0;
    this.heureDepart = heure ?? ctx.currentTime + MARGE;
    this.enLecture = true;
    this.demarrerSurveillance();
    this.emettre('lecture');
  }

  pause() {
    if (!this.enLecture) return;
    this.positionDepart = Math.max(0, this.position()); // on "fige" la position pour reprendre au même endroit
    this.enLecture = false;
    this.arreterSurveillance();
    this.emettre('pause');
  }

  /** Lecture si on est à l'arrêt, pause si on joue (touche Espace). */
  basculer() {
    return this.enLecture ? this.pause() : this.lecture();
  }

  stop() {
    const jouait = this.enLecture;
    this.enLecture = false;
    this.arreterSurveillance();
    this.positionDepart = 0;
    this.emettre('stop', { jouait });
  }

  /** Déplace la tête de lecture (clic sur la règle, sur un marqueur…). */
  allerA(secondes) {
    // Pendant un enregistrement, on ne saute pas ailleurs : la voix serait décalée
    if (this.enregistre) return;
    this.positionDepart = Math.max(0, Math.min(secondes, this.sansFin ? Infinity : this.dureeTotale()));
    if (this.enLecture) this.heureDepart = obtenirContexte().currentTime + MARGE;
    this.emettre('saut');
  }

  /* ---------- Surveillance : boucle et fin du projet ----------
     Toutes les 25 ms, on regarde si on approche de la fin de la boucle
     ou du projet. */
  demarrerSurveillance() {
    this.arreterSurveillance();
    this.surveillance = setInterval(() => this.surveiller(), 25);
  }
  arreterSurveillance() {
    clearInterval(this.surveillance);
    this.surveillance = null;
  }

  surveiller() {
    if (!this.enLecture) return;
    const ctx = obtenirContexte();
    const pos = this.position();
    const { boucle } = etat.projet;

    // 1. La boucle : seulement si la tête est DANS la zone de boucle
    if (!this.ignorerBoucle && boucle.active && boucle.fin - boucle.debut > 0.2 && pos >= boucle.debut - 0.05 && pos < boucle.fin) {
      const heureFin = this.heureDepart + (boucle.fin - this.positionDepart);
      if (heureFin - ctx.currentTime < 0.08) {
        // On programme le retour au début de la boucle pile à l'heure de la fin
        this.positionDepart = boucle.debut;
        this.heureDepart = heureFin;
        this.emettre('saut', { boucle: true });
        this.emettre('tour-boucle', { heure: heureFin });
      }
      return;
    }

    // 2. La fin du projet
    if (!this.sansFin && pos >= this.dureeTotale()) {
      this.pause();
      this.positionDepart = this.dureeTotale();
      this.emettre('fin');
    }
  }
}
