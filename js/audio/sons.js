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
import { effetsParDefaut } from '../etat/projet.js';

/**
 * Le projet tel qu'on doit l'ENTENDRE en direct : si le bouton "Avant / Après"
 * est sur "Avant", la piste concernée perd tous ses effets (on garde son
 * volume et son panoramique). Le vrai projet n'est pas modifié.
 */
export function projetEcoute(projet = etat.projet) {
  if (!etat.comparaison) return projet;
  return {
    ...projet,
    pistes: projet.pistes.map((piste) => {
      if (piste.id !== etat.comparaison) return piste;
      const effets = effetsParDefaut();
      for (const e of Object.values(effets)) e.actif = false;
      return { ...piste, effets, plugins: [] }; // "Avant" : sans les plugins non plus
    }),
    automation: projet.automation.filter((a) => a.pisteId !== etat.comparaison || a.parametre === 'volume'),
  };
}

// Fonction remplacée par prises-traitees.js quand le traitement est disponible
let fournisseurTraite = () => null;
let fournisseurDucking = () => null;
let fournisseurPresence = () => null;

export function definirFournisseurs({ traite, ducking, presence }) {
  if (traite) fournisseurTraite = traite;
  if (ducking) fournisseurDucking = ducking;
  if (presence) fournisseurPresence = presence;
}

/**
 * Les sons du projet, dans le format attendu par construireGraphe().
 * @param {{ ecoute?: boolean }} options  ecoute = lecture en direct : le bouton
 *        "Avant / Après" peut alors faire jouer la prise brute (jamais à l'export).
 */
export function sonsDuProjet({ ecoute = false } = {}) {
  return {
    instru: etat.projet.instru ? etat.buffers.get(etat.projet.instru.bufferId) ?? null : null,
    clip: (piste, clip) => {
      if (ecoute && etat.comparaison === piste.id) return etat.buffers.get(clip.bufferId) ?? null;
      return fournisseurTraite(piste, clip.bufferId) ?? etat.buffers.get(clip.bufferId) ?? null;
    },
    /** Le son enregistré tel quel (pour mesurer son niveau, voir niveau-prises.js) */
    brut: (clip) => etat.buffers.get(clip.bufferId) ?? null,
    ducking: fournisseurDucking(),
    presence: fournisseurPresence(), // 0 = pas de voix, 1 = voix là (pour le creux de l'instru)
  };
}
