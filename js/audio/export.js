/* =====================================================================
   export.js — calculer le morceau final ("bounce")
   ---------------------------------------------------------------------
   On reconstruit EXACTEMENT le même graphe que pour la lecture
   (graphe.js), mais dans un OfflineAudioContext : un moteur audio qui
   calcule le plus vite possible, sans rien jouer dans les enceintes.
   Ce qu'on entend en lecture = ce qu'on exporte.

   Étapes d'un export :
     1. attendre que toutes les versions traitées soient prêtes
        (nettoyage, autotune…) ;
     2. calculer le mix (ou une piste seule pour les "stems") ;
     3. optionnel : normaliser (monter le volume au maximum sans saturer) ;
     4. encoder (WAV ou MP3) et télécharger.
   ===================================================================== */

import { etat } from '../etat/etat.js';
import { priseActive, pisteAudible } from '../etat/projet.js';
import { obtenirContexte } from './moteur.js';
import { construireGraphe, TYPES_REVERB, TYPES_ECHO } from './graphe.js';
import { sonsDuProjet } from './sons.js';
import { attendreTraitements } from './prises-traitees.js';
import { memoriserReglages, preparerPluginsHorsLigne } from './plugins.js';
import { preparerEffets } from './effets-pro.js';
import { regler as reglerMastering, masteringAJour } from './mastering.js';
import { encoderWav, encoderMp3, creerZip, telecharger, nomDeFichier } from './formats.js';

/**
 * La partie du morceau à exporter.
 * @param {'tout'|'boucle'|'passage'} zone
 * @param {{ de?: number, a?: number }} passage  positions (s), par ex. deux marqueurs
 */
/** Fin de ce qu'on ENTEND : l'instru (si elle n'est pas coupée) et les prises actives des pistes audibles. */
function finAudible(p) {
  let fin = 0;
  // Une piste en solo coupe aussi l'instru (comme dans graphe.js) : elle ne doit pas rallonger l'export
  const unSolo = p.pistes.some((piste) => piste.solo);
  if (p.instru && !p.instru.muet && !unSolo) fin = etat.buffers.get(p.instru.bufferId)?.duration ?? 0;
  for (const piste of p.pistes) {
    if (!pisteAudible(p, piste)) continue;
    for (const clip of priseActive(piste)?.clips ?? []) fin = Math.max(fin, clip.debut + clip.duree);
  }
  return fin;
}

/**
 * Combien de temps laisser la réverb et l'écho s'éteindre après le dernier son :
 * au moins 2 s, plus si une piste audible utilise une longue réverb (Cathédrale : 4,5 s)
 * ou un écho lent (on attend que les répétitions soient 100 fois plus faibles, -40 dB).
 * Plafonné à 8 s pour ne pas finir le fichier par un long silence.
 */
function dureeQueue(p) {
  let queue = 2;
  for (const piste of p.pistes) {
    if (!pisteAudible(p, piste)) continue;
    const auto = (parametre) => p.automation.some((a) => a.pisteId === piste.id && a.parametre === parametre && a.points.length);
    const e = piste.effets;
    if ((e.reverb.actif && e.reverb.valeur > 0) || auto('reverb')) {
      queue = Math.max(queue, (TYPES_REVERB[e.reverb.type] ?? TYPES_REVERB.salle).duree);
    }
    if ((e.echo.actif && e.echo.valeur > 0) || auto('echo')) {
      const te = TYPES_ECHO[e.echo.type] ?? TYPES_ECHO.pointee;
      const temps = te.secondes ?? (60 / p.bpm) * te.temps;
      const repetitions = Math.ceil(Math.log(0.01) / Math.log(te.retour));
      queue = Math.max(queue, temps * repetitions);
    }
  }
  return Math.min(8, queue);
}

export function plageExport(zone, passage = {}, p = etat.projet) {
  if (zone === 'boucle' && p.boucle.fin - p.boucle.debut > 0.2) return { debut: p.boucle.debut, fin: p.boucle.fin, queue: 0 };
  if (zone === 'passage' && passage.a > passage.de) return { debut: passage.de, fin: passage.a, queue: 0 };
  // Tout le morceau + le temps de laisser la réverb et l'écho s'éteindre
  return { debut: 0, fin: Math.max(1, finAudible(p)), queue: dureeQueue(p) };
}

/**
 * Calcule le son.
 * @param {object} o  { debut, fin, queue, projet?, pistesSeules?, avecInstru?, sansMaster?, surProgression? }
 * @returns {Promise<AudioBuffer>}
 */
export async function rendreMix(o) {
  const projet = o.projet ?? etat.projet;
  const sr = obtenirContexte().sampleRate;
  const duree = o.fin - o.debut + (o.queue ?? 0);
  const longueur = Math.max(1, Math.ceil(duree * sr));
  const ctx = new OfflineAudioContext(2, longueur, sr);
  // Plugins web : on relit leurs réglages actuels, puis on en fait des copies pour ce moteur-ci
  await memoriserReglages();
  const racks = await preparerPluginsHorsLigne(ctx, projet, o.pistesSeules ?? null);
  await preparerEffets(ctx); // le compresseur et la réverb plaque, comme en lecture
  construireGraphe(ctx, ctx.destination, projet, sonsDuProjet(), {
    racks: (id) => racks.get(id) ?? null,
    position: o.debut, heure: 0, fin: o.fin,
    pistesSeules: o.pistesSeules ?? null,
    avecInstru: o.avecInstru ?? true,
    sansMaster: o.sansMaster ?? false,
  });
  // Pour afficher l'avancement : on met le calcul en pause toutes les 2 s de son
  const surProgression = o.surProgression ?? (() => {});
  for (let t = 2; t < duree; t += 2) {
    ctx.suspend(t).then(() => { surProgression(t / duree); ctx.resume(); });
  }
  const buffer = await ctx.startRendering();
  surProgression(1);
  return buffer;
}

/** Monte le volume pour que le point le plus fort soit à -1 dB (sans jamais dépasser). */
export function normaliser(buffer, cibleDb = -1) {
  let pic = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > pic) pic = a; }
  }
  if (pic < 1e-5) return 1;
  const gain = Math.pow(10, cibleDb / 20) / pic;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] *= gain;
  }
  return gain;
}

/** Encode selon les réglages d'export du projet. */
async function encoder(buffer, reglages, surProgression) {
  if (reglages.format === 'mp3') {
    const infos = { titre: reglages.titre, artiste: reglages.artiste, annee: reglages.annee, pochette: reglages.pochette };
    return { blob: await encoderMp3(buffer, reglages.qualite, infos, surProgression), extension: 'mp3' };
  }
  return { blob: encoderWav(buffer, reglages.bits), extension: 'wav' };
}

/**
 * Exporte le morceau entier (ou un passage).
 * @param {object} reglages  { format, qualite, bits, normaliser, zone, passage, titre, artiste, annee, pochette }
 * @param {(texte: string, fraction: number) => void} etape
 */
export async function exporterMorceau(reglages, etape) {
  etape('Préparation des effets…', 0.02);
  await attendreTraitements();
  // Mastering : si le mix a changé depuis qu'il l'a écouté, il le réécoute (le volume final tombe juste)
  const mastering = etat.projet.master.mastering;
  let debut = 0.05;
  if (mastering && !masteringAJour()) {
    await reglerMastering((texte, f) => etape(texte, 0.05 + f * 0.4));
    debut = 0.45;
  }
  const plage = plageExport(reglages.zone, reglages.passage);
  etape('Calcul du mix…', debut);
  const buffer = await rendreMix({ ...plage, surProgression: (f) => etape('Calcul du mix…', debut + f * (0.7 - debut)) });
  // Avec le mastering, le volume est déjà réglé au plus juste : "normaliser" le dérèglerait
  if (reglages.normaliser && !mastering) normaliser(buffer);
  etape(reglages.format === 'mp3' ? 'Encodage MP3…' : 'Écriture du WAV…', 0.7);
  const { blob, extension } = await encoder(buffer, reglages, (f) => etape('Encodage MP3…', 0.7 + f * 0.28));
  const nom = `${nomDeFichier(reglages.titre || etat.projet.nom)}${reglages.zone !== 'tout' ? ' (extrait)' : ''}.${extension}`;
  telecharger(blob, nom);
  etape('Terminé !', 1);
  return { nom, taille: blob.size, duree: buffer.duration };
}

/**
 * Exporte chaque piste séparément (les "stems") dans un ZIP : utile pour
 * envoyer ton projet à un ingé son ou le remixer dans un autre logiciel.
 * Chaque piste garde ses effets, sans le master. Les pistes muettes sont ignorées.
 */
export async function exporterStems(reglages, etape) {
  etape('Préparation des effets…', 0.02);
  await attendreTraitements();
  // Copie du projet sans solo (sinon les autres pistes seraient muettes)
  const projet = JSON.parse(JSON.stringify(etat.projet));
  for (const piste of projet.pistes) piste.solo = false;
  // La durée se calcule sur cette copie : avec un solo, la fin des AUTRES pistes serait coupée
  const plage = plageExport(reglages.zone, reglages.passage, projet);
  const aRendre = [];
  if (projet.instru && !projet.instru.muet) aRendre.push({ nom: 'Instru', pistes: new Set(), instru: true });
  for (const piste of projet.pistes) {
    const groupeCoupe = piste.groupe && projet.groupes[piste.groupe]?.muet;
    if (!piste.muet && !groupeCoupe && priseActive(piste)?.clips.length) aRendre.push({ nom: piste.nom, pistes: new Set([piste.id]), instru: false });
  }
  if (aRendre.length === 0) throw new Error('Rien à exporter : pas d\'instru ni de piste enregistrée.');
  const fichiers = [];
  const formatStems = { ...reglages, format: 'wav', bits: reglages.bits || 24 }; // les stems en WAV : la qualité avant tout
  for (const [i, stem] of aRendre.entries()) {
    const base = i / aRendre.length;
    etape(`Piste ${i + 1}/${aRendre.length} : ${stem.nom}…`, 0.05 + base * 0.85);
    const buffer = await rendreMix({ ...plage, projet, pistesSeules: stem.pistes, avecInstru: stem.instru, sansMaster: true });
    const { blob } = await encoder(buffer, formatStems);
    fichiers.push({ nom: `${String(i + 1).padStart(2, '0')} - ${nomDeFichier(stem.nom, 'piste')}.wav`, blob });
  }
  etape('Création du ZIP…', 0.93);
  const zip = await creerZip(fichiers);
  const nom = `${nomDeFichier(reglages.titre || etat.projet.nom)} (stems).zip`;
  telecharger(zip, nom);
  etape('Terminé !', 1);
  return { nom, taille: zip.size, nb: fichiers.length };
}
