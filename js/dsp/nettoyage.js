/* =====================================================================
   nettoyage.js — nettoyer la voix : bruit de fond, noise gate, dé-esseur
   ---------------------------------------------------------------------
   Ces trois traitements se font "hors ligne" (dans le worker), sur la
   prise entière, AVANT les autres effets.

   1. RÉDUCTION DE BRUIT ("spectral gating")
      On découpe le son en petites tranches (≈ 43 ms) et on regarde, pour
      chaque tranche, l'énergie de chaque fréquence (grâce à la FFT).
      Le bruit de fond (ventilo, souffle du micro) est à peu près
      constant : on le mesure dans les passages les plus calmes de la
      prise, puis on baisse chaque fréquence qui ne dépasse pas ce
      "plancher de bruit". La voix, beaucoup plus forte, passe intacte.

   2. NOISE GATE ("porte de bruit")
      Quand tu ne chantes pas, le micro capte quand même ta respiration,
      la pièce… La "porte" coupe (baisse fortement) le son quand il est
      sous un certain niveau, et s'ouvre dès que tu chantes.

   3. DÉ-ESSEUR
      Les "S", "CH" et "T" sont souvent trop agressifs (sifflants).
      On isole les aigus (au-dessus de 4,5 kHz) et, seulement quand ils
      dominent la voix, on les baisse.
   ===================================================================== */

import { fft, fenetreHann } from './fft.js';
import { filtrerPhaseNulle } from './filtres.js';

const dbVersGain = (db) => Math.pow(10, db / 20);

/* ------------------------------------------------------------------ */
/*                      1. Réduction de bruit                          */
/* ------------------------------------------------------------------ */

/**
 * @param {Float32Array} signal  la voix (mono)
 * @param {number} sr            fréquence d'échantillonnage
 * @param {number} valeur        intensité 0-100
 * @returns {Float32Array}
 */
export function reduireBruit(signal, sr, valeur) {
  const N = 2048;          // taille d'une tranche (puissance de 2 pour la FFT)
  const pas = N / 4;       // les tranches se chevauchent aux 3/4 (son plus lisse)
  const moitie = N / 2 + 1;
  const fenetre = fenetreHann(N);
  const nbTranches = Math.max(1, Math.ceil((signal.length + N) / pas));

  // Réglages selon l'intensité
  const v = valeur / 100;
  const marge = 1.3 + v * 2.2;                 // on enlève ce qui est sous "marge × bruit"
  const plancher = dbVersGain(-(8 + v * 22));  // réduction max : de -8 dB à -30 dB

  // a) Analyse : spectre (amplitude) de chaque tranche + énergie de la tranche
  const amplitudes = new Array(nbTranches);
  const energies = new Float32Array(nbTranches);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const lireTranche = (t) => {
    const debut = t * pas - N; // on commence avant 0 pour bien traiter le tout début
    for (let i = 0; i < N; i++) {
      const j = debut + i;
      re[i] = (j >= 0 && j < signal.length ? signal[j] : 0) * fenetre[i];
      im[i] = 0;
    }
    fft(re, im);
  };
  for (let t = 0; t < nbTranches; t++) {
    lireTranche(t);
    const a = new Float32Array(moitie);
    let e = 0;
    for (let k = 0; k < moitie; k++) {
      a[k] = Math.hypot(re[k], im[k]);
      e += a[k] * a[k];
    }
    amplitudes[t] = a;
    energies[t] = e;
  }

  // b) Profil du bruit : moyenne des 10 % de tranches les plus calmes (mais pas du silence numérique)
  const ordre = [...energies.keys()].filter((t) => energies[t] > 1e-12).sort((a, b) => energies[a] - energies[b]);
  if (ordre.length < 4) return signal.slice();
  const calmes = ordre.slice(0, Math.max(2, Math.floor(ordre.length * 0.1)));
  const bruit = new Float32Array(moitie);
  for (const t of calmes) for (let k = 0; k < moitie; k++) bruit[k] += amplitudes[t][k] / calmes.length;

  // c) Gain de chaque fréquence, lissé dans le temps (sinon on entend des "gargouillis")
  const sortie = new Float32Array(signal.length);
  const gainPrecedent = new Float32Array(moitie).fill(1);
  const gain = new Float32Array(moitie);
  for (let t = 0; t < nbTranches; t++) {
    const a = amplitudes[t];
    for (let k = 0; k < moitie; k++) {
      const seuil = bruit[k] * marge;
      const g = a[k] <= 1e-12 ? plancher : Math.max(plancher, Math.min(1, (a[k] - seuil) / a[k] + 0.15));
      // Monte vite (la voix revient tout de suite), redescend doucement
      gain[k] = g > gainPrecedent[k] ? g : gainPrecedent[k] * 0.6 + g * 0.4;
    }
    // Lissage entre fréquences voisines
    for (let k = 0; k < moitie; k++) {
      const g = (gain[Math.max(0, k - 1)] + 2 * gain[k] + gain[Math.min(moitie - 1, k + 1)]) / 4;
      gainPrecedent[k] = gain[k];
      gain[k] = g;
    }

    // d) On applique le gain et on revient au son (FFT inverse), puis on recolle les tranches
    lireTranche(t);
    for (let k = 0; k < moitie; k++) {
      re[k] *= gain[k]; im[k] *= gain[k];
      if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; } // symétrie du spectre
    }
    fft(re, im, true);
    const debut = t * pas - N;
    for (let i = 0; i < N; i++) {
      const j = debut + i;
      // Fenêtre de Hann sur 4 tranches qui se chevauchent : la somme vaut 1,5 → on divise
      if (j >= 0 && j < signal.length) sortie[j] += (re[i] * fenetre[i]) / 1.5;
    }
  }
  return sortie;
}

/* ------------------------------------------------------------------ */
/*                           2. Noise gate                             */
/* ------------------------------------------------------------------ */

/**
 * @param {number} valeur  0-100 : plus c'est haut, plus la porte coupe facilement
 */
export function noiseGate(signal, sr, valeur) {
  const seuilOuverture = dbVersGain(-60 + valeur * 0.45); // de -60 dB à -15 dB (30 → -46 dB)
  const seuilFermeture = seuilOuverture * dbVersGain(-4);  // "hystérésis" : évite que la porte claque
  const fermee = dbVersGain(-40);                          // porte fermée = -40 dB (pas un silence total, plus naturel)
  const maintien = Math.round(sr * 0.09);                  // reste ouverte 90 ms après la fin d'un son
  const attaque = 1 - Math.exp(-1 / (sr * 0.002));         // s'ouvre en 2 ms
  const relache = 1 - Math.exp(-1 / (sr * 0.08));          // se ferme en 80 ms

  // Niveau "RMS" (énergie moyenne) sur une fenêtre glissante de 10 ms, avec un peu d'avance
  const fenetre = Math.max(1, Math.round(sr * 0.01));
  const avance = Math.round(sr * 0.003); // on regarde 3 ms en avance pour ne pas couper l'attaque des mots
  const sortie = new Float32Array(signal.length);
  let somme = 0;
  let ouverte = false;
  let compteurMaintien = 0;
  let g = fermee;
  for (let i = 0; i < signal.length; i++) {
    const entrant = signal[i + avance] ?? 0;
    const sortant = signal[i + avance - fenetre] ?? 0;
    somme += entrant * entrant - sortant * sortant;
    const rms = Math.sqrt(Math.max(0, somme) / fenetre);
    if (rms >= seuilOuverture) { ouverte = true; compteurMaintien = maintien; }
    else if (rms < seuilFermeture) {
      if (compteurMaintien > 0) compteurMaintien--;
      else ouverte = false;
    }
    const cible = ouverte ? 1 : fermee;
    g += (cible - g) * (cible > g ? attaque : relache);
    sortie[i] = signal[i] * g;
  }
  return sortie;
}

/* ------------------------------------------------------------------ */
/*                            3. Dé-esseur                             */
/* ------------------------------------------------------------------ */

/**
 * @param {number} valeur  0-100 : force de la réduction des "S"
 */
export function deEsser(signal, sr, valeur) {
  const v = valeur / 100;
  // Les aigus (sifflantes), isolés SANS décalage de phase pour pouvoir les soustraire proprement
  const aigus = filtrerPhaseNulle(signal, 'passe-haut', 4500, sr);
  // Sur une voix normale, les aigus sont 10 à 30 fois plus faibles que le reste.
  // Sur un "S", ils sont aussi forts, voire plus. On compare donc aigus / reste :
  const seuilRapport = 0.8 - v * 0.65;              // de 0,8 (léger) à 0,15 (fort)
  const reductionMax = dbVersGain(-(6 + v * 14));   // jusqu'à -20 dB sur les S
  const attaque = 1 - Math.exp(-1 / (sr * 0.001));  // réagit en 1 ms
  const relache = 1 - Math.exp(-1 / (sr * 0.05));   // relâche en 50 ms
  let envAigus = 0;
  let envReste = 0;
  const sortie = new Float32Array(signal.length);
  for (let i = 0; i < signal.length; i++) {
    const a = Math.abs(aigus[i]);
    const r = Math.abs(signal[i] - aigus[i]);
    envAigus += (a - envAigus) * (a > envAigus ? attaque : relache);
    envReste += (r - envReste) * (r > envReste ? attaque : relache);
    let g = 1;
    const limite = seuilRapport * envReste + 1e-4;
    if (envAigus > limite) g = Math.max(reductionMax, limite / envAigus);
    // On n'enlève qu'une partie des aigus : sortie = son − aigus × (1 − g)
    sortie[i] = signal[i] - aigus[i] * (1 - g);
  }
  return sortie;
}
