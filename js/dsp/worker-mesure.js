/* =====================================================================
   worker-mesure.js — mesurer le volume (LUFS) et l'équilibre tonal
   "en arrière-plan"
   ---------------------------------------------------------------------
   Mesurer un morceau de 4 minutes prend 2 ou 3 secondes de calcul.
   Si on le faisait dans la page, l'écran serait figé pendant ce temps.
   Un "worker" est un petit programme qui tourne à côté : la page reste
   fluide, et il nous renvoie le résultat quand il a fini.

   Message reçu  : { id, canaux: [Float32Array…], sampleRate }
   Message envoyé : { id, lufs: { integre, picVrai, picEchantillon }, tonal }
                    ou { id, erreur }
   ===================================================================== */

import { mesurerLufs, equilibreTonal } from './lufs.js';

self.onmessage = (e) => {
  const { id, canaux, sampleRate } = e.data;
  try {
    // Un faux AudioBuffer : lufs.js n'a besoin que de ces 4 choses
    const buffer = {
      sampleRate,
      numberOfChannels: canaux.length,
      length: canaux[0]?.length ?? 0,
      getChannelData: (c) => canaux[c],
    };
    const lufs = mesurerLufs(buffer);
    const tonal = equilibreTonal(buffer);
    self.postMessage({ id, lufs, tonal });
  } catch (erreur) {
    self.postMessage({ id, erreur: String(erreur?.message ?? erreur) });
  }
};
