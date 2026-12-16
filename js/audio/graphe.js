/* =====================================================================
   graphe.js — le câblage complet du studio
   ---------------------------------------------------------------------
   Ce fichier construit le "graphe audio" d'un projet : tous les câbles
   entre les sons, les effets et la sortie. Il sert pour :
     - la lecture en temps réel (avec l'AudioContext normal) ;
     - l'export (avec un OfflineAudioContext, qui calcule plus vite que
       le temps réel, sans rien jouer dans les haut-parleurs).

   Schéma pour UNE piste de voix :

   [morceaux de voix] → égaliseur (coupe-bas + 5 bandes) → distorsion/radio
        → compresseur (4 types) → [plugins web] → panoramique → volume → automation ──┬──────────────► groupe ou master
                                                       ├──► envoi écho ──► [écho de la piste, 5 types] ──┘
                                                       └──► envoi réverb ──► [réverb commune du type choisi]

   Le MASTER (tout le morceau) :
   L'INSTRU : égaliseur → volume → creux (la place de la voix) → ducking → master

   [pistes + instru + réverb + écho] → égaliseur master → compresseur master
        → mastering (compression + limiteur) → volume général → sortie
   ===================================================================== */

import { pisteAudible, priseActive, dureeTemps } from '../etat/projet.js';
import { BANDES_EQ, gainBande, frequenceCoupeBas } from './bandes-eq.js';
import { creerAnalyseur } from './spectre.js';

const LISSAGE = 0.02; // les réglages changent en 20 ms : évite les "clics" quand on tourne un bouton

/* ------------------------------------------------------------------ */
/*                Conversions : réglages simples → valeurs audio        */
/* ------------------------------------------------------------------ */

/**
 * Les TYPES de compresseur. Même bouton d'intensité, mais un caractère différent :
 *   attaque = vitesse à laquelle il réagit (lent = laisse passer le "claquant" des consonnes) ;
 *   relâche = vitesse à laquelle il lâche la voix ;
 *   genou   = douceur de l'entrée en action (grand = très progressif).
 */
export const TYPES_COMPRESSEUR = {
  naturel: { texte: 'Naturel', aide: 'Polyvalent : la voix devient régulière sans changer de caractère.', attaque: 0.005, relache: 0.15, genou: 6, ratio: 1, seuil: 0 },
  doux: { texte: 'Doux', aide: 'Très progressif, comme les vieux compresseurs « opto » : idéal pour le chant et les voix calmes.', attaque: 0.02, relache: 0.4, genou: 20, ratio: 0.6, seuil: 0 },
  punchy: { texte: 'Punchy', aide: 'Laisse passer l\'attaque des mots puis tient la voix : le rap claque et reste devant.', attaque: 0.03, relache: 0.08, genou: 3, ratio: 1.2, seuil: 0 },
  ecrase: { texte: 'Écrasé', aide: 'Compression à fond, style rap US / radio : voix plate, très dense et très présente.', attaque: 0.001, relache: 0.05, genou: 0, ratio: 2.5, seuil: -4 },
};

/** Intensité 0-100 du compresseur (et son type) → réglages techniques. */
export function parametresCompresseur(valeur, type = 'naturel') {
  const t = TYPES_COMPRESSEUR[type] ?? TYPES_COMPRESSEUR.naturel;
  const v = valeur / 100;
  const seuil = -6 - v * 30 + t.seuil;                  // de -6 dB à -36 dB : plus c'est bas, plus ça compresse
  const ratio = Math.min(20, 1 + (0.5 + v * 8.5) * t.ratio); // de 1,5:1 à 10:1 pour le type Naturel
  // On remonte le volume pour compenser ce que la compression a enlevé ("gain de compensation")
  const compensationDb = -seuil * (1 - 1 / ratio) * 0.45;
  return { seuil, ratio, compensation: Math.pow(10, compensationDb / 20), attaque: t.attaque, relache: t.relache, genou: t.genou };
}

/**
 * Les TYPES d'écho. "temps" est en temps musicaux (calé sur le tempo),
 * sauf pour le slap, en secondes. "retour" = force des répétitions.
 */
export const TYPES_ECHO = {
  pointee: { texte: 'Croche pointée', aide: 'Le réglage le plus utilisé en rap : la répétition tombe entre les temps.', temps: 0.75, retour: 0.38, filtre: 3500 },
  noire: { texte: 'Noire', aide: 'Une répétition à chaque temps : simple et bien en rythme.', temps: 1, retour: 0.35, filtre: 3500 },
  pingpong: { texte: 'Ping-pong', aide: 'Les répétitions sautent de gauche à droite : parfait pour les ad-libs.', temps: 0.5, retour: 0.45, filtre: 4000, pingpong: true },
  slap: { texte: 'Slap', aide: 'Une seule répétition très rapide (0,1 s) : épaissit la voix sans « écho » visible.', secondes: 0.11, retour: 0.08, filtre: 6000 },
  long: { texte: 'Long', aide: 'Répétitions lentes (2 temps) qui durent : pour les fins de phrases et les ambiances.', temps: 2, retour: 0.55, filtre: 2500 },
};

/** Les TYPES de réverb (des "pièces" différentes). */
export const TYPES_REVERB = {
  piece: { texte: 'Petite pièce', aide: 'Courte et discrète : la voix reste devant, juste un peu d\'air. Parfait pour le rap.', duree: 0.8, fermeture: 0.5 },
  salle: { texte: 'Salle', aide: 'L\'effet de salle classique, polyvalent.', duree: 2.2, fermeture: 0.6 },
  plaque: { texte: 'Plaque', aide: 'Brillante et dense, la réverb des voix de studio : idéale pour le chant.', duree: 1.6, fermeture: 0.25 },
  cathedrale: { texte: 'Cathédrale', aide: 'Très longue et sombre : effet planant, à doser avec soin.', duree: 4.5, fermeture: 0.7 },
};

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
function reponseReverb(ctx, type = 'salle') {
  const sr = ctx.sampleRate;
  const { duree, fermeture } = TYPES_REVERB[type] ?? TYPES_REVERB.salle;
  const cle = `${sr}-${type}`;
  if (!cacheReverb.has(cle)) {
    const n = Math.floor(sr * duree);
    const canaux = [new Float32Array(n), new Float32Array(n)];
    let graine = 12345;
    const hasard = () => { graine = (graine * 16807) % 2147483647; return graine / 2147483647 * 2 - 1; };
    // Même volume ressenti quelle que soit la longueur (une réverb longue a plus d'énergie)
    const niveau = Math.sqrt(2.2 / duree);
    for (const canal of canaux) {
      let filtre = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const enveloppe = Math.pow(1 - t / duree, 2) * Math.exp(-t * 5.5 / duree);
        // Petit filtre passe-bas qui se ferme avec le temps : la queue de réverb est plus sombre
        const lissage = 0.25 + fermeture * (t / duree);
        filtre = filtre * lissage + hasard() * (1 - lissage);
        canal[i] = filtre * enveloppe * niveau * (t < 0.008 ? t / 0.008 : 1);
      }
    }
    cacheReverb.set(cle, canaux);
  }
  const canaux = cacheReverb.get(cle);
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
    inserts: ctx.createGain(), // ici se branchent les plugins web (voir plugins.js)
    pan: ctx.createStereoPanner(),
    volume: ctx.createGain(),
    autoVolume: ctx.createGain(),
    sortie: ctx.createGain(),
    envoiReverb: ctx.createGain(),
    autoReverb: ctx.createGain(),
    envoiEcho: ctx.createGain(),
    autoEcho: ctx.createGain(),
    // L'écho de la piste (chacune a le sien : son type peut changer d'une piste à l'autre).
    // Deux lignes de retard A et B : en mono, A se répète seule ; en ping-pong, A (gauche) et B (droite) se renvoient le son.
    echoA: ctx.createDelay(4),
    echoB: ctx.createDelay(4),
    echoFiltreA: ctx.createBiquadFilter(),
    echoFiltreB: ctx.createBiquadFilter(),
    echoAversA: ctx.createGain(),
    echoAversB: ctx.createGain(),
    echoBversA: ctx.createGain(),
    echoSortieA: ctx.createGain(),
    echoSortieB: ctx.createGain(),
    echoPanA: ctx.createStereoPanner(),
    echoPanB: ctx.createStereoPanner(),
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
  n.echoFiltreA.type = n.echoFiltreB.type = 'lowpass';

  // Câblage
  n.entree.connect(n.coupeBas).connect(n.graves).connect(n.corps).connect(n.mediums).connect(n.presence).connect(n.aigus);
  n.aigus.connect(n.distSec).connect(n.compresseur);
  n.aigus.connect(n.distSaturation).connect(n.distPasseHaut).connect(n.distPasseBas).connect(n.distHumide).connect(n.compresseur);
  n.compresseur.connect(n.compensation).connect(n.inserts);
  n.inserts.connect(n.pan).connect(n.volume).connect(n.autoVolume).connect(n.sortie);
  n.autoVolume.connect(n.envoiReverb).connect(n.autoReverb); // → réverb commune (branchée par brancherBus)
  n.autoVolume.connect(n.envoiEcho).connect(n.autoEcho).connect(n.echoA);
  // Écho : chaque passage dans la boucle est plus doux et plus sombre (filtre passe-bas)
  n.echoA.connect(n.echoFiltreA);
  n.echoFiltreA.connect(n.echoAversA).connect(n.echoA);
  n.echoFiltreA.connect(n.echoAversB).connect(n.echoB);
  n.echoB.connect(n.echoFiltreB).connect(n.echoBversA).connect(n.echoA);
  n.echoA.connect(n.echoSortieA).connect(n.echoPanA).connect(n.sortie);
  n.echoB.connect(n.echoSortieB).connect(n.echoPanB).connect(n.sortie);

  let derniereDistorsion = null;
  let bpm = 90;
  let bus = null;
  let reverbBranchee = null;

  /** Branche l'envoi de réverb sur la réverb commune du bon type. */
  function brancherReverb(type) {
    if (!bus || type === reverbBranchee) return;
    if (reverbBranchee) n.autoReverb.disconnect();
    n.autoReverb.connect(bus.reverb(type));
    reverbBranchee = type;
  }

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

    // Compresseur (désactivé = ratio 1:1, il ne fait plus rien) ; le type change son caractère
    const c = parametresCompresseur(e.compresseur.valeur, e.compresseur.type);
    regler(n.compresseur.threshold, e.compresseur.actif ? c.seuil : 0, ctx);
    regler(n.compresseur.ratio, e.compresseur.actif ? c.ratio : 1, ctx);
    regler(n.compensation.gain, e.compresseur.actif ? c.compensation : 1, ctx);
    regler(n.compresseur.attack, c.attaque);
    regler(n.compresseur.release, c.relache);
    regler(n.compresseur.knee, c.genou);

    regler(n.pan.pan, piste.pan, ctx);
    regler(n.volume.gain, gainVolume, ctx);
    brancherReverb(TYPES_REVERB[e.reverb.type] ? e.reverb.type : 'salle');
    regler(n.envoiReverb.gain, automations.reverb ? 1 : (e.reverb.actif ? (e.reverb.valeur / 100) * 0.8 : 0), ctx);
    regler(n.envoiEcho.gain, automations.echo ? 1 : (e.echo.actif ? (e.echo.valeur / 100) * 0.7 : 0), ctx);

    // Écho : temps (calé sur le tempo), répétitions, couleur, gauche / droite
    const te = TYPES_ECHO[e.echo.type] ?? TYPES_ECHO.pointee;
    const temps = te.secondes ?? (60 / bpm) * te.temps;
    regler(n.echoA.delayTime, temps);
    regler(n.echoB.delayTime, temps);
    regler(n.echoFiltreA.frequency, te.filtre);
    regler(n.echoFiltreB.frequency, te.filtre);
    regler(n.echoAversA.gain, te.pingpong ? 0 : te.retour);
    regler(n.echoAversB.gain, te.pingpong ? te.retour : 0);
    regler(n.echoBversA.gain, te.pingpong ? te.retour : 0);
    regler(n.echoSortieB.gain, te.pingpong ? 1 : 0);
    // (en mono, le son envoyé est déjà placé à gauche / droite comme la voix : on n'y touche pas)
    regler(n.echoPanA.pan, te.pingpong ? -0.85 : 0);
    regler(n.echoPanB.pan, te.pingpong ? 0.85 : 0);
  }

  return {
    noeuds: n, entree: n.entree, sortie: n.sortie, envoiReverb: n.autoReverb, envoiEcho: n.autoEcho, appliquer,
    /** La réverb commune à utiliser (voir creerBusEffets). */
    brancherBus(b) { bus = b; },
    /** Le tempo du morceau (pour caler l'écho), à donner avant appliquer(). */
    reglerTempo(nouveauBpm) { bpm = nouveauBpm; },
    /**
     * Fait passer la voix par un "rack" de plugins (plugins.js), entre le
     * compresseur et le panoramique.
     */
    brancherRack(rack) {
      n.inserts.disconnect();
      n.inserts.connect(rack.entree);
      rack.sortie.connect(n.pan);
    },
  };
}

/**
 * Les réverbs communes : une par TYPE utilisé (petite pièce, salle…), partagée
 * par toutes les pistes de ce type : c'est plus léger qu'une réverb par piste.
 * Elles sont créées à la demande, la première fois qu'une piste en a besoin.
 */
export function creerBusEffets(ctx, sortie) {
  const reverbs = new Map();
  function reverb(type) {
    if (!reverbs.has(type)) {
      const convolution = ctx.createConvolver();
      convolution.buffer = reponseReverb(ctx, type);
      convolution.connect(sortie);
      reverbs.set(type, convolution);
    }
    return reverbs.get(type);
  }
  return { reverb };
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
 *           avecInstru?: boolean, sansMaster?: boolean, analyse?: boolean,
 *           racks?: (pisteId: string) => ({entree, sortie}|null) }} options
 *   racks : le rack de plugins web de chaque piste (plugins.js)
 *   analyse : ajoute un analyseur de spectre après chaque égaliseur (pour l'écran, en lecture seulement)
 */
export function construireGraphe(ctx, destination, projet, sons, options) {
  const { position, heure, fin = Infinity, pistesSeules = null, avecInstru = true, sansMaster = false, analyse = false, racks = null } = options;
  const racksBranches = []; // [rack, chaîne] : à débrancher quand ce graphe s'arrête
  const analyseurs = new Map(); // 'instru' ou id de piste → AnalyserNode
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

  const bus = creerBusEffets(ctx, m.entree);

  /* ---------- Groupes (bus) ---------- */
  const groupes = {};
  for (const nom of ['backs', 'adlibs']) {
    groupes[nom] = ctx.createGain();
    groupes[nom].connect(m.entree);
  }

  /* ---------- Instru ---------- */
  // Le CREUX : on retire à l'instru une partie de la zone de fréquences de la voix,
  // et seulement quand la voix est là (courbe "presence").
  //   instru → volume ─┬────────────────────────────────────────────► somme → ducking → master
  //                    └─► passe-bande → présence voix → profondeur (négative) ─┘
  // Retrancher la bande de fréquences revient à un égaliseur "en cloche" vers le bas.
  // Égaliseur de l'instru : mêmes réglages que celui des voix (bandes-eq.js)
  const instruEq = { coupeBas: ctx.createBiquadFilter() };
  instruEq.coupeBas.type = 'highpass'; instruEq.coupeBas.frequency.value = 10; instruEq.coupeBas.Q.value = 0.7071;
  let dernierFiltre = instruEq.coupeBas;
  for (const b of BANDES_EQ) {
    const f = ctx.createBiquadFilter();
    f.type = b.type; f.frequency.value = b.f; f.Q.value = b.q;
    dernierFiltre.connect(f);
    dernierFiltre = f;
    instruEq[b.cle] = f;
  }
  const instruVolume = ctx.createGain();
  dernierFiltre.connect(instruVolume);
  if (analyse) { analyseurs.set('instru', creerAnalyseur(ctx)); dernierFiltre.connect(analyseurs.get('instru')); }
  const instruSomme = ctx.createGain();
  const instruDucking = ctx.createGain();
  const creuxBande = ctx.createBiquadFilter();
  const creuxPresence = ctx.createGain();
  const creuxProfondeur = ctx.createGain();
  creuxBande.type = 'bandpass';
  creuxBande.Q.value = 1.2;
  creuxPresence.gain.value = 0;
  creuxProfondeur.gain.value = 0;
  instruVolume.connect(instruSomme).connect(instruDucking).connect(m.entree);
  instruVolume.connect(creuxBande).connect(creuxPresence).connect(creuxProfondeur).connect(instruSomme);
  if (sons.presence && projet.instru?.creux?.actif && !sansMaster) {
    planifierCourbe(creuxPresence.gain, sons.presence, 50, position, heure, fin);
  }
  if (avecInstru && sons.instru && position < Math.min(fin, sons.instru.duration)) {
    const src = ctx.createBufferSource();
    src.buffer = sons.instru;
    src.connect(instruEq.coupeBas);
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
    chaine.brancherBus(bus);
    chaines.set(piste.id, chaine);
    // Plugins web : seulement si la piste en a d'allumés (en écoute "Avant", la piste n'en a pas)
    const rack = (piste.plugins ?? []).some((pl) => pl.actif) ? racks?.(piste.id) : null;
    if (rack) { chaine.brancherRack(rack); racksBranches.push([rack, chaine]); }
    if (analyse) { const a = creerAnalyseur(ctx); chaine.noeuds.aigus.connect(a); analyseurs.set(piste.id, a); }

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
    if (p.instru?.eq) {
      for (const b of BANDES_EQ) r(instruEq[b.cle].gain, gainBande(p.instru.eq, b.cle));
      r(instruEq.coupeBas.frequency, frequenceCoupeBas(p.instru.eq));
    }
    const creux = p.instru?.creux;
    if (creux) {
      r(creuxBande.frequency, creux.frequence);
      // -3 dB → on retranche 29 % de la bande ; -6 dB → 50 %
      r(creuxProfondeur.gain, creux.actif ? -(1 - Math.pow(10, Math.min(0, creux.gain) / 20)) : 0);
    }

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
      chaine.reglerTempo(p.bpm);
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
  }

  // Premier réglage : immédiat (sans lissage), pour ne pas entendre une montée de volume au démarrage
  mettreAJour(projet, true);

  return {
    sources,
    analyseurs,
    mettreAJour,
    /** Arrête tous les sons (à une heure donnée, ou tout de suite). */
    arreter(quand = ctx.currentTime) {
      for (const src of sources) {
        try { src.stop(Math.max(quand, ctx.currentTime)); } catch { /* déjà arrêtée */ }
      }
      const dans = Math.max(0, (quand - ctx.currentTime) * 1000);
      // Les plugins restent en vie pour la lecture suivante (ils sont aussi branchés sur le
      // nouveau graphe) : on les détache de celui-ci dès l'arrêt, sinon on les entendrait deux fois
      if (racksBranches.length) {
        setTimeout(() => {
          for (const [rack, chaine] of racksBranches) {
            try { chaine.noeuds.inserts.disconnect(); rack.sortie.disconnect(chaine.noeuds.pan); } catch { /* déjà fait */ }
          }
        }, dans);
      }
      // On débranche le master un peu après l'arrêt pour libérer la mémoire
      setTimeout(() => { try { m.volume.disconnect(); m.entree.disconnect(); } catch { /* rien */ } }, dans + 3000);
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
