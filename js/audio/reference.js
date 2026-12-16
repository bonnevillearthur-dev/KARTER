/* =====================================================================
   reference.js — comparer ton mix avec un morceau "pro"
   ---------------------------------------------------------------------
   Les ingés son le font tout le temps : ils importent un morceau qu'ils
   aiment (la "référence") et passent de leur mix à ce morceau, d'un
   clic, pour entendre ce qui manque (plus de basses ? une voix plus
   brillante ?…).

   LE PIÈGE : notre oreille trouve TOUJOURS meilleur ce qui est plus
   fort. Un morceau du commerce est très fort (souvent -8 LUFS) : à côté,
   ton mix paraîtrait "faible" même s'il est très bien. On mesure donc
   le volume ressenti (LUFS, voir dsp/lufs.js) des deux, et on baisse la
   référence pour qu'elle sonne AUSSI FORT que ton mix, pas plus.

   Comment ça marche :
     - la référence joue EN MÊME TEMPS que le projet, synchronisée sur le
       transport (même position, plus un décalage réglable pour caler
       les refrains). Elle est simplement muette quand tu écoutes ton mix ;
     - basculer = croiser deux volumes en 20 ms (pas de "clic") :
       la référence monte, le volume général du projet descend à 0
       (et l'inverse). C'est instantané et la position ne bouge pas ;
     - la référence va directement aux haut-parleurs : elle ne passe pas
       par le master du projet (ni égaliseur, ni compresseur, ni mastering).

   Le volume de TON MIX est mesuré sur le mix calculé hors ligne, comme
   pour l'export (rendreMix) : c'est le seul moyen d'avoir la note de
   TOUT le morceau (une mesure "en direct" ne connaîtrait que le passage
   écouté). Quand tu modifies le projet, la mesure devient "à refaire".

   La référence n'est PAS enregistrée dans le projet : elle reste en
   mémoire le temps de la séance.
   ===================================================================== */

import { obtenirContexte, obtenirSortie, obtenirCoupureProjet } from './moteur.js';
import { rendreMix, plageExport } from './export.js';
import { attendreTraitements } from './prises-traitees.js';
import { surChangement } from '../etat/etat.js';
import { afficherMessage } from '../ui/messages.js';

const EXTENSIONS = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'webm'];
const TAILLE_MAX = 200 * 1024 * 1024; // 200 Mo
const FONDU = 0.006;        // constante de temps du fondu croisé (s) : ~20-30 ms en tout
const GAIN_MAX = 2;         // on ne MONTE jamais la référence de plus de +6 dB (risque de saturer)

/** Tout ce qu'on sait sur la comparaison (lu par l'interface). */
export const reference = {
  buffer: null,          // le son de la référence (AudioBuffer)
  nom: '',               // le nom du fichier
  mesure: null,          // { integre, picVrai, tonal } de la référence
  mix: null,             // { integre, picVrai, tonal } de ton mix
  mixPerime: false,      // le projet a changé depuis la mesure du mix
  enMesure: null,        // 'reference' | 'mix' | null : une mesure est en cours
  ecoute: 'mix',         // ce qu'on entend : 'mix' ou 'reference'
  decalage: 0,           // secondes : la référence joue à (position du projet + décalage)
  egaliser: true,        // égaliser les volumes (conseillé !)
};

let transport = null;
let gainReference = null; // le volume de la référence (0 quand on écoute le mix)
let source = null;        // la référence en train de jouer
let projetCoupe = false;  // est-ce qu'on a coupé le volume général du projet ?
let volumeProjet = 1;     // le volume général tel qu'il était avant qu'on le coupe
let jetonMix = 0;         // pour ignorer une ancienne mesure du mix si on en relance une

/* ---------- Petit système d'événements pour l'interface ---------- */
const ecouteurs = new Set();
export function surReference(fonction) { ecouteurs.add(fonction); return () => ecouteurs.delete(fonction); }
function prevenir() { for (const f of ecouteurs) { try { f(); } catch (e) { console.error(e); } } }

/* ---------- La mesure, dans un worker (l'écran reste fluide) ---------- */
let worker = null;
let prochainId = 1;
const enAttente = new Map();
function mesurerDansWorker(buffer) {
  if (!worker) {
    worker = new Worker(new URL('../dsp/worker-mesure.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const promesse = enAttente.get(e.data.id);
      enAttente.delete(e.data.id);
      if (!promesse) return;
      if (e.data.erreur) promesse.rejeter(new Error(e.data.erreur));
      else promesse.resoudre({ ...e.data.lufs, tonal: e.data.tonal });
    };
  }
  // On envoie une COPIE des échantillons (l'original continue de servir à la lecture)
  const canaux = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) canaux.push(new Float32Array(buffer.getChannelData(c)));
  const id = prochainId++;
  return new Promise((resoudre, rejeter) => {
    enAttente.set(id, { resoudre, rejeter });
    worker.postMessage({ id, canaux, sampleRate: buffer.sampleRate }, canaux.map((c) => c.buffer));
  });
}

/* ---------- Mise en route (une seule fois) ---------- */

/** Branche la comparaison sur le transport. Appelée par l'onglet Mixage. */
export function activerReference(t) {
  if (transport) return;
  transport = t;
  t.on('lecture', () => { demarrerSource(); appliquerVolumes(); });
  t.on('saut', () => { if (t.enLecture) demarrerSource(); });
  for (const evenement of ['pause', 'stop', 'fin']) {
    t.on(evenement, () => { arreterSource(); appliquerVolumes(); });
  }
  // Le projet change : la mesure de ton mix n'est plus à jour
  surChangement((type) => {
    if (!reference.mix || reference.mixPerime) return;
    if (type === 'projet' || type === 'charge' || type === 'traitement' || type === 'plugins') {
      reference.mixPerime = true;
      prevenir();
    }
  });
}

function noeudReference() {
  if (!gainReference) {
    const ctx = obtenirContexte();
    gainReference = ctx.createGain();
    gainReference.gain.value = 0;
    // Directement aux haut-parleurs : pas de master, pas d'effets du projet
    gainReference.connect(ctx.destination);
  }
  return gainReference;
}

/* ---------- Lecture synchronisée ---------- */

function arreterSource(heure = 0) {
  if (!source) return;
  try { source.stop(heure); } catch { /* déjà arrêtée */ }
  source = null;
}

/** (Re)lance la référence pile à la position du transport (+ le décalage). */
function demarrerSource() {
  const ctx = obtenirContexte();
  const t = transport;
  // Même calcul que lecteur.js : si la lecture est programmée dans le futur, on démarre à cette heure-là
  const heure = Math.max(t.heureDepart, ctx.currentTime + 0.01);
  arreterSource(heure); // l'ancienne s'arrête pile quand la nouvelle démarre
  if (!reference.buffer || !t.enLecture) return;
  const position = t.positionDepart + (heure - t.heureDepart) + reference.decalage;
  if (position >= reference.buffer.duration) return; // la référence est déjà finie à cet endroit
  source = ctx.createBufferSource();
  source.buffer = reference.buffer;
  source.connect(noeudReference());
  // Position négative (décalage) : la référence commence un peu plus tard
  if (position < 0) source.start(heure - position, 0);
  else source.start(heure, position);
}

/** De combien on multiplie le volume de la référence pour qu'elle sonne aussi fort que ton mix. */
export function gainEgalisation() {
  const r = reference.mesure?.integre, m = reference.mix?.integre;
  if (!reference.egaliser || !Number.isFinite(r) || !Number.isFinite(m)) return 1;
  return Math.min(GAIN_MAX, Math.pow(10, (m - r) / 20));
}

/** Croise les volumes : on entend soit le projet, soit la référence. */
function appliquerVolumes() {
  if (!transport) return;
  const ctx = obtenirContexte();
  const coupure = obtenirCoupureProjet();
  const maintenant = ctx.currentTime;
  // On n'entend la référence que pendant la lecture (et jamais pendant un enregistrement :
  // il faut entendre l'instru pour chanter !)
  const entendre = reference.ecoute === 'reference' && !!reference.buffer && transport.enLecture && !transport.enregistre;
  if (entendre && !projetCoupe) {
    volumeProjet = obtenirSortie().gain.value; // le volume général (pour jouer la référence au même volume)
    projetCoupe = true;
    coupure.gain.setTargetAtTime(0, maintenant, FONDU);
  } else if (!entendre && projetCoupe) {
    projetCoupe = false;
    coupure.gain.setTargetAtTime(1, maintenant, FONDU);
  }
  // Même volume général que le projet (sinon la comparaison serait faussée)
  const cible = entendre ? volumeProjet * gainEgalisation() : 0;
  noeudReference().gain.setTargetAtTime(cible, maintenant, FONDU);
}

/* ---------- Les actions (boutons, raccourci) ---------- */

/** Choisit ce qu'on entend : 'mix' ou 'reference'. */
export function ecouter(choix) {
  if (choix === 'reference' && !reference.buffer) {
    afficherMessage('Importe d\'abord un morceau de référence (onglet Mixage, « Comparer avec un morceau pro »).', 'info', 5000);
    return;
  }
  if (choix === 'reference' && transport?.enregistre) {
    afficherMessage('Pendant un enregistrement, tu entends toujours ton projet.', 'info', 4000);
    return;
  }
  reference.ecoute = choix;
  appliquerVolumes();
  prevenir();
}

/** Mon mix ↔ Référence (touche X). */
export function basculerEcouteReference() {
  ecouter(reference.ecoute === 'reference' ? 'mix' : 'reference');
  if (reference.buffer) {
    afficherMessage(reference.ecoute === 'reference'
      ? `RÉFÉRENCE : tu entends « ${reference.nom} »${reference.egaliser && reference.mix ? ', au même volume que ton mix' : ''}. X pour revenir.`
      : 'MON MIX : tu entends ton projet.', 'info', 2500);
  }
}

/** Règle le décalage (s) : la référence joue à « position du projet + décalage ». */
export function reglerDecalage(secondes) {
  reference.decalage = Math.round(secondes * 10) / 10;
  if (transport?.enLecture) demarrerSource();
  prevenir();
}

export function reglerEgalisation(actif) {
  reference.egaliser = actif;
  appliquerVolumes();
  prevenir();
}

/** Enlève la référence (on retrouve le projet seul). */
export function retirerReference() {
  arreterSource();
  reference.buffer = null;
  reference.nom = '';
  reference.mesure = null;
  reference.ecoute = 'mix';
  reference.decalage = 0;
  if (reference.enMesure === 'reference') reference.enMesure = null;
  appliquerVolumes();
  prevenir();
}

/** Importe le morceau de référence (MP3, WAV…) choisi par l'utilisateur. */
export async function importerReference(fichier) {
  const extension = fichier.name.split('.').pop().toLowerCase();
  if (!fichier.type.startsWith('audio/') && !EXTENSIONS.includes(extension)) {
    afficherMessage(`« ${fichier.name} » n'est pas un fichier audio. Choisis un MP3 ou un WAV.`, 'erreur', 6000);
    return false;
  }
  if (fichier.size > TAILLE_MAX) {
    afficherMessage('Ce fichier est trop gros (plus de 200 Mo). Essaie avec un MP3.', 'erreur', 6000);
    return false;
  }
  let buffer;
  try {
    // Le navigateur "décode" le MP3 en échantillons qu'on peut jouer (comme pour l'instru)
    buffer = await obtenirContexte().decodeAudioData(await fichier.arrayBuffer());
  } catch {
    afficherMessage(`Impossible de lire « ${fichier.name} ». Essaie de le convertir en MP3 ou en WAV.`, 'erreur', 7000);
    return false;
  }
  return chargerReference(buffer, fichier.name);
}

/** Utilise un AudioBuffer déjà prêt comme référence (aussi pratique pour les tests). */
export async function chargerReference(buffer, nom) {
  arreterSource();
  reference.buffer = buffer;
  reference.nom = nom;
  reference.mesure = null;
  reference.enMesure = 'reference';
  prevenir();
  if (transport?.enLecture) demarrerSource();
  try {
    reference.mesure = await mesurerDansWorker(buffer);
  } catch (erreur) {
    console.error(erreur);
    afficherMessage('Je n\'ai pas réussi à mesurer le volume de la référence.', 'erreur', 6000);
  }
  if (reference.buffer !== buffer) return false; // remplacée entre-temps
  reference.enMesure = null;
  appliquerVolumes();
  prevenir();
  // Première fois : on mesure aussi ton mix, pour pouvoir égaliser tout de suite
  if (!reference.mix || reference.mixPerime) await mesurerMix();
  return true;
}

/**
 * Mesure le volume de TON MIX : on calcule le morceau entier hors ligne
 * (exactement comme l'export), puis on le mesure.
 */
export async function mesurerMix() {
  const jeton = ++jetonMix;
  reference.enMesure = 'mix';
  prevenir();
  try {
    await attendreTraitements(); // la voix nettoyée / autotunée doit être prête
    const buffer = await rendreMix(plageExport('tout'));
    const mesure = await mesurerDansWorker(buffer);
    if (jeton !== jetonMix) return;
    reference.mix = mesure;
    reference.mixPerime = false;
    if (!Number.isFinite(mesure.integre)) {
      afficherMessage('Ton mix est silencieux pour l\'instant : importe une instru ou enregistre une prise.', 'info', 6000);
    }
  } catch (erreur) {
    console.error(erreur);
    if (jeton === jetonMix) afficherMessage('Je n\'ai pas réussi à mesurer ton mix.', 'erreur', 6000);
  }
  if (jeton !== jetonMix) return;
  reference.enMesure = null;
  appliquerVolumes();
  prevenir();
}
