/* =====================================================================
   sauvegarde.js — garder tes projets : dans le navigateur ET en fichier
   ---------------------------------------------------------------------
   1. SAUVEGARDE AUTOMATIQUE (IndexedDB)
      IndexedDB est une petite base de données intégrée au navigateur.
      Toutes les 2 secondes, si quelque chose a changé, on y range :
        - la fiche du projet (magasin "projets") ;
        - les sons (magasin "sons") : les prises en échantillons, et les
          instrus dans leur fichier d'origine (un MP3 reste un MP3 :
          beaucoup moins de place).
      Les sons ne changent jamais une fois enregistrés : on ne les écrit
      qu'une fois.
      ⚠️ Si tu vides les données du navigateur, ces sauvegardes partent
      avec. Pour une vraie copie de sécurité : le fichier .karter.

   2. FICHIER .karter (Enregistrer / Ouvrir)
      Tout le projet dans UN fichier, à garder sur ton disque ou une clé :
        "KARTER01" | taille du texte (4 octets) | texte JSON | sons à la suite
      Les prises y sont rangées en 16 bits (qualité CD).
   ===================================================================== */

import { etat, surChangement, chargerProjet, notifier } from './etat.js';
import { nouvelId } from './projet.js';
import { obtenirContexte } from '../audio/moteur.js';

const NOM_BASE = 'karter';
const CLE_DERNIER = 'karter-dernier-projet';
let base = null;
let sale = false;           // true = des changements pas encore sauvegardés
let sonsSauves = new Set(); // sons déjà écrits dans la base
let desactivee = false;
const projetsConnus = new Set(); // projets déjà présents dans la base (on continue de les sauver même vidés)

/* ---------------------------- La base ---------------------------- */

function ouvrirBase() {
  if (base) return Promise.resolve(base);
  return new Promise((resoudre, rejeter) => {
    const demande = indexedDB.open(NOM_BASE, 1);
    demande.onupgradeneeded = () => {
      const db = demande.result;
      if (!db.objectStoreNames.contains('projets')) db.createObjectStore('projets', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('sons')) db.createObjectStore('sons', { keyPath: 'id' });
    };
    demande.onsuccess = () => { base = demande.result; resoudre(base); };
    demande.onerror = () => rejeter(demande.error);
  });
}

/** Petite aide : transforme une requête IndexedDB en promesse. */
function requete(magasin, mode, action) {
  return ouvrirBase().then((db) => new Promise((resoudre, rejeter) => {
    const tx = db.transaction(magasin, mode);
    const r = action(tx.objectStore(magasin));
    tx.oncomplete = () => resoudre(r?.result);
    // Quand c'est UNE demande qui échoue (ex. plus de place), tx.error est encore vide à ce moment :
    // la vraie erreur est sur la demande (ev.target). Sans ça, on ne reconnaîtrait pas "plus de place".
    tx.onerror = (ev) => rejeter(ev.target?.error ?? tx.error);
    tx.onabort = () => rejeter(tx.error);
  }));
}

/** Tous les sons utilisés par un projet (instru, prises, morceaux, pochette). */
function sonsDuProjet(projet) {
  const ids = new Set();
  if (projet.instru) ids.add(projet.instru.bufferId);
  for (const piste of projet.pistes) {
    for (const prise of piste.prises) {
      ids.add(prise.bufferId);
      for (const clip of prise.clips) ids.add(clip.bufferId);
    }
  }
  if (projet.export?.pochetteId) ids.add(projet.export.pochetteId);
  return [...ids].filter(Boolean);
}

/** Décrit un son pour le ranger : le fichier d'origine s'il existe, sinon les échantillons. */
function entreeSon(id, projet) {
  const fichier = etat.fichiers.get(id);
  if (fichier) return { id, fichier: { octets: fichier.octets, type: fichier.type, nom: fichier.nom }, instru: projet.instru?.bufferId === id, date: Date.now() };
  const buffer = etat.buffers.get(id);
  if (!buffer) return null;
  const canaux = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) canaux.push(buffer.getChannelData(c).slice());
  return { id, sampleRate: buffer.sampleRate, canaux, date: Date.now() };
}

/** Oublie les sons de l'ancien projet (sinon la mémoire se remplit à chaque projet ouvert). */
export function libererMemoire(projetSuivant) {
  const garder = new Set(sonsDuProjet(projetSuivant));
  for (const id of [...etat.buffers.keys()]) if (!garder.has(id)) etat.buffers.delete(id);
  for (const id of [...etat.fichiers.keys()]) if (!garder.has(id)) etat.fichiers.delete(id);
}

/* -------------------------- Sauvegarder -------------------------- */

/** Un projet "vierge" : rien d'importé ni d'enregistré (inutile de l'encombrer dans la liste). */
function estVierge(projet) {
  return !projet.instru && projet.marqueurs.length === 0 && projet.pistes.every((p) => p.prises.length === 0);
}

/**
 * @param {{ forcer?: boolean }} options  forcer:true = sauver même un projet vierge (bouton "Nouveau")
 */
/**
 * Demande au navigateur de ne JAMAIS effacer nos sauvegardes tout seul
 * (sinon, quand le disque est presque plein, il peut faire le ménage).
 * Chrome accepte sans rien demander si le site est souvent utilisé.
 */
let stockageDemande = false;
function demanderStockageDurable() {
  if (stockageDemande) return;
  stockageDemande = true;
  navigator.storage?.persist?.().catch(() => { /* pas grave */ });
}

/**
 * Les sauvegardes passent l'une après l'autre (jamais deux en même temps) :
 * ainsi, "attendre la sauvegarde" avant de changer de projet est fiable.
 */
let fileSauvegardes = Promise.resolve(true);
let enFile = 0; // nombre de sauvegardes demandées mais pas encore finies

export function sauvegarderMaintenant(options = {}) {
  enFile++;
  const tour = fileSauvegardes.then(() => sauvegarder(options)).finally(() => { enFile--; });
  fileSauvegardes = tour.catch(() => false);
  return tour;
}

async function sauvegarder({ forcer = false } = {}) {
  if (desactivee) return false;
  const projet = etat.projet;
  if (!forcer && estVierge(projet) && !projetsConnus.has(projet.id)) { sale = false; return true; }
  projetsConnus.add(projet.id);
  sale = false;
  try {
    // On prépare TOUT avant la première attente : si on change de projet pendant l'écriture,
    // les sons sont déjà copiés (ils ne peuvent plus disparaître de la mémoire en route)
    const entrees = sonsDuProjet(projet).filter((id) => !sonsSauves.has(id)).map((id) => entreeSon(id, projet)).filter(Boolean);
    const copie = JSON.parse(JSON.stringify(projet));
    const sauves = sonsSauves; // l'ensemble du projet en cours d'écriture (remplacé si on change de projet)
    for (const entree of entrees) {
      await requete('sons', 'readwrite', (m) => m.put(entree));
      sauves.add(entree.id);
    }
    await requete('projets', 'readwrite', (m) => m.put({ id: copie.id, nom: copie.nom, dateModif: copie.dateModif, projet: copie }));
    if (copie.id === etat.projet.id) {
      try { localStorage.setItem(CLE_DERNIER, copie.id); } catch { /* rien */ }
    }
    notifier('sauvegarde');
    demanderStockageDurable();
    return true;
  } catch (erreur) {
    console.error('Sauvegarde impossible :', erreur);
    if (projet === etat.projet) sale = true;
    if (erreur?.name === 'QuotaExceededError') {
      desactivee = true;
      notifier('sauvegarde-erreur', 'Plus de place pour sauvegarder dans le navigateur. Enregistre ton projet en fichier .karter (« Enregistrer… ») et supprime d\'anciens projets dans « Mes projets ».');
    }
    return false;
  }
}

/** La sauvegarde automatique : toutes les 2 s s'il y a eu un changement. */
export function activerSauvegardeAuto() {
  surChangement((type) => {
    if (['projet', 'buffers', 'charge'].includes(type)) sale = true;
    if (type === 'charge') sonsSauves = new Set(); // nouveau projet : on revérifie ses sons
  });
  setInterval(() => { if (sale && enFile === 0) sauvegarderMaintenant(); }, 2000);
  // Dernière chance quand on ferme l'onglet (sans garantie : le navigateur n'attend pas)
  window.addEventListener('beforeunload', () => { if (sale) sauvegarderMaintenant(); });
}

/* --------------------------- Ouvrir --------------------------- */

/** Liste des projets sauvegardés (du plus récent au plus ancien). */
export async function listerProjets() {
  try {
    const tous = await requete('projets', 'readonly', (m) => m.getAll());
    return (tous ?? []).map(({ id, nom, dateModif }) => ({ id, nom, dateModif })).sort((a, b) => b.dateModif - a.dateModif);
  } catch {
    return [];
  }
}

/**
 * Ce qu'on sait déjà de chaque son enregistré : id → { id, nom, date } si c'est
 * une instru, null sinon. Un son ne change jamais une fois écrit : on ne le lit
 * qu'UNE fois (avant, on relisait TOUS les sons, voix comprises, à chaque
 * rafraîchissement de la liste : des centaines de Mo quand on a beaucoup de projets).
 */
const infosSons = new Map();

/** Les instrus déjà importées (dans tous les projets). */
export async function listerInstrus() {
  try {
    const ids = await requete('sons', 'readonly', (m) => m.getAllKeys());
    const presents = new Set(ids ?? []);
    for (const id of [...infosSons.keys()]) if (!presents.has(id)) infosSons.delete(id); // sons supprimés
    for (const id of presents) {
      if (infosSons.has(id)) continue;
      const s = await requete('sons', 'readonly', (m) => m.get(id));
      infosSons.set(id, s?.instru && s.fichier ? { id: s.id, nom: s.fichier.nom, date: s.date ?? 0 } : null);
    }
    const vues = new Map();
    for (const info of infosSons.values()) {
      if (info && (!vues.has(info.nom) || vues.get(info.nom).date < info.date)) vues.set(info.nom, info);
    }
    return [...vues.values()].sort((a, b) => b.date - a.date);
  } catch {
    return [];
  }
}

export async function lireSon(id) {
  return requete('sons', 'readonly', (m) => m.get(id));
}

/** Transforme un son rangé en AudioBuffer (et garde le fichier d'origine). */
async function restaurerSon(entree) {
  const ctx = obtenirContexte();
  if (entree.fichier) {
    etat.fichiers.set(entree.id, entree.fichier);
    if (entree.fichier.type?.startsWith('image/')) return;
    const buffer = await ctx.decodeAudioData(entree.fichier.octets.slice(0));
    etat.buffers.set(entree.id, buffer);
  } else {
    const buffer = ctx.createBuffer(entree.canaux.length, entree.canaux[0].length, entree.sampleRate);
    entree.canaux.forEach((c, i) => buffer.copyToChannel(c, i));
    etat.buffers.set(entree.id, buffer);
  }
}

/** Ouvre un projet sauvegardé dans le navigateur. */
export async function ouvrirProjet(id) {
  const enregistrement = await requete('projets', 'readonly', (m) => m.get(id));
  if (!enregistrement) return false;
  await fileSauvegardes; // une sauvegarde en cours se termine avant qu'on touche à la mémoire
  const projet = enregistrement.projet;
  projetsConnus.add(projet.id);
  const manquants = [];
  for (const sonId of sonsDuProjet(projet)) {
    if (etat.buffers.has(sonId) || etat.fichiers.has(sonId)) continue;
    const entree = await lireSon(sonId);
    if (!entree) { manquants.push(sonId); continue; }
    // Un son illisible ne doit pas empêcher d'ouvrir tout le projet : on le compte comme manquant
    // (il reste intact dans la base : rien n'est effacé)
    try {
      await restaurerSon(entree);
    } catch (erreur) {
      console.error('Son illisible :', sonId, erreur);
      etat.fichiers.delete(sonId);
      manquants.push(sonId);
    }
  }
  libererMemoire(projet);
  chargerProjet(projet);
  notifier('buffers');
  // Après le chargement (qui remet tout à zéro) : ces sons sont déjà dans la base
  sonsSauves = new Set(sonsDuProjet(projet).filter((x) => !manquants.includes(x)));
  sale = false;
  try { localStorage.setItem(CLE_DERNIER, id); } catch { /* rien */ }
  return { ok: true, manquants: manquants.length };
}

/** Ouvre le dernier projet utilisé (au démarrage). */
export async function ouvrirDernierProjet() {
  let id = null;
  try { id = localStorage.getItem(CLE_DERNIER); } catch { /* rien */ }
  if (!id) return false;
  try { return await ouvrirProjet(id); } catch (e) { console.error(e); return false; }
}

/** Supprime un projet et les sons qu'aucun autre projet n'utilise. */
export async function supprimerProjet(id) {
  await requete('projets', 'readwrite', (m) => m.delete(id));
  const restants = await requete('projets', 'readonly', (m) => m.getAll());
  const utilises = new Set();
  for (const r of restants ?? []) sonsDuProjet(r.projet).forEach((s) => utilises.add(s));
  sonsDuProjet(etat.projet).forEach((s) => utilises.add(s));
  // Les sons encore en mémoire peuvent revenir avec Ctrl+Z (piste supprimée puis rétablie) : on les garde
  for (const sonId of etat.buffers.keys()) utilises.add(sonId);
  for (const sonId of etat.fichiers.keys()) utilises.add(sonId);
  const sons = await requete('sons', 'readonly', (m) => m.getAllKeys());
  for (const sonId of sons ?? []) {
    if (utilises.has(sonId)) continue;
    await requete('sons', 'readwrite', (m) => m.delete(sonId));
    sonsSauves.delete(sonId); // s'il revient un jour, il sera réécrit
  }
  // De la place a été libérée : la sauvegarde automatique peut reprendre
  if (desactivee) { desactivee = false; sale = true; }
}

/* ------------------------- Fichier .karter ------------------------- */

const MAGIE = 'KARTER01';

/** Fabrique le fichier .karter du projet actuel. */
export function creerFichierKarter() {
  const projet = etat.projet;
  const sons = [];
  const donnees = [];
  for (const id of sonsDuProjet(projet)) {
    const fichier = etat.fichiers.get(id);
    if (fichier) {
      sons.push({ id, type: 'fichier', mime: fichier.type, nom: fichier.nom, longueur: fichier.octets.byteLength });
      donnees.push(new Uint8Array(fichier.octets));
      continue;
    }
    const buffer = etat.buffers.get(id);
    if (!buffer) continue;
    // Échantillons en 16 bits, canal après canal
    const n = buffer.length;
    const pcm = new Int16Array(n * buffer.numberOfChannels);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < n; i++) pcm[c * n + i] = Math.max(-32768, Math.min(32767, Math.round(d[i] * 32767)));
    }
    sons.push({ id, type: 'pcm', sampleRate: buffer.sampleRate, canaux: buffer.numberOfChannels, echantillons: n, longueur: pcm.byteLength });
    donnees.push(new Uint8Array(pcm.buffer));
  }
  const texte = new TextEncoder().encode(JSON.stringify({ format: 1, projet, sons }));
  const entete = new Uint8Array(12);
  for (let i = 0; i < 8; i++) entete[i] = MAGIE.charCodeAt(i);
  new DataView(entete.buffer).setUint32(8, texte.length, true);
  return new Blob([entete, texte, ...donnees], { type: 'application/octet-stream' });
}

/** Ouvre un fichier .karter (et le sauvegarde dans le navigateur). */
export async function ouvrirFichierKarter(fichier) {
  const octets = await fichier.arrayBuffer();
  const vue = new DataView(octets);
  const magie = String.fromCharCode(...new Uint8Array(octets, 0, Math.min(8, octets.byteLength)));
  if (magie !== MAGIE) throw new Error('Ce fichier n\'est pas un projet KARTER.');
  // Fichier coupé (téléchargement ou copie interrompus) ou abîmé : on le dit clairement AVANT de toucher
  // à quoi que ce soit (sinon on lirait des sons à moitié vides, remplis de valeurs fausses)
  const abime = new Error('le fichier est incomplet ou abîmé (copie ou téléchargement interrompu ?). Essaie une autre copie de sécurité.');
  if (octets.byteLength < 12) throw abime;
  const tailleTexte = vue.getUint32(8, true);
  if (12 + tailleTexte > octets.byteLength) throw abime;
  let projet, sons;
  try {
    ({ projet, sons } = JSON.parse(new TextDecoder().decode(new Uint8Array(octets, 12, tailleTexte))));
  } catch {
    throw abime;
  }
  if (!projet || !Array.isArray(projet.pistes) || !Array.isArray(sons)) throw abime;
  const tailleSons = sons.reduce((total, s) => total + (s.longueur ?? 0), 0);
  if (12 + tailleTexte + tailleSons > octets.byteLength) throw abime;
  await fileSauvegardes;
  // Un projet avec le même identifiant existe déjà (ancienne copie de sécurité du même projet) :
  // on l'ouvre comme une COPIE, pour ne jamais écraser la version du navigateur
  const existant = await requete('projets', 'readonly', (m) => m.get(projet.id)).catch(() => null);
  if (existant) {
    projet.id = nouvelId('projet');
    projet.nom = `${projet.nom} (copie du fichier)`;
  }
  let position = 12 + tailleTexte;
  const ctx = obtenirContexte();
  for (const s of sons) {
    const morceau = octets.slice(position, position + s.longueur);
    position += s.longueur;
    if (s.type === 'fichier') {
      etat.fichiers.set(s.id, { octets: morceau, type: s.mime, nom: s.nom });
      if (!s.mime?.startsWith('image/')) etat.buffers.set(s.id, await ctx.decodeAudioData(morceau.slice(0)));
    } else {
      const pcm = new Int16Array(morceau);
      const buffer = ctx.createBuffer(s.canaux, s.echantillons, s.sampleRate);
      for (let c = 0; c < s.canaux; c++) {
        const d = new Float32Array(s.echantillons);
        for (let i = 0; i < s.echantillons; i++) d[i] = pcm[c * s.echantillons + i] / 32768;
        buffer.copyToChannel(d, c);
      }
      etat.buffers.set(s.id, buffer);
    }
  }
  libererMemoire(projet);
  chargerProjet(projet);
  notifier('buffers');
  await sauvegarderMaintenant();
  return projet;
}
