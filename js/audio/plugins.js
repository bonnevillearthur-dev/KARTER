/* =====================================================================
   plugins.js — les plugins web (norme WAM : Web Audio Modules)
   ---------------------------------------------------------------------
   Un plugin WAM, c'est l'équivalent d'un VST, mais pour le navigateur :
   un petit programme téléchargé depuis internet, avec son propre son et
   sa propre fenêtre de réglages.

   Où passe le son ? Dans la chaîne de chaque piste, juste APRÈS le
   compresseur et AVANT le panoramique et le volume :
       … → compresseur → [plugin 1 → plugin 2 → …] → pan → volume → …

   Comment ça marche :
     - au premier plugin, on prépare "l'hôte" WAM (le SDK officiel,
       chargé depuis webaudiomodules.com) dans le moteur audio ;
     - chaque plugin du projet a UNE instance qui reste en vie pendant
       qu'on écoute (créer un plugin prend du temps : on ne le recrée
       pas à chaque lecture) ;
     - ses réglages sont gardés dans le projet (piste.plugins[i].etat),
       relus quand on ferme sa fenêtre et avant chaque export ;
     - à l'export, on crée des copies dans le moteur hors ligne, avec
       les mêmes réglages.

   Sécurité : un plugin est du code écrit par quelqu'un d'autre, qui
   tourne dans la page. On n'accepte que les plugins du catalogue
   officiel (webaudiomodules.com), même si un fichier .karter reçu de
   quelqu'un d'autre en demande un autre.
   ===================================================================== */

import { etat, modifier, notifier, surChangement } from '../etat/etat.js';
import { obtenirContexte } from './moteur.js';

const SITE = 'https://www.webaudiomodules.com';
const ADRESSE_SDK = `${SITE}/sdk/2.0.0-alpha.6/src/initializeWamHost.js`;
const ADRESSE_CATALOGUE = `${SITE}/community/plugins.json`;
export const BASE_PLUGINS = `${SITE}/community/plugins/`;

/** Un plugin n'est accepté que s'il vient du catalogue officiel (ou de KARTER lui-même). */
export function adresseAutorisee(url) {
  if (typeof url !== 'string') return false;
  if (url.startsWith(BASE_PLUGINS)) return true;
  try { return new URL(url, location.href).origin === location.origin; } catch { return false; }
}

/* ------------------------------------------------------------------ */
/*                             Le catalogue                            */
/* ------------------------------------------------------------------ */

let catalogue = null;

const CATEGORIES = {
  Reverb: 'Réverb', Delay: 'Écho', Distortion: 'Saturation', 'Equalizer & Filter': 'Égaliseur / filtre',
  Pitch: 'Hauteur de la voix', Modulation: 'Modulation', 'Amp Simulator': 'Ampli guitare', Utility: 'Utilitaire',
};

/**
 * La liste des plugins d'effet du catalogue officiel (les instruments et
 * les plugins MIDI sont écartés : ils ne traitent pas une voix).
 * @returns {Promise<Array<{ url, nom, editeur, description, categories, vignette }>>}
 */
export async function chargerCatalogue() {
  if (catalogue) return catalogue;
  const reponse = await fetch(ADRESSE_CATALOGUE);
  if (!reponse.ok) throw new Error(`catalogue : HTTP ${reponse.status}`);
  const liste = await reponse.json();
  // Écartés : la vidéo, les simples afficheurs (oscilloscope…), les pédaliers (des hôtes de plugins)
  // et l'entrée micro (KARTER a déjà la sienne)
  const exclus = ['Video', 'Visualization', 'Pedalboard', 'Instrument', 'MIDI'];
  catalogue = liste
    .filter((p) => Array.isArray(p.category) && p.category.includes('Effect'))
    .filter((p) => !p.category.some((c) => exclus.includes(c)) && !/audioInput$/i.test(p.identifier ?? ''))
    .map((p) => ({
      url: BASE_PLUGINS + p.path,
      nom: p.name,
      editeur: p.vendor ?? '',
      description: p.description ?? '',
      categories: p.category.filter((c) => c !== 'Effect').map((c) => CATEGORIES[c] ?? c),
      vignette: p.thumbnail ? BASE_PLUGINS + p.thumbnail : null,
      // pour la recherche : les mots anglais du catalogue aussi (reverb, delay…)
      motsCles: [...p.category, ...(p.keywords ?? [])].join(' '),
    }))
    .filter((p) => adresseAutorisee(p.url))
    .sort((a, b) => a.nom.localeCompare(b.nom));
  return catalogue;
}

/* ------------------------------------------------------------------ */
/*                          L'hôte et les instances                    */
/* ------------------------------------------------------------------ */

// Chargement du SDK (remplaçable pour les essais, sans internet)
let chargerSdk = () => import(ADRESSE_SDK);
export function remplacerSdkPourTest(fonction) { chargerSdk = fonction; }

const hotes = new WeakMap(); // moteur audio → Promise<identifiant de groupe>

/** Prépare l'hôte WAM dans un moteur audio (une seule fois par moteur). */
function hote(ctx) {
  if (!hotes.has(ctx)) {
    hotes.set(ctx, (async () => {
      const { default: initialiserHote } = await chargerSdk();
      const [idGroupe] = await initialiserHote(ctx);
      return idGroupe;
    })());
    hotes.get(ctx).catch(() => hotes.delete(ctx)); // échec (pas d'internet) : on réessaiera
  }
  return hotes.get(ctx);
}

/** Crée une instance de plugin dans un moteur audio, avec ses réglages. */
async function creerInstance(ctx, url, reglages) {
  if (!adresseAutorisee(url)) throw new Error('plugin hors du catalogue officiel');
  const idGroupe = await hote(ctx);
  const { default: Wam } = await import(url);
  if (!Wam?.createInstance) throw new Error('ce fichier n\'est pas un plugin WAM');
  const instance = await Wam.createInstance(idGroupe, ctx, reglages ?? undefined);
  if (reglages) {
    try { await instance.audioNode.setState(reglages); } catch { /* certains plugins n'ont pas de réglages */ }
  }
  return instance;
}

/* ------------------------------------------------------------------ */
/*      Le "rack" d'une piste : entrée → plugins allumés → sortie       */
/* ------------------------------------------------------------------ */

function creerRack(ctx) {
  const rack = { entree: ctx.createGain(), sortie: ctx.createGain(), noeuds: [] };
  /** Rebranche les câbles : seulement les plugins prêts et allumés, dans l'ordre. */
  rack.recabler = (noeuds) => {
    rack.entree.disconnect();
    for (const n of rack.noeuds) { try { n.disconnect(); } catch { /* déjà débranché */ } }
    rack.noeuds = noeuds;
    let precedent = rack.entree;
    for (const n of noeuds) { precedent.connect(n); precedent = n; }
    precedent.connect(rack.sortie);
  };
  rack.entree.connect(rack.sortie);
  return rack;
}

/** Les plugins d'une piste qui font quelque chose (allumés). */
export function pluginsActifs(piste) {
  return (piste?.plugins ?? []).filter((p) => p.actif && adresseAutorisee(p.url));
}

/* ---------- En direct (lecture) ---------- */

const racks = new Map();     // id de piste → rack (dans le moteur de lecture)
// id de plugin → { pisteId, url, instance, promesse, erreur,
//   etatProjet (les réglages du projet déjà appliqués, en texte), etatInitial (ses réglages d'usine) }
const instances = new Map();

/** Où en est un plugin : 'chargement', 'pret' ou 'erreur' (avec le message). */
export function statutPlugin(id) {
  const i = instances.get(id);
  if (!i) return { statut: 'chargement' };
  if (i.erreur) return { statut: 'erreur', message: i.erreur };
  return { statut: i.instance ? 'pret' : 'chargement' };
}

/** Le rack d'une piste pour la lecture (utilisé par graphe.js). */
export function rackLecture(pisteId) {
  return racks.get(pisteId) ?? null;
}

function rackDe(pisteId) {
  if (!racks.has(pisteId)) racks.set(pisteId, creerRack(obtenirContexte()));
  return racks.get(pisteId);
}

function recablerPiste(piste) {
  const noeuds = pluginsActifs(piste)
    .map((p) => instances.get(p.id)?.instance?.audioNode)
    .filter(Boolean);
  rackDe(piste.id).recabler(noeuds);
}

function detruire(id) {
  const i = instances.get(id);
  instances.delete(id);
  if (!i?.instance) return;
  try { i.instance.audioNode.disconnect(); } catch { /* rien */ }
  try { i.instance.audioNode.destroy?.(); } catch { /* rien */ }
}

/**
 * Met les instances en accord avec le projet : crée celles qui manquent,
 * détruit celles qui ont été retirées, recâble l'ordre et les marche / arrêt,
 * et recharge les réglages si on a fait Annuler.
 */
function synchroniser() {
  const p = etat.projet;
  const vivants = new Set();
  for (const piste of p.pistes) {
    for (const plugin of piste.plugins ?? []) {
      if (!adresseAutorisee(plugin.url)) continue;
      vivants.add(plugin.id);
      const existante = instances.get(plugin.id);
      if (!existante) {
        lancerCreation(piste.id, plugin);
      } else if (existante.instance && JSON.stringify(plugin.etat ?? null) !== existante.etatProjet) {
        // Les réglages gardés dans le projet ont changé (Annuler / Rétablir) : on les remet dans le plugin
        // (pas de réglages gardés = ses réglages d'usine)
        existante.etatProjet = JSON.stringify(plugin.etat ?? null);
        const cible = plugin.etat ?? existante.etatInitial;
        if (cible) Promise.resolve(existante.instance.audioNode.setState(cible)).catch(() => {});
      }
    }
  }
  for (const id of [...instances.keys()]) if (!vivants.has(id)) detruire(id);
  for (const piste of p.pistes) if (racks.has(piste.id) || piste.plugins?.length) recablerPiste(piste);
  for (const id of [...racks.keys()]) {
    if (!p.pistes.some((piste) => piste.id === id)) { racks.get(id).recabler([]); racks.delete(id); }
  }
}

function lancerCreation(pisteId, plugin) {
  const entree = { pisteId, url: plugin.url, instance: null, erreur: null, etatProjet: JSON.stringify(plugin.etat ?? null), etatInitial: null };
  instances.set(plugin.id, entree);
  entree.promesse = creerInstance(obtenirContexte(), plugin.url, plugin.etat)
    .then(async (instance) => {
      if (!plugin.etat) {
        try { entree.etatInitial = await instance.audioNode.getState(); } catch { /* pas de réglages */ }
      }
      if (instances.get(plugin.id) !== entree) { // retiré pendant le chargement
        try { instance.audioNode.destroy?.(); } catch { /* rien */ }
        return;
      }
      entree.instance = instance;
      const piste = etat.projet.pistes.find((x) => x.id === pisteId);
      if (piste) recablerPiste(piste);
      notifier('plugins');
    })
    .catch((erreur) => {
      console.error('Plugin impossible à charger :', plugin.url, erreur);
      entree.erreur = navigator.onLine === false
        ? 'pas de connexion internet'
        : 'impossible de le charger (connexion, ou plugin incompatible)';
      notifier('plugins');
    });
}

/** À appeler une fois au démarrage. */
export function activerPlugins() {
  surChangement((type) => {
    if (type === 'projet' || type === 'charge') synchroniser();
  });
  synchroniser();
}

/* ---------- Ajouter, retirer, allumer, déplacer ---------- */

function trouver(p, pisteId, pluginId) {
  const piste = p.pistes.find((x) => x.id === pisteId);
  const index = piste?.plugins?.findIndex((x) => x.id === pluginId) ?? -1;
  return { piste, index, plugin: index >= 0 ? piste.plugins[index] : null };
}

export function ajouterPlugin(pisteId, { url, nom, editeur = '' }) {
  if (!adresseAutorisee(url)) throw new Error('plugin hors du catalogue officiel');
  const id = `plugin-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  modifier(`Ajouter le plugin « ${nom} »`, (p) => {
    const piste = p.pistes.find((x) => x.id === pisteId);
    if (!piste) return;
    piste.plugins ??= [];
    piste.plugins.push({ id, url, nom, editeur, actif: true, etat: null });
  });
  return id;
}

export function retirerPlugin(pisteId, pluginId) {
  const { plugin } = trouver(etat.projet, pisteId, pluginId);
  if (!plugin) return;
  modifier(`Retirer le plugin « ${plugin.nom} »`, (p) => {
    const t = trouver(p, pisteId, pluginId);
    if (t.plugin) t.piste.plugins.splice(t.index, 1);
  });
}

export function allumerPlugin(pisteId, pluginId, actif) {
  const { plugin } = trouver(etat.projet, pisteId, pluginId);
  if (!plugin) return;
  modifier(`Plugin « ${plugin.nom} » ${actif ? 'allumé' : 'éteint'}`, (p) => {
    const t = trouver(p, pisteId, pluginId);
    if (t.plugin) t.plugin.actif = actif;
  });
}

export function deplacerPlugin(pisteId, pluginId, sens) {
  const { piste, index, plugin } = trouver(etat.projet, pisteId, pluginId);
  const cible = index + sens;
  if (!plugin || cible < 0 || cible >= piste.plugins.length) return;
  modifier(`Déplacer le plugin « ${plugin.nom} »`, (p) => {
    const t = trouver(p, pisteId, pluginId);
    const [x] = t.piste.plugins.splice(t.index, 1);
    t.piste.plugins.splice(t.index + sens, 0, x);
  });
}

/* ---------- Fenêtre de réglages et sauvegarde des réglages ---------- */

/** Attend que le plugin soit chargé (ou lève l'erreur). */
export async function instancePrete(pluginId) {
  const i = instances.get(pluginId);
  if (!i) throw new Error('plugin inconnu');
  await i.promesse;
  if (!i.instance) throw new Error(i.erreur ?? 'plugin non chargé');
  return i.instance;
}

/** Crée la fenêtre de réglages du plugin (son interface à lui). */
export async function creerInterface(pluginId) {
  const instance = await instancePrete(pluginId);
  const gui = await instance.createGui();
  return { gui, fermer: () => { try { gui.remove(); instance.destroyGui?.(gui); } catch { /* rien */ } } };
}

/**
 * Relit les réglages des plugins et les range dans le projet.
 * @param {string|null} seulement  un seul plugin, ou tous (null)
 * @param {boolean} historique  une entrée dans Annuler (oui quand on ferme la fenêtre d'un plugin)
 * @returns {Promise<boolean>} vrai si quelque chose a changé
 */
export async function memoriserReglages(seulement = null, historique = false) {
  const nouveaux = new Map();
  for (const [id, i] of instances) {
    if (seulement && id !== seulement) continue;
    if (!i.instance) continue;
    try {
      const reglages = await i.instance.audioNode.getState();
      const texte = JSON.stringify(reglages ?? null);
      const reference = i.etatProjet === 'null' ? JSON.stringify(i.etatInitial ?? null) : i.etatProjet;
      if (texte !== reference) nouveaux.set(id, { reglages, texte });
    } catch { /* plugin sans réglages */ }
  }
  if (nouveaux.size === 0) return false;
  for (const [id, n] of nouveaux) instances.get(id).etatProjet = n.texte;
  const premier = [...nouveaux.keys()][0];
  const nom = etat.projet.pistes.flatMap((piste) => piste.plugins ?? []).find((x) => x.id === premier)?.nom ?? 'plugin';
  modifier(`Réglages du plugin « ${nom} »`, (p) => {
    for (const piste of p.pistes) {
      for (const plugin of piste.plugins ?? []) {
        if (nouveaux.has(plugin.id)) plugin.etat = JSON.parse(nouveaux.get(plugin.id).texte);
      }
    }
  }, { historique, leger: !historique });
  return true;
}

/* ---------- Export (moteur hors ligne) ---------- */

/**
 * Prépare les plugins dans un moteur hors ligne (export) : une copie de
 * chaque plugin allumé, avec les réglages du projet.
 * @returns {Promise<Map<string, {entree, sortie}>>}  id de piste → rack
 */
export async function preparerPluginsHorsLigne(ctx, projet, pistesSeules = null) {
  const resultat = new Map();
  for (const piste of projet.pistes) {
    if (pistesSeules && !pistesSeules.has(piste.id)) continue;
    const actifs = pluginsActifs(piste);
    if (actifs.length === 0) continue;
    const noeuds = [];
    for (const plugin of actifs) {
      try {
        noeuds.push((await creerInstance(ctx, plugin.url, plugin.etat)).audioNode);
      } catch (erreur) {
        throw new Error(`Le plugin « ${plugin.nom} » (piste « ${piste.nom} ») n'a pas pu être préparé pour l'export : ${erreur.message}`);
      }
    }
    const rack = creerRack(ctx);
    rack.recabler(noeuds);
    resultat.set(piste.id, rack);
  }
  return resultat;
}
