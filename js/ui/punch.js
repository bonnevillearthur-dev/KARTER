/* =====================================================================
   ui/punch.js — le bouton PUNCH (et la touche P)
   ---------------------------------------------------------------------
   Le fonctionnement du punch est expliqué dans audio/punch.js.
   Ici on ne fait que brancher le bouton et afficher les bons conseils.
   ===================================================================== */

import { surChangement } from '../etat/etat.js';
import { punch, basculerPunch, zonePunch } from '../audio/punch.js';
import { enregistrementEnCours } from '../audio/enregistrement.js';
import { ajouterRaccourci } from './raccourcis.js';
import { afficherMessage } from './messages.js';

export function activerPunch() {
  const bouton = document.getElementById('btn-punch');
  if (!bouton) return;

  const basculer = () => {
    if (enregistrementEnCours()) {
      afficherMessage('Arrête d\'abord l\'enregistrement pour changer le mode punch.');
      return;
    }
    if (!basculerPunch()) {
      afficherMessage('Punch éteint : REC enregistre de nouveau des prises entières.', 'info', 3000);
    } else if (!zonePunch()) {
      afficherMessage('Punch allumé. Glisse maintenant sur la règle (les numéros de mesure) pour choisir le passage à refaire, puis appuie sur REC.', 'info', 8000);
    } else {
      afficherMessage('Punch allumé : REC refait seulement la zone rouge sur la règle. La musique repart une mesure avant, et l\'enregistrement s\'arrête tout seul après la zone.', 'info', 8000);
    }
  };

  bouton.addEventListener('click', basculer);
  ajouterRaccourci('p', basculer);
  surChangement((type) => {
    if (type === 'punch') bouton.setAttribute('aria-pressed', String(punch.actif));
  });
}
