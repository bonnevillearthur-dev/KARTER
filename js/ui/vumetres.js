/* =====================================================================
   vumetres.js — les barres de niveau (micro et sortie)
   ---------------------------------------------------------------------
   Un vumètre = 16 petits segments :
     - vert  : niveau correct
     - jaune : ça devient fort
     - rouge : ça sature (le son "grésille", à éviter absolument)

   L'ÉCHELLE EST EN DÉCIBELS (dB), comme sur une vraie table de mixage.
   Pourquoi ? L'oreille n'entend pas le volume "en ligne droite" : une voix
   normale ne fait que 10 à 20 % du maximum. Sur une échelle toute simple,
   elle n'allumerait qu'un ou deux segments et on croirait le micro trop
   faible. En dB, chaque segment vaut 3 dB : 0 dB = le maximum (tout à
   droite), -48 dB = presque le silence (tout à gauche).
   ===================================================================== */

const NB_SEGMENTS = 16;
export const DB_MIN = -48; // en dessous, le vumètre reste éteint

/** Convertit un niveau (0 à 1) en décibels. 1 → 0 dB, 0,5 → -6 dB, 0,1 → -20 dB. */
export function niveauVersDb(niveau) {
  return 20 * Math.log10(Math.max(niveau, 1e-6));
}

/** Part du vumètre à allumer (0 à 1) pour un niveau donné, sur l'échelle en dB. */
export function fractionVumetre(niveau) {
  return Math.max(0, Math.min(1, (niveauVersDb(niveau) - DB_MIN) / -DB_MIN));
}

/**
 * Couleur du segment numéro i (sur "total" segments) :
 * vert jusqu'à -9 dB, jaune jusqu'à -3 dB, rouge au-dessus.
 */
export function couleurSegment(i, total) {
  const db = DB_MIN + ((i + 1) / total) * -DB_MIN; // le haut du segment
  if (db <= -9) return 'vert';
  if (db <= -3) return 'jaune';
  return 'rouge';
}

/** Crée les 16 segments vides dans un élément vumètre. */
export function creerVumetre(element) {
  element.innerHTML = '';
  for (let i = 0; i < NB_SEGMENTS; i++) {
    element.appendChild(document.createElement('i'));
  }
}

/**
 * Allume le bon nombre de segments selon le niveau.
 * @param {HTMLElement} element  le vumètre
 * @param {number} niveau  entre 0 (silence) et 1 (maximum)
 */
export function afficherNiveau(element, niveau) {
  const segments = element.children;
  const allumes = Math.round(fractionVumetre(niveau) * segments.length);
  for (let i = 0; i < segments.length; i++) {
    const couleur = i < allumes ? couleurSegment(i, segments.length) : '';
    if (segments[i].className !== couleur) segments[i].className = couleur;
  }
}
