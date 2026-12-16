/* =====================================================================
   moteur.js — le moteur audio de KARTER
   ---------------------------------------------------------------------
   Le navigateur fournit la "Web Audio API" : un mini studio intégré.
   On y branche des "nœuds" (sources de son, effets, volumes…) les uns
   aux autres, comme des câbles dans un vrai studio :

       [métronome] ──┐
       [instru]    ──┼──► [volume général] ──► [analyseur] ──► haut-parleurs
       [voix]      ──┘

   Ce fichier crée ce studio UNE SEULE FOIS et le partage avec le reste
   de l'appli.
   ===================================================================== */

import { preparerEffets } from './effets-pro.js';

// Ces variables sont "privées" au fichier : les autres fichiers passent
// par les fonctions exportées plus bas.
let contexte = null;      // l'AudioContext : l'horloge et la table de mixage du navigateur
let volumeGeneral = null; // le gros fader "master" : tout le son passe par lui
let analyseur = null;     // sert à mesurer le niveau pour le vumètre de sortie
let coupureProjet = null; // coupe tout le projet quand on écoute le morceau de référence (reference.js)

/**
 * Renvoie le contexte audio, en le créant au premier appel.
 *
 * Pourquoi pas dès le chargement de la page ? Parce que les navigateurs
 * interdisent de jouer du son tant que l'utilisateur n'a pas cliqué ou
 * appuyé sur une touche (pour éviter les pubs qui hurlent). On attend
 * donc le premier clic sur "Lecture".
 */
export function obtenirContexte() {
  if (!contexte) {
    // latencyHint "interactive" : on demande la latence la plus faible possible
    contexte = new AudioContext({ latencyHint: 'interactive' });

    volumeGeneral = contexte.createGain();
    // 1 = on entend EXACTEMENT ce que l'export écrira dans le fichier
    // (avant : 0,9, la lecture était 0,9 dB moins forte que l'export)
    volumeGeneral.gain.value = 1;

    analyseur = contexte.createAnalyser();
    analyseur.fftSize = 1024;

    coupureProjet = contexte.createGain();

    // Câblage : volume général → coupure (référence) → analyseur → haut-parleurs
    volumeGeneral.connect(coupureProjet).connect(analyseur);
    analyseur.connect(contexte.destination);

    // Les effets pro (compresseur, réverb plaque) se chargent tout de suite, en arrière-plan
    preparerEffets(contexte);
  }
  return contexte;
}

/**
 * Le navigateur peut "mettre en veille" le contexte audio.
 * Cette fonction le réveille (à appeler après un clic de l'utilisateur).
 */
export async function reveillerAudio() {
  const ctx = obtenirContexte();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  return ctx;
}

/** L'entrée du volume général : tout ce qui doit être entendu s'y branche. */
export function obtenirSortie() {
  obtenirContexte();
  return volumeGeneral;
}

/**
 * Le "bouton muet" de tout le projet, utilisé par la comparaison avec un
 * morceau de référence (reference.js) : 1 = on entend le projet, 0 = coupé.
 * Séparé du volume général pour que les deux ne se marchent pas dessus.
 */
export function obtenirCoupureProjet() {
  obtenirContexte();
  return coupureProjet;
}

/**
 * Mesure le niveau sonore actuel en sortie, entre 0 (silence) et 1 (maximum).
 * On regarde l'échantillon le plus fort du dernier petit bout de son (le "pic").
 */
export function niveauSortie() {
  if (!analyseur) return 0;
  const echantillons = new Float32Array(analyseur.fftSize);
  analyseur.getFloatTimeDomainData(echantillons);
  let pic = 0;
  for (const valeur of echantillons) {
    pic = Math.max(pic, Math.abs(valeur));
  }
  return Math.min(1, pic);
}
