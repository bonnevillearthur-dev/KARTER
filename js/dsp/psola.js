/* =====================================================================
   psola.js — changer la hauteur d'une voix sans changer sa vitesse
   ---------------------------------------------------------------------
   Si on accélère un enregistrement, la voix monte… mais elle va aussi
   plus vite (effet "Chipmunk"). Pour l'autotune, on veut changer la
   NOTE en gardant le rythme. On utilise TD-PSOLA
   ("Pitch Synchronous Overlap-Add", Moulines & Charpentier, 1990) :

   1. On repère chaque "cycle" de la voix (une période, voir hauteur.js)
      et on pose une marque au MÊME ENDROIT de chaque cycle.
   2. On découpe autour de chaque marque un petit grain qui va de la
      marque d'avant à la marque d'après, adouci sur les bords (fenêtre
      de Hann).
   3. On recolle les grains, mais plus SERRÉS pour monter la note (les
      cycles se répètent plus vite) ou plus ESPACÉS pour la descendre.
      Comme on garde la même durée totale, le rythme ne change pas.

   Bonus : le "timbre" de la voix (ce qui fait qu'on la reconnaît) est
   conservé, contrairement à l'accélération. Pas d'effet "Chipmunk".

   CE QUI REND LE RÉSULTAT PROPRE (sans grésillement ni son "métallique")
   - Des marques régulières : chaque nouvelle marque est placée là où le
     cycle RESSEMBLE le plus au cycle précédent (on compare les formes
     d'onde), et pas simplement sur le plus grand pic (qui peut sauter
     du haut vers le bas de l'onde d'un cycle à l'autre).
   - Une précision plus fine qu'un échantillon : marques et grains sont
     placés "entre deux échantillons" si besoin (interpolation). Sans
     ça, une voix aiguë tremble légèrement (la note bouge de quelques
     centièmes à chaque cycle).
   - Des grains asymétriques (moitié gauche = cycle d'avant, moitié
     droite = cycle d'après) : quand rien ne change, la voix ressort
     EXACTEMENT identique.
   - Le volume est recalé en douceur sur celui de la voix d'origine.

   Les passages sans note (consonnes "s", "ch", "t", souffle) ne sont
   PAS touchés : ils sont recopiés tels quels, avec un fondu de quelques
   millisecondes vers la partie traitée.
   ===================================================================== */

const FONDU = 0.006;          // fondu entre son d'origine et son traité aux bords des notes (s)
const LISSAGE_VOLUME = 0.025; // fenêtre de mesure du volume pour le recalage (s)

/** Les marques ne dépendent que du son et de sa courbe de hauteur : on les garde en mémoire
 *  (l'autotune, les harmonies et le doublage décalent la même voix). */
const cacheMarques = new WeakMap();

/** Lecture "entre deux échantillons" (interpolation cubique de Catmull-Rom). */
function lireA(signal, position) {
  const i = Math.floor(position);
  const t = position - i;
  const n = signal.length;
  if (i < 1 || i + 2 >= n) return i >= 0 && i < n ? signal[i] : 0;
  const y0 = signal[i - 1], y1 = signal[i], y2 = signal[i + 1], y3 = signal[i + 2];
  return y1 + 0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0)));
}

/** Valeur d'une courbe (une valeur toutes les `pas` s) à l'échantillon t, en ligne droite entre deux mesures. */
function valeurEntre(tableau, t, sr, pas) {
  const x = t / sr / pas;
  const i = Math.max(0, Math.min(tableau.length - 1, Math.floor(x)));
  const j = Math.min(tableau.length - 1, i + 1);
  const a = tableau[i], b = tableau[j];
  if (!(a > 0) || !(b > 0)) return a > 0 ? a : b; // au bord d'une note : la valeur qui existe
  const f = Math.max(0, Math.min(1, x - i));
  return a + (b - a) * f;
}

/** Les morceaux "avec note" : suites de mesures où f0 > 0, en échantillons. */
function zonesVoisees(f0, pas, sr, n) {
  const zones = [];
  for (let i = 0; i < f0.length;) {
    if (!(f0[i] > 0)) { i++; continue; }
    let j = i;
    while (j < f0.length && f0[j] > 0) j++;
    const debut = Math.max(0, Math.round((i - 0.5) * pas * sr));
    const fin = Math.min(n, Math.round((j - 0.5) * pas * sr));
    if (fin - debut > 4) zones.push({ debut, fin });
    i = j;
  }
  return zones;
}

/**
 * Pose les marques d'analyse d'une zone : une par cycle, toujours au même endroit du cycle.
 * @returns {Float64Array} positions (en échantillons, avec décimales)
 */
function marquesDeZone(signal, sr, f0, pas, debut, fin) {
  const periodeA = (t) => sr / valeurEntre(f0, t, sr, pas);
  const marques = [];
  // Première marque : le plus grand pic des deux premiers cycles
  const p0 = periodeA(debut);
  let m = debut;
  for (let j = debut; j < Math.min(fin, debut + 2 * p0); j++) if (Math.abs(signal[j]) > Math.abs(signal[m])) m = j;
  marques.push(m);
  // Avant la première marque : on recule d'une période à la fois jusqu'au début de la zone
  for (let p = m - periodeA(m); p + periodeA(debut) > debut; p -= periodeA(debut)) marques.unshift(p);
  while (true) {
    const P = periodeA(m);
    const prevue = m + P;
    if (prevue >= fin) { marques.push(prevue); break; } // une dernière marque après la fin de la zone
    // On cherche, autour de la position prévue (± 20 % de période), l'endroit où le cycle
    // ressemble le plus au précédent ("corrélation" : on multiplie les deux formes d'onde).
    const rayon = Math.max(1, Math.floor(P * 0.2));
    const demi = Math.max(2, Math.round(P / 2));
    const saut = Math.max(1, Math.floor(P / 64)); // on ne compare qu'un échantillon sur "saut" : assez précis, bien plus rapide
    const ref = Math.round(m);
    const scores = new Float64Array(2 * rayon + 3);
    let meilleur = -Infinity, jMeilleur = Math.round(prevue);
    for (let dj = -rayon - 1; dj <= rayon + 1; dj++) {
      const j = Math.round(prevue) + dj;
      let s = 0, e = 0;
      for (let k = -demi; k <= demi; k += saut) {
        const a = signal[ref + k] ?? 0, b = signal[j + k] ?? 0;
        s += a * b; e += b * b;
      }
      const score = e > 0 ? s / Math.sqrt(e) : 0;
      scores[dj + rayon + 1] = score;
      if (Math.abs(dj) <= rayon && score > meilleur) { meilleur = score; jMeilleur = j; }
    }
    // Affinage entre deux échantillons (parabole passant par les 3 meilleurs points)
    const idx = jMeilleur - Math.round(prevue) + rayon + 1;
    const a = scores[idx - 1], b = scores[idx], c = scores[idx + 1];
    const den = a - 2 * b + c;
    let suivante = jMeilleur + (den < 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))) : 0);
    // Sécurité : jamais deux marques trop proches ou trop loin
    if (!(suivante > m + P * 0.6 && suivante < m + P * 1.4)) suivante = prevue;
    marques.push(suivante);
    m = suivante;
  }
  return Float64Array.from(marques);
}

function marquesDe(signal, sr, f0, pas) {
  const memoire = cacheMarques.get(signal);
  if (memoire && memoire.f0 === f0 && memoire.pas === pas && memoire.sr === sr) return memoire.zones;
  const zones = zonesVoisees(f0, pas, sr, signal.length);
  for (const z of zones) z.marques = marquesDeZone(signal, sr, f0, pas, z.debut, z.fin);
  cacheMarques.set(signal, { f0, pas, sr, zones });
  return zones;
}

/**
 * @param {Float32Array} signal
 * @param {number} sr
 * @param {Float32Array} f0      hauteur mesurée (Hz, 0 = pas de note), une valeur toutes les "pas" secondes
 * @param {number} pas
 * @param {Float32Array} ratios  facteur de hauteur voulu à chaque mesure (1 = inchangé, 2 = une octave au-dessus)
 * @param {{ consonnes?: number }} [options]  consonnes = volume des passages sans note (1 = tels quels).
 *        Utile pour les harmonies : des choristes ne doublent pas les "s" aussi fort que le chanteur.
 * @returns {Float32Array}
 */
export function decalerHauteur(signal, sr, f0, pas, ratios, options = {}) {
  const n = signal.length;
  const gainConsonnes = options.consonnes ?? 1;
  const sortie = new Float32Array(n);
  for (let i = 0; i < n; i++) sortie[i] = signal[i] * gainConsonnes;

  for (const zone of marquesDe(signal, sr, f0, pas)) {
    const { debut, fin, marques } = zone;
    const M = marques.length;
    if (M < 2) continue;
    // Le morceau traité (un peu plus large que la zone, pour les bords des grains)
    const marge = Math.ceil((marques[1] - marques[0]) * 2) + 4;
    const a0 = Math.max(0, debut - marge), a1 = Math.min(n, fin + marge);
    const morceau = new Float64Array(a1 - a0);
    const poids = new Float64Array(a1 - a0);

    let s = marques[0];
    let k = 0;
    while (s < fin) {
      // La marque d'analyse la plus proche de l'instant s
      while (k + 1 < M && Math.abs(marques[k + 1] - s) <= Math.abs(marques[k] - s)) k++;
      const centre = marques[k];
      const gauche = k > 0 ? centre - marques[k - 1] : marques[1] - marques[0];
      const droite = k + 1 < M ? marques[k + 1] - centre : gauche;
      const ratio = Math.max(0.25, Math.min(4, valeurEntre(ratios, s, sr, pas) || 1));
      // Grain : de la marque d'avant à la marque d'après, posé (avec décimales) autour de s
      const o0 = Math.max(a0, Math.ceil(s - gauche)), o1 = Math.min(a1 - 1, Math.floor(s + droite));
      for (let o = o0; o <= o1; o++) {
        const u = o - s;
        const x = u < 0 ? u / gauche : u / droite;   // de -1 à 1
        const w = 0.5 + 0.5 * Math.cos(Math.PI * x);
        if (w <= 0) continue;
        morceau[o - a0] += lireA(signal, centre + u) * w;
        poids[o - a0] += w;
      }
      // Prochain grain : une période "voulue" plus loin (période / ratio)
      s += droite / ratio;
    }
    // Là où les grains se chevauchent (note plus aiguë), on divise par le chevauchement
    for (let i = 0; i < morceau.length; i++) if (poids[i] > 1) morceau[i] /= poids[i];

    // Volume recalé sur celui de la voix d'origine (mesuré sur ~25 ms, très doux)
    const L = Math.max(8, Math.round(LISSAGE_VOLUME * sr));
    const cumulO = new Float64Array(morceau.length + 1), cumulT = new Float64Array(morceau.length + 1);
    // (seulement DANS la zone chantée : la consonne d'à côté ne doit pas fausser la mesure)
    for (let i = 0; i < morceau.length; i++) {
      const dedans = a0 + i >= debut && a0 + i < fin;
      cumulO[i + 1] = cumulO[i] + (dedans ? signal[a0 + i] * signal[a0 + i] : 0);
      cumulT[i + 1] = cumulT[i] + (dedans ? morceau[i] * morceau[i] : 0);
    }
    const R = Math.max(1, Math.min(Math.round(FONDU * sr), Math.floor((fin - debut) / 4)));
    for (let i = debut; i < fin; i++) {
      const j = i - a0;
      const g0 = Math.max(0, j - L), g1 = Math.min(morceau.length, j + L);
      const eO = cumulO[g1] - cumulO[g0], eT = cumulT[g1] - cumulT[g0];
      const gain = eT > 1e-12 ? Math.max(0.5, Math.min(2, Math.sqrt(eO / eT))) : 1;
      // Fondu aux bords de la zone : son d'origine dehors, son traité dedans
      const bord = Math.min(i - debut, fin - 1 - i);
      const m = bord >= R ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * bord) / R);
      const originel = signal[i] * (1 - m) * gainConsonnes;
      sortie[i] = originel + morceau[j] * gain * m;
    }
  }
  return sortie;
}
