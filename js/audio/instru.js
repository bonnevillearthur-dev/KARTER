/* =====================================================================
   instru.js — importer une instru et la faire analyser
   ---------------------------------------------------------------------
   1. On lit le fichier (MP3, WAV…) choisi ou glissé par l'utilisateur.
   2. Le navigateur le "décode" : il transforme le MP3 compressé en
      échantillons qu'on peut jouer (un AudioBuffer).
   3. Le worker analyse le son pour trouver le BPM et la tonalité.
   ===================================================================== */

import { obtenirContexte } from './moteur.js';
import { demanderCalcul, copierCanaux } from './traitement.js';
import { etat, modifier, notifier } from '../etat/etat.js';
import { nouvelId, creuxParDefaut, eqInstruParDefaut } from '../etat/projet.js';
import { nomTonalite } from '../dsp/gammes.js';
import { afficherMessage } from '../ui/messages.js';

const EXTENSIONS = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'webm'];
const TAILLE_MAX = 200 * 1024 * 1024; // 200 Mo

/** Point d'entrée : un fichier choisi par l'utilisateur. */
export async function importerFichierInstru(fichier) {
  const extension = fichier.name.split('.').pop().toLowerCase();
  if (!fichier.type.startsWith('audio/') && !EXTENSIONS.includes(extension)) {
    afficherMessage(`« ${fichier.name} » n'est pas un fichier audio. Choisis un MP3 ou un WAV.`, 'erreur', 6000);
    return false;
  }
  if (fichier.size > TAILLE_MAX) {
    afficherMessage('Ce fichier est trop gros (plus de 200 Mo). Essaie avec un MP3.', 'erreur', 6000);
    return false;
  }
  const octets = await fichier.arrayBuffer();
  return chargerInstru(octets, fichier.name, fichier.type || `audio/${extension}`);
}

/**
 * Charge une instru à partir de ses octets (fichier importé, bibliothèque, projet sauvegardé).
 * @param {{ analyser?: boolean, bpm?: number, tonalite?: object }} options
 */
export async function chargerInstru(octets, nom, type, { analyser = true } = {}) {
  let buffer;
  try {
    // decodeAudioData "consomme" les octets : on lui donne une copie pour garder l'original
    buffer = await obtenirContexte().decodeAudioData(octets.slice(0));
  } catch {
    afficherMessage(`Impossible de lire « ${nom} ». Le fichier est peut-être abîmé : essaie de le convertir en MP3 ou en WAV.`, 'erreur', 7000);
    return false;
  }

  const bufferId = nouvelId('son');
  etat.buffers.set(bufferId, buffer);
  etat.fichiers.set(bufferId, { octets, type, nom });
  modifier('Importer une instru', (p) => {
    p.instru = { bufferId, nom, volume: 0.85, muet: false, eq: eqInstruParDefaut(), creux: creuxParDefaut() };
  });
  notifier('buffers');
  if (analyser) await analyserInstru(buffer, bufferId);
  return true;
}

/** Détection du tempo et de la tonalité (dans le worker, l'écran reste fluide). */
export async function analyserInstru(buffer, bufferId = null) {
  afficherMessage('Analyse de l\'instru en cours : je cherche le tempo et la tonalité…', 'info', 3000);
  try {
    const canaux = copierCanaux(buffer);
    const resultat = await demanderCalcul('analyser-instru', { canaux, sampleRate: buffer.sampleRate }, canaux.map((c) => c.buffer));
    // Entre-temps, l'import a été annulé (Ctrl+Z) ou on a changé de projet : on n'applique rien
    if (bufferId && etat.projet.instru?.bufferId !== bufferId) return;
    // historique:false → un seul Ctrl+Z annule l'import ET la détection
    modifier('Tempo et tonalité détectés', (p) => {
      p.bpm = resultat.bpm;
      p.bpmDetecte = true;
      p.tonalite = resultat.tonalite;
      p.tonaliteDetectee = true;
    }, { historique: false });
    afficherMessage(`Détecté : ${resultat.bpm} BPM, ${nomTonalite(resultat.tonalite)}. Si ça ne colle pas, corrige-les en haut de l'écran.`, 'succes', 7000);
  } catch (erreur) {
    console.error(erreur);
    afficherMessage('Je n\'ai pas réussi à analyser l\'instru. Règle le tempo et la tonalité à la main en haut de l\'écran.', 'erreur', 6000);
  }
}
