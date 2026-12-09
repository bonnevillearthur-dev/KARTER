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

   NOTES MODIFIÉES À LA MAIN (éditeur de notes)
   Elles sont prioritaires sur l'autotune : on déplace la note entière
   de (cible − moyenne) demi-tons, et le "lissage" réduit le vibrato.

   HARMONIES ET DOUBLAGE : voir plus bas.
   ===================================================================== */

import { hzVersMidi, aimanterGamme, decalerDegres } from './gammes.js';
import { decalerHauteur } from './psola.js';

/**
 * Hauteur (MIDI) que la voix doit avoir à chaque mesure, après autotune et notes.
 * @param {Float32Array} f0
 * @param {number} pas
 * @param {object|null} autotune  { vitesse, intensite, racine, mode }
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
  let correction = 0;
  let indexNote = 0;

  for (let i = 0; i < f0.length; i++) {
    if (f0[i] <= 0) { correction = 0; continue; } // nouvelle phrase : on repart de zéro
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
      const cible = aimanterGamme(midi, autotune.racine, autotune.mode);
      correction += (cible - midi - correction) * alpha;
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
    const voix = decalerHauteur(signal, sr, f0, pas, ratiosDepuis(f0, hauteurHarmonie, demiTons));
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
    const decalee = decalerHauteur(signal, sr, f0, pas, ratiosDepuis(f0, desaccord, demiTons));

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
