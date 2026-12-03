/* =====================================================================
   worker-traitement.js — le programme de calcul qui tourne en parallèle
   ---------------------------------------------------------------------
   Il reçoit des messages { id, type, donnees }, fait le calcul demandé
   et renvoie { id, resultat } (ou { id, erreur } si ça plante).
   Il n'a pas accès à l'écran : uniquement aux calculs.
   ===================================================================== */

import { analyserInstru } from '../dsp/analyse-instru.js';
import { traiterVoix } from '../dsp/chaine-voix.js';
import { detecterHauteur, segmenterNotes } from '../dsp/hauteur.js';

/* La courbe de hauteur d'une prise ne change jamais (le son brut reste le même) :
   on la garde en mémoire pour ne pas la recalculer à chaque réglage. */
const cacheHauteur = new Map();
function analyseHauteur(cleSon, echantillons, sampleRate) {
  if (cleSon && cacheHauteur.has(cleSon)) return cacheHauteur.get(cleSon);
  const analyse = detecterHauteur(echantillons, sampleRate);
  if (cleSon) {
    cacheHauteur.set(cleSon, analyse);
    if (cacheHauteur.size > 40) cacheHauteur.delete(cacheHauteur.keys().next().value); // on oublie la plus ancienne
  }
  return analyse;
}

// La liste des calculs que le worker sait faire.
const CALCULS = {
  'analyser-instru': ({ canaux, sampleRate }) => ({ resultat: analyserInstru(canaux, sampleRate) }),

  // Courbe de hauteur + notes (pour l'éditeur de notes)
  'analyser-hauteur': ({ echantillons, sampleRate, cleSon }) => {
    const { pas, f0 } = analyseHauteur(cleSon, echantillons, sampleRate);
    const copie = f0.slice();
    return { resultat: { pas, f0: copie, notes: segmenterNotes(f0, pas) }, transferts: [copie.buffer] };
  },

  // Nettoyage, autotune, harmonies… sur une prise entière
  'traiter-prise': ({ echantillons, sampleRate, reglages, cleSon }) => {
    const { canaux } = traiterVoix(echantillons, sampleRate, reglages, () => analyseHauteur(cleSon, echantillons, sampleRate));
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
