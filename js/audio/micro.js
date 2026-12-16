/* =====================================================================
   micro.js — le micro : ouverture, niveau, capture et retour casque
   ---------------------------------------------------------------------
   Câblage :

   micro ─► diviseur ─┬─ voie 1 ─► gain voie 1 ─┐
            (2 voies) └─ voie 2 ─► gain voie 2 ─┴─► somme ─► gain d'entrée ─┬─► analyseur (pour le vumètre)
                                                                            ├─► enregistreur (le son BRUT, sans effets)
                                                                            └─► [autotune en direct] → effets → retour casque

   Les "gains de voie" valent 0 ou 1 : ce sont des interrupteurs qui
   choisissent l'entrée utilisée (entrée 1, entrée 2, les deux).

   On enregistre la voix "sèche" : les effets sont appliqués ensuite,
   et on peut donc les changer à tout moment sans réenregistrer.
   ===================================================================== */

import { obtenirContexte, obtenirSortie } from './moteur.js';
import { creerChainePiste, creerBusEffets } from './graphe.js';
import { preparerEffets } from './effets-pro.js';
import { creerAnalyseur, publierAnalyseurRetour } from './spectre.js';
import { etat, surChangement, pisteParId } from '../etat/etat.js';

const CLE_REGLAGES = 'karter-reglages-micro';

/**
 * Les réglages qui dépendent du micro (chaque micro a les siens) :
 *  - gain              : le volume d'entrée (un micro faible a besoin de plus de gain)
 *  - latenceManuelleMs : la correction du retard (une carte son USB n'a pas le retard d'une webcam)
 *  - teste / bilan     : ce micro a-t-il passé le test ? et qu'a-t-on mesuré ?
 *  - entree            : quelle entrée de la carte son utiliser ('auto', '1', '2', 'les-deux')
 *  - retour            : comment tu t'entends dans le casque (voir MODES_RETOUR)
 *  - retourAvant       : le mode utilisé avant de couper le retour (pour le rallumer pareil)
 */
const DEFAUTS_PAR_MICRO = { gain: 1, latenceManuelleMs: 0, teste: false, bilan: null, entree: 'auto', retour: 'effets', retourAvant: 'effets' };
const ENTREES_POSSIBLES = ['auto', '1', '2', 'les-deux'];

/**
 * LE RETOUR CASQUE ET SON RETARD
 * Quand tu t'écoutes dans le casque, ta voix fait un aller-retour : micro → carte son →
 * ordinateur → carte son → casque. Ça prend du temps (souvent 20 à 60 ms sur PC), et
 * certains effets en ajoutent encore un peu. Au-delà de ~30 ms, on s'entend "en écho"
 * et c'est gênant pour rapper. Trois façons de s'écouter :
 *  - 'effets' : avec tous les effets de la piste (compresseur, autotune en direct…) ;
 *  - 'rapide' : sans les deux effets qui RETARDENT le son (compresseur, autotune en direct),
 *               les autres (égaliseur, réverb, écho) restent : c'est le retard minimum ;
 *  - 'coupe'  : KARTER ne te renvoie pas ta voix. À choisir si ta carte son a une
 *               "écoute directe" (bouton MIX / DIRECT MONITOR) : là, zéro retard.
 * La PRISE, elle, est toujours enregistrée brute et recalée : ce réglage ne change que ce que tu entends.
 */
export const MODES_RETOUR = ['effets', 'rapide', 'coupe'];
// Le compresseur du navigateur "regarde en avance" de 6 ms pour ne rien laisser dépasser : il retarde le son d'autant.
// Le compresseur pro de KARTER (effets-pro.js) n'ajoute aucun retard : 0 quand c'est lui qui sert.
const RETARD_COMPRESSEUR_NAVIGATEUR_MS = 6;
const retardCompresseurMs = () => (monitor?.chaine.noeuds.compresseur.sansRetard ? 0 : RETARD_COMPRESSEUR_NAVIGATEUR_MS);
// L'autotune en direct relit le son avec ~12 ms de retard (voir worklets/autotune-worklet.js : 16 échantillons + une demi-fenêtre de 25 ms)
const RETARD_AUTOTUNE_MS = 13;

/**
 * Réglages du micro, gardés dans le navigateur d'une session à l'autre.
 * Les champs de DEFAUTS_PAR_MICRO sont les valeurs ACTIVES (celles du micro ouvert) :
 * tout le reste du code les lit et les écrit comme avant.
 * "micros" est le carnet : { [identifiant du micro]: ses réglages }. À l'ouverture d'un micro,
 * on recopie ses valeurs du carnet vers les valeurs actives ; sauverReglagesMicro() fait l'inverse.
 */
export const reglagesMicro = (() => {
  const defaut = { appareil: null, ...DEFAUTS_PAR_MICRO, micros: {} };
  try {
    const lu = { ...defaut, ...JSON.parse(localStorage.getItem(CLE_REGLAGES) || '{}') };
    // Anciens réglages (avant le carnet) : pas de "micros" → on part d'un carnet vide
    if (!lu.micros || typeof lu.micros !== 'object') lu.micros = {};
    return lu;
  } catch {
    return defaut;
  }
})();

/** L'identifiant (dans le carnet) du micro dont les valeurs sont actives. */
let cleActive = null;

/** Les valeurs actives qui dépendent du micro, à ranger dans le carnet. */
function valeursActives() {
  const valeurs = {};
  for (const champ of Object.keys(DEFAUTS_PAR_MICRO)) valeurs[champ] = reglagesMicro[champ];
  return valeurs;
}

export function sauverReglagesMicro() {
  // On range les valeurs actives dans la fiche du micro ouvert (en gardant ce qu'elle a d'autre)
  if (cleActive) reglagesMicro.micros[cleActive] = { ...reglagesMicro.micros[cleActive], ...valeursActives() };
  try { localStorage.setItem(CLE_REGLAGES, JSON.stringify(reglagesMicro)); } catch { /* navigation privée : tant pis */ }
}

/**
 * L'identifiant qui sert à ranger les réglages d'un micro dans le carnet.
 *
 * Pourquoi pas le deviceId ? Parce que Chrome renvoie souvent "default" (le micro
 * "par défaut" de Windows) : ce n'est pas un micro précis, il change si on change
 * le micro par défaut. Et le groupId peut changer d'une session à l'autre.
 * Le NOM du micro, lui, est stable : on s'en sert, en enlevant ce qui varie :
 *  - "Par défaut - " / "Default - " / "Communications - " devant le nom ;
 *  - le numéro que Windows ajoute quand on change de prise USB : "Micro (2- MiniFuse 2)".
 * Limite connue : deux micros du même modèle branchés en même temps partagent leurs réglages.
 */
function cleMicro(nom, deviceId) {
  const propre = String(nom || '')
    .replace(/^(default|par défaut|défaut|communications)\s+-\s+/i, '')
    .replace(/\(\d+-\s*/g, '(')
    .trim()
    .toLowerCase();
  return propre || `id:${deviceId || 'inconnu'}`;
}

/** L'identifiant d'un appareil d'après son deviceId (null si on ne le trouve plus). */
async function cleDeLAppareil(deviceId) {
  if (!deviceId) return null;
  try {
    const appareil = (await navigator.mediaDevices.enumerateDevices())
      .find((a) => a.kind === 'audioinput' && a.deviceId === deviceId);
    return appareil?.label ? cleMicro(appareil.label, deviceId) : null;
  } catch {
    return null;
  }
}

/**
 * Charge les réglages connus du micro "cle" dans les valeurs actives.
 * @param {string} cle            le micro qu'on vient d'ouvrir
 * @param {string|null} ancienAppareil  le deviceId du micro utilisé avant (pour les anciens réglages)
 */
async function chargerReglagesDuMicro(cle, ancienAppareil) {
  const carnet = reglagesMicro.micros;
  if (carnet[cle]) {
    Object.assign(reglagesMicro, DEFAUTS_PAR_MICRO, carnet[cle]);
    return;
  }
  if (Object.keys(carnet).length === 0) {
    // Carnet vide : première fois avec cette version de KARTER (ou tout premier micro).
    // Les valeurs actives viennent de l'ancien réglage unique : à quel micro appartiennent-elles ?
    const ancienneCle = await cleDeLAppareil(ancienAppareil);
    // Au même micro (ou on ne sait pas) : on les garde, elles deviennent celles de ce micro.
    if (!ancienneCle || ancienneCle === cle) return;
    // À un autre micro : on les lui range, et ce micro-ci repart de zéro.
    carnet[ancienneCle] = valeursActives();
  }
  // Micro jamais vu : réglages neutres (ceux d'un autre micro seraient faux pour lui)
  Object.assign(reglagesMicro, DEFAUTS_PAR_MICRO);
}

/**
 * Vrai si le micro ouvert n'a jamais été testé ALORS qu'un autre micro l'a été :
 * il faut refaire le niveau et la latence pour lui.
 */
export function microNouveau() {
  if (reglagesMicro.teste) return false;
  return Object.entries(reglagesMicro.micros).some(([cle, fiche]) => cle !== cleActive && fiche?.teste);
}

let flux = null;          // le flux du micro (MediaStream)
let source = null;
let diviseurEntree = null; // sépare les 2 voies de l'entrée (entrée 1 = gauche, entrée 2 = droite)
let gainsVoies = null;     // [gain voie 1, gain voie 2] : des interrupteurs (0 ou 1) pour choisir l'entrée
let analyseursVoies = null; // [analyseur voie 1, analyseur voie 2] : le niveau de chaque entrée, avant tout réglage
let voiesAnnoncees = null; // combien de voies le navigateur nous donne (1, 2, ou null si on ne sait pas)
let sommeEntree = null;    // les voies choisies, additionnées, AVANT le gain d'entrée (le son tel que la carte son l'envoie)
let gainEntree = null;
let analyseurBrut = null;  // mesure le niveau AVANT le gain : c'est là qu'on voit si la carte son sature
let analyseur = null;
let enregistreur = null;  // le nœud AudioWorklet
let monitor = null;       // la chaîne du retour casque
let workletCharge = false;
let capture = null;       // l'enregistrement en cours : { morceaux, tempsDebut, … }

export function microOuvert() {
  return flux !== null;
}

/**
 * Ouvre le micro (le navigateur demande l'autorisation la première fois).
 * Renvoie { ok: true, nom, nouveau } si tout va bien, sinon { ok: false, message } (un message clair).
 * nouveau = true : ce micro n'a jamais été testé alors qu'un autre l'a été (voir microNouveau()).
 */
export async function ouvrirMicro(appareil = reglagesMicro.appareil) {
  const ctx = obtenirContexte();
  if (ctx.state === 'suspended') await ctx.resume();
  fermerMicro();
  const ancienAppareil = reglagesMicro.appareil; // le micro d'avant (pour ranger ses réglages)
  if (!navigator.mediaDevices?.getUserMedia) {
    return { ok: false, message: 'Ton navigateur ne permet pas d\'utiliser le micro. Utilise Chrome ou Edge, à l\'adresse http://localhost.' };
  }
  try {
    flux = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: appareil ? { exact: appareil } : undefined,
        // On coupe les "améliorations" du navigateur : elles abîment la voix chantée
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        // On demande 2 voies si le micro en a 2. Avec "channelCount: 1", le navigateur
        // mélange lui-même les 2 entrées d'une carte son AVANT qu'on les voie (on reçoit
        // une seule voie) : on ne pourrait plus choisir l'entrée 1 ou 2.
        // "ideal" = "si possible" : un micro à 1 voie reste accepté.
        channelCount: { ideal: 2 },
      },
    });
  } catch (erreur) {
    flux = null;
    if (appareil && erreur.name === 'OverconstrainedError') return ouvrirMicro(null); // micro débranché : on prend celui par défaut
    const messages = {
      NotAllowedError: 'Tu as refusé l\'accès au micro. Clique sur le cadenas à gauche de l\'adresse, autorise le micro, puis recharge la page.',
      NotFoundError: 'Aucun micro trouvé. Branche ton micro USB (ou ton casque-micro) puis réessaie.',
      NotReadableError: 'Le micro est déjà utilisé par un autre logiciel (Discord, Teams…). Ferme-le puis réessaie.',
    };
    return { ok: false, message: messages[erreur.name] ?? `Impossible d'ouvrir le micro (${erreur.message}).` };
  }

  if (!workletCharge) {
    await ctx.audioWorklet.addModule(new URL('./worklets/enregistreur-worklet.js', import.meta.url));
    await chargerWorkletAutotune(ctx);
    await preparerEffets(ctx); // le compresseur pro (sans retard) pour le retour casque
    workletCharge = true;
  }

  // Le micro ouvert : on charge SES réglages (gain, latence, entrée…) avant de câbler
  const piste = flux.getAudioTracks()[0];
  const infosPiste = piste?.getSettings() ?? {};
  const cle = cleMicro(piste?.label, infosPiste.deviceId);
  if (cle !== cleActive) {
    await chargerReglagesDuMicro(cle, ancienAppareil);
    cleActive = cle;
  }
  if (!ENTREES_POSSIBLES.includes(reglagesMicro.entree)) reglagesMicro.entree = 'auto';
  if (!MODES_RETOUR.includes(reglagesMicro.retour)) reglagesMicro.retour = 'effets';
  // Le bouton "Retour casque" en haut de l'écran suit le réglage de CE micro
  window.dispatchEvent(new CustomEvent('karter:retour-change'));
  if (!flux) return { ok: false, message: 'Le micro a été fermé pendant son ouverture. Réessaie.' };
  // Combien de voies le navigateur nous donne vraiment (null : il ne le dit pas)
  voiesAnnoncees = typeof infosPiste.channelCount === 'number' ? infosPiste.channelCount : null;

  source = ctx.createMediaStreamSource(flux);
  // UNE SEULE VOIE, au centre. Une carte son comme le MiniFuse 2 envoie 2 voies
  // (entrée 1 = gauche, entrée 2 = droite) : un micro branché sur l'entrée 1
  // n'arriverait alors que dans l'oreille gauche. On sépare donc les 2 voies,
  // on garde celle(s) qui sert(vent) (voir choisirEntree), puis on les réunit en une seule :
  // le micro est ensuite entendu des deux côtés.
  // ("discrete" : un micro à 1 voie arrive sur la voie 1, la voie 2 reste vide.)
  diviseurEntree = ctx.createChannelSplitter(2);
  diviseurEntree.channelInterpretation = 'discrete';
  gainsVoies = [0, 1].map(() => {
    const g = ctx.createGain();
    g.channelCount = 1;
    g.channelCountMode = 'explicit';
    return g;
  });
  analyseursVoies = [0, 1].map(() => {
    const a = ctx.createAnalyser();
    a.fftSize = 2048;
    return a;
  });
  sommeEntree = ctx.createGain();
  sommeEntree.channelCount = 1;
  sommeEntree.channelCountMode = 'explicit';
  gainEntree = ctx.createGain();
  gainEntree.channelCount = 1;
  gainEntree.channelCountMode = 'explicit';
  gainEntree.gain.value = reglagesMicro.gain;
  analyseurBrut = ctx.createAnalyser();
  analyseurBrut.fftSize = 2048;
  analyseur = ctx.createAnalyser();
  analyseur.fftSize = 2048;
  enregistreur = new AudioWorkletNode(ctx, 'karter-enregistreur', { numberOfInputs: 1, numberOfOutputs: 0 });

  source.connect(diviseurEntree);
  for (const voie of [0, 1]) {
    diviseurEntree.connect(analyseursVoies[voie], voie); // le niveau de l'entrée, pour voir où est le micro
    diviseurEntree.connect(gainsVoies[voie], voie);      // l'interrupteur de l'entrée
    gainsVoies[voie].connect(sommeEntree);               // les entrées gardées sont additionnées
  }
  sommeEntree.connect(analyseurBrut);
  sommeEntree.connect(gainEntree);
  gainEntree.connect(analyseur);
  gainEntree.connect(enregistreur);
  enregistreur.port.onmessage = (e) => recevoirCapture(e.data);

  // Les interrupteurs d'entrée, tout de suite (pas de fondu à l'ouverture)
  detection = { voies: null, raison: null };
  appliquerEntree(true);
  if (modeEntree() === 'auto' && voiesAnnoncees !== 1) lancerDetection();

  creerMonitor(ctx);
  // "ended" : le micro a disparu (débranché, coupé par le système). main.js réagit.
  piste?.addEventListener('ended', () => window.dispatchEvent(new CustomEvent('karter:micro-perdu')));
  // On retient le micro utilisé (et on range ses réglages dans le carnet)
  reglagesMicro.appareil = infosPiste.deviceId ?? null;
  sauverReglagesMicro();
  return { ok: true, nom: piste?.label || 'Micro', nouveau: microNouveau() };
}

export function fermerMicro() {
  arreterDetection();
  flux?.getTracks().forEach((t) => t.stop());
  try {
    source?.disconnect(); diviseurEntree?.disconnect(); sommeEntree?.disconnect(); gainEntree?.disconnect();
    gainsVoies?.forEach((g) => g.disconnect());
  } catch { /* rien */ }
  if (monitor) { monitor.sortie.disconnect(); monitor = null; }
  flux = source = diviseurEntree = sommeEntree = gainEntree = analyseurBrut = analyseur = enregistreur = null;
  gainsVoies = analyseursVoies = voiesAnnoncees = null;
}

/* ------------------- Choix de l'entrée (carte son à 2 entrées) ------------------- */

/*
   Une carte son à 2 entrées (ex. MiniFuse 2) envoie 2 voies : entrée 1 et entrée 2.
   Les additionner toutes les deux a deux défauts :
    - le micro est sur l'entrée 1, l'entrée 2 est vide → on ajoute le souffle de l'entrée vide ;
    - certains micros USB envoient le MÊME son sur les 2 voies → l'addition DOUBLE le niveau.
   D'où le réglage reglagesMicro.entree :
    '1' / '2'   : on ne garde que cette entrée ;
    'les-deux'  : on additionne (2 micros, un sur chaque entrée) ;
    'auto'      : KARTER écoute ~0,5 s de son et décide tout seul (voir ecouterVoies).
*/

const SEUIL_SIGNAL = 0.01;   // en dessous (−40 dB), c'est du silence ou du souffle : on n'en tire rien
const TICS_A_ECOUTER = 10;   // 10 relevés de ~43 ms, pris toutes les 50 ms ≈ 0,5 s de vrai son
let minuterieDetection = null;
let ecoute = null;           // les sommes accumulées pendant l'écoute
let detection = { voies: null, raison: null }; // ce que l'écoute a trouvé

/** Le mode utilisé pour de vrai : un micro à 1 voie (ou inconnu) ne peut pas être réglé à la main. */
function modeEntree() {
  if (voiesAnnoncees === 1) return '1';
  if (voiesAnnoncees === null) return 'auto'; // on ne sait pas combien il y a de voies : on écoute
  return ENTREES_POSSIBLES.includes(reglagesMicro.entree) ? reglagesMicro.entree : 'auto';
}

/** Les voies réellement gardées : '1', '2' ou 'les-deux'. */
function voiesUtilisees() {
  const mode = modeEntree();
  if (mode !== 'auto') return mode;
  // Automatique : ce que l'écoute a trouvé, sinon ce qu'elle avait trouvé la dernière fois pour
  // ce micro, sinon l'entrée 1. (Pas "les deux" en attendant : ça doublerait le niveau d'un
  // micro USB à 2 voies identiques le temps de la détection.)
  return detection.voies ?? reglagesMicro.micros[cleActive]?.voieAuto ?? '1';
}

/** Ouvre / ferme les interrupteurs d'entrée. immediat = sans petit fondu. */
function appliquerEntree(immediat = false) {
  if (!gainsVoies) return;
  const voies = voiesUtilisees();
  const valeurs = [voies === '2' ? 0 : 1, voies === '1' ? 0 : 1];
  const t = obtenirContexte().currentTime;
  gainsVoies.forEach((g, i) => {
    if (immediat) g.gain.value = valeurs[i];
    else g.gain.setTargetAtTime(valeurs[i], t, 0.02); // petit fondu : pas de "clic"
  });
}

function lancerDetection() {
  arreterDetection();
  detection = { voies: null, raison: null };
  ecoute = { tics: 0, energie1: 0, energie2: 0, produit: 0 };
  minuterieDetection = setInterval(ecouterVoies, 50);
}

function arreterDetection() {
  clearInterval(minuterieDetection);
  minuterieDetection = null;
}

/**
 * Un relevé des 2 voies. On n'apprend que quand il y a du son (quelqu'un parle).
 * Au bout de ~0,5 s de son, on compare les voies :
 *  - une voie bien plus faible que l'autre (−20 dB) → elle est vide : on garde la forte ;
 *  - les 2 voies "se ressemblent" (même son, même s'il est plus fort d'un côté) → une seule suffit ;
 *  - sinon (2 sons différents, ex. 2 micros) → les deux.
 * Une fois décidé, on ne change plus (jusqu'à la prochaine ouverture ou un nouveau choix) :
 * le son ne doit pas basculer d'une entrée à l'autre en pleine prise.
 */
function ecouterVoies() {
  if (!analyseursVoies || !ecoute) return;
  const [a, b] = analyseursVoies.map((noeud) => {
    const echantillons = new Float32Array(noeud.fftSize);
    noeud.getFloatTimeDomainData(echantillons);
    return echantillons;
  });
  let e1 = 0, e2 = 0, produit = 0;
  for (let i = 0; i < a.length; i++) {
    e1 += a[i] * a[i];
    e2 += b[i] * b[i];
    produit += a[i] * b[i];
  }
  if (Math.sqrt(Math.max(e1, e2) / a.length) < SEUIL_SIGNAL) return; // silence : on attend
  ecoute.energie1 += e1;
  ecoute.energie2 += e2;
  ecoute.produit += produit;
  ecoute.tics++;
  if (ecoute.tics < TICS_A_ECOUTER) return;

  // Assez écouté : on décide
  arreterDetection();
  const { energie1, energie2 } = ecoute;
  const forte = energie1 >= energie2 ? '1' : '2';
  const faible = Math.min(energie1, energie2);
  // La "ressemblance" (corrélation) : 1 = même son, 0 = sons sans rapport, −1 = même son inversé
  const ressemblance = ecoute.produit / Math.sqrt(energie1 * energie2 || 1e-12);
  if (faible < Math.max(energie1, energie2) * 0.01) detection = { voies: forte, raison: 'une-seule' };
  else if (Math.abs(ressemblance) > 0.95) detection = { voies: forte, raison: 'identiques' };
  else detection = { voies: 'les-deux', raison: 'differentes' };
  ecoute = null;

  // On s'en souvient pour ce micro : la prochaine fois, on partira directement de là
  if (cleActive) {
    reglagesMicro.micros[cleActive] = { ...reglagesMicro.micros[cleActive], voieAuto: detection.voies };
    sauverReglagesMicro();
  }
  appliquerEntree();
}

/** Combien de voies a le micro ouvert : 2 seulement si le navigateur l'annonce (sinon 1). */
export function nombreVoiesMicro() {
  return voiesAnnoncees === 2 ? 2 : 1;
}

/**
 * Choisit l'entrée : 'auto', '1', '2' ou 'les-deux'. S'applique tout de suite,
 * sans rouvrir le micro (on bouge juste les interrupteurs), et c'est mémorisé pour ce micro.
 */
export function choisirEntree(mode) {
  reglagesMicro.entree = ENTREES_POSSIBLES.includes(mode) ? mode : 'auto';
  sauverReglagesMicro();
  if (modeEntree() === 'auto' && gainsVoies) lancerDetection();
  else arreterDetection();
  appliquerEntree();
}

/**
 * Où en est l'entrée, pour l'afficher :
 * { mode, voies: '1' | '2' | 'les-deux', enEcoute, raison: 'une-seule' | 'identiques' | 'differentes' | null }
 * enEcoute = true : en mode automatique, KARTER attend encore du son pour décider.
 */
export function etatEntree() {
  return {
    mode: modeEntree(),
    voies: voiesUtilisees(),
    enEcoute: minuterieDetection !== null,
    raison: detection.raison,
  };
}

/** Le niveau (pic, entre 0 et 1) de chaque entrée, AVANT tout réglage : [entrée 1, entrée 2]. */
export function niveauxVoiesMicro() {
  if (!analyseursVoies) return [0, 0];
  return analyseursVoies.map(picAnalyseur);
}

/** La liste des micros branchés (les noms n'apparaissent qu'après l'autorisation). */
export async function listerMicros() {
  const appareils = await navigator.mediaDevices.enumerateDevices();
  return appareils
    // Windows range le même micro une 2e fois sous "Communications" : on enlève ce doublon
    .filter((a) => a.kind === 'audioinput' && a.deviceId !== 'communications')
    .map((a, i) => ({ id: a.deviceId, nom: a.label || `Micro ${i + 1}` }));
}

/** Le nom du micro ouvert (vide si aucun). */
export function nomMicro() {
  return flux?.getAudioTracks()[0]?.label ?? '';
}

/**
 * Un micro ou casque Bluetooth ? À éviter pour enregistrer : gros retard
 * (souvent plus de 150 ms) et son "téléphone" dès que le micro du casque est utilisé.
 */
export function estBluetooth(nom) {
  return /bluetooth|hands[- ]?free|mains[- ]libres|airpods|\bbuds\b/i.test(nom ?? '');
}

export function reglerGain(gain) {
  reglagesMicro.gain = gain;
  if (gainEntree) gainEntree.gain.setTargetAtTime(gain, obtenirContexte().currentTime, 0.02);
  sauverReglagesMicro();
}

/** Niveau actuel (pic) entre 0 et 1, APRÈS le gain d'entrée. */
export function niveauMicro() {
  return picAnalyseur(analyseur);
}

/**
 * Niveau actuel (pic) entre 0 et 1, AVANT le gain d'entrée : ce que la carte son envoie vraiment.
 * C'est lui qu'il faut regarder pour régler le gain et pour savoir si le micro sature à la source.
 */
export function niveauBrutMicro() {
  return picAnalyseur(analyseurBrut);
}

/**
 * Niveau MOYEN actuel (dit "RMS"), avant le gain d'entrée. Le pic mesure le point le plus fort ;
 * la moyenne mesure le "fond" du son : c'est elle qu'on utilise pour le bruit de la pièce.
 */
export function moyenneBruteMicro() {
  if (!analyseurBrut) return 0;
  const echantillons = new Float32Array(analyseurBrut.fftSize);
  analyseurBrut.getFloatTimeDomainData(echantillons);
  let somme = 0;
  for (const v of echantillons) somme += v * v;
  return Math.sqrt(somme / echantillons.length);
}

function picAnalyseur(noeud) {
  if (!noeud) return 0;
  const echantillons = new Float32Array(noeud.fftSize);
  noeud.getFloatTimeDomainData(echantillons);
  let pic = 0;
  for (const v of echantillons) pic = Math.max(pic, Math.abs(v));
  return Math.min(1, pic);
}

/**
 * Latence totale estimée (en secondes) entre "j'entends le son" et "le micro l'a capté".
 * = latence de sortie (carte son → casque) + latence d'entrée (micro → carte son) + réglage manuel.
 */
export function latenceTotale() {
  const ctx = obtenirContexte();
  const sortie = (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
  const entree = flux?.getAudioTracks()[0]?.getSettings().latency ?? 0.01;
  return Math.max(0, sortie + entree + reglagesMicro.latenceManuelleMs / 1000);
}

/* ---------------------------- Capture ---------------------------- */

export function demarrerCapture() {
  // Seuil de saturation. Le son capté est déjà multiplié par le gain d'entrée :
  //  - gain < 1 : une carte son qui sature plafonne à "gain" (ex. 0,5), pas à 1 → on abaisse le seuil ;
  //  - gain ≥ 1 : c'est le son amplifié qui ne doit pas toucher le maximum.
  const seuilSaturation = 0.99 * Math.min(1, reglagesMicro.gain);
  capture = { morceaux: [], tempsDebut: null, pic: 0, saturations: 0, seuilSaturation, fin: null };
  enregistreur.port.postMessage('demarrer');
}

/** Arrête la capture et renvoie { echantillons: Float32Array, tempsDebut, saturations }. */
export function arreterCapture() {
  return new Promise((resoudre) => {
    capture.fin = () => {
      const total = capture.morceaux.reduce((s, m) => s + m.length, 0);
      const echantillons = new Float32Array(total);
      let i = 0;
      for (const m of capture.morceaux) { echantillons.set(m, i); i += m.length; }
      const resultat = { echantillons, tempsDebut: capture.tempsDebut, saturations: capture.saturations };
      capture = null;
      resoudre(resultat);
    };
    enregistreur.port.postMessage('arreter');
  });
}

function recevoirCapture(message) {
  if (!capture) return;
  if (message.type === 'debut') capture.tempsDebut = message.temps;
  if (message.type === 'donnees') {
    capture.morceaux.push(message.donnees);
    // On compte les moments où le son sature (touche le maximum)
    for (const v of message.donnees) if (Math.abs(v) >= capture.seuilSaturation) { capture.saturations++; break; }
  }
  if (message.type === 'fini') capture.fin?.();
}

/* ------------------------- Retour casque ------------------------- */

let fabriqueAutotune = null;
async function chargerWorkletAutotune(ctx) {
  try {
    await ctx.audioWorklet.addModule(new URL('./worklets/autotune-worklet.js', import.meta.url));
    fabriqueAutotune = () => new AudioWorkletNode(ctx, 'karter-autotune', { outputChannelCount: [1] });
  } catch {
    fabriqueAutotune = null; // pas d'autotune en direct (le reste marche quand même)
  }
}

function creerMonitor(ctx) {
  const chaine = creerChainePiste(ctx);
  const sortie = ctx.createGain();
  sortie.gain.value = 0; // coupé par défaut
  const bus = creerBusEffets(ctx, sortie);
  chaine.sortie.connect(sortie);
  chaine.brancherBus(bus);
  sortie.connect(obtenirSortie());

  // Un aiguillage autour du compresseur : celui du navigateur retarde le son de 6 ms (voir retardCompresseurMs).
  // Quand il ne sert à rien (effet éteint) ou en retour "rapide", la voix passe à côté.
  const n = chaine.noeuds;
  n.distSec.disconnect(n.compresseur);
  n.distHumide.disconnect(n.compresseur);
  const avantComp = ctx.createGain();
  const viaComp = ctx.createGain();
  const sautComp = ctx.createGain();
  sautComp.gain.value = 0;
  n.distSec.connect(avantComp);
  n.distHumide.connect(avantComp);
  avantComp.connect(viaComp).connect(n.compresseur);
  avantComp.connect(sautComp).connect(n.compensation);

  const autotune = fabriqueAutotune ? fabriqueAutotune() : null;
  const direct = ctx.createGain();
  const viaAutotune = ctx.createGain();
  gainEntree.connect(direct).connect(chaine.entree);
  if (autotune) gainEntree.connect(autotune).connect(viaAutotune).connect(chaine.entree);
  const analyseur = creerAnalyseur(ctx); // pour voir sa voix en direct dans l'égaliseur
  chaine.noeuds.aigus.connect(analyseur);
  monitor = { chaine, sortie, bus, autotune, direct, viaAutotune, analyseur, viaComp, sautComp };
}

/**
 * Ce que le retour casque fait passer pour cette piste, selon le mode choisi.
 * @returns {{ compresseur: boolean, module: boolean, autotune: boolean }}
 *   module = l'autotune et/ou le vocodeur en direct (le petit module qui retarde un peu le son)
 */
function cheminRetour(piste) {
  const rapide = reglagesMicro.retour === 'rapide';
  const autotune = Boolean(fabriqueAutotune && !rapide && piste?.autotune.actif && piste.autotune.direct);
  const vocodeur = Boolean(fabriqueAutotune && !rapide && piste?.effets.vocodeur?.actif);
  return { compresseur: Boolean(!rapide && piste?.effets.compresseur.actif), module: autotune || vocodeur, autotune };
}

/**
 * Le retard avec lequel tu t'entends dans le casque, en millisecondes.
 * = l'aller-retour de la carte son (mesuré à l'étape "Latence" du test, sinon estimé
 *   par le navigateur) + ce qu'ajoutent les effets du retour.
 * @returns {{ ms: number, carteSon: number, effets: number, mesure: boolean }}
 */
export function retardRetour(piste) {
  const carteSon = Math.round(latenceTotale() * 1000);
  const c = cheminRetour(piste);
  const effets = (c.compresseur ? retardCompresseurMs() : 0) + (c.module ? RETARD_AUTOTUNE_MS : 0);
  return { ms: carteSon + effets, carteSon, effets, mesure: Boolean(reglagesMicro.bilan?.latenceMs) };
}

/** Change la façon de s'écouter ('effets', 'rapide' ou 'coupe'), pour le micro ouvert. */
export function choisirModeRetour(mode) {
  if (!MODES_RETOUR.includes(mode)) return;
  if (mode === 'coupe' && reglagesMicro.retour !== 'coupe') reglagesMicro.retourAvant = reglagesMicro.retour;
  reglagesMicro.retour = mode;
  sauverReglagesMicro();
  window.dispatchEvent(new CustomEvent('karter:retour-change'));
  // Si on est en train de s'écouter, le changement s'entend tout de suite
  if (retour.actif || mode === 'coupe') reglerRetour(mode !== 'coupe', pisteParId(retour.pisteId));
}

/** Le bouton "Retour casque" : coupe, ou rallume dans le mode d'avant. */
export function basculerRetour() {
  choisirModeRetour(reglagesMicro.retour === 'coupe' ? (reglagesMicro.retourAvant || 'effets') : 'coupe');
}

/**
 * Active / coupe le retour casque et applique les réglages de la piste.
 * @param {boolean} actif
 * @param {object|null} piste  la piste armée (pour ses effets et son autotune)
 */
let retour = { actif: false, pisteId: null }; // pour suivre les réglages pendant qu'on s'écoute

export function reglerRetour(actif, piste) {
  // Retour "coupé" (écoute directe de la carte son) : KARTER ne renvoie jamais la voix
  if (reglagesMicro.retour === 'coupe') actif = false;
  retour = { actif, pisteId: piste?.id ?? retour.pisteId };
  if (!monitor) return;
  const ctx = obtenirContexte();
  if (piste) {
    monitor.chaine.reglerTempo(etat.projet.bpm);
    monitor.chaine.appliquer(piste, 1);
    // Ce qui passe dans le retour (en mode "rapide" : ni compresseur ni module autotune / vocodeur)
    const chemin = cheminRetour(piste);
    const autotuneDirect = chemin.autotune;
    const voc = piste.effets.vocodeur;
    const vocodeurDirect = chemin.module && Boolean(voc?.actif);
    const viaModule = chemin.module;
    monitor.direct.gain.setTargetAtTime(viaModule ? 0 : 1, ctx.currentTime, 0.02);
    monitor.viaAutotune.gain.setTargetAtTime(viaModule ? 1 : 0, ctx.currentTime, 0.02);
    monitor.viaComp.gain.setTargetAtTime(chemin.compresseur ? 1 : 0, ctx.currentTime, 0.02);
    monitor.sautComp.gain.setTargetAtTime(chemin.compresseur ? 0 : 1, ctx.currentTime, 0.02);
    // Sans compresseur, pas de "rattrapage" de volume : sinon la voix serait trop forte dans le casque
    if (!chemin.compresseur) monitor.chaine.noeuds.compensation.gain.setTargetAtTime(1, ctx.currentTime, 0.02);
    monitor.autotune?.port.postMessage({
      racine: etat.projet.tonalite.racine,
      mode: etat.projet.tonalite.mode,
      vitesse: piste.autotune.vitesse,
      intensite: piste.autotune.intensite,
      flex: piste.autotune.flex ?? 0,
      actif: autotuneDirect,
      vocodeur: vocodeurDirect ? { actif: true, valeur: voc.valeur, style: voc.style } : null,
      demiTons: piste.effets.pitch.actif ? piste.effets.pitch.demiTons : 0,
    });
  }
  monitor.sortie.gain.setTargetAtTime(actif ? 1 : 0, ctx.currentTime, 0.03);
  publierAnalyseurRetour(actif ? retour.pisteId : null, actif ? monitor.analyseur : null);
}

// Si tu changes un effet pendant que tu t'écoutes dans le casque, le retour suit tout de suite
surChangement((type) => {
  if (type !== 'projet' || !retour.actif || !monitor) return;
  const piste = pisteParId(retour.pisteId);
  if (piste) reglerRetour(true, piste);
});
