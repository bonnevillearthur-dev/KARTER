/* =====================================================================
   demo.js — le "projet exemple" : une instru et une voix générées par le code
   ---------------------------------------------------------------------
   Pour découvrir KARTER sans rien avoir sous la main, on fabrique un
   petit morceau de 8 mesures à 90 BPM en La mineur :
     - une batterie (grosse caisse, caisse claire, charleston),
     - une basse et des accords (La mineur – Fa – Do – Sol),
     - une "voix" synthétique (un son qui imite une voyelle "a"),
       volontairement un peu fausse, pour entendre l'autotune la corriger.

   Tout est calculé avec un OfflineAudioContext : aucun fichier à télécharger.
   L'instru est ensuite rangée comme un WAV importé (elle se sauvegarde
   et s'exporte comme n'importe quelle instru).
   ===================================================================== */

import { nouveauProjet, nouvelId } from '../etat/projet.js';
import { effetsDuPrereglage, PREREGLAGES } from '../etat/prereglages.js';
import { encoderWav } from './formats.js';

const BPM = 90;
const TEMPS = 60 / BPM;
const MESURE = TEMPS * 4;
const SR = 44100;

/** Un bruit blanc (pour la caisse claire et le charleston). */
function bruit(ctx, duree) {
  const b = ctx.createBuffer(1, Math.ceil(SR * duree), SR);
  const d = b.getChannelData(0);
  let g = 7;
  for (let i = 0; i < d.length; i++) { g = (g * 16807) % 2147483647; d[i] = g / 2147483647 * 2 - 1; }
  return b;
}

async function creerInstru() {
  const mesures = 8;
  const duree = mesures * MESURE + 1;
  const ctx = new OfflineAudioContext(2, Math.ceil(duree * SR), SR);
  const sortie = ctx.createDynamicsCompressor();
  sortie.threshold.value = -14; sortie.ratio.value = 3;
  const master = ctx.createGain();
  master.gain.value = 0.9;
  sortie.connect(master).connect(ctx.destination);
  const blanc = bruit(ctx, 0.5);

  const kick = (t) => {
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    o.connect(g).connect(sortie); o.start(t); o.stop(t + 0.5);
  };
  const snare = (t) => {
    const s = ctx.createBufferSource(); s.buffer = blanc;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1900; f.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    s.connect(f).connect(g).connect(sortie); s.start(t); s.stop(t + 0.25);
    const o = ctx.createOscillator(); const go = ctx.createGain(); o.frequency.value = 190;
    go.gain.setValueAtTime(0.25, t); go.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(go).connect(sortie); o.start(t); o.stop(t + 0.12);
  };
  const hat = (t, fort) => {
    const s = ctx.createBufferSource(); s.buffer = blanc;
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 8000;
    const g = ctx.createGain(); const p = ctx.createStereoPanner(); p.pan.value = 0.3;
    g.gain.setValueAtTime(fort ? 0.16 : 0.08, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    s.connect(f).connect(g).connect(p).connect(sortie); s.start(t); s.stop(t + 0.06);
  };
  // Accords : La mineur, Fa, Do, Sol (deux mesures chacun)
  const accords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];
  const basses = [45, 41, 48, 43];
  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const note = (midi, t, d, type, volume, coupure, pan = 0) => {
    for (const desaccord of type === 'sawtooth' ? [-7, 7] : [0]) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = hz(midi); o.detune.value = desaccord;
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = coupure;
      const g = ctx.createGain(); const p = ctx.createStereoPanner(); p.pan.value = pan + desaccord / 30;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(volume, t + 0.04);
      g.gain.setValueAtTime(volume, t + d - 0.1); g.gain.linearRampToValueAtTime(0, t + d);
      o.connect(f).connect(g).connect(p).connect(sortie); o.start(t); o.stop(t + d + 0.02);
    }
  };

  for (let m = 0; m < mesures; m++) {
    const t0 = m * MESURE;
    const a = Math.floor(m / 2) % 4;
    // Batterie : à partir de la mesure 2 (la 1re est une intro avec les accords seuls)
    if (m >= 1) {
      kick(t0); kick(t0 + TEMPS * 2.5);
      if (m % 2 === 1) kick(t0 + TEMPS * 3.5);
      snare(t0 + TEMPS); snare(t0 + TEMPS * 3);
      for (let c = 0; c < 8; c++) hat(t0 + c * TEMPS / 2, c % 2 === 0);
    }
    for (const n of accords[a]) note(n, t0, MESURE, 'sawtooth', 0.035, 1400);
    if (m >= 1) { note(basses[a], t0, TEMPS * 1.5, 'triangle', 0.3, 600); note(basses[a], t0 + TEMPS * 2, TEMPS * 1.8, 'triangle', 0.3, 600); }
  }
  return ctx.startRendering();
}

/** La "voix" : une dent de scie filtrée comme une voyelle, avec vibrato, un peu fausse. */
async function creerVoix() {
  // Mélodie (MIDI, durée en temps) – certaines notes sont volontairement trop hautes / basses
  const melodie = [
    [64.3, 1], [62, 0.5], [60, 0.5], [62.4, 1], [64, 1],
    [64, 0.5], [65.3, 0.5], [64, 1], [60, 2],
    [59.6, 1], [60, 0.5], [62, 0.5], [64.4, 1], [67, 1],
    [65, 1], [64, 1], [62.3, 2],
  ];
  const total = melodie.reduce((s, [, d]) => s + d, 0) * TEMPS + 0.5;
  const ctx = new OfflineAudioContext(1, Math.ceil(total * SR), SR);
  const formants = [[800, 1, 6], [1150, 0.5, 8], [2900, 0.18, 10]]; // voyelle "a"
  const bus = ctx.createGain();
  for (const [f, g, q] of formants) {
    const filtre = ctx.createBiquadFilter(); filtre.type = 'bandpass'; filtre.frequency.value = f; filtre.Q.value = q;
    const gain = ctx.createGain(); gain.gain.value = g * 2.2;
    bus.connect(filtre).connect(gain).connect(ctx.destination);
  }
  const o = ctx.createOscillator(); o.type = 'sawtooth';
  const vibrato = ctx.createOscillator(); vibrato.frequency.value = 5.2;
  const profondeur = ctx.createGain(); profondeur.gain.value = 18; // ± 18 centièmes
  vibrato.connect(profondeur).connect(o.detune);
  const enveloppe = ctx.createGain(); enveloppe.gain.value = 0;
  o.connect(enveloppe).connect(bus);
  let t = 0.1;
  for (const [midi, d] of melodie) {
    const duree = d * TEMPS;
    o.frequency.setValueAtTime(440 * Math.pow(2, (midi - 69) / 12), t);
    enveloppe.gain.setValueAtTime(0, t);
    enveloppe.gain.linearRampToValueAtTime(0.32, t + 0.03);
    enveloppe.gain.setValueAtTime(0.32, t + duree - 0.07);
    enveloppe.gain.linearRampToValueAtTime(0, t + duree - 0.02);
    t += duree;
  }
  o.start(0); vibrato.start(0);
  return ctx.startRendering();
}

/**
 * Fabrique le projet exemple. Renvoie { projet, sons: [{ id, buffer, fichier? }] }.
 */
export async function creerProjetExemple() {
  const [instru, voix] = await Promise.all([creerInstru(), creerVoix()]);
  const projet = nouveauProjet('Projet exemple');
  projet.bpm = BPM;
  projet.bpmDetecte = true;
  projet.tonalite = { racine: 9, mode: 'mineur' };
  projet.tonaliteDetectee = true;

  const idInstru = nouvelId('son');
  const fichier = { octets: await encoderWav(instru, 16).arrayBuffer(), type: 'audio/wav', nom: 'Instru exemple (KARTER).wav' };
  projet.instru = { bufferId: idInstru, nom: fichier.nom, volume: 0.7, muet: false };

  const idVoix = nouvelId('son');
  const piste = projet.pistes[0];
  piste.effets = effetsDuPrereglage(PREREGLAGES.find((p) => p.id === 'chant'));
  piste.autotune = { actif: true, vitesse: 55, intensite: 100, direct: true };
  const prise = {
    id: nouvelId('prise'), nom: 'Prise 1', bufferId: idVoix, notes: null,
    clips: [{ id: nouvelId('clip'), bufferId: idVoix, debut: 2 * MESURE, offset: 0, duree: voix.duration, nom: 'Prise 1' }],
  };
  piste.prises.push(prise);
  piste.priseActive = prise.id;
  projet.marqueurs = [
    { id: nouvelId('marqueur'), nom: 'Intro', position: 0 },
    { id: nouvelId('marqueur'), nom: 'Couplet 1', position: 2 * MESURE },
  ];
  projet.export.titre = 'Projet exemple';
  return { projet, sons: [{ id: idInstru, buffer: instru, fichier }, { id: idVoix, buffer: voix }] };
}
