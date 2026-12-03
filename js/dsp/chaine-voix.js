/* =====================================================================
   chaine-voix.js — tous les traitements "hors ligne" d'une prise, dans l'ordre
   ---------------------------------------------------------------------
   Certains effets sont trop lourds ou trop précis pour le temps réel :
   on les calcule une fois sur toute la prise, dans le worker, et on
   garde le résultat (la "version traitée" de la prise).

   Ordre de la chaîne (l'ordre compte !) :
     1. réduction de bruit   (on nettoie d'abord, sinon on corrigerait le bruit)
     2. noise gate
     3. dé-esseur
     4. autotune / notes modifiées   (étape 6-7)
     5. pitch (voix plus grave / aiguë)   (étape 8)
     6. harmonies + doublage   (étape 8 : peuvent rendre le son stéréo)

   Les effets "légers" (EQ, compresseur, réverb, écho, distorsion) restent
   en temps réel dans graphe.js : on les entend changer instantanément.
   ===================================================================== */

import { reduireBruit, noiseGate, deEsser } from './nettoyage.js';

/**
 * @param {Float32Array} signal  la prise brute (mono)
 * @param {number} sr
 * @param {object} r  les réglages (voir prises-traitees.js → reglagesTraitement)
 * @returns {{ canaux: Float32Array[] }}
 */
export function traiterVoix(signal, sr, r) {
  let voix = signal;
  if (r.bruit) voix = reduireBruit(voix, sr, r.bruit);
  if (r.gate) voix = noiseGate(voix, sr, r.gate);
  if (r.deesser) voix = deEsser(voix, sr, r.deesser);
  return { canaux: [voix] };
}
