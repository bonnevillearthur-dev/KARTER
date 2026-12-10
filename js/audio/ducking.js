/* =====================================================================
   ducking.js — l'instru qui baisse toute seule quand tu chantes
   ---------------------------------------------------------------------
   Le "ducking" (de "duck" : se baisser) : quand la voix est là, l'instru
   baisse un peu pour laisser la place ; quand la voix s'arrête,
   l'instru remonte. La voix est plus claire sans toucher au volume.

   On calcule à l'avance une COURBE de volume pour l'instru, 50 valeurs
   par seconde, à partir du niveau des voix audibles (versions traitées
   comprises). Le graphe audio (graphe.js) suit ensuite cette courbe.
   ===================================================================== */

import { etat, surChangement, notifier } from '../etat/etat.js';
import { priseActive, pisteAudible, dureeProjet } from '../etat/projet.js';
import { definirFournisseurs, sonsDuProjet } from './sons.js';

const FREQUENCE = 50;   // valeurs par seconde
let courbe = null;
let presence = null;    // 0 à 1 : la voix est-elle là ? (pour le creux de l'instru)
let signature = '';
let minuterie = null;

// Un numéro par objet son (pour savoir si une version traitée a changé)
const numeros = new WeakMap();
let prochainNumero = 1;
const numero = (objet) => {
  if (!objet) return 0;
  if (!numeros.has(objet)) numeros.set(objet, prochainNumero++);
  return numeros.get(objet);
};

function calculerSignature() {
  const p = etat.projet;
  const creux = !!p.instru?.creux?.actif;
  if (!p.ducking.actif && !creux) return 'eteint';
  const sons = sonsDuProjet();
  return JSON.stringify([p.ducking.actif, creux, p.ducking.valeur, p.bpm, p.pistes.map((piste) => [
    pisteAudible(p, piste), (priseActive(piste)?.clips ?? []).map((c) => [c.debut, c.offset, c.duree, numero(sons.clip(piste, c))]),
  ])]);
}

/**
 * Les deux courbes calculées à partir des voix :
 *   - ducking : le volume de l'instru (1 = normal, 0,3 = baissée de 70 %) ;
 *   - presence : 0 = pas de voix, 1 = voix bien là (indépendant du volume des pistes).
 */
export function calculerCourbes(projet = etat.projet, sons = sonsDuProjet()) {
  const n = Math.ceil(dureeProjet(projet, etat.buffers) * FREQUENCE) + 1;
  const niveau = new Float32Array(n);
  const niveauBrut = new Float32Array(n);
  for (const piste of projet.pistes) {
    if (!pisteAudible(projet, piste)) continue;
    for (const clip of priseActive(piste)?.clips ?? []) {
      const buffer = sons.clip(piste, clip);
      if (!buffer) continue;
      const donnees = buffer.getChannelData(0);
      const parCase = buffer.sampleRate / FREQUENCE;
      const premiere = Math.floor(clip.debut * FREQUENCE);
      const nb = Math.floor(clip.duree * FREQUENCE);
      for (let k = 0; k < nb && premiere + k < n; k++) {
        const debut = Math.floor((clip.offset + k / FREQUENCE) * buffer.sampleRate);
        let somme = 0;
        for (let i = 0; i < parCase; i++) { const v = donnees[debut + i] ?? 0; somme += v * v; }
        const brut = Math.sqrt(somme / parCase);
        const rms = brut * piste.volume;
        if (rms > niveau[premiere + k]) niveau[premiere + k] = rms;
        if (brut > niveauBrut[premiere + k]) niveauBrut[premiere + k] = brut;
      }
    }
  }
  // Niveau → volume de l'instru, avec une descente rapide (60 ms) et une remontée douce (400 ms)
  const profondeur = (projet.ducking.valeur / 100) * 0.7;
  const descente = 1 - Math.exp(-1 / (FREQUENCE * 0.06));
  const remontee = 1 - Math.exp(-1 / (FREQUENCE * 0.4));
  const resultat = new Float32Array(n);
  let g = 1;
  for (let i = 0; i < n; i++) {
    const presence = Math.min(1, niveau[i] / 0.06); // 0 = pas de voix, 1 = voix bien présente
    const cible = 1 - profondeur * presence;
    g += (cible - g) * (cible < g ? descente : remontee);
    resultat[i] = g;
  }
  // Présence : la voix compte dès -40 dB, pleinement vers -30 dB ; arrivée en 40 ms, départ en 300 ms
  const presenceVoix = new Float32Array(n);
  const arrivee = 1 - Math.exp(-1 / (FREQUENCE * 0.04));
  const depart = 1 - Math.exp(-1 / (FREQUENCE * 0.3));
  let pr = 0;
  for (let i = 0; i < n; i++) {
    const cible = Math.min(1, Math.max(0, (niveauBrut[i] - 0.01) / 0.02));
    pr += (cible - pr) * (cible > pr ? arrivee : depart);
    presenceVoix[i] = pr;
  }
  return { ducking: resultat, presence: presenceVoix };
}

/** La courbe de volume de l'instru (1 = normal, 0,3 = baissée de 70 %). */
export function calculerCourbeDucking(projet = etat.projet, sons = sonsDuProjet()) {
  return calculerCourbes(projet, sons).ducking;
}

function verifier() {
  const s = calculerSignature();
  if (s === signature) return;
  signature = s;
  const courbes = s === 'eteint' ? null : calculerCourbes();
  courbe = etat.projet.ducking.actif ? courbes?.ducking ?? null : null;
  presence = etat.projet.instru?.creux?.actif ? courbes?.presence ?? null : null;
  notifier('traitement'); // le lecteur relance la lecture avec les nouvelles courbes
}

export function activerDucking() {
  definirFournisseurs({ ducking: () => courbe, presence: () => presence });
  surChangement((type) => {
    if (!['projet', 'charge', 'buffers', 'traitement'].includes(type)) return;
    clearTimeout(minuterie);
    minuterie = setTimeout(verifier, 300);
  });
}
