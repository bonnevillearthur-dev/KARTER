/* =====================================================================
   hauteur.js — trouver la note que tu chantes, à chaque instant
   ---------------------------------------------------------------------
   LA HAUTEUR D'UN SON
   Une voix qui chante une note, c'est une forme d'onde qui se RÉPÈTE.
   Le temps d'une répétition s'appelle la "période" : plus elle est
   courte, plus la note est aiguë. Un La 440 Hz se répète 440 fois par
   seconde (période = 2,27 ms).

   L'ALGORITHME YIN (de Cheveigné & Kawahara, 2002)
   Pour chaque petit morceau de voix, on compare le son avec lui-même
   décalé de τ échantillons. Quand τ = la période, les deux se
   superposent presque parfaitement : la "différence" tombe près de zéro.

   LE PIÈGE DES OCTAVES, ET LA SOLUTION "pYIN"
   Le YIN de base prend le PREMIER creux assez profond. Mais quand une
   harmonique est très forte (ex. le "o" ou le "a" de certaines voix),
   la moitié de la période fait aussi un creux : la note est trouvée une
   octave trop haut, puis ça saute d'une octave à l'autre.
   On s'inspire donc de pYIN (Mauch & Dixon, 2014) :
     1. pour chaque instant, on garde PLUSIEURS candidats (tous les
        creux), chacun avec un "coût" (creux profond = coût faible) ;
     2. on ajoute un candidat "pas de note" (consonne, souffle, silence) ;
     3. on cherche le CHEMIN le moins coûteux à travers toute la prise
        (algorithme de Viterbi) : sauter d'une octave d'un instant à
        l'autre coûte cher, passer de "note" à "pas de note" aussi.
   Résultat : une courbe stable, sans sauts d'octave isolés, qui
   suit quand même le vibrato et les glissés.

   LES CONSONNES ("s", "ch", "f")
   Un souffle très aigu n'a pas de note : on le repère (beaucoup
   d'aigus, peu de répétition) pour qu'il ne soit pas autotuné.

   Pour aller plus vite, on travaille sur une version de la voix
   ralentie à ~12 000 échantillons par seconde : largement assez pour
   une voix (de 70 Hz à 1 000 Hz).

   LE DÉCOUPAGE EN NOTES
   La courbe de hauteur bouge sans arrêt (vibrato, glissés). Pour
   l'éditeur, on la découpe en "notes" : des morceaux où la hauteur
   reste à peu près sur le même demi-ton.
   ===================================================================== */

import { souschantillonner } from './filtres.js';
import { hzVersMidi } from './gammes.js';

const FREQ_ANALYSE = 12000;
const F_MIN = 70;     // la note la plus grave cherchée (Hz)
const F_MAX = 1000;   // la plus aiguë
const MAX_CANDIDATS = 5;

// Les "coûts" du chemin (même unité que la profondeur d'un creux YIN : 0 = parfait, 1 = rien)
const COUT_SANS_NOTE = 0.22;      // en dessous, un creux est plus probable qu'un "pas de note"
const COUT_PAR_OCTAVE_PLUS_BAS = 0.04; // à creux égal, on préfère la période la plus courte
const COUT_PAR_DEMI_TON = 0.035;  // changer de hauteur d'un instant à l'autre (5 ms)
const COUT_BASCULE = 0.12;        // passer de "note" à "pas de note" (ou l'inverse)

/**
 * Courbe de hauteur d'une voix.
 * @param {Float32Array} signal
 * @param {number} sr
 * @returns {{ pas: number, f0: Float32Array }}  pas = durée entre deux mesures (s),
 *          f0[i] = hauteur en Hz à l'instant i × pas (0 = pas de note : silence, souffle, consonne)
 */
export function detecterHauteur(signal, sr) {
  const facteur = Math.max(1, Math.round(sr / FREQ_ANALYSE));
  const x = souschantillonner(signal, facteur, sr);
  const fs = sr / facteur;
  const tauMin = Math.floor(fs / F_MAX);
  const tauMax = Math.ceil(fs / F_MIN);
  const W = tauMax + 64;                 // taille de la fenêtre de comparaison
  const saut = Math.round(fs * 0.005);   // une mesure toutes les 5 ms
  const nb = Math.max(0, Math.floor((x.length - W - tauMax - 1) / saut) + 1);
  const nbMesures = Math.ceil(signal.length / sr / (saut / fs)) + 1;
  const d = new Float32Array(tauMax + 2);
  const seuilSilence = Math.pow(10, -48 / 20);

  // Pour chaque mesure : les candidats (période, coût). Rien = silence.
  const candidats = new Array(nbMesures).fill(null);

  for (let t = 0; t < nb; t++) {
    const debut = t * saut;
    const index = Math.round((debut + W / 2) / saut);
    if (index >= nbMesures) break;
    // Silence : pas la peine de chercher une note
    let energie = 0;
    for (let j = 0; j < W; j++) energie += x[debut + j] * x[debut + j];
    if (Math.sqrt(energie / W) < seuilSilence) continue;

    // 1 et 2. Différence entre le son et lui-même décalé de τ, normalisée
    differenceYin(x, debut, W, tauMax + 1, d);
    // 3. Tous les creux (minimums locaux) un peu profonds = les candidats
    const liste = [];
    for (let tau = Math.max(2, tauMin); tau <= tauMax; tau++) {
      if (d[tau] < 0.45 && d[tau] < d[tau - 1] && d[tau] <= d[tau + 1]) {
        // Interpolation parabolique : on affine entre deux échantillons
        const a = d[tau - 1], b = d[tau], c = d[tau + 1];
        const den = a - 2 * b + c;
        const dec = den > 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))) : 0;
        liste.push({ periode: tau + dec, creux: Math.max(0, b - 0.25 * (a - c) * dec) });
      }
    }
    if (liste.length === 0) { candidats[index] = []; continue; }
    // On garde les plus courtes périodes (au plus MAX_CANDIDATS) : les creux plus loin ne
    // sont que des multiples (2, 3, 4 périodes…), c'est-à-dire des notes bien trop graves
    liste.length = Math.min(liste.length, MAX_CANDIDATS);
    // Vérification "à pleine résolution" : à 12 kHz, une note aiguë tombe entre deux
    // échantillons et son creux paraît moins profond que celui de l'octave du dessous.
    // On remesure chaque candidat sur le son d'origine, au plus près.
    for (const c of liste) if (c.creux < 0.3) affiner(c, signal, debut * facteur, W * facteur, facteur);
    const plusCourte = Math.min(...liste.map((c) => c.periode));

    // 4. Est-ce un souffle aigu ("s", "ch") ? On mesure la "brillance" sur le son d'origine
    //    (énergie des différences d'un échantillon au suivant / énergie totale).
    const a0 = Math.max(1, debut * facteur), a1 = Math.min(signal.length, (debut + W) * facteur);
    let e = 0, ed = 0;
    for (let j = a0; j < a1; j++) { e += signal[j] * signal[j]; const dd = signal[j] - signal[j - 1]; ed += dd * dd; }
    // Fréquence "moyenne" du son : au-dessus de ~3,5 kHz, c'est un souffle, pas une voyelle
    const freqMoyenne = e > 0 ? (sr / Math.PI) * Math.asin(Math.min(1, Math.sqrt(ed / e) / 2)) : 0;
    // … sauf si une note très claire s'entend malgré tout (voix soufflée, "z", "v") : on la garde.
    const plusNet = Math.min(...liste.map((c) => c.creux));
    const souffle = Math.max(0, Math.min(1, (freqMoyenne - 2500) / 2000)) * Math.max(0, Math.min(1, (plusNet - 0.05) / 0.15));

    candidats[index] = liste.map((c) => ({
      hz: fs / c.periode,
      cout: c.creux + COUT_PAR_OCTAVE_PLUS_BAS * Math.log2(c.periode / plusCourte) + 0.3 * souffle,
    }));
  }
  return { pas: saut / fs, f0: nettoyerCourbe(cheminLePlusProbable(candidats)) };
}

/**
 * YIN, étapes 1 et 2 : d[τ] = différence entre le son et lui-même décalé de τ, puis
 * normalisation "moyenne cumulée" (rend la mesure indépendante du volume).
 * (Fonction séparée : le navigateur l'optimise bien mieux, c'est la boucle la plus lourde.)
 */
function differenceYin(x, debut, W, tauMax, d) {
  for (let tau = 1; tau <= tauMax; tau++) {
    let somme = 0;
    for (let j = 0; j < W; j++) {
      const ecart = x[debut + j] - x[debut + j + tau];
      somme += ecart * ecart;
    }
    d[tau] = somme;
  }
  let cumul = 0;
  d[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) {
    cumul += d[tau];
    d[tau] = cumul > 0 ? (d[tau] * tau) / cumul : 1;
  }
}

/**
 * Remesure un candidat sur le son d'origine (pleine résolution) : on essaie les décalages
 * autour de la période trouvée et on garde le plus ressemblant.
 * Mesure = 1 − "corrélation normalisée" (comme RAPT / MPM) : 0 = même forme, 1 = sans rapport.
 * Elle ne dépend pas du volume : une note qui s'éteint (le cycle suivant est plus faible)
 * reste reconnue, alors que YIN la voit "moins répétée" et peut sauter à l'octave.
 * Met à jour c.periode (en échantillons de l'analyse) et c.creux.
 */
function affiner(c, signal, debut, longueur, facteur) {
  if (facteur <= 1) return;
  const centre = Math.round(c.periode * facteur);
  const mesure = (tau) => {
    let produit = 0, ea = 0, eb = 0;
    const fin = Math.min(longueur, signal.length - debut - tau);
    for (let j = 0; j < fin; j++) {
      const a = signal[debut + j], b = signal[debut + j + tau];
      produit += a * b; ea += a * a; eb += b * b;
    }
    return ea > 0 && eb > 0 ? 1 - produit / Math.sqrt(ea * eb) : 1;
  };
  let meilleur = Infinity, tauMeilleur = centre;
  const valeurs = new Map();
  const rayon = Math.ceil(facteur / 2) + 1; // la période à 12 kHz est déjà juste à ±½ échantillon près
  for (let tau = centre - rayon; tau <= centre + rayon; tau++) {
    if (tau < 2) continue;
    const v = mesure(tau);
    valeurs.set(tau, v);
    if (v < meilleur) { meilleur = v; tauMeilleur = tau; }
  }
  const a = valeurs.get(tauMeilleur - 1) ?? mesure(tauMeilleur - 1);
  const b = meilleur;
  const d = valeurs.get(tauMeilleur + 1) ?? mesure(tauMeilleur + 1);
  const den = a - 2 * b + d;
  const dec = den > 0 ? Math.max(-0.5, Math.min(0.5, (a - d) / (2 * den))) : 0;
  c.periode = (tauMeilleur + dec) / facteur;
  // Même échelle que le creux YIN (≈ 1 − ressemblance). On garde la meilleure des deux mesures :
  // à pleine résolution, un souffle très aigu (hors de la voix) rend la ressemblance moins bonne.
  c.creux = Math.min(c.creux, Math.max(0, b - 0.25 * (a - d) * dec));
}

/**
 * Viterbi : choisit, pour chaque mesure, un candidat (ou "pas de note") de façon que le
 * total (coûts des candidats + coûts des changements) soit le plus petit possible.
 * État 0 = pas de note ; états 1..k = les candidats de la mesure.
 */
function cheminLePlusProbable(candidats) {
  const n = candidats.length;
  const f0 = new Float32Array(n);
  const retour = new Array(n);   // pour chaque mesure : d'où vient le meilleur chemin vers chaque état
  let precedents = [{ hz: 0 }];  // états de la mesure précédente
  let couts = [0];
  for (let i = 0; i < n; i++) {
    const liste = candidats[i] ?? [];
    const etats = [{ hz: 0, cout: liste.length || candidats[i] ? COUT_SANS_NOTE : 0 }, ...(candidats[i] ? liste : [])];
    // Silence complet : "pas de note" ne coûte rien, et les notes n'existent pas
    if (!candidats[i]) etats[0].cout = 0;
    const nouveaux = new Float64Array(etats.length);
    const origine = new Int16Array(etats.length);
    for (let s = 0; s < etats.length; s++) {
      let meilleur = Infinity, arg = 0;
      for (let p = 0; p < precedents.length; p++) {
        let transition;
        const a = precedents[p].hz, b = etats[s].hz;
        if (a > 0 && b > 0) transition = COUT_PAR_DEMI_TON * Math.max(0, Math.abs(12 * Math.log2(b / a)) - 0.3);
        else transition = (a > 0) !== (b > 0) ? COUT_BASCULE : 0;
        const c = couts[p] + transition;
        if (c < meilleur) { meilleur = c; arg = p; }
      }
      nouveaux[s] = meilleur + etats[s].cout;
      origine[s] = arg;
    }
    retour[i] = { etats, origine };
    precedents = etats;
    couts = nouveaux;
  }
  // Remontée du chemin depuis la fin
  let s = 0;
  for (let k = 1; k < couts.length; k++) if (couts[k] < couts[s]) s = k;
  for (let i = n - 1; i >= 0; i--) {
    f0[i] = retour[i].etats[s].hz;
    s = retour[i].origine[s];
  }
  return f0;
}

/** Filtre médian (enlève les petites erreurs isolées) + on enlève les "notes" trop courtes pour être chantées. */
function nettoyerCourbe(f0) {
  // Îlots d'octave : quelques mesures pile une octave au-dessus (ou en dessous) de leurs
  // voisines sur ±75 ms, souvent au début ou à la fin d'une note (quand le son s'éteint).
  // On les remet à la bonne octave. Un vrai saut d'octave chanté, lui, dure plus longtemps :
  // la majorité des voisines change d'octave avec lui, il n'est pas touché.
  const RAYON = 15;
  const corrige = f0.slice();
  const voisines = [];
  for (let i = 0; i < f0.length; i++) {
    if (!(f0[i] > 0)) continue;
    voisines.length = 0;
    for (let j = i - 1; j >= Math.max(0, i - RAYON) && f0[j] > 0; j--) voisines.push(f0[j]);
    for (let j = i + 1; j <= Math.min(f0.length - 1, i + RAYON) && f0[j] > 0; j++) voisines.push(f0[j]);
    if (voisines.length < 4) continue;
    voisines.sort((a, b) => a - b);
    const ecart = 12 * Math.log2(f0[i] / voisines[voisines.length >> 1]);
    if (Math.abs(ecart - 12) < 1.5) corrige[i] = f0[i] / 2;
    else if (Math.abs(ecart + 12) < 1.5) corrige[i] = f0[i] * 2;
  }
  f0 = corrige;
  const sortie = new Float32Array(f0.length);
  const fenetre = [];
  for (let i = 0; i < f0.length; i++) {
    if (f0[i] === 0) continue;
    fenetre.length = 0;
    for (let j = i - 2; j <= i + 2; j++) if (f0[j] > 0) fenetre.push(f0[j]);
    fenetre.sort((a, b) => a - b);
    sortie[i] = fenetre[fenetre.length >> 1];
  }
  // Trou d'une seule mesure entre deux mesures voisines : on le bouche
  for (let i = 1; i < f0.length - 1; i++) {
    if (sortie[i] === 0 && sortie[i - 1] > 0 && sortie[i + 1] > 0) sortie[i] = (sortie[i - 1] + sortie[i + 1]) / 2;
  }
  // Une "note" de moins de 25 ms (5 mesures) au milieu de rien : c'est du bruit, on l'efface
  for (let i = 0; i < sortie.length;) {
    if (sortie[i] === 0) { i++; continue; }
    let j = i;
    while (j < sortie.length && sortie[j] > 0) j++;
    if (j - i < 5) sortie.fill(0, i, j);
    i = j;
  }
  return sortie;
}

/**
 * Découpe la courbe de hauteur en notes.
 * @returns {{ debut: number, fin: number, moyenne: number }[]}  temps en secondes, moyenne en MIDI (avec décimales)
 */
export function segmenterNotes(f0, pas) {
  const notes = [];
  let courante = null;
  const terminer = () => {
    if (courante && courante.valeurs.length * pas >= 0.06) {
      const tri = [...courante.valeurs].sort((a, b) => a - b);
      notes.push({ debut: courante.debut * pas, fin: (courante.fin + 1) * pas, moyenne: tri[tri.length >> 1] });
    }
    courante = null;
  };
  let ecartsDeSuite = 0;
  for (let i = 0; i < f0.length; i++) {
    if (f0[i] <= 0) { terminer(); ecartsDeSuite = 0; continue; }
    const midi = hzVersMidi(f0[i]);
    if (!courante) { courante = { debut: i, fin: i, valeurs: [midi], reference: midi }; continue; }
    // On compare à la médiane récente de la note (le vibrato ne coupe pas la note)
    if (Math.abs(midi - courante.reference) > 0.75) {
      ecartsDeSuite++;
      // Changement de note confirmé sur 4 mesures (20 ms) : on coupe
      if (ecartsDeSuite >= 4) {
        const debutNouvelle = i - ecartsDeSuite + 1;
        const valeursNouvelle = [];
        for (let j = debutNouvelle; j <= i; j++) valeursNouvelle.push(hzVersMidi(f0[j]));
        courante.valeurs.length -= ecartsDeSuite - 1;
        courante.fin = debutNouvelle - 1;
        terminer();
        courante = { debut: debutNouvelle, fin: i, valeurs: valeursNouvelle, reference: midi };
        ecartsDeSuite = 0;
        continue;
      }
    } else {
      ecartsDeSuite = 0;
    }
    courante.valeurs.push(midi);
    courante.fin = i;
    if (courante.valeurs.length % 8 === 0) {
      const recentes = courante.valeurs.slice(-24).sort((a, b) => a - b);
      courante.reference = recentes[recentes.length >> 1];
    }
  }
  terminer();
  return notes;
}
