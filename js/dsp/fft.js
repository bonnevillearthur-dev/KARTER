/* =====================================================================
   fft.js — la transformée de Fourier rapide (FFT)
   ---------------------------------------------------------------------
   Un son, c'est une courbe qui monte et descend très vite. La FFT
   décompose un petit morceau de cette courbe en "fréquences" : combien
   il y a de graves, de médiums, d'aigus… exactement comme l'affichage
   d'un égaliseur.

   On s'en sert pour : détecter la tonalité, nettoyer le souffle, etc.
   Taille obligatoirement en puissance de 2 (512, 1024, 2048…).
   ===================================================================== */

const cache = new Map();

/** Prépare (une seule fois par taille) les tables de calcul. */
function preparer(n) {
  if (cache.has(n)) return cache.get(n);
  const bits = Math.log2(n);
  const inversion = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1);
    inversion[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  const tables = { inversion, cos, sin };
  cache.set(n, tables);
  return tables;
}

/**
 * FFT "sur place" : re (partie réelle) et im (partie imaginaire) sont modifiés.
 * @param {Float64Array} re
 * @param {Float64Array} im
 * @param {boolean} inverse  true = transformation inverse (des fréquences vers le son)
 */
export function fft(re, im, inverse = false) {
  const n = re.length;
  const { inversion, cos, sin } = preparer(n);

  // 1. On réordonne les échantillons ("bit reversal")
  for (let i = 0; i < n; i++) {
    const j = inversion[i];
    if (j > i) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  // 2. Les "papillons" : on combine des blocs de 2, puis 4, puis 8…
  const signe = inverse ? 1 : -1;
  for (let taille = 2; taille <= n; taille *= 2) {
    const moitie = taille / 2;
    const pas = n / taille;
    for (let debut = 0; debut < n; debut += taille) {
      for (let k = 0; k < moitie; k++) {
        const c = cos[k * pas];
        const s = signe * sin[k * pas];
        const a = debut + k;
        const b = a + moitie;
        const tr = re[b] * c - im[b] * s;
        const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
}

/** Fenêtre de Hann : adoucit les bords d'un morceau de son avant la FFT (évite les "clics"). */
export function fenetreHann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}
