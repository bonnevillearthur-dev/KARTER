/* =====================================================================
   autotune.js — calculer QUELLE note chaque instant doit devenir
   ---------------------------------------------------------------------
   psola.js sait changer la hauteur. Ce fichier décide de combien :

   AUTOTUNE AUTOMATIQUE
   À chaque instant, on regarde la note chantée et on cherche la note la
   plus proche DANS LA GAMME du morceau (ex. La mineur). La différence
   est la "correction".
     - Vitesse : à quelle vitesse la voix rejoint la bonne note.
       Lente = naturel (le vibrato et les glissés restent).
       Rapide (100) = la voix saute d'une note à l'autre : effet "robot".
     - Intensité : 100 % = pile sur la note, 50 % = à mi-chemin.
     - Flex : laisse passer ce qui est déjà presque juste et les passages
       d'une note à l'autre (glissés, attaques). La correction ne
       s'enclenche que quand la voix TIENT une note vraiment fausse.
       0 = autotune classique, tout est corrigé.

   NOTES MODIFIÉES À LA MAIN (éditeur de notes)
   Elles sont prioritaires sur l'autotune : on déplace la note entière
   de (cible − moyenne) demi-tons, et le "lissage" réduit le vibrato.

   HYSTÉRÉSIS ET PETITES PAUSES
   La note visée ne change que si la voix est nettement plus près d'une
   autre note (pas de "gargouillis" quand on chante pile entre deux
   notes), et une consonne au milieu d'une phrase ne remet pas la
   correction à zéro (chaque syllabe reste juste dès son début).

   HARMONIES ET DOUBLAGE : voir plus bas.
   ===================================================================== */

import { hzVersMidi, aimanterGamme, decalerDegres } from './gammes.js';
import { decalerHauteur } from './psola.js';

const HYSTERESIS = 0.2;            // demi-ton : il faut être 0,2 demi-ton plus près d'une autre note pour changer
const TROU_NOUVELLE_PHRASE = 0.08; // s : une pause plus longue = nouvelle phrase

const lisse = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * FLEX : à chaque instant, un "poids" de 0 (on laisse la voix telle quelle)
 * à 1 (correction complète). Deux idées :
 *   - Tolérance : on regarde le CENTRE de la note (hauteur lissée sur ~80 ms,
 *     donc sans le vibrato). S'il est à moins de quelques centièmes de
 *     demi-ton de la bonne note, on n'y touche pas (jusqu'à 45 centièmes à 100).
 *   - Mouvement : si ce centre bouge vite (glissé, passage à une autre note),
 *     on relâche la correction ; elle revient quand la note est tenue.
 * Même calcul dans worklets/autotune-worklet.js (le direct).
 */
export class Flex {
  constructor(flex) {
    this.f = Math.max(0, Math.min(1, (flex ?? 0) / 100));
    this.reinitialiser();
  }

  reinitialiser() { this.centre = null; this.mouvement = 0; }

  /** @param {number} midi hauteur chantée ; @param {number} dt secondes depuis la mesure précédente ; @param {(m:number)=>number} versNote */
  poids(midi, dt, versNote) {
    if (this.f <= 0) return 1;
    if (this.centre === null) this.centre = midi;
    const avant = this.centre;
    this.centre += (midi - this.centre) * (1 - Math.exp(-dt / 0.08));
    const vitesse = Math.abs(this.centre - avant) / dt; // demi-tons par seconde
    this.mouvement += (vitesse - this.mouvement) * (1 - Math.exp(-dt / 0.05));
    const seuil = 0.45 * this.f;
    const tolerance = lisse(seuil * 0.4, seuil, Math.abs(versNote(this.centre) - this.centre));
    const tenue = 1 - this.f * lisse(3, 12, this.mouvement);
    return tolerance * tenue;
  }
}

/**
 * Hauteur (MIDI) que la voix doit avoir à chaque mesure, après autotune et notes.
 * @param {Float32Array} f0
 * @param {number} pas
 * @param {object|null} autotune  { vitesse, intensite, flex, racine, mode }
 * @param {object[]|null} notes   les notes de l'éditeur (seules les "modifiee" comptent)
 * @returns {Float32Array}  hauteur voulue en MIDI (0 = pas de note)
 */
export function hauteurVoulue(f0, pas, autotune, notes) {
  const sortie = new Float32Array(f0.length);
  // Temps de réaction : 0 → 200 ms (doux), 100 → instantané (robot).
  // Courbe en puissance 3 : l'effet s'entend nettement dès le milieu du bouton
  // (50 % → 25 ms) et le côté "robot" arrive vite (80 % → moins de 2 ms).
  const tau = autotune ? 0.2 * Math.pow(1 - autotune.vitesse / 100, 3) : 0;
  const alpha = tau > 0 ? 1 - Math.exp(-pas / tau) : 1;
  const force = autotune ? autotune.intensite / 100 : 0;
  const modifiees = (notes ?? []).filter((n) => n.modifiee);
  const flex = new Flex(autotune?.flex);
  const aimanter = (m) => aimanterGamme(m, autotune.racine, autotune.mode);
  // HYSTÉRÉSIS (comme les autotunes du commerce) : on ne change de note visée que si la voix
  // est NETTEMENT plus près d'une autre note. Sans ça, une voix qui hésite pile entre deux
  // notes (ou un vibrato large) fait sauter la correction d'une note à l'autre : ça "gargouille".
  let noteVisee = null;
  const versNote = (m) => {
    const proche = aimanter(m);
    if (noteVisee === null || proche === noteVisee) return (noteVisee = proche);
    if (Math.abs(m - noteVisee) - Math.abs(m - proche) > HYSTERESIS || Math.abs(m - noteVisee) > 1.5) noteVisee = proche;
    return noteVisee;
  };
  let correction = 0;
  let indexNote = 0;
  let trou = Infinity; // durée sans note juste avant (s)

  for (let i = 0; i < f0.length; i++) {
    if (f0[i] <= 0) { trou += pas; continue; }
    // Après une vraie pause (plus de 80 ms) : nouvelle phrase, on repart de zéro.
    // Une consonne au milieu d'un mot ("chan-ter") ne remet PAS la correction à zéro :
    // sinon chaque syllabe recommencerait faux puis glisserait vers la note.
    if (trou > TROU_NOUVELLE_PHRASE) { correction = 0; flex.reinitialiser(); noteVisee = null; }
    trou = 0;
    const midi = hzVersMidi(f0[i]);
    const t = i * pas;

    // 1. Une note modifiée à la main couvre cet instant ?
    while (indexNote < modifiees.length && modifiees[indexNote].fin < t) indexNote++;
    const note = modifiees[indexNote] && modifiees[indexNote].debut <= t ? modifiees[indexNote] : null;
    if (note) {
      const lissage = (note.lissage ?? 0) / 100;
      // Le vibrato (écart à la moyenne) est réduit, puis la note entière est déplacée
      sortie[i] = note.cible + (midi - note.moyenne) * (1 - lissage);
      correction = sortie[i] - midi;
      continue;
    }

    // 2. Sinon, autotune automatique (s'il est allumé)
    if (autotune) {
      const voulue = (versNote(midi) - midi) * flex.poids(midi, pas, aimanter);
      correction += (voulue - correction) * alpha;
      sortie[i] = midi + correction * force;
    } else {
      sortie[i] = midi;
    }
  }
  return sortie;
}

/** Transforme "hauteur voulue" en "facteur de hauteur" pour psola.js (+ décalage global en demi-tons). */
export function ratiosDepuis(f0, voulue, demiTons = 0) {
  const ratios = new Float32Array(f0.length);
  for (let i = 0; i < f0.length; i++) {
    const ecart = f0[i] > 0 ? voulue[i] - hzVersMidi(f0[i]) : 0;
    ratios[i] = Math.pow(2, (ecart + demiTons) / 12);
  }
  return ratios;
}

/* ------------------------------------------------------------------ */
/*                              Harmonies                              */
/* ------------------------------------------------------------------ */

/** Les voix d'harmonie : combien de "degrés" de la gamme au-dessus/en dessous. */
const INTERVALLES = {
  'tierce-haut': [{ degres: 2, pan: -0.5 }],
  'quinte-haut': [{ degres: 4, pan: 0.5 }],
  'tierce-bas': [{ degres: -2, pan: 0.5 }],
  'octave-bas': [{ demiTons: -12, pan: 0 }],
  accord: [{ degres: 2, pan: -0.6 }, { degres: 4, pan: 0.6 }],
};

/**
 * Fabrique les voix d'harmonie (chaque voix suit la mélodie, décalée dans la gamme).
 * Une tierce "dans la gamme" peut faire 3 ou 4 demi-tons selon la note : c'est ce qui
 * rend l'harmonie juste, contrairement à un simple décalage fixe.
 * @returns {{ voix: Float32Array, pan: number }[]}
 */
export function creerHarmonies(signal, sr, f0, pas, voulue, reglages, demiTons = 0) {
  const resultat = [];
  for (const { degres, demiTons: fixe, pan } of INTERVALLES[reglages.intervalle] ?? INTERVALLES['tierce-haut']) {
    const hauteurHarmonie = new Float32Array(voulue.length);
    for (let i = 0; i < voulue.length; i++) {
      if (voulue[i] <= 0) continue;
      const decalage = fixe ?? (decalerDegres(Math.round(voulue[i]), degres, reglages.racine, reglages.mode) - aimanterGamme(voulue[i], reglages.racine, reglages.mode));
      hauteurHarmonie[i] = voulue[i] + decalage;
    }
    // Consonnes à 30 % : des choristes ne doublent pas les "s" aussi fort que le chanteur
    const voix = decalerHauteur(signal, sr, f0, pas, ratiosDepuis(f0, hauteurHarmonie, demiTons), { consonnes: 0.3 });
    resultat.push({ voix, pan });
  }
  return resultat;
}

/* ------------------------------------------------------------------ */
/*                               Doublage                              */
/* ------------------------------------------------------------------ */

/**
 * Simule une deuxième prise : jamais pile à la même hauteur (quelques
 * centièmes de demi-ton d'écart qui bougent lentement), ni pile au même
 * moment (15 à 30 ms de retard qui varie). Deux copies : une à gauche,
 * une à droite.
 * @returns {Float32Array[]}  [copie gauche, copie droite]
 */
export function creerDoublage(signal, sr, f0, pas, voulue, demiTons = 0) {
  let graine = 4242;
  const hasard = () => { graine = (graine * 16807) % 2147483647; return graine / 2147483647; };
  const copies = [];
  for (let c = 0; c < 2; c++) {
    // Petit désaccord qui dérive doucement (± 12 centièmes de demi-ton)
    const desaccord = new Float32Array(f0.length);
    let valeur = 0, vitesse = 0;
    for (let i = 0; i < f0.length; i++) {
      vitesse = vitesse * 0.98 + (hasard() - 0.5) * 0.004;
      valeur = Math.max(-0.12, Math.min(0.12, valeur + vitesse));
      desaccord[i] = voulue[i] > 0 ? voulue[i] + (c === 0 ? valeur : -valeur) : 0;
    }
    // Consonnes à moitié : sinon les "s" et les "t" doublés claquent deux fois
    const decalee = decalerHauteur(signal, sr, f0, pas, ratiosDepuis(f0, desaccord, demiTons), { consonnes: 0.5 });

    // Retard variable (15 à 30 ms), lu avec interpolation pour rester fluide
    const copie = new Float32Array(signal.length);
    let retard = 0.022, cibleRetard = 0.022;
    for (let i = 0; i < signal.length; i++) {
      if (i % 2048 === 0) cibleRetard = 0.015 + hasard() * 0.015 + c * 0.004;
      retard += (cibleRetard - retard) * 0.0004;
      const position = i - retard * sr;
      const j = Math.floor(position);
      if (j < 0 || j + 1 >= signal.length) continue;
      const f = position - j;
      copie[i] = decalee[j] * (1 - f) + decalee[j + 1] * f;
    }
    copies.push(copie);
  }
  return copies;
}
