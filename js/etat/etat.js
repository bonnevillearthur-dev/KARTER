/* =====================================================================
   etat.js — l'état central de l'appli + Annuler / Rétablir
   ---------------------------------------------------------------------
   Toute l'appli lit et modifie le projet en passant par ce fichier.

   RÈGLE D'OR : on ne modifie JAMAIS le projet directement. On passe par
       modifier('Description', (projet) => { projet.bpm = 120; });
   Cette fonction :
     1. garde une copie du projet AVANT le changement (pour Annuler) ;
     2. applique le changement ;
     3. prévient tous les "écouteurs" (timeline, panneau, son…) qui se
        mettent à jour.

   Annuler / Rétablir fonctionne avec deux piles de copies :
     - pile "passé"  : les états précédents (Ctrl+Z en reprend un)
     - pile "futur"  : les états annulés (Ctrl+Y en reprend un)
   ===================================================================== */

import { nouveauProjet, completerProjet } from './projet.js';

const LIMITE_HISTORIQUE = 100;

export const etat = {
  projet: nouveauProjet(),
  /** Le son des prises et de l'instru : bufferId → AudioBuffer */
  buffers: new Map(),
  /** Fichiers d'origine des instrus (MP3/WAV) : bufferId → { octets, type } */
  fichiers: new Map(),
  /** Ce qui est sélectionné à l'écran (ne fait pas partie de l'historique) */
  selection: { piste: null, clip: null, note: null },
  /** La piste "armée" pour l'enregistrement */
  pisteArmee: null,
  /** Bouton "Avant / Après" : id de la piste qu'on écoute SANS effets (ou null). Jamais sauvegardé. */
  comparaison: null,
};

const passe = [];
const futur = [];
const ecouteurs = new Set();

/** S'abonner aux changements. La fonction reçoit le type de changement. */
export function surChangement(fonction) {
  ecouteurs.add(fonction);
  return () => ecouteurs.delete(fonction);
}

/**
 * Prévenir tout le monde qu'il y a eu un changement.
 * Types utilisés : 'projet' (le projet a changé), 'charge' (nouveau projet ouvert),
 * 'selection', 'historique', 'buffers', 'traitement'.
 */
export function notifier(type = 'projet', details = null) {
  for (const fonction of ecouteurs) {
    try {
      fonction(type, details);
    } catch (erreur) {
      console.error('Erreur dans un écouteur :', erreur);
    }
  }
}

/** Copie profonde du projet (les projets ne contiennent que du texte et des nombres). */
function copie(projet) {
  return JSON.parse(JSON.stringify(projet));
}

/**
 * Modifier le projet en gardant une trace pour Annuler.
 * @param {string} description  texte affiché dans les messages ("Déplacer un morceau")
 * @param {(projet: object) => void} changement
 * @param {{ historique?: boolean, leger?: boolean }} options
 *   historique:false → pour les petits réglages en continu (pas d'entrée dans Annuler)
 *   leger:true       → seul le son doit suivre (on ne redessine pas la timeline ni le panneau :
 *                      utile pendant qu'on tourne un bouton, 60 fois par seconde)
 */
export function modifier(description, changement, { historique = true, leger = false } = {}) {
  if (historique) {
    passe.push({ description, projet: copie(etat.projet) });
    if (passe.length > LIMITE_HISTORIQUE) passe.shift();
    futur.length = 0; // un nouveau changement efface ce qu'on pouvait rétablir
  }
  changement(etat.projet);
  etat.projet.dateModif = Date.now();
  notifier('projet', { description, leger });
  if (historique) notifier('historique');
}

/**
 * Pour les curseurs et boutons rond : on mémorise l'état UNE fois au début
 * du geste, puis on modifie sans historique pendant le glissement.
 */
export function memoriserPourAnnuler(description) {
  passe.push({ description, projet: copie(etat.projet) });
  if (passe.length > LIMITE_HISTORIQUE) passe.shift();
  futur.length = 0;
  notifier('historique');
}

export function peutAnnuler() { return passe.length > 0; }
export function peutRetablir() { return futur.length > 0; }

/** Ctrl+Z */
export function annuler() {
  const precedent = passe.pop();
  if (!precedent) return null;
  futur.push({ description: precedent.description, projet: copie(etat.projet) });
  etat.projet = precedent.projet;
  verifierSelection();
  notifier('projet', { description: precedent.description, annulation: true });
  notifier('historique');
  return precedent.description;
}

/** Ctrl+Y */
export function retablir() {
  const suivant = futur.pop();
  if (!suivant) return null;
  passe.push({ description: suivant.description, projet: copie(etat.projet) });
  etat.projet = suivant.projet;
  verifierSelection();
  notifier('projet', { description: suivant.description, annulation: true });
  notifier('historique');
  return suivant.description;
}

/** Ouvre un autre projet (on repart avec un historique vide). */
export function chargerProjet(projet) {
  etat.projet = completerProjet(projet);
  etat.comparaison = null;
  passe.length = 0;
  futur.length = 0;
  etat.selection = { piste: projet.pistes[0]?.id ?? null, clip: null, note: null };
  etat.pisteArmee = projet.pistes[0]?.id ?? null;
  notifier('charge');
  notifier('projet', { description: 'Ouverture' });
  notifier('historique');
}

/** Après un Annuler, la piste ou le morceau sélectionné n'existe peut-être plus. */
function verifierSelection() {
  const p = etat.projet;
  if (!p.pistes.some((piste) => piste.id === etat.selection.piste)) {
    etat.selection.piste = p.pistes[0]?.id ?? null;
  }
  if (!p.pistes.some((piste) => piste.id === etat.pisteArmee)) {
    etat.pisteArmee = etat.selection.piste;
  }
  etat.selection.clip = null;
}

/* ---------------------- Raccourcis de lecture ---------------------- */

export function pisteParId(id) {
  return etat.projet.pistes.find((p) => p.id === id) ?? null;
}

export function pisteSelectionnee() {
  return pisteParId(etat.selection.piste) ?? etat.projet.pistes[0] ?? null;
}

export function selectionner(changements) {
  Object.assign(etat.selection, changements);
  // L'écoute "Avant" ne concerne que la piste sélectionnée : on change de piste → retour à "Après"
  if (etat.comparaison && changements.piste && changements.piste !== etat.comparaison) {
    etat.comparaison = null;
    notifier('comparaison');
  }
  notifier('selection');
}

/** Bouton "Avant / Après" : écouter la piste sélectionnée sans aucun effet, puis avec. */
export function basculerComparaison() {
  etat.comparaison = etat.comparaison ? null : (pisteSelectionnee()?.id ?? null);
  notifier('comparaison');
  return etat.comparaison !== null;
}
