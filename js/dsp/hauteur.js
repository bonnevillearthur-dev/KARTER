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
   On cherche donc le premier τ où la différence est très faible.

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
const SEUIL_YIN = 0.15;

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
  const nb = Math.max(0, Math.floor((x.length - W - tauMax) / saut) + 1);
  const f0 = new Float32Array(Math.ceil(signal.length / sr / (saut / fs)) + 1);
  const d = new Float32Array(tauMax + 1);
  const seuilSilence = Math.pow(10, -48 / 20);

  for (let t = 0; t < nb; t++) {
    const debut = t * saut;
    // Silence : pas la peine de chercher une note
    let energie = 0;
    for (let j = 0; j < W; j++) energie += x[debut + j] * x[debut + j];
    if (Math.sqrt(energie / W) < seuilSilence) continue;

    // 1. Différence entre le son et lui-même décalé de τ
    for (let tau = 1; tau <= tauMax; tau++) {
      let somme = 0;
      for (let j = 0; j < W; j++) {
        const ecart = x[debut + j] - x[debut + j + tau];
        somme += ecart * ecart;
      }
      d[tau] = somme;
    }
    // 2. Normalisation "moyenne cumulée" : rend le seuil indépendant du volume
    let cumul = 0;
    d[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      cumul += d[tau];
      d[tau] = cumul > 0 ? (d[tau] * tau) / cumul : 1;
    }
    // 3. Premier creux sous le seuil
    let trouve = -1;
    for (let tau = tauMin; tau < tauMax; tau++) {
      if (d[tau] < SEUIL_YIN) {
        while (tau + 1 < tauMax && d[tau + 1] < d[tau]) tau++;
        trouve = tau;
        break;
      }
    }
    if (trouve < 0) continue; // pas de note claire (consonne, souffle)
    // 4. Interpolation parabolique : on affine entre deux échantillons
    const a = d[trouve - 1], b = d[trouve], c = d[trouve + 1];
    const decalage = (a - 2 * b + c) !== 0 ? (a - c) / (2 * (a - 2 * b + c)) : 0;
    const periode = trouve + Math.max(-1, Math.min(1, decalage));
    const index = Math.round((debut + W / 2) / saut);
    if (index < f0.length) f0[index] = fs / periode;
  }
  // Les mesures sont centrées sur leur fenêtre : on comble les trous isolés et on lisse
  return { pas: saut / fs, f0: nettoyerCourbe(f0) };
}

/** Filtre médian (enlève les erreurs isolées, comme un saut d'octave sur une seule mesure). */
function nettoyerCourbe(f0) {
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
