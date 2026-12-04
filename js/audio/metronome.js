/* =====================================================================
   metronome.js — le "tic-tac" qui donne le tempo
   ---------------------------------------------------------------------
   Le piège classique : jouer un clic avec setInterval toutes les 0,65 s.
   Ça "boite", car le navigateur peut retarder les minuteries (onglet
   chargé, ordinateur occupé…).

   La bonne technique (appelée "lookahead", regarder en avance) :
     - toutes les 25 ms, on regarde les clics qui tombent dans les
       100 prochaines millisecondes ;
     - on les PROGRAMME à l'heure exacte sur l'horloge audio.
   Même si la minuterie est en retard, le son, lui, tombe pile à l'heure.
   ===================================================================== */

import { obtenirContexte, obtenirSortie } from './moteur.js';
import { TEMPS_PAR_MESURE } from '../etat/projet.js';
import { etat, surChangement } from '../etat/etat.js';

const INTERVALLE_MS = 25;    // fréquence à laquelle on vérifie (en millisecondes)
const AVANCE_S = 0.1;        // jusqu'où on programme les clics à l'avance (en secondes)

export class Metronome {
  constructor(transport) {
    this.transport = transport;
    this.actif = true;          // le métronome est activé par défaut
    this.prochainTemps = 0;     // numéro du prochain temps à programmer (0, 1, 2…)
    this.minuterie = null;
    this.clicsProgrammes = [];  // pour pouvoir les annuler si on met pause
    this.clicsDecompte = [];    // les clics du décompte (annulés seulement si on abandonne la prise)

    // Le métronome écoute le transport pour savoir quand démarrer / s'arrêter
    transport.on('lecture', () => this.demarrer());
    transport.on('pause', () => this.arreter());
    transport.on('stop', () => this.arreter());
    transport.on('fin', () => this.arreter());
    // Si on saute ailleurs ou qu'on change le tempo, on se recale
    transport.on('saut', () => this.recaler());
    let dernierBpm = etat.projet.bpm;
    surChangement(() => {
      if (etat.projet.bpm !== dernierBpm) {
        dernierBpm = etat.projet.bpm;
        this.recaler();
      }
    });
  }

  /**
   * Le décompte avant l'enregistrement : "nb" clics qui se terminent à "heureFin".
   * Il est joué même si le métronome est coupé (c'est lui qui donne le départ).
   */
  jouerDecompte(heureFin, nb, dureeTemps) {
    for (let i = 0; i < nb; i++) {
      // false : ces clics ne sont pas annulés quand la lecture démarre
      this.clicsDecompte.push(this.jouerClic(heureFin - (nb - i) * dureeTemps, i === 0, false));
    }
  }

  /** Coupe les clics du décompte pas encore joués (enregistrement arrêté pendant le décompte). */
  annulerDecompte() {
    for (const oscillateur of this.clicsDecompte) {
      try { oscillateur.stop(); } catch { /* déjà joué */ }
    }
    this.clicsDecompte = [];
  }

  basculer() {
    this.actif = !this.actif;
    return this.actif;
  }

  demarrer() {
    this.recaler();
    clearInterval(this.minuterie);
    this.minuterie = setInterval(() => this.programmer(), INTERVALLE_MS);
    this.programmer();
  }

  arreter() {
    clearInterval(this.minuterie);
    this.minuterie = null;
    this.arreterClicsSeulement();
  }

  /** Calcule quel est le prochain temps à jouer à partir de la position actuelle. */
  recaler() {
    if (!this.transport.enLecture) return;
    this.arreterClicsSeulement();
    const tempsActuel = this.transport.position() / this.transport.dureeTemps();
    // Math.ceil arrondit au-dessus : si on est au temps 4,3, le prochain est le 5.
    // Le petit -0,001 permet de jouer le temps 0 quand on démarre pile au début.
    this.prochainTemps = Math.ceil(tempsActuel - 0.001);
  }

  /** Coupe les clics déjà programmés mais pas encore joués. */
  arreterClicsSeulement() {
    for (const oscillateur of this.clicsProgrammes) {
      try { oscillateur.stop(); } catch { /* déjà terminé : rien à faire */ }
    }
    this.clicsProgrammes = [];
  }

  /** Le cœur du lookahead : programme tous les clics des 100 prochaines ms. */
  programmer() {
    const t = this.transport;
    if (!t.enLecture) return;
    const ctx = obtenirContexte();
    const limite = ctx.currentTime + AVANCE_S;

    while (true) {
      // À quelle heure (sur l'horloge audio) tombe le prochain temps ?
      const positionDuTemps = this.prochainTemps * t.dureeTemps();
      // Fin du projet (sauf pendant un enregistrement : on peut dépasser la fin)
      if (!t.sansFin && positionDuTemps >= t.dureeTotale()) break;
      const heure = t.heureDepart + (positionDuTemps - t.positionDepart);
      if (heure >= limite) break; // trop loin, on le programmera au prochain passage
      // Temps situé AVANT le départ de la lecture (pendant le décompte) : on ne le joue pas,
      // sinon il tomberait à contretemps du décompte
      if (heure < t.heureDepart - 1e-3) { this.prochainTemps++; continue; }

      if (this.actif && heure >= ctx.currentTime - 0.01) {
        // Le 1er temps de chaque mesure est accentué (plus aigu) pour se repérer
        const accent = this.prochainTemps % TEMPS_PAR_MESURE === 0;
        this.jouerClic(heure, accent);
      }
      this.prochainTemps++;
    }
  }

  /**
   * Fabrique un "clic" : un son très court (30 ms) qui s'éteint vite.
   * Un oscillateur produit une note pure, un gain règle son volume dans le temps.
   */
  jouerClic(heure, accent, annulable = true) {
    const ctx = obtenirContexte();
    const oscillateur = ctx.createOscillator();
    const volume = ctx.createGain();

    oscillateur.frequency.value = accent ? 1600 : 1000; // en hertz : plus haut = plus aigu
    // Enveloppe : on monte d'un coup puis on redescend très vite vers le silence
    volume.gain.setValueAtTime(0.0001, heure);
    volume.gain.exponentialRampToValueAtTime(accent ? 0.6 : 0.35, heure + 0.002);
    volume.gain.exponentialRampToValueAtTime(0.0001, heure + 0.03);

    oscillateur.connect(volume);
    volume.connect(obtenirSortie());
    oscillateur.start(heure);
    oscillateur.stop(heure + 0.04);

    if (!annulable) return oscillateur;
    this.clicsProgrammes.push(oscillateur);
    // Une fois joué, on le retire de la liste
    oscillateur.onended = () => {
      this.clicsProgrammes = this.clicsProgrammes.filter((o) => o !== oscillateur);
    };
    return oscillateur;
  }
}
