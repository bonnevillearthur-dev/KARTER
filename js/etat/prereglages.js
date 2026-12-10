/* =====================================================================
   prereglages.js — les préréglages d'effets ("presets")
   ---------------------------------------------------------------------
   Un préréglage = une combinaison d'effets toute prête, appliquée en
   un clic sur la piste sélectionnée. On part de "tout éteint", puis on
   allume et règle ce que le préréglage décrit.

   Tu peux aussi sauver TES réglages comme préréglage perso : ils sont
   gardés dans le navigateur (localStorage) et réutilisables dans tous
   tes projets.
   ===================================================================== */

import { effetsParDefaut } from './projet.js';
import { modifier } from './etat.js';

const CLE_PERSO = 'karter-prereglages-perso';

/** Les préréglages fournis avec KARTER. */
export const PREREGLAGES = [
  {
    id: 'rap',
    nom: 'Voix rap',
    description: 'Voix en avant, nette et percutante, très peu de réverb.',
    effets: {
      gate: { actif: true, valeur: 30 },
      deesser: { actif: true, valeur: 35 },
      eq: { actif: true, graves: -3, mediums: 2, aigus: 3 },
      compresseur: { actif: true, valeur: 65 },
      reverb: { actif: true, valeur: 12 },
    },
  },
  {
    id: 'chant',
    nom: 'Voix chant',
    description: 'Voix douce et aérée, avec de la réverb et un léger écho.',
    effets: {
      bruit: { actif: true, valeur: 35 },
      deesser: { actif: true, valeur: 30 },
      eq: { actif: true, graves: -2, mediums: 0, aigus: 4 },
      compresseur: { actif: true, valeur: 45 },
      reverb: { actif: true, valeur: 38 },
      echo: { actif: true, valeur: 18 },
    },
  },
  {
    id: 'adlibs',
    nom: 'Ad-libs',
    description: 'Petites voix d\'ambiance : doublées, avec beaucoup d\'écho.',
    effets: {
      gate: { actif: true, valeur: 35 },
      eq: { actif: true, graves: -6, mediums: 3, aigus: 2 },
      compresseur: { actif: true, valeur: 55 },
      reverb: { actif: true, valeur: 30 },
      echo: { actif: true, valeur: 45 },
      doublage: { actif: true, valeur: 60 },
    },
  },
  {
    id: 'telephone',
    nom: 'Téléphone',
    description: 'Voix "radio / téléphone" : on ne garde que les médiums.',
    effets: {
      gate: { actif: true, valeur: 30 },
      compresseur: { actif: true, valeur: 60 },
      distorsion: { actif: true, valeur: 55, mode: 'radio' },
      reverb: { actif: true, valeur: 8 },
    },
  },
  {
    id: 'backs',
    nom: 'Backs',
    description: 'Voix de soutien : plus discrète, élargie, derrière la voix principale.',
    effets: {
      gate: { actif: true, valeur: 30 },
      eq: { actif: true, graves: -5, mediums: -2, aigus: 2 },
      compresseur: { actif: true, valeur: 60 },
      reverb: { actif: true, valeur: 35 },
      doublage: { actif: true, valeur: 50 },
    },
  },
  {
    id: 'robot',
    nom: 'Voix robot',
    description: 'Vocodeur : ta voix fait parler un synthé, avec de l\'espace. Idéal sur un refrain chanté.',
    effets: {
      gate: { actif: true, valeur: 35 },
      eq: { actif: true, graves: -2, mediums: 1, aigus: 2 },
      compresseur: { actif: true, valeur: 55 },
      reverb: { actif: true, valeur: 28 },
      echo: { actif: true, valeur: 20 },
      vocodeur: { actif: true, valeur: 80, style: 'robot' },
    },
  },
  {
    id: 'casque',
    nom: 'Micro casque',
    description: 'Pour un micro de casque gaming : réduit le souffle, adoucit les "s" et les "p", un peu de corps dans les médiums.',
    effets: {
      // Beaucoup de réduction de bruit : ces micros captent surtout du souffle et la pièce
      bruit: { actif: true, valeur: 60 },
      gate: { actif: true, valeur: 40 },
      // Dé-esseur plus fort : les "s" sont souvent agressifs sur ce type de micro
      deesser: { actif: true, valeur: 55 },
      // Graves coupés (les "p" qui claquent), médiums renforcés (voix plus pleine), aigus calmés
      eq: { actif: true, graves: -5, mediums: 3, aigus: -1 },
      compresseur: { actif: true, valeur: 60 },
      // Réverb discrète : elle accentue les défauts quand le son de départ est faible
      reverb: { actif: true, valeur: 8 },
    },
  },
  {
    id: 'naturel',
    nom: 'Naturel',
    description: 'Presque rien : juste un compresseur léger. Pour partir de zéro.',
    effets: {
      compresseur: { actif: true, valeur: 30 },
    },
  },
];

/** Tous les effets éteints (le point de départ d'un préréglage). */
function toutEteint() {
  const e = effetsParDefaut();
  for (const effet of Object.values(e)) effet.actif = false;
  e.eq.coupeBas = e.eq.graves = e.eq.corps = e.eq.mediums = e.eq.presence = e.eq.aigus = 0;
  return e;
}

/** Les réglages d'effets complets que donne un préréglage. */
export function effetsDuPrereglage(prereglage) {
  const e = toutEteint();
  for (const [nom, reglages] of Object.entries(prereglage.effets)) {
    if (e[nom]) Object.assign(e[nom], reglages);
  }
  return e;
}

/** Le préréglage qui correspond exactement aux effets d'une piste (ou null si réglages perso). */
export function prereglageActuel(piste) {
  const actuel = JSON.stringify(piste.effets);
  return tousLesPrereglages().find((p) => JSON.stringify(effetsDuPrereglage(p)) === actuel) ?? null;
}

/** Applique un préréglage à une piste (une seule entrée dans Annuler). */
export function appliquerPrereglage(pisteId, prereglage) {
  modifier(`Préréglage « ${prereglage.nom} »`, (p) => {
    const piste = p.pistes.find((x) => x.id === pisteId);
    if (piste) piste.effets = effetsDuPrereglage(prereglage);
  });
}

/* ---------------------- Préréglages perso ---------------------- */

export function prereglagesPerso() {
  try {
    const liste = JSON.parse(localStorage.getItem(CLE_PERSO) || '[]');
    return Array.isArray(liste) ? liste : [];
  } catch {
    return [];
  }
}

export function tousLesPrereglages() {
  return [...PREREGLAGES, ...prereglagesPerso()];
}

function ecrirePerso(liste) {
  try { localStorage.setItem(CLE_PERSO, JSON.stringify(liste)); } catch { /* stockage plein ou interdit */ }
}

/** Sauve les effets d'une piste comme préréglage perso. */
export function sauverPrereglagePerso(nom, effets) {
  const liste = prereglagesPerso().filter((p) => p.nom !== nom); // même nom = on remplace
  const prereglage = { id: `perso-${Date.now().toString(36)}`, nom, perso: true, description: 'Ton préréglage', effets: JSON.parse(JSON.stringify(effets)) };
  liste.push(prereglage);
  ecrirePerso(liste);
  return prereglage;
}

export function supprimerPrereglagePerso(id) {
  ecrirePerso(prereglagesPerso().filter((p) => p.id !== id));
}
