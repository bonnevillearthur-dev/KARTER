/* =====================================================================
   micro.js — le micro : ouverture, niveau, capture et retour casque
   ---------------------------------------------------------------------
   Câblage :

   micro → gain d'entrée ─┬─► analyseur (pour le vumètre)
                          ├─► enregistreur (le son BRUT est enregistré, sans effets)
                          └─► [autotune en direct] → effets de la piste → retour casque → sortie

   On enregistre la voix "sèche" : les effets sont appliqués ensuite,
   et on peut donc les changer à tout moment sans réenregistrer.
   ===================================================================== */

import { obtenirContexte, obtenirSortie } from './moteur.js';
import { creerChainePiste, creerBusEffets } from './graphe.js';
import { creerAnalyseur, publierAnalyseurRetour } from './spectre.js';
import { etat, surChangement, pisteParId } from '../etat/etat.js';

const CLE_REGLAGES = 'karter-reglages-micro';

/** Réglages du micro, gardés dans le navigateur d'une session à l'autre. */
export const reglagesMicro = (() => {
  const defaut = { appareil: null, gain: 1, latenceManuelleMs: 0, teste: false };
  try {
    return { ...defaut, ...JSON.parse(localStorage.getItem(CLE_REGLAGES) || '{}') };
  } catch {
    return defaut;
  }
})();

export function sauverReglagesMicro() {
  try { localStorage.setItem(CLE_REGLAGES, JSON.stringify(reglagesMicro)); } catch { /* navigation privée : tant pis */ }
}

let flux = null;          // le flux du micro (MediaStream)
let source = null;
let diviseurEntree = null; // sépare les voies gauche / droite de l'entrée pour les additionner
let sommeEntree = null;    // les voies additionnées, AVANT le gain d'entrée (le son tel que la carte son l'envoie)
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
 * Renvoie true si tout va bien, sinon un message d'erreur clair.
 */
export async function ouvrirMicro(appareil = reglagesMicro.appareil) {
  const ctx = obtenirContexte();
  if (ctx.state === 'suspended') await ctx.resume();
  fermerMicro();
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
        channelCount: 1,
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
    workletCharge = true;
  }

  source = ctx.createMediaStreamSource(flux);
  // UNE SEULE VOIE, au centre. Une carte son comme le MiniFuse 2 envoie 2 voies
  // (entrée 1 = gauche, entrée 2 = droite) : un micro branché sur l'entrée 1
  // n'arriverait alors que dans l'oreille gauche. On additionne donc les voies
  // en une seule : le micro est ensuite entendu des deux côtés.
  // ("discrete" : un micro mono reste mono, son niveau ne double pas.)
  diviseurEntree = ctx.createChannelSplitter(2);
  diviseurEntree.channelInterpretation = 'discrete';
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
  diviseurEntree.connect(sommeEntree, 0); // voie gauche  ┐ additionnées
  diviseurEntree.connect(sommeEntree, 1); // voie droite  ┘ en une seule voie
  sommeEntree.connect(analyseurBrut);
  sommeEntree.connect(gainEntree);
  gainEntree.connect(analyseur);
  gainEntree.connect(enregistreur);
  enregistreur.port.onmessage = (e) => recevoirCapture(e.data);

  creerMonitor(ctx);
  // On retient le micro utilisé
  const piste = flux.getAudioTracks()[0];
  // "ended" : le micro a disparu (débranché, coupé par le système). main.js réagit.
  piste?.addEventListener('ended', () => window.dispatchEvent(new CustomEvent('karter:micro-perdu')));
  reglagesMicro.appareil = piste?.getSettings().deviceId ?? null;
  sauverReglagesMicro();
  return { ok: true, nom: piste?.label || 'Micro' };
}

export function fermerMicro() {
  flux?.getTracks().forEach((t) => t.stop());
  try { source?.disconnect(); diviseurEntree?.disconnect(); sommeEntree?.disconnect(); gainEntree?.disconnect(); } catch { /* rien */ }
  if (monitor) { monitor.sortie.disconnect(); monitor = null; }
  flux = source = diviseurEntree = sommeEntree = gainEntree = analyseurBrut = analyseur = enregistreur = null;
}

/** La liste des micros branchés (les noms n'apparaissent qu'après l'autorisation). */
export async function listerMicros() {
  const appareils = await navigator.mediaDevices.enumerateDevices();
  return appareils.filter((a) => a.kind === 'audioinput').map((a, i) => ({ id: a.deviceId, nom: a.label || `Micro ${i + 1}` }));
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

  const autotune = fabriqueAutotune ? fabriqueAutotune() : null;
  const direct = ctx.createGain();
  const viaAutotune = ctx.createGain();
  gainEntree.connect(direct).connect(chaine.entree);
  if (autotune) gainEntree.connect(autotune).connect(viaAutotune).connect(chaine.entree);
  const analyseur = creerAnalyseur(ctx); // pour voir sa voix en direct dans l'égaliseur
  chaine.noeuds.aigus.connect(analyseur);
  monitor = { chaine, sortie, bus, autotune, direct, viaAutotune, analyseur };
}

/**
 * Active / coupe le retour casque et applique les réglages de la piste.
 * @param {boolean} actif
 * @param {object|null} piste  la piste armée (pour ses effets et son autotune)
 */
let retour = { actif: false, pisteId: null }; // pour suivre les réglages pendant qu'on s'écoute

export function reglerRetour(actif, piste) {
  retour = { actif, pisteId: piste?.id ?? retour.pisteId };
  if (!monitor) return;
  const ctx = obtenirContexte();
  if (piste) {
    monitor.chaine.reglerTempo(etat.projet.bpm);
    monitor.chaine.appliquer(piste, 1);
    const autotuneDirect = Boolean(monitor.autotune && piste.autotune.actif && piste.autotune.direct);
    // Le vocodeur s'entend aussi en direct (même petit module que l'autotune)
    const voc = piste.effets.vocodeur;
    const vocodeurDirect = Boolean(monitor.autotune && voc?.actif);
    const viaModule = autotuneDirect || vocodeurDirect;
    monitor.direct.gain.setTargetAtTime(viaModule ? 0 : 1, ctx.currentTime, 0.02);
    monitor.viaAutotune.gain.setTargetAtTime(viaModule ? 1 : 0, ctx.currentTime, 0.02);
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
