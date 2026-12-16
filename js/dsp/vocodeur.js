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

   On découpe les deux sons en bandes de fréquences (des graves aux
   aigus). Pour chaque petite tranche de temps, on mesure l'énergie de
   ta voix dans chaque bande, et on donne cette même énergie à la bande
   correspondante du synthé. Résultat : le synthé "prononce" tes mots.

   CE QUI FAIT UN BON VOCODEUR (et ce qu'on fait ici)
   - Beaucoup de bandes, qui se chevauchent en douceur : au lieu d'une
     trentaine de bandes fixes, on mesure la "courbe" de la voix fréquence
     par fréquence, puis on la lisse (environ 1/10e d'octave dans les
     aigus : l'équivalent d'un vocodeur à ~40 bandes).
   - Mais jamais plus fin que l'écart entre deux harmoniques ! Sinon :
       · les harmoniques de TA voix passent dans le synthé (on entend
         ta note à travers le robot, ça sonne "faux") ;
       · les "trous" entre les harmoniques du synthé reçoivent un gain
         énorme et se remplissent de souffle (son sale, sifflant).
     Le lissage s'élargit donc selon la note chantée et la note jouée.
   - Une enveloppe qui monte tout de suite (attaques nettes) et qui
     redescend vite (~10 ms) : les mots restent nets, sans traîner.
   - LES CONSONNES ("s", "ch", "t") n'ont pas de note : un synthé ne
     peut pas les prononcer. Comme les vocodeurs de studio, on laisse
     passer les AIGUS de ta vraie voix (au-dessus de ~4 kHz) : un peu
     pendant les voyelles (de l'"air"), complètement pendant les
     consonnes. Le synthé reçoit aussi du souffle à ces moments-là.
     C'est ce qui rend les paroles compréhensibles.

   QUELLES NOTES JOUE LE SYNTHÉ ?
   Ici, pas besoin de clavier : le synthé suit la note que tu chantes,
   aimantée sur la gamme du morceau (comme un autotune réglé à fond).
     - Robot  : une seule note (deux oscillateurs légèrement désaccordés)
     - Chœur  : la note + deux notes de l'accord en dessous (+ l'octave)
     - Aigu   : la note + tierce et quinte au-dessus (+ l'octave)
     - Grave  : une et deux octaves plus bas (voix de géant / de monstre)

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
          // Deux oscillateurs par note, désaccordés de ± 8 centièmes (son plus large)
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
    s += hasard() * (0.03 + (1 - voise) * 0.4);
    sortie[i] = s;
  }
  return sortie;
}

/**
 * Lissage "en triangle" d'un spectre, avec une largeur qui peut changer d'une fréquence à
 * l'autre (deux passages d'une moyenne glissante = un triangle). Rapide grâce aux sommes cumulées.
 */
function lisserSpectre(entree, largeurs, tampon, cumul, sortie) {
  const n = entree.length;
  let source = entree;
  for (let passage = 0; passage < 2; passage++) {
    const cible = passage === 0 ? tampon : sortie;
    cumul[0] = 0;
    for (let k = 0; k < n; k++) cumul[k + 1] = cumul[k] + source[k];
    for (let k = 0; k < n; k++) {
      const w = largeurs[k];
      const a = Math.max(0, k - w), b = Math.min(n - 1, k + w);
      cible[k] = (cumul[b + 1] - cumul[a]) / (b - a + 1);
    }
    source = tampon;
  }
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
  const { style = 'robot', racine = 0, mode = 'mineur' } = reglages;
  const hzParBin = sr / N;

  const fMin = 90;                                  // sous ~60 Hz : rien (grondements)
  const binBas = Math.floor((fMin * 0.7) / hzParBin);
  // Passage des aigus de la vraie voix (consonnes) : de 0 à 1 entre 3,5 et 7 kHz
  const aigus = new Float64Array(moitie);
  for (let k = 0; k < moitie; k++) {
    const t = Math.max(0, Math.min(1, ((k * hzParBin) - 3500) / 3500));
    aigus[k] = t * t * (3 - 2 * t);
  }

  const reM = new Float64Array(N), imM = new Float64Array(N);
  const reP = new Float64Array(N), imP = new Float64Array(N);
  const pVoix = new Float64Array(moitie), pPorteuse = new Float64Array(moitie);
  const envVoix = new Float64Array(moitie), envPorteuse = new Float64Array(moitie);
  const enveloppe = new Float64Array(moitie);       // courbe de la voix, lissée dans le temps
  const largeurs = new Int32Array(moitie);
  const tampon = new Float64Array(moitie), cumul = new Float64Array(moitie + 1);
  const sortie = new Float32Array(voix.length);
  const nbTranches = Math.ceil((voix.length + N) / saut);
  const relache = Math.exp(-saut / (0.009 * sr));   // l'enveloppe redescend en ~10 ms (la tranche de 23 ms lisse déjà)
  let sansNote = 1;                                 // 1 = consonne / souffle, 0 = voyelle chantée (lissé)
  let derniereNote = 0;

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

    // 1. Quelle note à cet instant (au centre de la tranche) ?
    const indexNote = Math.max(0, Math.min(voulue.length - 1, Math.round((debut + N / 2) / sr / pas)));
    const h = voulue[indexNote] || 0;
    sansNote += ((h > 0 ? 0 : 1) - sansNote) * 0.5;
    if (h > 0) derniereNote = aimanterGamme(h, racine, mode);
    // Écart entre harmoniques : celui de la voix (note chantée) et celui du synthé (sa note la plus grave)
    let ecartHarmoniques = h > 0 ? midiVersHz(h) : 0;
    if (derniereNote > 0) {
      const plusGrave = Math.min(...notesDuStyle(style, derniereNote, racine, mode).map(([n]) => n));
      ecartHarmoniques = Math.max(ecartHarmoniques, midiVersHz(plusGrave + demiTons));
    }
    // Largeur du lissage (en "bins" de chaque côté) : au moins un écart d'harmoniques,
    // et ~1/10e d'octave dans les aigus.
    const largeurHarm = ecartHarmoniques / hzParBin / 2;
    for (let k = 0; k < moitie; k++) largeurs[k] = Math.max(1, Math.round(Math.max(largeurHarm, k * 0.035)));

    // 2. Les deux "courbes" (enveloppes spectrales), lissées
    for (let k = 0; k < moitie; k++) {
      pVoix[k] = reM[k] * reM[k] + imM[k] * imM[k];
      pPorteuse[k] = reP[k] * reP[k] + imP[k] * imP[k];
    }
    lisserSpectre(pVoix, largeurs, tampon, cumul, envVoix);
    lisserSpectre(pPorteuse, largeurs, tampon, cumul, envPorteuse);
    let moyennePorteuse = 0;
    for (let k = 0; k < moitie; k++) moyennePorteuse += envPorteuse[k];
    const plancher = (moyennePorteuse / moitie) * 1e-3 + 1e-12;

    // 3. Gain de chaque fréquence : le synthé prend la courbe de la voix.
    //    Les aigus de la vraie voix passent en plus (consonnes), en fondu "à puissance constante".
    const ouverture = 0.3 + 0.7 * sansNote;
    for (let k = 0; k < moitie; k++) {
      const e = envVoix[k];
      enveloppe[k] = e > enveloppe[k] ? e : enveloppe[k] * relache + e * (1 - relache);
      if (k < binBas) { reP[k] = 0; imP[k] = 0; continue; }
      const g = Math.sqrt(enveloppe[k] / (envPorteuse[k] + plancher));
      const angle = aigus[k] * ouverture * (Math.PI / 2);
      const gSynthe = g * Math.cos(angle), gVoix = Math.sin(angle);
      reP[k] = reP[k] * gSynthe + reM[k] * gVoix;
      imP[k] = imP[k] * gSynthe + imM[k] * gVoix;
    }
    for (let k = 1; k < N / 2; k++) { reP[N - k] = reP[k]; imP[N - k] = -imP[k]; }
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
