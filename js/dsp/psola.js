/* =====================================================================
   psola.js — changer la hauteur d'une voix sans changer sa vitesse
   ---------------------------------------------------------------------
   Si on accélère un enregistrement, la voix monte… mais elle va aussi
   plus vite (effet "Chipmunk"). Pour l'autotune, on veut changer la
   NOTE en gardant le rythme. On utilise TD-PSOLA
   ("Pitch Synchronous Overlap-Add") :

   1. On repère chaque "cycle" de la voix (une période, voir hauteur.js)
      et on pose une marque au sommet de chacun.
   2. On découpe autour de chaque marque un petit grain de 2 périodes,
      adouci sur les bords (fenêtre de Hann).
   3. On recolle les grains, mais plus SERRÉS pour monter la note (les
      cycles se répètent plus vite) ou plus ESPACÉS pour la descendre.
      Comme on garde la même durée totale, le rythme ne change pas.

   Bonus : le "timbre" de la voix (ce qui fait qu'on la reconnaît) est
   conservé, contrairement à l'accélération. Pas d'effet "Chipmunk".

   Les passages sans note (consonnes, souffle) sont recopiés tels quels.
   ===================================================================== */

const PERIODE_SANS_NOTE = 0.006; // pour les passages sans note : des grains de 6 ms recopiés à l'identique

/**
 * @param {Float32Array} signal
 * @param {number} sr
 * @param {Float32Array} f0      hauteur mesurée (Hz, 0 = pas de note), une valeur toutes les "pas" secondes
 * @param {number} pas
 * @param {Float32Array} ratios  facteur de hauteur voulu à chaque mesure (1 = inchangé, 2 = une octave au-dessus)
 * @returns {Float32Array}
 */
export function decalerHauteur(signal, sr, f0, pas, ratios) {
  const n = signal.length;
  const valeurA = (tableau, t) => {
    const i = Math.min(tableau.length - 1, Math.max(0, Math.round(t / sr / pas)));
    return tableau[i];
  };
  const periodeA = (t) => {
    const f = valeurA(f0, t);
    return f > 0 ? sr / f : sr * PERIODE_SANS_NOTE;
  };

  // 1. Marques d'analyse : une par cycle, calée sur le pic du cycle
  const marques = [];
  let t = 0;
  while (t < n) {
    const periode = periodeA(t);
    let m = Math.round(t);
    if (valeurA(f0, t) > 0) {
      // On cherche le plus grand pic autour de la position prévue (± 1/4 de période)
      const rayon = Math.floor(periode / 4);
      let meilleur = m;
      for (let j = Math.max(0, m - rayon); j <= Math.min(n - 1, m + rayon); j++) {
        if (Math.abs(signal[j]) > Math.abs(signal[meilleur])) meilleur = j;
      }
      if (marques.length === 0 || meilleur > marques[marques.length - 1] + periode * 0.5) m = meilleur;
    }
    marques.push(Math.min(n - 1, m));
    t = Math.max(m, t) + periode;
  }

  // 2 et 3. Synthèse : on place les grains aux nouvelles positions
  const sortie = new Float32Array(n);
  const poids = new Float32Array(n); // somme des fenêtres, pour garder le bon volume
  let s = marques[0] ?? 0;
  let indexMarque = 0;
  while (s < n) {
    // La marque d'analyse la plus proche de l'instant s
    while (indexMarque + 1 < marques.length && Math.abs(marques[indexMarque + 1] - s) <= Math.abs(marques[indexMarque] - s)) indexMarque++;
    const centre = marques[indexMarque];
    const voise = valeurA(f0, centre) > 0;
    const periode = periodeA(centre);
    const ratio = voise ? Math.max(0.25, Math.min(4, valeurA(ratios, s))) : 1;
    // Grain = 2 périodes (pas plus : un grain plus long garderait l'ancienne note)
    const demi = Math.max(2, Math.round(periode));
    // Le grain (fenêtré) est copié autour de s
    const decalage = Math.round(s) - centre;
    // Note plus grave = grains plus espacés = moins d'énergie : on compense un peu
    const gainGrain = ratio < 1 ? 1 / Math.sqrt(ratio) : 1;
    for (let j = -demi; j < demi; j++) {
      const source = centre + j;
      const cible = source + decalage;
      if (source < 0 || source >= n || cible < 0 || cible >= n) continue;
      const w = 0.5 + 0.5 * Math.cos((Math.PI * j) / demi);
      sortie[cible] += signal[source] * w * gainGrain;
      poids[cible] += w;
    }
    // Prochain grain : une période "voulue" plus loin (période / ratio)
    s += voise ? periode / ratio : periode;
  }
  // Normalisation : là où les grains se chevauchent (note plus aiguë), on divise.
  // Par la RACINE du chevauchement : des grains différents s'additionnent en énergie, pas en amplitude.
  for (let i = 0; i < n; i++) {
    if (poids[i] > 1) sortie[i] /= Math.sqrt(poids[i]);
  }
  return sortie;
}
