/* =====================================================================
   lufs.js — mesurer le VOLUME RESSENTI d'un son (en LUFS)
   ---------------------------------------------------------------------
   Le "pic" (le point le plus fort) ne dit pas si un morceau PARAÎT fort :
   un morceau très compressé semble bien plus fort qu'un autre avec le
   même pic. Les plateformes (Spotify, YouTube, Deezer…) mesurent donc
   le volume RESSENTI, en LUFS, avec la norme internationale
   ITU-R BS.1770 :

     1. Filtre "K" : on imite l'oreille humaine, moins sensible aux
        graves et un peu plus aux aigus (deux filtres à la suite) ;
     2. on découpe le son en blocs de 400 ms (qui se chevauchent : un
        nouveau bloc toutes les 100 ms) et on mesure l'énergie de chacun ;
     3. on IGNORE les blocs presque silencieux (le "gating") : un blanc
        au milieu du morceau ne doit pas faire baisser la note ;
     4. on fait la moyenne de ce qui reste → le "volume intégré".

   Repères : -14 LUFS = niveau de Spotify / YouTube ;
             -8 à -6 LUFS = morceau rap / pop très "fort" (très compressé).

   Bonus : le "pic vrai" (true peak, en dBTP). Entre deux échantillons,
   le vrai signal peut monter plus haut que les échantillons eux-mêmes ;
   on le retrouve en "suréchantillonnant" (×4).

   Ce fichier ne dépend de rien : il travaille sur un AudioBuffer
   (ou tout objet { sampleRate, numberOfChannels, getChannelData }).
   ===================================================================== */

const DUREE_BLOC = 0.4;     // 400 ms
const PAS = 0.1;            // un nouveau bloc toutes les 100 ms (75 % de chevauchement)
const SEUIL_ABSOLU = -70;   // LUFS : en dessous, c'est du silence
const ECART_RELATIF = -10;  // LU : on ignore aussi ce qui est 10 LU sous la moyenne

/* ---------- Les filtres "biquad" ----------
   Un biquad est un petit filtre de base (5 nombres). On calcule ses
   coefficients selon la fréquence d'échantillonnage du son. */

/** Coefficients du filtre K (étapes 1 et 2), valables pour toute fréquence d'échantillonnage. */
function filtresK(sr) {
  // Étape 1 : un "plateau" qui monte les aigus d'environ +4 dB (l'effet de la tête)
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / sr);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const plateau = {
    b0: (Vh + Vb * K / Q + K * K) / a0,
    b1: 2 * (K * K - Vh) / a0,
    b2: (Vh - Vb * K / Q + K * K) / a0,
    a1: 2 * (K * K - 1) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
  // Étape 2 : un "coupe-bas" vers 38 Hz (l'oreille entend mal les très graves)
  f0 = 38.13547087602444; Q = 0.5003270373238773;
  K = Math.tan(Math.PI * f0 / sr);
  a0 = 1 + K / Q + K * K;
  const coupeBas = {
    b0: 1, b1: -2, b2: 1, // (c'est ainsi dans la norme : pas divisés par a0)
    a1: 2 * (K * K - 1) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
  return [plateau, coupeBas];
}

/** Filtre passe-bas ou passe-haut simple (formules classiques "Audio EQ Cookbook"). */
function biquad(type, frequence, sr, Q = Math.SQRT1_2) {
  const w = 2 * Math.PI * frequence / sr;
  const alpha = Math.sin(w) / (2 * Q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  // Passe-bas : b = [(1-cos)/2, 1-cos, (1-cos)/2] ; passe-haut : b = [(1+cos)/2, -(1+cos), (1+cos)/2]
  const b = type === 'passe-bas' ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2] : [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  return { b0: b[0] / a0, b1: b[1] / a0, b2: b[2] / a0, a1: -2 * cos / a0, a2: (1 - alpha) / a0 };
}

/**
 * Passe un signal dans une suite de biquads. Renvoie un NOUVEAU tableau
 * (l'original n'est pas touché). Chaque filtre est appliqué en une passe,
 * avec des variables locales : c'est ce qui rend le calcul rapide.
 */
function filtrer(donnees, filtres) {
  const sortie = new Float32Array(donnees); // une copie
  const n = sortie.length;
  for (const { b0, b1, b2, a1, a2 } of filtres) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0; // les 2 entrées et 2 sorties précédentes
    for (let i = 0; i < n; i++) {
      const x = sortie[i];
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      sortie[i] = y;
    }
  }
  return sortie;
}

/** Somme des carrés d'un tableau, entre debut (inclus) et fin (exclu). */
function sommeCarres(d, debut = 0, fin = d.length) {
  let s = 0;
  for (let i = debut; i < fin; i++) s += d[i] * d[i];
  return s;
}

/** Poids de chaque canal (norme) : 1 pour gauche, droite, centre ; 1,41 pour les canaux "surround". */
function poidsCanal(c, nbCanaux) {
  if (nbCanaux >= 5 && c >= 4) return 1.41; // 5.1 : Ls et Rs (le canal 3, LFE, est ignoré plus bas)
  return 1;
}

const versLufs = (puissance) => (puissance > 0 ? -0.691 + 10 * Math.log10(puissance) : -Infinity);
const versDb = (amplitude) => (amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity);

/**
 * Pic vrai (true peak) : on suréchantillonne ×4 avec un filtre
 * d'interpolation (sinus cardinal fenêtré, 12 points par phase)
 * et on garde la plus grande valeur trouvée.
 */
function picVraiCanal(donnees) {
  const FACTEUR = 4, DEMI = 6; // 12 échantillons de chaque côté
  // Les 3 phases intermédiaires (1/4, 2/4, 3/4) : la phase 0 = les échantillons eux-mêmes
  const TAPS = 2 * DEMI;
  // Tous les coefficients à la suite : phase 1 (12 nombres), phase 2, phase 3
  const coefs = new Float64Array((FACTEUR - 1) * TAPS);
  for (let p = 1; p < FACTEUR; p++) {
    const fraction = p / FACTEUR;
    let somme = 0;
    for (let k = 0; k < TAPS; k++) {
      const t = k - DEMI + 1 - fraction;          // distance (en échantillons) au point voulu
      const sinc = Math.sin(Math.PI * t) / (Math.PI * t); // t n'est jamais entier ici
      const fenetre = 0.5 + 0.5 * Math.cos(Math.PI * t / DEMI); // fenêtre de Hann
      coefs[(p - 1) * TAPS + k] = sinc * fenetre;
      somme += sinc * fenetre;
    }
    for (let k = 0; k < TAPS; k++) coefs[(p - 1) * TAPS + k] /= somme; // gain 1 pour les graves
  }
  let pic = 0;
  const n = donnees.length;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(donnees[i]);
    if (a > pic) pic = a;
  }
  // Raccourci : si le pic échantillon est minuscule, inutile de chercher plus loin
  if (pic < 1e-6) return pic;
  for (let i = DEMI - 1; i < n - DEMI; i++) {
    // Entre donnees[i] et donnees[i+1], le vrai signal ne peut dépasser le pic
    // que si ces deux échantillons sont déjà assez forts : sinon on passe (plus rapide)
    const seuil = pic * 0.5;
    if (donnees[i] < seuil && donnees[i] > -seuil && donnees[i + 1] < seuil && donnees[i + 1] > -seuil) continue;
    const depart = i - DEMI + 1;
    for (let p = 0; p < coefs.length; p += TAPS) {
      let v = 0;
      for (let k = 0; k < TAPS; k++) v += coefs[p + k] * donnees[depart + k];
      if (v > pic) pic = v; else if (-v > pic) pic = -v;
    }
  }
  return pic;
}

/**
 * Mesure le volume ressenti d'un son, selon ITU-R BS.1770-4 / EBU R128.
 * @param {AudioBuffer} buffer
 * @param {{ picVrai?: boolean }} options  picVrai: false pour aller plus vite
 * @returns {{ integre: number, picVrai: number|null, picEchantillon: number }}
 *   integre : volume intégré en LUFS (-Infinity si tout est silencieux)
 *   picVrai : pic vrai en dBTP (null si non demandé)
 *   picEchantillon : plus grand échantillon, en dBFS
 */
export function mesurerLufs(buffer, { picVrai = true } = {}) {
  const sr = buffer.sampleRate;
  const nbCanaux = buffer.numberOfChannels;
  const tailleSegment = Math.round(PAS * sr);              // 100 ms
  const nbSegments = Math.floor(buffer.length / tailleSegment);
  const segmentsParBloc = Math.round(DUREE_BLOC / PAS);    // 4 segments = 400 ms
  const filtres = filtresK(sr);

  // Énergie (pondérée par canal) de chaque tranche de 100 ms
  const energies = new Float64Array(nbSegments);
  let picEch = 0, picV = 0;
  for (let c = 0; c < nbCanaux; c++) {
    if (nbCanaux >= 6 && c === 3) continue; // le caisson de basses (LFE) ne compte pas
    const poids = poidsCanal(c, nbCanaux);
    const donnees = buffer.getChannelData(c);
    const filtre = filtrer(donnees, filtres);
    for (let s = 0; s < nbSegments; s++) energies[s] += poids * sommeCarres(filtre, s * tailleSegment, (s + 1) * tailleSegment);
    for (let i = 0; i < donnees.length; i++) { const a = Math.abs(donnees[i]); if (a > picEch) picEch = a; }
    if (picVrai) picV = Math.max(picV, picVraiCanal(donnees));
  }

  // Blocs de 400 ms (4 tranches), un nouveau toutes les 100 ms
  const echantillonsParBloc = tailleSegment * segmentsParBloc;
  const blocs = [];
  for (let b = 0; b + segmentsParBloc <= nbSegments; b++) {
    let somme = 0;
    for (let k = 0; k < segmentsParBloc; k++) somme += energies[b + k];
    blocs.push(somme / echantillonsParBloc);
  }

  // Gating 1 : on enlève le silence (blocs sous -70 LUFS)
  const audibles = blocs.filter((z) => versLufs(z) > SEUIL_ABSOLU);
  let integre = -Infinity;
  if (audibles.length) {
    const moyenne = audibles.reduce((a, z) => a + z, 0) / audibles.length;
    // Gating 2 : on enlève aussi les passages 10 LU sous la moyenne (fins de phrases, intros calmes…)
    const seuilRelatif = versLufs(moyenne) + ECART_RELATIF;
    const gardes = audibles.filter((z) => versLufs(z) > seuilRelatif);
    if (gardes.length) integre = versLufs(gardes.reduce((a, z) => a + z, 0) / gardes.length);
  }

  return {
    integre,
    picVrai: picVrai ? versDb(picV) : null,
    picEchantillon: versDb(picEch),
  };
}

/**
 * Équilibre tonal en 3 bandes : quelle part de l'énergie est dans
 *   - les GRAVES (sous 250 Hz : basse, kick, 808) ;
 *   - les MÉDIUMS (250 Hz à 4 kHz : le cœur de la voix, les mélodies) ;
 *   - les AIGUS (au-dessus de 4 kHz : brillance, "s", cymbales).
 * Les valeurs sont en dB RELATIFS au total : le volume général du morceau
 * ne compte pas, seule la répartition compte (on peut comparer deux
 * morceaux de volumes différents).
 * @returns {{ graves: number, mediums: number, aigus: number }}
 */
export function equilibreTonal(buffer) {
  const sr = buffer.sampleRate;
  const n = buffer.length;
  // On mélange les canaux en mono (suffisant pour la répartition des fréquences)
  const mono = new Float32Array(n);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i] / buffer.numberOfChannels;
  }
  // Filtres à 24 dB/octave (deux biquads à la suite) pour bien séparer les bandes
  const bas = (f) => [biquad('passe-bas', f, sr), biquad('passe-bas', f, sr)];
  const haut = (f) => [biquad('passe-haut', f, sr), biquad('passe-haut', f, sr)];
  const energie = (filtres) => sommeCarres(filtrer(mono, filtres));
  const e = {
    graves: energie(bas(250)),
    mediums: energie([...haut(250), ...bas(4000)]),
    aigus: energie(haut(4000)),
  };
  const total = e.graves + e.mediums + e.aigus;
  const rel = (x) => (total > 0 && x > 0 ? 10 * Math.log10(x / total) : -Infinity);
  return { graves: rel(e.graves), mediums: rel(e.mediums), aigus: rel(e.aigus) };
}
