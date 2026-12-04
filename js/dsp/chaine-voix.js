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
     4. autotune + notes modifiées + pitch : UN SEUL passage de PSOLA
        (chaque passage abîme un tout petit peu le son : on les regroupe)
     5. vocodeur : la voix (déjà juste) fait "parler" un synthé
     6. doublage et harmonies : de nouvelles voix ajoutées à gauche et à
        droite → le résultat devient stéréo

   Les effets "légers" (EQ, compresseur, réverb, écho, distorsion) restent
   en temps réel dans graphe.js : on les entend changer instantanément.
   ===================================================================== */

import { reduireBruit, noiseGate, deEsser } from './nettoyage.js';
import { decalerHauteur } from './psola.js';
import { hauteurVoulue, ratiosDepuis, creerHarmonies, creerDoublage } from './autotune.js';
import { vocoder } from './vocodeur.js';

/**
 * @param {Float32Array} signal  la prise brute (mono)
 * @param {number} sr
 * @param {object} r  les réglages (voir prises-traitees.js → reglagesTraitement)
 * @param {() => { pas: number, f0: Float32Array }} analyse  la courbe de hauteur (calculée à la demande, gardée en mémoire)
 * @returns {{ canaux: Float32Array[] }}
 */
export function traiterVoix(signal, sr, r, analyse) {
  // 1 à 3 : nettoyage
  let voix = signal;
  if (r.bruit) voix = reduireBruit(voix, sr, r.bruit);
  if (r.gate) voix = noiseGate(voix, sr, r.gate);
  if (r.deesser) voix = deEsser(voix, sr, r.deesser);

  const besoinHauteur = r.autotune || r.notes || r.pitch || r.harmonies || r.doublage || r.vocodeur;
  if (!besoinHauteur) return { canaux: [voix] };

  // 4 : autotune, notes et pitch
  const { pas, f0 } = analyse();
  const voulue = hauteurVoulue(f0, pas, r.autotune, r.notes);
  const demiTons = r.pitch || 0;
  let principale = voix;
  if (r.autotune || r.notes || demiTons) {
    principale = decalerHauteur(voix, sr, f0, pas, ratiosDepuis(f0, voulue, demiTons));
  }
  // 5 : vocodeur (le synthé suit la note voulue, + le décalage "voix grave / aiguë")
  if (r.vocodeur) principale = vocoder(principale, sr, voulue, pas, r.vocodeur, demiTons);
  if (!r.harmonies && !r.doublage) return { canaux: [principale] };

  // 6 : doublage et harmonies (stéréo)
  const gauche = principale.slice();
  const droite = principale.slice();
  if (r.doublage) {
    const g = (r.doublage / 100) * 0.7;
    const [copieG, copieD] = creerDoublage(voix, sr, f0, pas, voulue, demiTons);
    for (let i = 0; i < gauche.length; i++) { gauche[i] += copieG[i] * g; droite[i] += copieD[i] * g; }
  }
  if (r.harmonies) {
    const g = (r.harmonies.valeur / 100) * 0.75;
    for (const { voix: h, pan } of creerHarmonies(voix, sr, f0, pas, voulue, r.harmonies, demiTons)) {
      // Panoramique "à puissance constante" : la voix garde le même volume où qu'elle soit
      const angle = ((pan + 1) * Math.PI) / 4;
      const gG = Math.cos(angle) * Math.SQRT2 * g;
      const gD = Math.sin(angle) * Math.SQRT2 * g;
      for (let i = 0; i < gauche.length; i++) { gauche[i] += h[i] * gG; droite[i] += h[i] * gD; }
    }
  }
  return { canaux: [gauche, droite] };
}
