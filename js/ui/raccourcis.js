/* =====================================================================
   raccourcis.js — les raccourcis clavier
   ---------------------------------------------------------------------
   On écoute les touches sur toute la page. Exception importante : si
   l'utilisateur est en train de taper dans un champ (le BPM, un nom…),
   on ne déclenche rien, sinon taper "M" dans un champ couperait le métronome !
   ===================================================================== */

// Raccourcis ajoutés par d'autres parties de l'appli (ex. P pour le punch, voir ui/punch.js)
const ajoutes = {};

/** Ajoute un raccourci d'une seule touche (en minuscule), par exemple ajouterRaccourci('p', fn). */
export function ajouterRaccourci(touche, action) {
  ajoutes[touche] = action;
}

/**
 * @param {Object<string, Function>} actions
 *   clés : 'espace', 'entree', 'r', 'l', 'm', 'b', 'c', 'a', 'suppr', 'ctrl+z', 'ctrl+y', 'ctrl+d', 'ctrl+s', '?'
 *   et 'x' (comparer avec le morceau de référence)
 */
export function activerRaccourcis(actions) {
  const modal = document.getElementById('modal-raccourcis');
  const ouvrirAide = () => { modal.hidden = false; document.getElementById('btn-fermer-raccourcis').focus(); };
  const fermerAide = () => { modal.hidden = true; };
  actions['?'] = ouvrirAide;

  document.getElementById('btn-fermer-raccourcis').addEventListener('click', fermerAide);
  modal.addEventListener('click', (e) => { if (e.target === modal) fermerAide(); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { fermerAide(); return; }
    // Est-ce qu'on est en train d'écrire dans un champ ?
    const cible = e.target;
    const enTrainDEcrire = ['INPUT', 'TEXTAREA', 'SELECT'].includes(cible.tagName) || cible.isContentEditable;
    // Exception : les curseurs (input range) ne bloquent pas les raccourcis
    if (enTrainDEcrire && cible.type !== 'range' && cible.type !== 'checkbox') return;
    if (!modal.hidden) return;

    const touche = e.key.toLowerCase();
    let nom = null;
    if (e.ctrlKey || e.metaKey) {
      if (touche === 'z' && e.shiftKey) nom = 'ctrl+y';
      else if (['z', 'y', 'd', 's'].includes(touche)) nom = `ctrl+${touche}`;
    } else if (!e.altKey) {
      if (e.key === ' ') nom = 'espace';
      else if (e.key === 'Enter') nom = 'entree';
      else if (e.key === 'Delete' || e.key === 'Backspace') nom = 'suppr';
      else if (e.key === '?') nom = '?';
      else if (['r', 'l', 'm', 'b', 'c', 'a'].includes(touche)) nom = touche;
      else if (touche === 'x') nom = 'x'; // X : Mon mix ↔ morceau de référence (onglet Mixage)
    }
    // Les raccourcis ajoutés ailleurs avec ajouterRaccourci() (ex. P pour le punch)
    if (!nom && !e.ctrlKey && !e.metaKey && !e.altKey && ajoutes[touche]) nom = touche;
    const action = nom && (actions[nom] ?? ajoutes[nom]);
    if (!action) return;
    e.preventDefault(); // sinon Espace "clique" aussi sur le bouton qui a le focus, Ctrl+S ouvre "Enregistrer la page"…
    action();
  });
}
