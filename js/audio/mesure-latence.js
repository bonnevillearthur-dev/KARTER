/* =====================================================================
   mesure-latence.js — mesurer le vrai décalage de ta carte son
   ---------------------------------------------------------------------
   POURQUOI ?
   Le navigateur ne connaît pas toujours le retard réel d'une carte son USB
   ou d'un casque Bluetooth (il annonce parfois 0 ms alors qu'il y en a 100
   ou plus). Résultat : la voix enregistrée arrive en retard sur l'instru,
   et le curseur manuel ne suffit plus.

   COMMENT ?
   1. KARTER envoie 6 petits « tuuuiit » dans le casque, à des instants
      PRÉCIS qu'il connaît (heure de l'horloge audio). Chaque tuuuiit est un
      « balayage » : un son qui monte vite du grave vers l'aigu (800 → 3200 Hz
      en 40 ms). Ce dessin très particulier ne ressemble ni à un clic de
      souris, ni à une voix : on le reconnaît facilement.
   2. Le casque, posé contre le micro, rejoue ces sons que le micro capte.
   3. Pour savoir quand chaque son est ARRIVÉ, on fait glisser le modèle
      (le son envoyé) le long de l'enregistrement et on regarde à quel
      endroit il « colle » le mieux. C'est la CORRÉLATION (on dit aussi
      « filtre adapté ») : plus le morceau d'enregistrement ressemble au
      modèle, plus le score est grand. Le meilleur score donne l'heure
      d'arrivée, au centième de milliseconde près, quel que soit le volume.
   4. L'écart entre "quand je l'ai envoyé" et "quand je l'ai reçu", c'est
      exactement la latence aller-retour de ta carte son.
   On garde seulement les mesures sûres (un score nettement au-dessus du
   reste), on vérifie qu'elles sont d'accord entre elles, et on prend la
   valeur du milieu (la médiane) : un bruit isolé ne fausse pas le résultat.

   La partie « analyse » (analyserCapture) ne dépend pas du navigateur :
   elle ne fait que des calculs sur des nombres, on peut donc la tester seule.
   ===================================================================== */

import { reveillerAudio, obtenirSortie } from './moteur.js';
import * as micro from './micro.js';

// ---------------------------------------------------------------------
// Réglages de la mesure
// ---------------------------------------------------------------------
const NB_BIPS = 6;
const DEBUT = 0.4;          // premier son 0,4 s après le départ (le micro a le temps de démarrer)
const ESPACE = 0.9;         // secondes entre deux sons
// On cherche chaque son entre 10 ms AVANT (petite marge) et 850 ms APRÈS son envoi.
// 850 ms couvre même un casque Bluetooth lent. Comme les sons sont espacés de
// 900 ms (plus que 850 ms + 40 ms de son), chaque fenêtre ne contient qu'UN son.
const LATENCE_MIN = -0.01;
const LATENCE_MAX = 0.85;
const SEUIL_TRES_GRANDE = 0.25; // au-delà de 250 ms, on prévient : c'est énorme pour chanter

// Le son de mesure (le « tuuuiit »)
const SIGNAL_DUREE = 0.04;  // 40 ms
const SIGNAL_F1 = 800;      // fréquence de départ (Hz)
const SIGNAL_F2 = 3200;     // fréquence d'arrivée (Hz) — reste audible même dans un casque Bluetooth « téléphone »
const SIGNAL_NIVEAU = 0.5;  // niveau modéré (1 = le maximum) : ça sort dans un casque, pas besoin de crier
const SIGNAL_FONDU = 0.004; // 4 ms de fondu au début et à la fin : pas de « clic »

// Critères de confiance (voir analyserFenetre plus bas)
const MARGE_PIC = 0.003;    // ± 3 ms autour du meilleur score = « le pic lui-même »
const RAPPORT_NET = 10;     // pic au moins 10 fois au-dessus du score moyen → son entendu clairement
const RAPPORT_FAIBLE = 6;   // entre 6 et 10 → il y a sans doute quelque chose, mais trop faible pour s'y fier
const SECOND_MAX = 0.6;     // un 2e pic à plus de 60 % du premier → ambigu (bruit qui ressemble au son)
const TOLERANCE = 0.003;    // les mesures retenues doivent être d'accord à ± 3 ms près
const SILENCE_TOTAL = 1e-4; // en dessous de ce niveau partout, le micro n'envoie rien du tout

// ---------------------------------------------------------------------
// Le son de mesure
// ---------------------------------------------------------------------

/**
 * Fabrique le son de mesure : un balayage de SIGNAL_F1 à SIGNAL_F2 Hz,
 * avec un fondu au début et à la fin. Le MÊME dessin sert à jouer le son
 * et à le rechercher dans l'enregistrement.
 * @param {number} sampleRate - échantillons par seconde (ex. 48000)
 * @returns {Float32Array}
 */
export function creerSignalMesure(sampleRate) {
  const n = Math.round(SIGNAL_DUREE * sampleRate);
  const nFondu = Math.max(1, Math.round(SIGNAL_FONDU * sampleRate));
  const vitesse = (SIGNAL_F2 - SIGNAL_F1) / SIGNAL_DUREE; // de combien de Hz on monte par seconde
  const signal = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    // La phase d'un son dont la fréquence monte en ligne droite
    const phase = 2 * Math.PI * (SIGNAL_F1 * t + (vitesse * t * t) / 2);
    // Enveloppe : monte doucement, reste à 1, redescend doucement
    let enveloppe = 1;
    if (i < nFondu) enveloppe = 0.5 - 0.5 * Math.cos((Math.PI * i) / nFondu);
    else if (i >= n - nFondu) enveloppe = 0.5 - 0.5 * Math.cos((Math.PI * (n - 1 - i)) / nFondu);
    signal[i] = SIGNAL_NIVEAU * enveloppe * Math.sin(phase);
  }
  return signal;
}

// ---------------------------------------------------------------------
// Outil de calcul : la FFT
// ---------------------------------------------------------------------
// Faire glisser un modèle de 1 920 échantillons sur 41 000 positions, c'est
// 80 millions de multiplications par son. La FFT (transformée de Fourier
// rapide) donne exactement le même résultat en quelques millisecondes.
// Tu n'as pas besoin de comprendre son fonctionnement pour utiliser le reste.

/** FFT « en place » sur des tableaux de taille puissance de 2. inverse=true pour revenir en arrière. */
function fft(re, im, inverse) {
  const n = re.length;
  // 1. Réordonner les cases (inversion des bits de l'indice)
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  // 2. Combiner des morceaux de plus en plus grands (2, 4, 8, …)
  for (let taille = 2; taille <= n; taille <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / taille;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let debut = 0; debut < n; debut += taille) {
      let cRe = 1;
      let cIm = 0;
      for (let k = 0; k < taille / 2; k++) {
        const a = debut + k;
        const b = a + taille / 2;
        const tRe = re[b] * cRe - im[b] * cIm;
        const tIm = re[b] * cIm + im[b] * cRe;
        re[b] = re[a] - tRe;
        im[b] = im[a] - tIm;
        re[a] += tRe;
        im[a] += tIm;
        const nRe = cRe * wRe - cIm * wIm;
        cIm = cRe * wIm + cIm * wRe;
        cRe = nRe;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/**
 * Corrélation : pour chaque décalage k, score[k] = somme de x[k + i] × modele[i].
 * @returns {Float64Array} longueur x.length - modele.length + 1
 */
function correler(x, modele) {
  const nbPositions = x.length - modele.length + 1;
  let n = 1;
  while (n < x.length + modele.length) n <<= 1;
  const xRe = new Float64Array(n);
  const xIm = new Float64Array(n);
  const mRe = new Float64Array(n);
  const mIm = new Float64Array(n);
  xRe.set(x);
  mRe.set(modele);
  fft(xRe, xIm, false);
  fft(mRe, mIm, false);
  // Multiplier par le « conjugué » du modèle = faire une corrélation (et pas une convolution)
  for (let i = 0; i < n; i++) {
    const re = xRe[i] * mRe[i] + xIm[i] * mIm[i];
    const im = xIm[i] * mRe[i] - xRe[i] * mIm[i];
    xRe[i] = re;
    xIm[i] = im;
  }
  fft(xRe, xIm, true);
  return xRe.slice(0, nbPositions);
}

// ---------------------------------------------------------------------
// Analyse d'une fenêtre (autour d'UN son envoyé)
// ---------------------------------------------------------------------

/**
 * Cherche le son de mesure dans un morceau d'enregistrement.
 * @returns {{ position: number, rapport: number, second: number }}
 *   position : où le modèle colle le mieux (en échantillons, avec virgule)
 *   rapport  : hauteur du pic ÷ score moyen ailleurs (plus c'est grand, plus c'est sûr)
 *   second   : hauteur du 2e meilleur pic (loin du 1er) ÷ hauteur du 1er (0 à 1)
 */
function analyserFenetre(morceau, modele, sampleRate) {
  const score = correler(morceau, modele);
  // On regarde la TAILLE du score (sans le signe) : si le micro inverse
  // le son (ça arrive), le pic est négatif mais au même endroit.
  let k = 0;
  for (let i = 1; i < score.length; i++) if (Math.abs(score[i]) > Math.abs(score[k])) k = i;
  const pic = Math.abs(score[k]);

  // Le « reste » : tout ce qui est à plus de 3 ms du pic
  const marge = Math.round(MARGE_PIC * sampleRate);
  let somme = 0;
  let nb = 0;
  let second = 0;
  for (let i = 0; i < score.length; i++) {
    if (Math.abs(i - k) <= marge) continue;
    const v = Math.abs(score[i]);
    somme += v * v;
    nb++;
    if (v > second) second = v;
  }
  const moyen = nb ? Math.sqrt(somme / nb) : 0; // score « moyen » (moyenne quadratique)

  // Affiner entre deux échantillons : on fait passer une parabole par le pic
  // et ses deux voisins, et on prend le sommet de la parabole.
  let position = k;
  if (k > 0 && k < score.length - 1) {
    const signe = Math.sign(score[k]) || 1;
    const y0 = score[k - 1] * signe;
    const y1 = score[k] * signe;
    const y2 = score[k + 1] * signe;
    const courbure = y0 - 2 * y1 + y2;
    if (courbure < 0) position = k + (0.5 * (y0 - y2)) / courbure;
  }

  return {
    position,
    rapport: moyen > 0 ? pic / moyen : (pic > 0 ? Infinity : 0),
    second: pic > 0 ? second / pic : 1,
  };
}

/** Crée une erreur avec un message pour l'utilisateur et un code court (pour les tests ou l'interface). */
function erreurMesure(code, message) {
  const erreur = new Error(message);
  erreur.code = code;
  return erreur;
}

/** Médiane d'une liste DÉJÀ triée. */
function mediane(triee) {
  const m = triee.length >> 1;
  return triee.length % 2 ? triee[m] : (triee[m - 1] + triee[m]) / 2;
}

// ---------------------------------------------------------------------
// Analyse complète (fonction PURE : pas de navigateur, juste des calculs)
// ---------------------------------------------------------------------

/**
 * Retrouve la latence à partir de l'enregistrement du micro.
 * @param {Float32Array} echantillons - le son capté (mono)
 * @param {number} sampleRate         - échantillons par seconde
 * @param {number} tempsDebut         - heure audio (s) du premier échantillon
 * @param {number[]} heures           - heures audio (s) où chaque son a été envoyé
 * @returns {{ ms: number, nbValides: number, tresGrande: boolean, ecartMs: number, details: object[] }}
 *   ms : latence aller-retour en millisecondes
 *   nbValides : nombre de sons qui ont servi au résultat
 *   tresGrande : true si la latence dépasse 250 ms (casque Bluetooth probable)
 *   ecartMs : écart entre la plus petite et la plus grande mesure retenue
 *   details : pour chaque son, ce qu'on a trouvé (utile pour comprendre un échec)
 * @throws {Error} message clair en français, et erreur.code =
 *   'vide' | 'muet' | 'rien' | 'faible' | 'incoherent'
 */
export function analyserCapture(echantillons, sampleRate, tempsDebut, heures) {
  if (tempsDebut === null || tempsDebut === undefined || !echantillons || !echantillons.length) {
    throw erreurMesure('vide', 'Le micro n\'a rien enregistré. Vérifie qu\'il est bien branché et choisi.');
  }

  // 1. Le micro envoie-t-il au moins un peu de son ? (un micro coupé envoie des zéros)
  let niveauMax = 0;
  for (let i = 0; i < echantillons.length; i++) {
    const v = Math.abs(echantillons[i]);
    if (v > niveauMax) niveauMax = v;
  }
  if (niveauMax < SILENCE_TOTAL) {
    throw erreurMesure('muet', 'Le micro n\'envoie aucun son (silence complet). Vérifie qu\'il n\'est pas coupé (bouton « mute », réglages son de Windows) et que son gain n\'est pas à zéro.');
  }

  // 2. Chercher chaque son dans sa fenêtre
  const modele = creerSignalMesure(sampleRate);
  const details = heures.map((heure) => {
    const a = Math.max(0, Math.floor((heure + LATENCE_MIN - tempsDebut) * sampleRate));
    const b = Math.min(echantillons.length, Math.ceil((heure + LATENCE_MAX - tempsDebut) * sampleRate) + modele.length);
    if (b - a < modele.length + Math.round(0.05 * sampleRate)) return { heure, etat: 'hors-capture' };
    const { position, rapport, second } = analyserFenetre(echantillons.subarray(a, b), modele, sampleRate);
    const latence = tempsDebut + (a + position) / sampleRate - heure;
    let etat = 'absent';                                   // rien qui ressemble au son
    if (rapport >= RAPPORT_FAIBLE) {
      if (second > SECOND_MAX) etat = 'ambigu';            // plusieurs endroits se ressemblent : du bruit s'en mêle
      else if (rapport >= RAPPORT_NET) etat = 'net';       // son clairement reconnu
      else etat = 'faible';                                // on devine quelque chose, sans certitude
    }
    return { heure, etat, latence, rapport, second };
  });

  const compter = (etat) => details.filter((d) => d.etat === etat).length;
  if (heures.length - compter('hors-capture') < 3) {
    throw erreurMesure('vide', 'L\'enregistrement du micro est trop court ou a démarré en retard. Recommence la mesure.');
  }

  // 3. Garder le plus grand groupe de mesures nettes qui sont d'accord (à ± 3 ms)
  const nettes = details.filter((d) => d.etat === 'net').map((d) => d.latence).sort((x, y) => x - y);
  let groupe = [];
  for (const v of nettes) {
    const proches = nettes.filter((w) => Math.abs(w - v) <= TOLERANCE);
    if (proches.length > groupe.length) groupe = proches;
  }

  // Résultat fiable : au moins 3 mesures d'accord, et plus de la moitié des mesures nettes
  if (groupe.length >= 3 && groupe.length * 2 > nettes.length) {
    const latence = mediane(groupe);
    return {
      ms: latence * 1000,
      nbValides: groupe.length,
      tresGrande: latence > SEUIL_TRES_GRANDE,
      ecartMs: (groupe[groupe.length - 1] - groupe[0]) * 1000,
      details,
    };
  }

  // 4. Échec : on explique POURQUOI
  const entendus = compter('net') + compter('faible') + compter('ambigu');
  if (entendus === 0) {
    throw erreurMesure('rien', 'Le micro n\'a entendu aucun bip. Vérifie que le son du PC n\'est pas coupé (et le volume général de KARTER), que le casque est bien branché, puis pose un écouteur contre le micro et recommence.');
  }
  if (compter('ambigu') > compter('faible') || nettes.length >= 3) {
    throw erreurMesure('incoherent', 'Mesures incohérentes : du bruit autour se mélange aux bips. Fais le silence (pas de voix, pas de clics), pose l\'écouteur bien contre le micro et recommence.');
  }
  throw erreurMesure('faible', 'Le micro entend les bips, mais trop faiblement pour mesurer. Pose l\'écouteur du casque tout contre le micro, monte un peu le volume du PC (ou le gain du micro) et recommence.');
}

// ---------------------------------------------------------------------
// La mesure réelle (navigateur)
// ---------------------------------------------------------------------

/**
 * Mesure la latence aller-retour (sortie → micro). Dure environ 6 secondes.
 * @returns {Promise<{ ms: number, nbValides: number, tresGrande: boolean, ecartMs: number, details: object[] }>}
 * @throws {Error} avec un message clair si le micro n'a pas bien entendu les sons
 */
export async function mesurerLatence() {
  if (!micro.microOuvert()) throw new Error('Le micro n\'est pas ouvert. Va à l\'étape 2 et vérifie que la barre bouge.');
  const ctx = await reveillerAudio();
  micro.reglerRetour(false, null); // pas de retour casque pendant la mesure (sinon larsen)

  // Le son de mesure, rangé dans un « buffer » audio que le navigateur rejouera à l'échantillon près
  const signal = creerSignalMesure(ctx.sampleRate);
  const buffer = ctx.createBuffer(1, signal.length, ctx.sampleRate);
  buffer.getChannelData(0).set(signal);

  const depart = ctx.currentTime + DEBUT;
  const heures = Array.from({ length: NB_BIPS }, (_, i) => depart + i * ESPACE);
  micro.demarrerCapture();
  for (const heure of heures) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(obtenirSortie()); // passe par le volume général de KARTER
    source.start(heure);
  }

  // On attend le dernier son + le temps qu'il revienne, même avec beaucoup de retard
  const duree = DEBUT + (NB_BIPS - 1) * ESPACE + LATENCE_MAX + SIGNAL_DUREE + 0.1;
  await new Promise((r) => setTimeout(r, duree * 1000));
  const { echantillons, tempsDebut } = await micro.arreterCapture();

  return analyserCapture(echantillons, ctx.sampleRate, tempsDebut, heures);
}
