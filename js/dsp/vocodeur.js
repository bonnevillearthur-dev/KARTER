/* =====================================================================
   vocodeur.js — ta voix fait "parler" un synthé
   ---------------------------------------------------------------------
   LE PRINCIPE (un vocodeur "à bandes", comme les machines des années 70)
   On a deux sons :
     - le MODULATEUR : ta voix. Elle apporte les mots (les voyelles, les
       consonnes), c'est-à-dire la "forme" du son : quelles fréquences
       sont fortes à chaque instant ;
     - la PORTEUSE : un synthé (des ondes en dents de scie, riches en
       harmoniques). Elle apporte les notes.

   On découpe les deux sons en ~30 bandes de fréquences (des graves aux
   aigus). Pour chaque petite tranche de temps, on mesure l'énergie de
   ta voix dans chaque bande, et on donne cette même énergie à la bande
   correspondante du synthé. Résultat : le synthé "prononce" tes mots.

   QUELLES NOTES JOUE LE SYNTHÉ ?
   Ici, pas besoin de clavier : le synthé suit la note que tu chantes,
   aimantée sur la gamme du morceau (comme un autotune réglé à fond).
     - Robot  : une seule note (deux oscillateurs légèrement désaccordés)
     - Chœur  : la note + deux notes de l'accord en dessous (+ l'octave)
     - Grave  : une et deux octaves plus bas (voix de géant / de monstre)

   LES CONSONNES ("s", "ch", "t")
   Elles n'ont pas de note. Pour qu'on les comprenne quand même, on
   ajoute un peu de bruit (souffle) à la porteuse, beaucoup plus quand
   aucune note n'est détectée.

   On travaille avec la FFT (voir fft.js) : tranches de 1024 échantillons
   (~23 ms) qui se chevauchent aux 3/4, comme pour la réduction de bruit.
   ===================================================================== */

import { fft, fenetreHann } from './fft.js';
import { aimanterGamme, decalerDegres, midiVersHz } from './gammes.js';

/** Les notes jouées par le synthé, selon le style : [écart en "degrés" ou demi-tons, volume]. */
function notesDuStyle(style, midi, racine, mode) {
  switch (style) {
    case 'choeur':
      return [
        [midi, 1],
        [decalerDegres(midi, -2, racine, mode), 0.8],  // tierce en dessous (dans la gamme)
        [decalerDegres(midi, -4, racine, mode), 0.75], // quinte en dessous
        [midi - 12, 0.55],                             // l'octave en dessous
      ];
    case 'aigu':
      // Chœur "cristal" : la note + tierce et quinte AU-DESSUS (dans la gamme) + l'octave du dessus
      return [
        [midi, 1],
        [decalerDegres(midi, 2, racine, mode), 0.8],
        [decalerDegres(midi, 4, racine, mode), 0.75],
        [midi + 12, 0.5],
      ];
    case 'grave':
      return [[midi - 12, 1], [midi - 24, 0.7]];
    default: // robot
      return [[midi, 1]];
  }
}

/** Petit générateur de hasard reproductible (même résultat à chaque calcul). */
function creerHasard(graine) {
  let g = graine;
  return () => { g = (g * 16807) % 2147483647; return (g / 2147483647) * 2 - 1; };
}

/**
 * Correction "polyBLEP" : adoucit le saut brutal de la dent de scie
 * (sinon on entend des sifflements parasites dans les aigus : "aliasing").
 */
function polyBlep(t, dt) {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

/**
 * Fabrique la porteuse : le son du synthé qui suit la mélodie.
 * @param {number} longueur  nombre d'échantillons
 * @param {Float32Array} voulue  hauteur voulue (MIDI) toutes les `pas` secondes, 0 = pas de note
 */
export function creerPorteuse(longueur, sr, voulue, pas, reglages, demiTons = 0) {
  const { style = 'robot', racine = 0, mode = 'mineur' } = reglages;
  const sortie = new Float32Array(longueur);
  const hasard = creerHasard(1234);
  const MAX_OSC = 8;
  const phases = new Float64Array(MAX_OSC).map((_, i) => (i * 0.37) % 1);
  const freqs = new Float64Array(MAX_OSC);
  const volumes = new Float64Array(MAX_OSC);
  let nbOsc = 0;
  let noteTenue = -1;     // la dernière note trouvée (gardée pendant les consonnes)
  let voise = 0;          // 1 = une note est chantée, 0 = consonne / silence (lissé)
  const glisse = 1 - Math.exp(-1 / (0.012 * sr)); // les notes s'enchaînent en ~12 ms (pas de clic)
  const lissageVoise = 1 - Math.exp(-1 / (0.02 * sr));
  const ciblesF = new Float64Array(MAX_OSC);

  for (let i = 0; i < longueur; i++) {
    // Toutes les ~5 ms (une mesure de la courbe de hauteur), on choisit les notes
    const index = Math.floor(i / sr / pas);
    if (i === 0 || Math.floor((i - 1) / sr / pas) !== index) {
      const h = voulue[Math.min(index, voulue.length - 1)] || 0;
      if (h > 0) {
        const note = aimanterGamme(h, racine, mode);
        if (note !== noteTenue) {
          noteTenue = note;
          const notes = notesDuStyle(style, note, racine, mode);
          // Robot : deux oscillateurs par note, désaccordés de ± 8 centièmes (son plus large)
          nbOsc = 0;
          for (const [n, v] of notes) {
            for (const desaccord of [-0.08, 0.08]) {
              if (nbOsc >= MAX_OSC) break;
              ciblesF[nbOsc] = midiVersHz(n + desaccord + demiTons);
              if (freqs[nbOsc] === 0) freqs[nbOsc] = ciblesF[nbOsc];
              volumes[nbOsc] = v * 0.5;
              nbOsc++;
            }
          }
        }
      }
    }
    const h = voulue[Math.min(index, voulue.length - 1)] || 0;
    voise += ((h > 0 ? 1 : 0) - voise) * lissageVoise;

    let s = 0;
    if (noteTenue >= 0) {
      for (let o = 0; o < nbOsc; o++) {
        freqs[o] += (ciblesF[o] - freqs[o]) * glisse;
        const dt = freqs[o] / sr;
        let p = phases[o] + dt;
        if (p >= 1) p -= 1;
        phases[o] = p;
        s += (2 * p - 1 - polyBlep(p, dt)) * volumes[o];
      }
    }
    // Un peu de souffle pour les consonnes (beaucoup plus quand il n'y a pas de note)
    s += hasard() * (0.06 + (1 - voise) * 0.5);
    sortie[i] = s;
  }
  return sortie;
}

/**
 * Le vocodeur.
 * @param {Float32Array} voix   le modulateur (ta voix, déjà nettoyée / autotunée)
 * @param {number} sr
 * @param {Float32Array} voulue la hauteur voulue (MIDI) à chaque mesure
 * @param {number} pas          durée entre deux mesures (s)
 * @param {{ valeur: number, style: string, racine: number, mode: string }} reglages
 *        valeur = mélange 0-100 (100 = que le synthé, 0 = que la voix)
 * @param {number} demiTons     décalage global (effet "voix grave / aiguë")
 * @returns {Float32Array}
 */
export function vocoder(voix, sr, voulue, pas, reglages, demiTons = 0) {
  const N = 1024;
  const saut = N / 4;
  const moitie = N / 2 + 1;
  const fenetre = fenetreHann(N);
  const porteuse = creerPorteuse(voix.length, sr, voulue, pas, reglages, demiTons);

  // Les bandes : réparties "en échelle logarithmique" (comme l'oreille) de 90 Hz à 12 kHz
  const NB_BANDES = 30;
  const fMin = 90, fMax = Math.min(12000, sr * 0.45);
  const centres = [];
  for (let b = 0; b < NB_BANDES; b++) centres.push(fMin * Math.pow(fMax / fMin, b / (NB_BANDES - 1)));
  const binDe = (f) => (f * N) / sr;
  // Chaque fréquence (bin) appartient à une bande (la plus proche en échelle log)
  const bandeDuBin = new Int16Array(moitie);
  for (let k = 0; k < moitie; k++) {
    const f = Math.max(1, (k * sr) / N);
    let meilleure = 0;
    for (let b = 1; b < NB_BANDES; b++) {
      if (Math.abs(Math.log(f / centres[b])) < Math.abs(Math.log(f / centres[meilleure]))) meilleure = b;
    }
    bandeDuBin[k] = meilleure;
  }
  // Pour adoucir le passage d'une bande à l'autre, on interpole le gain entre les centres
  const positionBande = new Float32Array(moitie); // ex. 3,4 = entre la bande 3 et la 4
  for (let k = 0; k < moitie; k++) {
    const f = Math.max(fMin, Math.min(fMax, (k * sr) / N));
    positionBande[k] = (Math.log(f / fMin) / Math.log(fMax / fMin)) * (NB_BANDES - 1);
  }

  const reM = new Float64Array(N), imM = new Float64Array(N);
  const reP = new Float64Array(N), imP = new Float64Array(N);
  const energieVoix = new Float64Array(NB_BANDES);
  const energiePorteuse = new Float64Array(NB_BANDES);
  const enveloppe = new Float64Array(NB_BANDES);   // énergie de la voix, lissée dans le temps
  const gains = new Float64Array(NB_BANDES);
  const sortie = new Float32Array(voix.length);
  const nbTranches = Math.ceil((voix.length + N) / saut);
  const relache = 0.55;                             // l'enveloppe redescend en ~15 ms
  const bandeBasse = Math.floor(binDe(fMin * 0.7));

  for (let t = 0; t < nbTranches; t++) {
    const debut = t * saut - N;
    for (let i = 0; i < N; i++) {
      const j = debut + i;
      const dedans = j >= 0 && j < voix.length;
      reM[i] = dedans ? voix[j] * fenetre[i] : 0; imM[i] = 0;
      reP[i] = dedans ? porteuse[j] * fenetre[i] : 0; imP[i] = 0;
    }
    fft(reM, imM);
    fft(reP, imP);

    // 1. Énergie de chaque bande, pour la voix et pour le synthé
    energieVoix.fill(0);
    energiePorteuse.fill(0);
    for (let k = 1; k < moitie; k++) {
      const b = bandeDuBin[k];
      energieVoix[b] += reM[k] * reM[k] + imM[k] * imM[k];
      energiePorteuse[b] += reP[k] * reP[k] + imP[k] * imP[k];
    }
    // 2. Gain de chaque bande : le synthé prend l'énergie de la voix
    for (let b = 0; b < NB_BANDES; b++) {
      const e = energieVoix[b];
      enveloppe[b] = e > enveloppe[b] ? e : enveloppe[b] * relache + e * (1 - relache);
      gains[b] = Math.sqrt(enveloppe[b] / (energiePorteuse[b] + 1e-9));
    }
    // 3. On applique les gains (interpolés entre les bandes) au spectre du synthé
    for (let k = 0; k < moitie; k++) {
      let g;
      if (k < bandeBasse) g = 0; // sous ~60 Hz : rien (grondements)
      else {
        const pos = positionBande[k];
        const b0 = Math.min(NB_BANDES - 2, Math.floor(pos));
        const f = pos - b0;
        g = gains[b0] * (1 - f) + gains[b0 + 1] * f;
      }
      reP[k] *= g; imP[k] *= g;
      if (k > 0 && k < N / 2) { reP[N - k] = reP[k]; imP[N - k] = -imP[k]; }
    }
    fft(reP, imP, true);
    for (let i = 0; i < N; i++) {
      const j = debut + i;
      if (j >= 0 && j < voix.length) sortie[j] += (reP[i] * fenetre[i]) / 1.5;
    }
  }

  // 4. Même volume que la voix d'origine (mesuré sur toute la prise)
  let eVoix = 0, eSortie = 0;
  for (let i = 0; i < voix.length; i++) { eVoix += voix[i] * voix[i]; eSortie += sortie[i] * sortie[i]; }
  const niveau = eSortie > 0 ? Math.sqrt(eVoix / eSortie) : 0;

  // 5. Mélange voix / synthé "à puissance constante" (le volume ne creuse pas au milieu)
  const m = Math.max(0, Math.min(1, (reglages.valeur ?? 75) / 100));
  const gSynthe = Math.sin((m * Math.PI) / 2) * niveau;
  const gVoix = Math.cos((m * Math.PI) / 2);
  const resultat = new Float32Array(voix.length);
  for (let i = 0; i < voix.length; i++) {
    const v = voix[i] * gVoix + sortie[i] * gSynthe;
    resultat[i] = Math.max(-1, Math.min(1, v));
  }
  return resultat;
}
