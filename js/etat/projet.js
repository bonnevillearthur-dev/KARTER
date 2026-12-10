/* =====================================================================
   projet.js — la "fiche" d'un projet KARTER
   ---------------------------------------------------------------------
   Un projet est un simple objet JavaScript qui décrit TOUT le morceau :
   tempo, tonalité, instru, pistes, prises, montage, effets, mixage…

   Le son lui-même (les échantillons) n'est PAS dans cet objet : il est
   rangé à part dans etat.buffers, et le projet n'y fait référence que
   par un identifiant (bufferId). Avantage : la fiche reste légère, on
   peut la copier facilement (pour Annuler / Rétablir) et la sauvegarder.

   Structure :
   projet
   ├─ bpm, tonalite { racine, mode }
   ├─ instru { bufferId, nom, volume, muet }
   ├─ pistes [ piste ]
   │   └─ piste { nom, couleur, volume, pan, muet, solo, groupe, effets, autotune,
   │              prises [ { bufferId, nom, notes, clips [ { debut, offset, duree } ] } ],
   │              priseActive }
   ├─ marqueurs [ { nom, position, couleur } ]
   ├─ boucle { active, debut, fin }
   ├─ groupes { backs, adlibs }, master, ducking, automation
   ===================================================================== */

export const COULEURS_PISTES = ['#A78BFA', '#5EC4F0', '#F5A35C', '#5CD6A5', '#F472B6', '#FACC15', '#60A5FA', '#FB7185'];
export const MAX_PISTES = 16;
export const TEMPS_PAR_MESURE = 4;

let compteur = 0;
/** Fabrique un identifiant unique, par exemple "piste-lq3k2-7". */
export function nouvelId(prefixe = 'id') {
  compteur++;
  return `${prefixe}-${Date.now().toString(36)}-${compteur.toString(36)}`;
}

/** Les réglages d'effets d'une piste neuve (tout est expliqué dans l'onglet Effets). */
export function effetsParDefaut() {
  return {
    bruit: { actif: false, valeur: 40 },        // réduction de bruit
    gate: { actif: false, valeur: 30 },         // noise gate
    deesser: { actif: false, valeur: 30 },      // dé-esseur
    // égaliseur : 5 bandes en dB + coupe-bas en Hz (0 = éteint), voir audio/bandes-eq.js
    eq: { actif: true, coupeBas: 0, graves: 0, corps: 0, mediums: 0, presence: 0, aigus: 0 },
    compresseur: { actif: true, valeur: 45 },
    reverb: { actif: true, valeur: 20 },
    echo: { actif: false, valeur: 25 },
    distorsion: { actif: false, valeur: 35, mode: 'saturee' }, // 'saturee' ou 'radio'
    pitch: { actif: false, demiTons: 0 },       // voix plus grave / plus aiguë
    doublage: { actif: false, valeur: 50 },
    harmonies: { actif: false, valeur: 50, intervalle: 'tierce-haut' },
    vocodeur: { actif: false, valeur: 75, style: 'robot' }, // 'robot', 'choeur' ou 'grave'
  };
}

export function autotuneParDefaut() {
  return {
    actif: false,
    vitesse: 50,       // 0 = correction douce et naturelle, 100 = effet robot
    intensite: 100,    // force de la correction (en %)
    direct: true,      // entendre l'autotune dans le casque pendant l'enregistrement
  };
}

export function nouvellePiste(nom, index = 0) {
  return {
    id: nouvelId('piste'),
    nom,
    couleur: COULEURS_PISTES[index % COULEURS_PISTES.length],
    volume: 1,          // 1 = 100 %
    pan: 0,             // -1 = tout à gauche, 0 = centre, 1 = tout à droite
    muet: false,
    solo: false,
    groupe: null,       // null, 'backs' ou 'adlibs'
    effets: effetsParDefaut(),
    autotune: autotuneParDefaut(),
    prises: [],
    priseActive: null,
  };
}

export function nouveauProjet(nom = 'Nouveau projet') {
  const maintenant = Date.now();
  return {
    version: 1,
    id: nouvelId('projet'),
    nom,
    bpm: 92,
    bpmDetecte: false,
    tonalite: { racine: 0, mode: 'mineur' },
    tonaliteDetectee: false,
    instru: null,
    pistes: [nouvellePiste('Voix principale', 0)],
    marqueurs: [],
    boucle: { active: false, debut: 0, fin: 0 },
    groupes: { backs: { volume: 1, muet: false }, adlibs: { volume: 1, muet: false } },
    master: {
      volume: 1,
      eq: { graves: 0, mediums: 0, aigus: 0 },
      compresseur: { actif: false, valeur: 30 },
      mastering: false,
    },
    ducking: { actif: false, valeur: 40 },
    automation: [],     // [{ id, pisteId, parametre: 'volume'|'reverb'|'echo', points: [{ t, v }] }]
    export: { titre: '', artiste: '', annee: String(new Date().getFullYear()) },
    dateCreation: maintenant,
    dateModif: maintenant,
  };
}

/**
 * Complète un projet créé avec une ancienne version de KARTER : les
 * réglages ajoutés depuis (un nouvel effet, par exemple) prennent leur
 * valeur par défaut. Sans ça, l'interface chercherait un effet absent.
 */
export function completerProjet(projet) {
  const modele = nouveauProjet();
  for (const cle of Object.keys(modele)) if (projet[cle] === undefined) projet[cle] = modele[cle];
  for (const piste of projet.pistes) {
    const effets = effetsParDefaut();
    piste.effets ??= {};
    // On reconstruit dans l'ordre par défaut (les préréglages comparent les réglages tels quels)
    const complets = {};
    for (const [cle, defaut] of Object.entries(effets)) complets[cle] = { ...defaut, ...(piste.effets[cle] ?? {}) };
    piste.effets = complets;
    piste.autotune = { ...autotuneParDefaut(), ...(piste.autotune ?? {}) };
  }
  return projet;
}

/* ---------------------- Petits calculs utiles ---------------------- */

export function dureeTemps(projet) {
  return 60 / projet.bpm;
}

export function dureeMesure(projet) {
  return TEMPS_PAR_MESURE * dureeTemps(projet);
}

/** La prise actuellement choisie sur une piste (ou null). */
export function priseActive(piste) {
  return piste.prises.find((p) => p.id === piste.priseActive) ?? null;
}

/** Fin du dernier son du projet (instru ou morceau de voix), en secondes. */
export function finDuContenu(projet, buffers) {
  let fin = 0;
  if (projet.instru) {
    const b = buffers.get(projet.instru.bufferId);
    if (b) fin = b.duration;
  }
  for (const piste of projet.pistes) {
    for (const prise of piste.prises) {
      for (const clip of prise.clips) fin = Math.max(fin, clip.debut + clip.duree);
    }
  }
  for (const m of projet.marqueurs) fin = Math.max(fin, m.position);
  return fin;
}

/**
 * Durée affichée sur la timeline : le contenu + 4 mesures de marge,
 * arrondie à la mesure, et jamais moins de 16 mesures.
 */
export function dureeProjet(projet, buffers) {
  const mesure = dureeMesure(projet);
  const nbMesures = Math.max(16, Math.ceil(finDuContenu(projet, buffers) / mesure) + 4);
  return nbMesures * mesure;
}

/** Les pistes qu'on doit entendre (gère muet et solo). */
export function pisteAudible(projet, piste) {
  const unSolo = projet.pistes.some((p) => p.solo);
  if (unSolo) return piste.solo;
  if (piste.muet) return false;
  if (piste.groupe && projet.groupes[piste.groupe]?.muet) return false;
  return true;
}
