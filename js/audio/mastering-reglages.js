/* =====================================================================
   mastering-reglages.js — les réglages du mastering (sans calcul)
   ---------------------------------------------------------------------
   Séparé de mastering.js (qui écoute le mix) pour que graphe.js puisse
   lire les réglages sans dépendre de l'export.

   Le projet garde :
     master.cible               : 'streaming', 'equilibre' ou 'fort'
     master.reglagesMastering   : ce que l'écoute du mix a décidé
       { cible, eq: { graves, mediums, aigus } (dB), seuil (dB), ratio,
         gainDb, plafondDb, lufsAvant, lufsApres, signature }
   ===================================================================== */

/**
 * Les volumes visés, en LUFS (le "volume ressenti" que mesurent Spotify,
 * YouTube, Apple Music…). Les plateformes baissent les morceaux plus forts
 * que -14 LUFS : au-delà, on gagne surtout de l'écrasement.
 */
export const CIBLES_MASTERING = {
  streaming: { texte: 'Streaming', lufs: -14, aide: 'Le niveau de Spotify / YouTube / Apple Music (-14 LUFS) : le plus de punch et de nuances, rien n\'est baissé par la plateforme.' },
  equilibre: { texte: 'Équilibré', lufs: -11, aide: 'Plus fort, encore naturel (-11 LUFS) : un bon choix pour la plupart des sons rap / pop.' },
  fort: { texte: 'Fort', lufs: -9, aide: 'Très fort, comme les sons rap / trap récents (-9 LUFS) : plus dense, un peu moins de nuances.' },
};
export const CIBLE_DEFAUT = 'equilibre';

/** Plafond des pics : -1 dB, la marge conseillée pour que le MP3 ne sature pas. */
export const PLAFOND_DB = -1;

/** Réglages tant que le mix n'a pas encore été écouté (un mastering "moyen"). */
const DEFAUT = { eq: { graves: 0, mediums: 0, aigus: 0 }, seuil: -18, ratio: 2, gainDb: 3, plafondDb: PLAFOND_DB };

export function cibleDuProjet(projet) {
  return CIBLES_MASTERING[projet.master.cible] ? projet.master.cible : CIBLE_DEFAUT;
}

/** Les réglages à utiliser maintenant (ceux de la dernière écoute, sinon les réglages moyens). */
export function reglagesMasteringActuels(projet) {
  return projet.master.reglagesMastering ?? DEFAUT;
}

/**
 * Une "empreinte" de tout ce qui change le son du mix (sauf le mastering
 * lui-même) : si elle a changé, il faut réécouter le mix avant d'exporter.
 */
export function signatureMix(projet) {
  const { master, ...reste } = projet;
  const texte = JSON.stringify([
    reste.instru, reste.pistes, reste.groupes, reste.ducking, reste.automation, reste.bpm,
    master.volume, master.eq, master.compresseur, cibleDuProjet(projet),
  ]);
  let h = 5381;
  for (let i = 0; i < texte.length; i++) h = ((h * 33) ^ texte.charCodeAt(i)) >>> 0;
  return h;
}
