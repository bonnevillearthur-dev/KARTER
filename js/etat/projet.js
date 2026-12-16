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
   ├─ instru { bufferId, nom, volume, muet, eq, creux { actif, frequence, gain } }
   ├─ pistes [ piste ]
   │   └─ piste { nom, couleur, volume, pan, muet, solo, groupe, role, effets, autotune,
   │              prises [ { bufferId, nom, notes, clips [ { debut, offset, duree } ] } ],
   │              priseActive }
   │      (une prise avec comp: true = la « Meilleure prise », faite de passages des autres
   │       prises : ses clips ont un champ source = id de la prise d'où ils viennent,
   │       voir etat/comp.js ; punch: true = prise faite en mode punch, voir audio/punch.js)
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
    // type : le caractère de l'effet (voir TYPES_COMPRESSEUR, TYPES_REVERB, TYPES_ECHO dans audio/graphe.js)
    compresseur: { actif: true, valeur: 45, type: 'naturel' },
    // 2e compresseur, juste après le 1er ("compression en série") : souvent Punchy puis Doux
    compresseur2: { actif: false, valeur: 30, type: 'doux' },
    reverb: { actif: true, valeur: 20, type: 'salle' },
    echo: { actif: false, valeur: 25, type: 'pointee' },
    distorsion: { actif: false, valeur: 35, mode: 'saturee' }, // 'saturee' ou 'radio'
    pitch: { actif: false, demiTons: 0 },       // voix plus grave / plus aiguë
    doublage: { actif: false, valeur: 50 },
    harmonies: { actif: false, valeur: 50, intervalle: 'tierce-haut' },
    vocodeur: { actif: false, valeur: 75, style: 'robot' }, // 'robot', 'choeur' ou 'grave'
  };
}

/**
 * Le "creux" de l'instru : l'instru baisse un peu dans UNE zone de
 * fréquences (celle de la voix), seulement quand la voix est là.
 * La voix passe devant sans baisser toute l'instru (réglé par Magie du morceau).
 */
export function creuxParDefaut() {
  return { actif: false, frequence: 2500, gain: -3 }; // gain en dB (négatif = on creuse)
}

/** L'égaliseur de l'instru : même réglages que celui des voix, tout à zéro au départ. */
export function eqInstruParDefaut() {
  return { actif: true, coupeBas: 0, graves: 0, corps: 0, mediums: 0, presence: 0, aigus: 0 };
}

export function autotuneParDefaut() {
  return {
    actif: false,
    vitesse: 50,       // 0 = correction douce et naturelle, 100 = effet robot
    intensite: 100,    // force de la correction (en %)
    flex: 0,           // 0 = tout est corrigé ; plus haut = on laisse passer le presque juste et les glissés
    direct: true,      // entendre l'autotune dans le casque pendant l'enregistrement
  };
}

/**
 * Le RÔLE d'une piste dans le morceau. Il range aussi la piste dans le bon
 * groupe de la table de mixage, et « Magie du morceau » s'en sert pour
 * régler volume, gauche / droite et effets.
 */
export const ROLES_PISTE = [
  { valeur: 'auto', texte: 'Rôle auto', court: 'Auto', groupe: undefined, aide: 'Magie du morceau devine le rôle tout seul' },
  { valeur: 'lead', texte: 'Voix principale', court: 'Principale', groupe: null, aide: 'La voix devant, au centre' },
  { valeur: 'back', texte: 'Back / doublage', court: 'Back', groupe: 'backs', aide: 'Derrière la voix principale, écartée à gauche et à droite' },
  { valeur: 'adlib', texte: 'Ad-lib', court: 'Ad-lib', groupe: 'adlibs', aide: 'Les petites phrases et cris entre les phrases, sur les côtés' },
];

/** Change le rôle d'une piste (et son groupe dans la table de mixage). */
export function changerRole(piste, role) {
  piste.role = role;
  const groupe = ROLES_PISTE.find((r) => r.valeur === role)?.groupe;
  if (groupe !== undefined) piste.groupe = groupe;
}

/** Le rôle qui va avec un groupe de la table de mixage (quand on change le groupe à la main). */
export function roleDuGroupe(piste, groupe) {
  piste.groupe = groupe;
  if (groupe === 'backs') piste.role = 'back';
  else if (groupe === 'adlibs') piste.role = 'adlib';
  else if (piste.role === 'back' || piste.role === 'adlib') piste.role = 'auto';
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
    role: 'auto',       // 'auto' (deviné par Magie du morceau), 'lead', 'back' ou 'adlib' : voir ROLES_PISTE
    effets: effetsParDefaut(),
    autotune: autotuneParDefaut(),
    niveauAuto: true,   // niveau d'entrée automatique (audio/niveau-prises.js)
    plugins: [],        // plugins web (WAM) : [{ id, url, nom, editeur, actif, etat }] → voir audio/plugins.js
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
      cible: 'equilibre',          // volume visé par le mastering : voir audio/mastering-reglages.js
      reglagesMastering: null,     // ce que le mastering a décidé en écoutant le mix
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
  if (projet.instru) {
    projet.instru.creux = { ...creuxParDefaut(), ...(projet.instru.creux ?? {}) };
    projet.instru.eq = { ...eqInstruParDefaut(), ...(projet.instru.eq ?? {}) };
  }
  for (const piste of projet.pistes) {
    const effets = effetsParDefaut();
    piste.effets ??= {};
    // On reconstruit dans l'ordre par défaut (les préréglages comparent les réglages tels quels)
    const complets = {};
    for (const [cle, defaut] of Object.entries(effets)) complets[cle] = { ...defaut, ...(piste.effets[cle] ?? {}) };
    piste.effets = complets;
    piste.autotune = { ...autotuneParDefaut(), ...(piste.autotune ?? {}) };
    if (!Array.isArray(piste.plugins)) piste.plugins = [];
    // Projets d'avant le niveau automatique : éteint, pour ne pas changer leur son (Magie l'allume)
    piste.niveauAuto ??= false;
    piste.role ??= piste.groupe === 'backs' ? 'back' : piste.groupe === 'adlibs' ? 'adlib' : 'auto';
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
