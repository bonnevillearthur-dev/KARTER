/* =====================================================================
   gammes.js — notes, gammes et tonalités
   ---------------------------------------------------------------------
   Vocabulaire :
   - "MIDI" : un numéro par note. 60 = Do du milieu du piano, 69 = La 440 Hz.
     Monter d'1 = monter d'un demi-ton. Monter de 12 = monter d'une octave.
   - Une "gamme" : les notes qui "sonnent juste" dans un morceau.
     En Do majeur : Do Ré Mi Fa Sol La Si (les touches blanches du piano).
   - La "tonalité" : la note de départ (racine) + le mode (majeur / mineur).

   Ce fichier est utilisé à la fois par l'interface et par le worker de calcul.
   ===================================================================== */

export const NOMS_NOTES = ['Do', 'Do#', 'Ré', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Lab', 'La', 'Sib', 'Si'];

// Écarts (en demi-tons) depuis la racine pour chaque mode
export const GAMMES = {
  majeur: [0, 2, 4, 5, 7, 9, 11],
  mineur: [0, 2, 3, 5, 7, 8, 10],
  chromatique: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

/** "Do mineur", "Fa# majeur"… */
export function nomTonalite({ racine, mode }) {
  return `${NOMS_NOTES[racine]} ${mode}`;
}

/** Nom d'une note MIDI : 60 → "Do4" */
export function nomNote(midi) {
  const n = Math.round(midi);
  return `${NOMS_NOTES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
}

/** Fréquence (Hz) → numéro MIDI (avec décimales : 60,3 = un peu au-dessus de Do) */
export function hzVersMidi(hz) {
  return 69 + 12 * Math.log2(hz / 440);
}

/** Numéro MIDI → fréquence en Hz */
export function midiVersHz(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Est-ce que cette note (entière) fait partie de la gamme ? */
export function dansGamme(midiEntier, racine, mode) {
  const ecart = (((midiEntier - racine) % 12) + 12) % 12;
  return GAMMES[mode].includes(ecart);
}

/**
 * "Aimante" une note vers la note de la gamme la plus proche.
 * C'est le cœur de l'autotune : 61,4 en Do majeur → 60 (Do) ou 62 (Ré) selon le plus proche.
 */
export function aimanterGamme(midi, racine, mode) {
  const base = Math.round(midi);
  let meilleur = base;
  let meilleurEcart = Infinity;
  for (let n = base - 2; n <= base + 2; n++) {
    if (!dansGamme(n, racine, mode)) continue;
    const ecart = Math.abs(n - midi);
    if (ecart < meilleurEcart) { meilleurEcart = ecart; meilleur = n; }
  }
  return meilleur;
}

/**
 * Monte (ou descend) de N "degrés" dans la gamme, à partir d'une note de la gamme.
 * Exemple en Do majeur : Do + 2 degrés = Mi (une tierce), Do + 4 degrés = Sol (une quinte).
 * C'est ce qui permet des harmonies qui restent dans la tonalité.
 */
export function decalerDegres(midiEntier, degres, racine, mode) {
  let n = aimanterGamme(midiEntier, racine, mode);
  const pas = degres > 0 ? 1 : -1;
  let restants = Math.abs(degres);
  while (restants > 0) {
    n += pas;
    if (dansGamme(n, racine, mode)) restants--;
  }
  return n;
}
