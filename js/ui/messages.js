/* =====================================================================
   messages.js — les petites notifications en bas à droite
   ---------------------------------------------------------------------
   Règle de KARTER : quand quelque chose se passe (ou se passe mal), on
   l'explique en mots simples, avec ce qu'il faut faire.
   ===================================================================== */

const zone = document.getElementById('messages');

/**
 * Affiche un message qui disparaît tout seul.
 * @param {string} texte  le message à afficher
 * @param {'info'|'erreur'} type  la couleur du contour
 * @param {number} duree  combien de temps il reste affiché (en millisecondes)
 */
export function afficherMessage(texte, type = 'info', duree = 4000) {
  const message = document.createElement('div');
  message.className = `message ${type}`;
  message.textContent = texte; // textContent (et pas innerHTML) : plus sûr, le texte n'est jamais interprété comme du code
  zone.appendChild(message);
  setTimeout(() => message.remove(), duree);
}
