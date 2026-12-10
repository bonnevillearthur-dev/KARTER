/* =====================================================================
   spectre.js — voir le son en direct (analyseur de spectre)
   ---------------------------------------------------------------------
   Pendant la lecture, chaque piste (et l'instru) a un petit "micro de
   mesure" (un AnalyserNode) placé juste APRÈS son égaliseur. L'écran de
   l'égaliseur s'en sert pour dessiner, en direct, combien il y a de
   graves, de médiums et d'aigus dans le son : on voit la voix bouger
   et on voit tout de suite ce que change l'égaliseur.

   Deux sources possibles pour une piste :
     - la LECTURE (lecteur.js) ;
     - le RETOUR CASQUE pendant qu'on s'écoute au micro (micro.js).
   ===================================================================== */

let lecture = new Map(); // clé ('instru' ou id de piste) → AnalyserNode
const retour = new Map();

/** Crée l'analyseur, réglé pour l'écran de l'égaliseur. */
export function creerAnalyseur(ctx) {
  const a = ctx.createAnalyser();
  a.fftSize = 8192;              // assez fin pour distinguer les graves (≈ 6 Hz par case)
  a.smoothingTimeConstant = 0.8; // le dessin bouge sans clignoter
  a.minDecibels = -100;
  a.maxDecibels = -10;
  return a;
}

/** La lecture vient de (re)démarrer avec ces analyseurs, ou s'est arrêtée (null). */
export function publierAnalyseursLecture(analyseurs) {
  lecture = analyseurs ?? new Map();
}

/** Le retour casque d'une piste s'allume (noeud) ou s'éteint (null). */
export function publierAnalyseurRetour(cle, noeud) {
  retour.clear();
  if (cle && noeud) retour.set(cle, noeud);
}

/** L'analyseur à afficher pour une piste ou pour 'instru' (null si rien ne joue). */
export function analyseurPour(cle) {
  return lecture.get(cle) ?? retour.get(cle) ?? null;
}
