/* =====================================================================
   worker-traitement.js — le programme de calcul qui tourne en parallèle
   ---------------------------------------------------------------------
   Il reçoit des messages { id, type, donnees }, fait le calcul demandé
   et renvoie { id, resultat } (ou { id, erreur } si ça plante).
   Il n'a pas accès à l'écran : uniquement aux calculs.
   ===================================================================== */

import { analyserInstru } from '../dsp/analyse-instru.js';
import { traiterVoix } from '../dsp/chaine-voix.js';

// La liste des calculs que le worker sait faire.
// D'autres s'ajoutent au fil des étapes (nettoyage, autotune…).
const CALCULS = {
  'analyser-instru': ({ canaux, sampleRate }) => ({ resultat: analyserInstru(canaux, sampleRate) }),
  // Nettoyage, autotune, harmonies… sur une prise entière
  'traiter-prise': ({ echantillons, sampleRate, reglages }) => {
    const { canaux } = traiterVoix(echantillons, sampleRate, reglages);
    return { resultat: { canaux }, transferts: [...new Set(canaux.map((c) => c.buffer))] };
  },
};

self.onmessage = (evenement) => {
  const { id, type, donnees } = evenement.data;
  try {
    const calcul = CALCULS[type];
    if (!calcul) throw new Error(`Calcul inconnu : ${type}`);
    const { resultat, transferts = [] } = calcul(donnees);
    self.postMessage({ id, resultat }, transferts);
  } catch (erreur) {
    self.postMessage({ id, erreur: erreur.message || String(erreur) });
  }
};

