/* =====================================================================
   vumetres.js — les barres de niveau (micro et sortie)
   ---------------------------------------------------------------------
   Un vumètre = 16 petits segments :
     - vert  : niveau correct
     - jaune : ça devient fort
     - rouge : ça sature (le son "grésille", à éviter absolument)
   ===================================================================== */

const NB_SEGMENTS = 16;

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
  const allumes = Math.round(niveau * NB_SEGMENTS);
  element.querySelectorAll('i').forEach((segment, i) => {
    let couleur = '';
    if (i < allumes) {
      if (i < 11) couleur = 'vert';
      else if (i < 14) couleur = 'jaune';
      else couleur = 'rouge';
    }
    segment.className = couleur;
  });
}
