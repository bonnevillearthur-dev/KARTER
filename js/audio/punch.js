/* =====================================================================
   punch.js — le mode « punch » : refaire seulement un passage
   ---------------------------------------------------------------------
   Tu as raté UN mot dans une prise presque parfaite ? Pas besoin de tout
   rechanter. Avec le punch :
     1. tu choisis la zone à refaire en glissant sur la règle (comme pour
        la boucle : c'est la même zone) ;
     2. tu allumes PUNCH puis tu appuies sur REC ;
     3. la musique repart une mesure AVANT la zone (le "pré-roll") pour que
        tu te mettes dans le rythme, avec ta prise d'avant dans le casque ;
     4. seul ce que tu chantes DANS la zone remplace l'ancien passage,
        avec un fondu croisé aux raccords. L'enregistrement s'arrête tout
        seul juste après la zone.
   Rien n'est effacé : ta prise d'avant reste dans la liste des prises, et
   le résultat est rangé dans « Meilleure prise » (voir etat/comp.js).
   ===================================================================== */

import { etat, notifier } from '../etat/etat.js';
import { dureeMesure } from '../etat/projet.js';

/** Le mode punch est-il allumé ? (réglage d'écran : pas sauvegardé dans le projet) */
export const punch = { actif: false };

/** Après la zone, on enregistre encore un peu avant de s'arrêter (s) : la fin du mot n'est pas coupée. */
export const POST_ROLL = 0.5;

/** La zone à refaire = la zone de la boucle (choisie en glissant sur la règle), ou null. */
export function zonePunch() {
  const b = etat.projet.boucle;
  return b.fin - b.debut >= 0.1 ? { debut: b.debut, fin: b.fin } : null;
}

/** Combien de temps la musique joue avant la zone : une mesure. */
export function preRoll() {
  return dureeMesure(etat.projet);
}

/** Allume / éteint le mode punch. Prévient l'écran (type de changement 'punch'). */
export function basculerPunch(valeur = !punch.actif) {
  punch.actif = valeur;
  notifier('punch');
  return punch.actif;
}
