/* =====================================================================
   mesure-latence.js — mesurer le vrai décalage de ta carte son
   ---------------------------------------------------------------------
   POURQUOI ?
   Le navigateur ne connaît pas toujours le retard réel d'une carte son USB
   (il annonce parfois 0 ms alors qu'il y en a 100 ou plus). Résultat : la
   voix enregistrée arrive en retard sur l'instru, et le curseur manuel
   ne suffit plus.

   COMMENT ?
   1. KARTER envoie quelques petits bips dans le casque, à des instants
      PRÉCIS qu'il connaît (heure de l'horloge audio).
   2. Le casque, posé contre le micro, rejoue ces bips que le micro capte.
   3. On cherche, dans l'enregistrement, quand chaque bip est ARRIVÉ.
      L'écart entre "quand je l'ai envoyé" et "quand je l'ai reçu", c'est
      exactement la latence aller-retour de ta carte son.
   On répète 6 fois et on garde la valeur du milieu (la médiane) : un bruit
   isolé ne fausse pas le résultat.
   ===================================================================== */

import { reveillerAudio, obtenirSortie } from './moteur.js';
import * as micro from './micro.js';

const NB_BIPS = 6;
const ESPACE = 0.6;        // secondes entre deux bips
const DEBUT = 0.7;         // premier bip, 0,7 s après le départ (le temps de mesurer le bruit de fond)
const FENETRE = 0.55;      // on cherche chaque bip jusqu'à 550 ms après son envoi

/** Programme un petit bip (1,5 kHz, 20 ms) à l'heure donnée (horloge audio). */
function programmerBip(ctx, heure) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = 1500;
  gain.gain.setValueAtTime(0, heure);
  gain.gain.linearRampToValueAtTime(0.9, heure + 0.002);
  gain.gain.setValueAtTime(0.9, heure + 0.018);
  gain.gain.linearRampToValueAtTime(0, heure + 0.024);
  osc.connect(gain).connect(obtenirSortie());
  osc.start(heure);
  osc.stop(heure + 0.03);
}

/**
 * Mesure la latence aller-retour (sortie → micro).
 * @returns {Promise<{ ms: number, nbValides: number }>}
 * @throws {Error} avec un message clair si le micro n'a pas entendu les bips
 */
export async function mesurerLatence() {
  if (!micro.microOuvert()) throw new Error('Le micro n\'est pas ouvert. Va à l\'étape 2 et vérifie que la barre bouge.');
  const ctx = await reveillerAudio();
  micro.reglerRetour(false, null); // pas de retour casque pendant la mesure (sinon larsen)

  const depart = ctx.currentTime + DEBUT;
  const heures = Array.from({ length: NB_BIPS }, (_, i) => depart + i * ESPACE);
  micro.demarrerCapture();
  heures.forEach((h) => programmerBip(ctx, h));

  // On attend la fin du dernier bip + de quoi le recevoir
  const duree = DEBUT + (NB_BIPS - 1) * ESPACE + FENETRE + 0.2;
  await new Promise((r) => setTimeout(r, duree * 1000));
  const { echantillons, tempsDebut } = await micro.arreterCapture();
  if (tempsDebut === null || !echantillons.length) throw new Error('Le micro n\'a rien enregistré. Vérifie qu\'il est bien branché et choisi.');

  const sr = ctx.sampleRate;
  // Bruit de fond : le plus fort échantillon avant le premier bip
  const finCalme = Math.max(0, Math.floor((depart - tempsDebut - 0.05) * sr));
  let bruit = 0;
  for (let i = 0; i < Math.min(finCalme, echantillons.length); i++) bruit = Math.max(bruit, Math.abs(echantillons[i]));

  const mesures = [];
  for (const h of heures) {
    const a = Math.max(0, Math.floor((h - tempsDebut - 0.02) * sr));
    const b = Math.min(echantillons.length, Math.floor((h - tempsDebut + FENETRE) * sr));
    if (b - a < sr * 0.1) continue;
    let pic = 0;
    for (let i = a; i < b; i++) pic = Math.max(pic, Math.abs(echantillons[i]));
    if (pic < 0.02 || pic < bruit * 3) continue; // pas de bip assez net dans cette fenêtre
    // Début du bip : le premier échantillon qui dépasse 30 % du pic (et le bruit de fond)
    const seuil = Math.max(pic * 0.3, bruit * 2);
    let arrivee = -1;
    for (let i = a; i < b; i++) if (Math.abs(echantillons[i]) >= seuil) { arrivee = i; break; }
    if (arrivee < 0) continue;
    mesures.push(tempsDebut + arrivee / sr - h);
  }

  if (mesures.length < 3) {
    throw new Error('Le micro n\'a pas bien entendu les bips. Pose l\'écouteur du casque contre le micro, monte un peu le volume du PC, et recommence.');
  }
  mesures.sort((x, y) => x - y);
  const mediane = mesures[mesures.length >> 1];
  const ecart = mesures[mesures.length - 1] - mesures[0];
  if (ecart > 0.02) {
    throw new Error(`Mesure instable (${Math.round(ecart * 1000)} ms d'écart entre les bips). Évite le bruit autour, rapproche le casque du micro et recommence.`);
  }
  return { ms: mediane * 1000, nbValides: mesures.length };
}
