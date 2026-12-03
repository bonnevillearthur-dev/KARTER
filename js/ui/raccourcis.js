/* =====================================================================
   raccourcis.js — les raccourcis clavier
   ---------------------------------------------------------------------
   On écoute les touches sur toute la page. Exception importante : si
   l'utilisateur est en train de taper dans un champ (le BPM par exemple),
   on ne déclenche rien, sinon taper "M" dans un champ couperait le métronome !
   ===================================================================== */

/**
 * @param {Object} actions  les fonctions à lancer pour chaque raccourci
 */
export function activerRaccourcis(actions) {
  const modal = document.getElementById('modal-raccourcis');

  const ouvrirAide = () => { modal.hidden = false; document.getElementById('btn-fermer-raccourcis').focus(); };
  const fermerAide = () => { modal.hidden = true; };

  document.getElementById('btn-fermer-raccourcis').addEventListener('click', fermerAide);
  // Clic en dehors de la fenêtre = on la ferme
  modal.addEventListener('click', (e) => { if (e.target === modal) fermerAide(); });

  document.addEventListener('keydown', (e) => {
    // Est-ce qu'on est en train d'écrire dans un champ ?
    const cible = e.target;
    const enTrainDEcrire = cible.tagName === 'INPUT' || cible.tagName === 'TEXTAREA' || cible.isContentEditable;

    if (e.key === 'Escape') { fermerAide(); return; }
    if (enTrainDEcrire) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return; // Ctrl+… : on laisse le navigateur faire

    switch (e.key) {
      case ' ':
        e.preventDefault(); // sinon Espace "clique" aussi sur le bouton qui a le focus
        actions.lectureOuPause();
        break;
      case 'Enter':
        e.preventDefault();
        actions.stop();
        break;
      case 'm':
      case 'M':
        actions.metronome();
        break;
      case 'b':
      case 'B':
        actions.navigateur();
        break;
      case '?':
        ouvrirAide();
        break;
      default:
        // Les autres touches ne font rien pour l'instant
    }
  });
}
