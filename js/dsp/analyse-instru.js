/* =====================================================================
   analyse-instru.js — détecter le tempo (BPM) et la tonalité d'une instru
   ---------------------------------------------------------------------
   TEMPO :
   1. On repère les "attaques" (les moments où le son change d'un coup :
      kick, caisse claire…) → une courbe "d'énergie des attaques".
   2. On cherche l'écart qui revient le plus souvent entre ces attaques
      (l'"autocorrélation") → c'est la durée d'un temps → le BPM.

   TONALITÉ :
   1. Pour chaque morceau de son, on mesure la quantité de chacune des
      12 notes (Do, Do#, Ré…) toutes octaves confondues : le "chromagramme".
   2. On compare ce profil aux profils types des 24 tonalités
      (profils de Krumhansl, issus d'études sur l'écoute humaine).
   ===================================================================== */

import { fft, fenetreHann } from './fft.js';
import { souschantillonner, versMono } from './filtres.js';

// Profils de Krumhansl-Kessler : "à quel point chaque note sonne à sa place" dans la tonalité
const PROFIL_MAJEUR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const PROFIL_MINEUR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/**
 * @param {Float32Array[]} canaux  le son de l'instru
 * @param {number} sampleRate
 * @returns {{ bpm: number, tonalite: {racine:number, mode:string}, confiance: number }}
 */
export function analyserInstru(canaux, sampleRate) {
  // On travaille sur 90 secondes maximum, en mono, à ~11 kHz : bien assez pour analyser, et beaucoup plus rapide
  const mono = versMono(canaux).subarray(0, Math.floor(sampleRate * 90));
  const facteur = Math.max(1, Math.round(sampleRate / 11025));
  const signal = souschantillonner(mono, facteur, sampleRate);
  const sr = sampleRate / facteur;

  return {
    bpm: detecterBpm(signal, sr),
    ...detecterTonalite(signal, sr),
  };
}

/* ------------------------------------------------------------------ */
/*                               TEMPO                                 */
/* ------------------------------------------------------------------ */

function detecterBpm(signal, sr) {
  const N = 1024;
  const pas = 128;                 // ~86 mesures par seconde
  const fenetre = fenetreHann(N);
  const nbTrames = Math.floor((signal.length - N) / pas);
  if (nbTrames < 100) return 90;

  // 1. Le "flux spectral" : combien le spectre augmente d'une trame à l'autre
  const flux = new Float64Array(nbTrames);
  let precedent = new Float64Array(N / 2);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let t = 0; t < nbTrames; t++) {
    for (let i = 0; i < N; i++) { re[i] = signal[t * pas + i] * fenetre[i]; im[i] = 0; }
    fft(re, im);
    const actuel = new Float64Array(N / 2);
    let somme = 0;
    for (let k = 1; k < N / 2; k++) {
      actuel[k] = Math.log1p(10 * Math.hypot(re[k], im[k]));
      const hausse = actuel[k] - precedent[k];
      if (hausse > 0) somme += hausse;
    }
    flux[t] = somme;
    precedent = actuel;
  }

  // 2. On enlève la moyenne locale pour ne garder que les "pics" d'attaque
  const attaques = new Float64Array(nbTrames);
  const rayon = 8;
  for (let t = 0; t < nbTrames; t++) {
    let m = 0, n = 0;
    for (let j = Math.max(0, t - rayon); j < Math.min(nbTrames, t + rayon); j++) { m += flux[j]; n++; }
    attaques[t] = Math.max(0, flux[t] - m / n);
  }

  // 3. Autocorrélation : est-ce que la courbe "ressemble à elle-même" décalée de L trames ?
  const tramesParSeconde = sr / pas;
  const lagMax = Math.ceil(tramesParSeconde * 60 / 50) * 4;
  const auto = new Float64Array(lagMax + 2);
  for (let L = 1; L <= lagMax + 1; L++) {
    let s = 0;
    for (let t = 0; t + L < nbTrames; t++) s += attaques[t] * attaques[t + L];
    auto[L] = s;
  }
  const valeurA = (lag) => { // lecture entre deux cases (interpolation linéaire)
    const i = Math.floor(lag), f = lag - i;
    return i + 1 >= auto.length ? 0 : auto[i] * (1 - f) + auto[i + 1] * f;
  };

  // 4. On note chaque tempo candidat (60 à 180 BPM) : un vrai tempo a des pics à 1, 2, 3 et 4 temps
  let meilleurBpm = 90, meilleurScore = -Infinity;
  for (let bpm = 60; bpm <= 180; bpm += 0.25) {
    const lag = (60 / bpm) * tramesParSeconde;
    let score = 0;
    for (let k = 1; k <= 4; k++) score += valeurA(lag * k) / k;
    // Légère préférence pour la zone 75-160 BPM (la plupart des sons de rap et de chant)
    if (bpm < 75 || bpm > 160) score *= 0.85;
    if (score > meilleurScore) { meilleurScore = score; meilleurBpm = bpm; }
  }
  return Math.round(meilleurBpm);
}

/* ------------------------------------------------------------------ */
/*                              TONALITÉ                               */
/* ------------------------------------------------------------------ */

function detecterTonalite(signal, sr) {
  const N = 4096;
  const pas = 2048;
  const fenetre = fenetreHann(N);
  const chroma = new Float64Array(12);
  const re = new Float64Array(N);
  const im = new Float64Array(N);

  // À quelle note correspond chaque "case" de fréquence de la FFT ?
  const noteDeCase = new Int8Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) {
    const f = (k * sr) / N;
    if (f < 55 || f > 2000) continue; // on garde la zone utile (de La1 à Si6 environ)
    const midi = Math.round(69 + 12 * Math.log2(f / 440));
    noteDeCase[k] = ((midi % 12) + 12) % 12;
  }

  for (let debut = 0; debut + N <= signal.length; debut += pas) {
    for (let i = 0; i < N; i++) { re[i] = signal[debut + i] * fenetre[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 1; k < N / 2; k++) {
      if (noteDeCase[k] >= 0) chroma[noteDeCase[k]] += Math.sqrt(Math.hypot(re[k], im[k]));
    }
  }

  // On compare aux 24 tonalités (12 racines × majeur/mineur) avec une corrélation
  let meilleur = { racine: 0, mode: 'mineur' }, meilleurScore = -Infinity, second = -Infinity;
  for (let racine = 0; racine < 12; racine++) {
    for (const [mode, profil] of [['majeur', PROFIL_MAJEUR], ['mineur', PROFIL_MINEUR]]) {
      const tourne = Array.from({ length: 12 }, (_, i) => profil[(i - racine + 12) % 12]);
      const score = correlation(chroma, tourne);
      if (score > meilleurScore) { second = meilleurScore; meilleurScore = score; meilleur = { racine, mode }; }
      else if (score > second) second = score;
    }
  }
  return { tonalite: meilleur, confiance: Math.max(0, Math.min(1, (meilleurScore - second) * 5)) };
}

function correlation(a, b) {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return num / Math.sqrt(da * db || 1);
}
