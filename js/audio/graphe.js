/* =====================================================================
   graphe.js — le câblage complet du studio
   ---------------------------------------------------------------------
   Ce fichier construit le "graphe audio" d'un projet : tous les câbles
   entre les sons, les effets et la sortie. Il sert pour :
     - la lecture en temps réel (avec l'AudioContext normal) ;
     - l'export (avec un OfflineAudioContext, qui calcule plus vite que
       le temps réel, sans rien jouer dans les haut-parleurs).

   Schéma pour UNE piste de voix :

   [morceaux de voix] → égaliseur (graves, médiums, aigus) → distorsion/radio
        → compresseur → panoramique → volume → automation ──┬──► groupe ou master
                                                             ├──► envoi réverb ──► [réverb commune]
                                                             └──► envoi écho   ──► [écho commun]

   Le MASTER (tout le morceau) :
   [pistes + instru + réverb + écho] → égaliseur master → compresseur master
        → mastering (compression + limiteur) → volume général → sortie
   ===================================================================== */

import { pisteAudible, priseActive, dureeTemps } from '../etat/projet.js';
import { BANDES_EQ, gainBande, frequenceCoupeBas } from './bandes-eq.js';

const LISSAGE = 0.02; // les réglages changent en 20 ms : évite les "clics" quand on tourne un bouton

/* ------------------------------------------------------------------ */
/*                Conversions : réglages simples → valeurs audio        */
/* ------------------------------------------------------------------ */

/** Intensité 0-100 du compresseur → réglages techniques. */
export function parametresCompresseur(valeur) {
  const v = valeur / 100;
  const seuil = -6 - v * 30;        // de -6 dB à -36 dB : plus c'est bas, plus ça compresse
  const ratio = 1.5 + v * 8.5;      // de 1,5:1 à 10:1
  // On remonte le volume pour compenser ce que la compression a enlevé ("gain de compensation")
  const compensationDb = -seuil * (1 - 1 / ratio) * 0.45;
  return { seuil, ratio, compensation: Math.pow(10, compensationDb / 20) };
}

/** Courbe de saturation : plus "quantite" est grand, plus le son est écrasé. */
function courbeDistorsion(quantite) {
  const k = 1 + quantite * 0.5;
  const n = 2048;
  const courbe = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    courbe[i] = ((1 + k) * x) / (1 + k * Math.abs(x)) / (1 + k * 0.05);
  }
  return courbe;
}

/** Réponse de réverb synthétique : un bruit qui s'éteint doucement (comme l'écho d'une pièce). */
const cacheReverb = new Map();
function reponseReverb(ctx) {
  const sr = ctx.sampleRate;
  if (!cacheReverb.has(sr)) {
    const duree = 2.2;
    const n = Math.floor(sr * duree);
    const canaux = [new Float32Array(n), new Float32Array(n)];
    let graine = 12345;
    const hasard = () => { graine = (graine * 16807) % 2147483647; return graine / 2147483647 * 2 - 1; };
    for (const canal of canaux) {
      let filtre = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const enveloppe = Math.pow(1 - t / duree, 2) * Math.exp(-t * 2.5);
        // Petit filtre passe-bas qui se ferme avec le temps : la queue de réverb est plus sombre
        const lissage = 0.25 + 0.6 * (t / duree);
        filtre = filtre * lissage + hasard() * (1 - lissage);
        canal[i] = filtre * enveloppe * (t < 0.008 ? t / 0.008 : 1);
      }
    }
    cacheReverb.set(sr, canaux);
  }
  const canaux = cacheReverb.get(sr);
  const buffer = ctx.createBuffer(2, canaux[0].length, sr);
  buffer.copyToChannel(canaux[0], 0);
  buffer.copyToChannel(canaux[1], 1);
  return buffer;
}

/** Valeur d'une courbe d'automation à l'instant t (interpolation linéaire entre les points). */
export function valeurAutomation(points, t) {
  if (!points.length) return null;
  if (t <= points[0].t) return points[0].v;
  for (let i = 1; i < points.length; i++) {
    if (t <= points[i].t) {
      const a = points[i - 1], b = points[i];
      const f = (t - a.t) / Math.max(1e-6, b.t - a.t);
      return a.v + (b.v - a.v) * f;
    }
  }
  return points[points.length - 1].v;
}

/** Change un réglage audio en douceur (ou tout de suite si "immediat"). */
function reglerParam(param, valeur, ctx, immediat = false) {
  if (immediat) param.setValueAtTime(valeur, ctx.currentTime);
  else param.setTargetAtTime(valeur, ctx.currentTime, LISSAGE);
}
const regler = reglerParam;

/* ------------------------------------------------------------------ */
/*                       La chaîne d'effets d'une piste                */
/* ------------------------------------------------------------------ */

/**
 * Crée les effets "en temps réel" d'une piste. Renvoie l'entrée, la sortie
 * et une fonction pour mettre à jour les réglages sans tout reconstruire.
 * Utilisé par le lecteur, par l'export et par le retour casque.
 */
export function creerChainePiste(ctx) {
  const n = {
    entree: ctx.createGain(),
    coupeBas: ctx.createBiquadFilter(),
    graves: ctx.createBiquadFilter(),
    corps: ctx.createBiquadFilter(),
    mediums: ctx.createBiquadFilter(),
    presence: ctx.createBiquadFilter(),
    aigus: ctx.createBiquadFilter(),
    distSec: ctx.createGain(),
    distSaturation: ctx.createWaveShaper(),
    distPasseHaut: ctx.createBiquadFilter(),
    distPasseBas: ctx.createBiquadFilter(),
    distHumide: ctx.createGain(),
    compresseur: ctx.createDynamicsCompressor(),
    compensation: ctx.createGain(),
    pan: ctx.createStereoPanner(),
    volume: ctx.createGain(),
    autoVolume: ctx.createGain(),
    envoiReverb: ctx.createGain(),
    autoReverb: ctx.createGain(),
    envoiEcho: ctx.createGain(),
    autoEcho: ctx.createGain(),
  };
  // Égaliseur : les types, fréquences et Q viennent de bandes-eq.js (même définition que l'écran)
  n.coupeBas.type = 'highpass'; n.coupeBas.frequency.value = 10; n.coupeBas.Q.value = 0.7071;
  for (const b of BANDES_EQ) { n[b.cle].type = b.type; n[b.cle].frequency.value = b.f; n[b.cle].Q.value = b.q; }
  n.distSaturation.oversample = '4x';
  n.distPasseHaut.type = 'highpass';
  n.distPasseBas.type = 'lowpass';
  n.compresseur.attack.value = 0.005;
  n.compresseur.release.value = 0.15;
  n.compresseur.knee.value = 6;

  // Câblage
  n.entree.connect(n.coupeBas).connect(n.graves).connect(n.corps).connect(n.mediums).connect(n.presence).connect(n.aigus);
  n.aigus.connect(n.distSec).connect(n.compresseur);
  n.aigus.connect(n.distSaturation).connect(n.distPasseHaut).connect(n.distPasseBas).connect(n.distHumide).connect(n.compresseur);
  n.compresseur.connect(n.compensation).connect(n.pan).connect(n.volume).connect(n.autoVolume);
  n.autoVolume.connect(n.envoiReverb).connect(n.autoReverb);
  n.autoVolume.connect(n.envoiEcho).connect(n.autoEcho);

  let derniereDistorsion = null;

  /**
   * Applique les réglages de la piste.
   * @param {object} piste
   * @param {number} gainVolume  volume final (0 si la piste est muette)
   * @param {{ reverb: boolean, echo: boolean }} automations  les automations qui remplacent les réglages
   */
  function appliquer(piste, gainVolume, automations = {}, immediat = false) {
    const regler = (param, valeur) => reglerParam(param, valeur, ctx, immediat);
    const e = piste.effets;
    for (const b of BANDES_EQ) regler(n[b.cle].gain, gainBande(e.eq, b.cle));
    regler(n.coupeBas.frequency, frequenceCoupeBas(e.eq));

    // Distorsion : mélange "sec" (son normal) / "humide" (son saturé)
    const d = e.distorsion;
    const radio = d.mode === 'radio';
    if (d.actif) {
      const cle = `${d.valeur}-${d.mode}`;
      if (cle !== derniereDistorsion) {
        n.distSaturation.curve = courbeDistorsion(radio ? d.valeur * 0.4 : d.valeur);
        derniereDistorsion = cle;
      }
    }
    regler(n.distSec.gain, d.actif ? (radio ? 0 : 1 - d.valeur / 140) : 1, ctx);
    regler(n.distHumide.gain, d.actif ? (radio ? 1 : d.valeur / 120) : 0, ctx);
    // Effet "radio / téléphone" : on ne garde que les médiums (300 Hz - 3 kHz)
    regler(n.distPasseHaut.frequency, radio ? 300 + d.valeur * 4 : 20, ctx);
    regler(n.distPasseBas.frequency, radio ? 3400 - d.valeur * 10 : 20000, ctx);

    // Compresseur (désactivé = ratio 1:1, il ne fait plus rien)
    const c = parametresCompresseur(e.compresseur.valeur);
    regler(n.compresseur.threshold, e.compresseur.actif ? c.seuil : 0, ctx);
    regler(n.compresseur.ratio, e.compresseur.actif ? c.ratio : 1, ctx);
    regler(n.compensation.gain, e.compresseur.actif ? c.compensation : 1, ctx);

    regler(n.pan.pan, piste.pan, ctx);
    regler(n.volume.gain, gainVolume, ctx);
    regler(n.envoiReverb.gain, automations.reverb ? 1 : (e.reverb.actif ? (e.reverb.valeur / 100) * 0.8 : 0), ctx);
    regler(n.envoiEcho.gain, automations.echo ? 1 : (e.echo.actif ? (e.echo.valeur / 100) * 0.7 : 0), ctx);
  }

  return { noeuds: n, entree: n.entree, sortie: n.autoVolume, envoiReverb: n.autoReverb, envoiEcho: n.autoEcho, appliquer };
}

/** Réverb et écho communs (un seul de chaque, partagé par toutes les pistes : c'est plus léger). */
export function creerBusEffets(ctx, sortie, bpm) {
  const reverb = ctx.createConvolver();
  reverb.buffer = reponseReverb(ctx);
  const retourReverb = ctx.createGain();
  reverb.connect(retourReverb).connect(sortie);

  const entreeEcho = ctx.createGain();
  const delai = ctx.createDelay(4);
  const retourEcho = ctx.createGain();
  const filtreEcho = ctx.createBiquadFilter();
  const reinjection = ctx.createGain();
  filtreEcho.type = 'lowpass'; filtreEcho.frequency.value = 3500;
  reinjection.gain.value = 0.38;
  entreeEcho.connect(delai);
  delai.connect(filtreEcho).connect(reinjection).connect(delai); // la boucle de l'écho : chaque répétition est plus faible
  delai.connect(retourEcho).connect(sortie);

  function reglerTempo(nouveauBpm, immediat = false) {
    // Écho calé sur le tempo : une croche pointée (3/4 de temps), le réglage le plus utilisé en rap
    regler(delai.delayTime, (60 / nouveauBpm) * 0.75, ctx, immediat);
  }
  delai.delayTime.value = (60 / bpm) * 0.75;

  return { entreeReverb: reverb, entreeEcho, reglerTempo };
}

/* ------------------------------------------------------------------ */
/*                          Le graphe complet                          */
/* ------------------------------------------------------------------ */

/**
 * Construit et démarre le graphe d'un projet.
 * @param {BaseAudioContext} ctx
 * @param {AudioNode} destination
 * @param {object} projet
 * @param {{ instru: AudioBuffer|null, clip: Function, ducking: Float32Array|null }} sons
 * @param {{ position: number, heure: number, fin?: number, pistesSeules?: Set|null,
 *           avecInstru?: boolean, sansMaster?: boolean }} options
 */
export function construireGraphe(ctx, destination, projet, sons, options) {
  const { position, heure, fin = Infinity, pistesSeules = null, avecInstru = true, sansMaster = false } = options;
  const sources = [];

  /* ---------- Master ---------- */
  const m = {
    entree: ctx.createGain(),
    graves: ctx.createBiquadFilter(),
    mediums: ctx.createBiquadFilter(),
    aigus: ctx.createBiquadFilter(),
    compresseur: ctx.createDynamicsCompressor(),
    compensation: ctx.createGain(),
    masteringComp: ctx.createDynamicsCompressor(),
    masteringGain: ctx.createGain(),
    limiteur: ctx.createDynamicsCompressor(),
    volume: ctx.createGain(),
  };
  m.graves.type = 'lowshelf'; m.graves.frequency.value = 120;
  m.mediums.type = 'peaking'; m.mediums.frequency.value = 1000; m.mediums.Q.value = 0.7;
  m.aigus.type = 'highshelf'; m.aigus.frequency.value = 8000;
  m.compresseur.attack.value = 0.02; m.compresseur.release.value = 0.25;
  m.masteringComp.attack.value = 0.02; m.masteringComp.release.value = 0.25; m.masteringComp.knee.value = 8;
  m.limiteur.knee.value = 0; m.limiteur.attack.value = 0.001; m.limiteur.release.value = 0.06;

  if (sansMaster) {
    m.entree.connect(destination);
  } else {
    m.entree.connect(m.graves).connect(m.mediums).connect(m.aigus).connect(m.compresseur).connect(m.compensation)
      .connect(m.masteringComp).connect(m.masteringGain).connect(m.limiteur).connect(m.volume).connect(destination);
  }

  const bus = creerBusEffets(ctx, m.entree, projet.bpm);

  /* ---------- Groupes (bus) ---------- */
  const groupes = {};
  for (const nom of ['backs', 'adlibs']) {
    groupes[nom] = ctx.createGain();
    groupes[nom].connect(m.entree);
  }

  /* ---------- Instru ---------- */
  const instruVolume = ctx.createGain();
  const instruDucking = ctx.createGain();
  instruVolume.connect(instruDucking).connect(m.entree);
  if (avecInstru && sons.instru && position < Math.min(fin, sons.instru.duration)) {
    const src = ctx.createBufferSource();
    src.buffer = sons.instru;
    src.connect(instruVolume);
    const duree = Math.min(fin, sons.instru.duration) - position;
    src.start(heure, position, duree);
    sources.push(src);
  }
  // Ducking : l'instru baisse automatiquement quand la voix est là
  if (sons.ducking && projet.ducking.actif && !sansMaster) {
    planifierCourbe(instruDucking.gain, sons.ducking, 50, position, heure, fin);
  }

  /* ---------- Pistes ---------- */
  const chaines = new Map();
  for (const piste of projet.pistes) {
    if (pistesSeules && !pistesSeules.has(piste.id)) continue;
    const chaine = creerChainePiste(ctx);
    chaine.sortie.connect(piste.groupe ? groupes[piste.groupe] : m.entree);
    chaine.envoiReverb.connect(bus.entreeReverb);
    chaine.envoiEcho.connect(bus.entreeEcho);
    chaines.set(piste.id, chaine);

    const prise = priseActive(piste);
    for (const clip of prise?.clips ?? []) {
      const buffer = sons.clip(piste, clip);
      if (!buffer) continue;
      const debutClip = clip.debut;
      const finClip = Math.min(clip.debut + clip.duree, fin);
      if (finClip <= position) continue;
      const decalage = Math.max(0, position - debutClip);
      const quand = heure + Math.max(0, debutClip - position);
      const duree = finClip - Math.max(debutClip, position);
      if (duree <= 0.005 || clip.offset + decalage >= buffer.duration) continue;

      // Petit fondu de 5 ms au début et à la fin de chaque morceau : pas de "clic"
      const src = ctx.createBufferSource();
      const fondu = ctx.createGain();
      src.buffer = buffer;
      src.connect(fondu).connect(chaine.entree);
      fondu.gain.setValueAtTime(0, quand);
      fondu.gain.linearRampToValueAtTime(1, quand + 0.005);
      fondu.gain.setValueAtTime(1, Math.max(quand + 0.005, quand + duree - 0.005));
      fondu.gain.linearRampToValueAtTime(0, quand + duree);
      src.start(quand, clip.offset + decalage, duree);
      sources.push(src);
    }
  }

  /* ---------- Automations ---------- */
  function planifierAutomations() {
    for (const lane of projet.automation) {
      const chaine = chaines.get(lane.pisteId);
      if (!chaine || lane.points.length === 0) continue;
      const cible = { volume: chaine.noeuds.autoVolume, reverb: chaine.envoiReverb, echo: chaine.envoiEcho }[lane.parametre];
      if (!cible) continue;
      const facteur = lane.parametre === 'volume' ? 1 : (lane.parametre === 'reverb' ? 0.8 : 0.7);
      const finCourbe = Math.min(fin, lane.points[lane.points.length - 1].t + 1, position + 600);
      const nb = Math.max(2, Math.ceil((finCourbe - position) * 50));
      const courbe = new Float32Array(nb);
      for (let i = 0; i < nb; i++) courbe[i] = valeurAutomation(lane.points, position + i / 50) * facteur;
      planifierCourbe(cible.gain, courbe, 50, 0, heure, Infinity);
    }
  }
  planifierAutomations();

  /* ---------- Réglages ---------- */
  function mettreAJour(p, immediat = false) {
    const r = (param, valeur) => regler(param, valeur, ctx, immediat);
    // Instru
    const unSolo = p.pistes.some((piste) => piste.solo);
    const instruAudible = p.instru && !p.instru.muet && !unSolo;
    r(instruVolume.gain, instruAudible ? p.instru.volume : 0);
    if (!p.ducking.actif) r(instruDucking.gain, 1);

    // Groupes
    for (const nom of ['backs', 'adlibs']) {
      const g = p.groupes[nom];
      r(groupes[nom].gain, g.muet ? 0 : g.volume);
    }

    // Pistes
    for (const piste of p.pistes) {
      const chaine = chaines.get(piste.id);
      if (!chaine) continue;
      const autos = {};
      for (const lane of p.automation) {
        if (lane.pisteId === piste.id && lane.points.length) autos[lane.parametre] = true;
      }
      chaine.appliquer(piste, pisteAudible(p, piste) ? piste.volume : 0, autos, immediat);
    }

    // Master
    r(m.graves.gain, p.master.eq.graves);
    r(m.mediums.gain, p.master.eq.mediums);
    r(m.aigus.gain, p.master.eq.aigus);
    const c = parametresCompresseur(p.master.compresseur.valeur * 0.6);
    r(m.compresseur.threshold, p.master.compresseur.actif ? c.seuil : 0);
    r(m.compresseur.ratio, p.master.compresseur.actif ? c.ratio : 1);
    r(m.compensation.gain, p.master.compresseur.actif ? c.compensation : 1);
    // Mastering automatique : compression douce + gain + limiteur (le son est plus fort sans saturer)
    const mastering = p.master.mastering;
    r(m.masteringComp.threshold, mastering ? -18 : 0);
    r(m.masteringComp.ratio, mastering ? 2.5 : 1);
    r(m.masteringGain.gain, mastering ? 1.9 : 1);
    r(m.limiteur.threshold, mastering ? -1.2 : 0);
    r(m.limiteur.ratio, mastering ? 20 : 1);
    r(m.volume.gain, p.master.volume);
    bus.reglerTempo(p.bpm, immediat);
  }

  // Premier réglage : immédiat (sans lissage), pour ne pas entendre une montée de volume au démarrage
  mettreAJour(projet, true);

  return {
    sources,
    mettreAJour,
    /** Arrête tous les sons (à une heure donnée, ou tout de suite). */
    arreter(quand = ctx.currentTime) {
      for (const src of sources) {
        try { src.stop(Math.max(quand, ctx.currentTime)); } catch { /* déjà arrêtée */ }
      }
      // On débranche le master un peu après l'arrêt pour libérer la mémoire
      setTimeout(() => { try { m.volume.disconnect(); m.entree.disconnect(); } catch { /* rien */ } },
        Math.max(0, (quand - ctx.currentTime) * 1000) + 3000);
    },
  };
}

/**
 * Programme une courbe de valeurs (échantillonnée à "frequence" valeurs par seconde)
 * sur un paramètre audio, à partir de la position "depuis" (en secondes dans la courbe).
 */
export function planifierCourbe(param, courbe, frequence, depuis, heure, fin) {
  const debut = Math.floor(depuis * frequence);
  const finIndex = Math.min(courbe.length, Number.isFinite(fin) ? Math.ceil(fin * frequence) : courbe.length);
  if (finIndex - debut < 2) {
    if (debut < courbe.length) param.setValueAtTime(courbe[Math.min(debut, courbe.length - 1)], heure);
    return;
  }
  const morceau = courbe.slice(debut, finIndex);
  param.setValueAtTime(morceau[0], heure);
  param.setValueCurveAtTime(morceau, heure, morceau.length / frequence);
}

export { dureeTemps };
