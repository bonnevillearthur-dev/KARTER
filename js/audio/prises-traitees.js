/* =====================================================================
   prises-traitees.js — les versions "traitées" des prises
   ---------------------------------------------------------------------
   Nettoyage, autotune, pitch, harmonies et doublage sont calculés sur la
   prise entière par le worker (voir dsp/chaine-voix.js). Ce fichier :
     1. repère quand une prise doit être (re)calculée : ses réglages ont
        changé, ou c'est une nouvelle prise ;
     2. envoie le calcul au worker, une prise à la fois ;
     3. garde le résultat en mémoire ("cache") ;
     4. prévient le lecteur et la timeline quand une version est prête.

   L'EMPREINTE : un texte qui résume les réglages utilisés pour le calcul
   (par exemple {"bruit":40,"gate":0,…}). Si l'empreinte voulue est
   différente de celle du résultat en mémoire, on recalcule.

   Pendant un recalcul, on continue de jouer l'ancienne version traitée
   (pas de "trou" ni de retour au son brut pendant qu'on tourne un bouton).
   ===================================================================== */

import { etat, surChangement, notifier } from '../etat/etat.js';
import { obtenirContexte } from './moteur.js';
import { demanderCalcul } from './traitement.js';
import { definirFournisseurs } from './sons.js';

// Le calcul se fait PAR SON (bufferId), pas par prise : les morceaux de la « Meilleure prise »
// (des bouts d'autres prises, voir etat/comp.js) profitent donc des mêmes versions traitées.
const cache = new Map();     // "pisteId|bufferId" → { empreinte, buffer }
const voulus = new Map();    // "pisteId|bufferId" → { empreinte, reglages, bufferId, priorite }
let calculEnCours = null;    // la clé en train d'être calculée
let minuterie = null;
const attentes = [];         // promesses "attendre que tout soit prêt" (pour l'export)

/**
 * Les réglages qui demandent un calcul hors ligne, pour une prise d'une piste.
 * Renvoie null si aucun n'est actif (on jouera alors le son brut, sans calcul).
 */
export function reglagesTraitement(piste, bufferId, projet = etat.projet) {
  const e = piste.effets;
  const at = piste.autotune;
  // Les notes corrigées à la main pour ce son. Plusieurs prises peuvent utiliser le même son
  // (la « Meilleure prise » réutilise le son des autres prises, voir etat/comp.js) : on prend
  // d'abord les corrections de la prise écoutée, sinon celles d'une autre prise de ce son.
  const avecCorrections = (p) => p.bufferId === bufferId && p.notes?.some((n) => n.modifiee);
  const prise = piste.prises.find((p) => p.id === piste.priseActive && avecCorrections(p))
    ?? piste.prises.find(avecCorrections);
  const notesModifiees = prise ? prise.notes : null;
  const tonalite = { racine: projet.tonalite.racine, mode: projet.tonalite.mode };
  const r = {
    bruit: e.bruit.actif ? e.bruit.valeur : 0,
    gate: e.gate.actif ? e.gate.valeur : 0,
    deesser: e.deesser.actif ? e.deesser.valeur : 0,
    autotune: at.actif ? { vitesse: at.vitesse, intensite: at.intensite, flex: at.flex ?? 0, ...tonalite } : null,
    notes: notesModifiees,
    pitch: e.pitch.actif && e.pitch.demiTons !== 0 ? e.pitch.demiTons : 0,
    doublage: e.doublage.actif ? e.doublage.valeur : 0,
    harmonies: e.harmonies.actif ? { valeur: e.harmonies.valeur, intervalle: e.harmonies.intervalle, ...tonalite } : null,
    vocodeur: e.vocodeur?.actif ? { valeur: e.vocodeur.valeur, style: e.vocodeur.style, ...tonalite } : null,
  };
  const actif = r.bruit || r.gate || r.deesser || r.autotune || r.notes || r.pitch || r.doublage || r.harmonies || r.vocodeur;
  return actif ? r : null;
}

const cle = (pisteId, bufferId) => `${pisteId}|${bufferId}`;

/** Le son à jouer pour un morceau : la version traitée si elle existe, sinon null (→ son brut). */
export function sonTraite(piste, bufferId) {
  const k = cle(piste.id, bufferId);
  if (!voulus.has(k)) return null; // plus aucun traitement demandé : son brut
  return cache.get(k)?.buffer ?? null;
}

/** true si une version traitée est en retard sur les réglages (calcul en attente ou en cours). */
export function traitementEnAttente(piste = null) {
  for (const [k, v] of voulus) {
    if (piste && !k.startsWith(`${piste.id}|`)) continue;
    if (cache.get(k)?.empreinte !== v.empreinte) return true;
  }
  return false;
}

/** Attend que toutes les versions traitées soient à jour (utilisé avant un export). */
export function attendreTraitements() {
  if (!traitementEnAttente()) return Promise.resolve();
  return new Promise((resoudre) => { attentes.push(resoudre); planifier(0); });
}

/** Recalcule la liste de ce qui doit être traité, d'après le projet actuel. */
function mettreAJourVoulus() {
  const projet = etat.projet;
  voulus.clear();
  for (const piste of projet.pistes) {
    const active = piste.prises.find((p) => p.id === piste.priseActive);
    // Tous les sons utilisés par la piste (les morceaux déplacés depuis une autre piste aussi)
    const sons = new Set();
    for (const prise of piste.prises) for (const clip of prise.clips) sons.add(clip.bufferId);
    for (const bufferId of sons) {
      if (!etat.buffers.has(bufferId)) continue;
      const reglages = reglagesTraitement(piste, bufferId, projet);
      if (!reglages) continue;
      // La prise active passe en premier : c'est celle qu'on écoute
      const priorite = active?.clips.some((c) => c.bufferId === bufferId) ? 0 : 1;
      voulus.set(cle(piste.id, bufferId), { empreinte: JSON.stringify(reglages), reglages, bufferId, priorite });
    }
  }
  // On oublie les résultats qui ne servent plus (libère la mémoire)
  for (const k of cache.keys()) if (!voulus.has(k)) cache.delete(k);
}

/** Lance le prochain calcul après un petit délai (on attend que l'utilisateur ait fini de tourner le bouton). */
function planifier(delai = 350) {
  clearTimeout(minuterie);
  minuterie = setTimeout(suivant, delai);
}

async function suivant() {
  if (calculEnCours) return; // un seul calcul à la fois : on reprendra à la fin
  const aFaire = [...voulus.entries()]
    .filter(([k, v]) => cache.get(k)?.empreinte !== v.empreinte)
    .sort((a, b) => a[1].priorite - b[1].priorite);
  if (aFaire.length === 0) {
    while (attentes.length) attentes.shift()();
    return;
  }
  const [k, { empreinte, reglages, bufferId }] = aFaire[0];
  const brut = etat.buffers.get(bufferId);
  calculEnCours = k;
  try {
    const echantillons = brut.getChannelData(0).slice();
    const { canaux } = await demanderCalcul('traiter-prise',
      { echantillons, sampleRate: brut.sampleRate, reglages, cleSon: bufferId }, [echantillons.buffer]);
    const ctx = obtenirContexte();
    const buffer = ctx.createBuffer(canaux.length, canaux[0].length, brut.sampleRate);
    canaux.forEach((c, i) => buffer.copyToChannel(c, i));
    cache.set(k, { empreinte, buffer });
    notifier('traitement');
  } catch (erreur) {
    console.error('Traitement de la prise impossible :', erreur);
    cache.set(k, { empreinte, buffer: cache.get(k)?.buffer ?? null }); // on n'insiste pas avec les mêmes réglages
  } finally {
    calculEnCours = null;
  }
  suivant();
}

/** Branche le module : à appeler une fois au démarrage. */
export function activerPrisesTraitees() {
  definirFournisseurs({ traite: sonTraite });
  surChangement((type) => {
    if (!['projet', 'charge', 'buffers'].includes(type)) return;
    mettreAJourVoulus();
    if (traitementEnAttente()) planifier(type === 'projet' ? 350 : 0);
  });
}
