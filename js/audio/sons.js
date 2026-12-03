/* =====================================================================
   sons.js — "quel son jouer pour ce morceau ?"
   ---------------------------------------------------------------------
   Chaque prise existe en deux versions :
     - la version BRUTE : ce que le micro a capté ;
     - la version TRAITÉE : après nettoyage, autotune, harmonies…
       (calculée par le worker, voir prises-traitees.js).
   Tant que la version traitée n'est pas prête, on joue la brute.
   ===================================================================== */

import { etat } from '../etat/etat.js';

// Fonction remplacée par prises-traitees.js quand le traitement est disponible
let fournisseurTraite = () => null;
let fournisseurDucking = () => null;

export function definirFournisseurs({ traite, ducking }) {
  if (traite) fournisseurTraite = traite;
  if (ducking) fournisseurDucking = ducking;
}

/** Les sons du projet, dans le format attendu par construireGraphe(). */
export function sonsDuProjet() {
  return {
    instru: etat.projet.instru ? etat.buffers.get(etat.projet.instru.bufferId) ?? null : null,
    clip: (piste, clip) => fournisseurTraite(piste, clip.bufferId) ?? etat.buffers.get(clip.bufferId) ?? null,
    ducking: fournisseurDucking(),
  };
}
