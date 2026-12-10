/* =====================================================================
   effets.js — l'onglet "Effets" du panneau
   ---------------------------------------------------------------------
   Il montre les effets de la piste SÉLECTIONNÉE (clique sur une piste
   pour la choisir). En haut : les préréglages en un clic. Ensuite, une
   carte par effet :
     - le bouton rond règle l'intensité (tourner = allumer l'effet) ;
     - l'interrupteur allume / éteint ;
     - certains effets ont des réglages en plus (EQ, mode, intervalle).

   Chaque effet a un nom simple ET son vrai nom en petit, pour que tu
   apprennes le vocabulaire des studios au passage.

   Les effets marqués "calcul" (nettoyage, pitch, doublage, harmonies,
   vocodeur)
   sont calculés sur toute la prise : il faut 1 à 3 secondes avant de
   les entendre. Les autres changent instantanément.
   ===================================================================== */

import { creerEgaliseur, PREREGLAGES_EQ_INSTRU } from '../egaliseur.js';
import { etat, modifier, pisteSelectionnee, basculerComparaison } from '../../etat/etat.js';
import { effetsParDefaut, eqInstruParDefaut } from '../../etat/projet.js';
import { tousLesPrereglages, prereglageActuel, appliquerPrereglage, sauverPrereglagePerso } from '../../etat/prereglages.js';
import { traitementEnAttente } from '../../audio/prises-traitees.js';
import { analyseurPour } from '../../audio/spectre.js';
import { TYPES_COMPRESSEUR, TYPES_REVERB, TYPES_ECHO } from '../../audio/graphe.js';
import { lancerMagie } from '../../audio/magie.js';
import { boutonRond, interrupteur, curseur, puces, reglageDirect } from '../controles.js';
import { demanderTexte } from '../dialogue.js';
import { afficherMessage } from '../messages.js';

/** La description de chaque carte d'effet. */
const CARTES = [
  { section: 'Nettoyer la voix' },
  { cle: 'bruit', nom: 'Anti-souffle', terme: 'Réduction de bruit · noise reduction', calcul: true, couleur: '#5EC4F0',
    aide: 'Enlève le souffle constant enregistré avec ta voix (ventilateur, bruit du micro, frigo…).' },
  { cle: 'gate', nom: 'Porte anti-bruit', terme: 'Noise gate', calcul: true, couleur: '#5EC4F0',
    aide: 'Coupe les petits bruits entre tes phrases (respiration, bruits de la pièce). Trop fort = coupe le début des mots.' },
  { cle: 'deesser', nom: 'Anti-sifflements', terme: 'Dé-esseur · de-esser', calcul: true, couleur: '#5EC4F0',
    aide: 'Adoucit les « S », « CH » et « T » qui sifflent trop dans les oreilles.' },

  { section: 'Le son de la voix' },
  { cle: 'eq', nom: 'Égaliseur', terme: 'EQ 5 bandes + coupe-bas', sansBouton: true, couleur: '#A78BFA',
    aide: 'Graves = corps de la voix (trop = voix boueuse). Médiums = présence. Aigus = clarté et brillance.' },
  { cle: 'compresseur', nom: 'Voix régulière', terme: 'Compresseur · compressor', couleur: '#A78BFA',
    aide: 'Rapproche les passages faibles et forts : la voix reste bien devant l\'instru, sans « trous ». Choisis son caractère en dessous : Naturel, Doux, Punchy ou Écrasé.' },

  { section: 'Espace' },
  { cle: 'reverb', nom: 'Effet de salle', terme: 'Réverb · reverb', couleur: '#5CD6A5',
    aide: 'Donne l\'impression que tu chantes dans une pièce. Choisis laquelle en dessous (petite pièce, salle, plaque, cathédrale). Un peu = pro, trop = voix lointaine.' },
  { cle: 'echo', nom: 'Écho', terme: 'Delay (calé sur le tempo)', couleur: '#5CD6A5',
    aide: 'Répète ta voix en rythme, de plus en plus doucement. Choisis le rythme en dessous (croche pointée, noire, ping-pong, slap, long). Classique sur les fins de phrases.' },

  { section: 'Effets créatifs' },
  { cle: 'distorsion', nom: 'Saturation', terme: 'Distorsion · effet radio', couleur: '#F472B6',
    aide: '« Saturée » : voix agressive et granuleuse. « Radio » : voix de téléphone / talkie-walkie.' },
  { cle: 'pitch', nom: 'Voix grave / aiguë', terme: 'Pitch shift (en demi-tons)', calcul: true, couleur: '#F472B6',
    min: -12, max: 12, defaut: 0, champ: 'demiTons', format: (v) => (v > 0 ? `+${v}` : String(v)),
    aide: 'Monte ou descend ta voix sans changer sa vitesse (ni son timbre). -12 = une octave plus grave.' },
  { cle: 'doublage', nom: 'Doublage', terme: 'Double tracking', calcul: true, couleur: '#F472B6',
    aide: 'Simule une deuxième prise légèrement différente, à gauche et à droite : la voix paraît plus large.' },
  { cle: 'harmonies', nom: 'Harmonies', terme: 'Voix en accord (suit la tonalité)', calcul: true, couleur: '#F472B6',
    aide: 'Ajoute des voix qui chantent les notes de l\'accord, dans la tonalité du morceau. Le bouton règle leur volume.' },
  { cle: 'vocodeur', nom: 'Vocodeur', terme: 'Vocoder · voix de synthé', calcul: true, couleur: '#F472B6',
    format: (v) => `${v} %`,
    aide: 'Ta voix fait « parler » un synthé qui joue tes notes dans la gamme du morceau : voix de robot électro. Le bouton dose le mélange voix / synthé. Marche mieux sur du chant que sur du rap très parlé. Tu l\'entends aussi en direct dans le casque.' },
];

const STYLES_VOCODEUR = [
  { valeur: 'robot', texte: 'Robot', aide: 'Un synthé qui suit ta mélodie, note par note' },
  { valeur: 'choeur', texte: 'Chœur', aide: 'Ta note + deux notes de l\'accord en dessous : un chœur de robots' },
  { valeur: 'aigu', texte: 'Aigu', aide: 'Ta note + deux notes de l\'accord au-dessus : un chœur brillant, façon cristal' },
  { valeur: 'grave', texte: 'Grave', aide: 'Une et deux octaves plus bas : voix de géant' },
];

const INTERVALLES = [
  { valeur: 'tierce-haut', texte: 'Tierce +', aide: '2 notes au-dessus dans la gamme (la plus utilisée)' },
  { valeur: 'quinte-haut', texte: 'Quinte +', aide: '4 notes au-dessus dans la gamme' },
  { valeur: 'tierce-bas', texte: 'Tierce −', aide: '2 notes en dessous dans la gamme' },
  { valeur: 'octave-bas', texte: 'Octave −', aide: 'La même note, une octave plus grave' },
  { valeur: 'accord', texte: 'Accord', aide: 'Tierce + et quinte + en même temps (3 voix)' },
];

/** Modifie un effet de la piste sélectionnée (avec une entrée dans Annuler). */
function changerEffet(piste, cle, description, fn) {
  modifier(description, (p) => {
    const x = p.pistes.find((pp) => pp.id === piste.id);
    if (x) fn(x.effets[cle], x);
  });
}

function carteEffet(piste, carte) {
  const e = piste.effets[carte.cle];
  const el = document.createElement('div');
  el.className = `fx-carte${e.actif ? '' : ' inactif'}`;
  el.dataset.effet = carte.cle;

  const haut = document.createElement('div');
  haut.className = 'fx-haut';
  const champ = carte.champ ?? 'valeur';
  if (!carte.sansBouton) {
    haut.appendChild(boutonRond({
      valeur: e[champ],
      min: carte.min ?? 0,
      max: carte.max ?? 100,
      defaut: carte.defaut ?? effetsParDefaut()[carte.cle][champ],
      couleur: carte.couleur,
      format: carte.format,
      libelle: `${carte.nom} : intensité`,
      // Tourner le bouton allume l'effet : plus simple pour un débutant
      reglage: reglageDirect(carte.nom, (p, v) => {
        const fx = p.pistes.find((pp) => pp.id === piste.id)?.effets[carte.cle];
        if (fx) { fx[champ] = v; fx.actif = true; }
      }),
    }));
  }
  const textes = document.createElement('div');
  textes.className = 'fx-textes';
  textes.innerHTML = '<div class="fx-nom"></div><div class="fx-terme"></div>';
  textes.firstChild.textContent = carte.nom;
  if (carte.calcul) {
    const badge = document.createElement('span');
    badge.className = 'fx-badge';
    badge.textContent = 'calcul';
    badge.dataset.aide = 'Calculé sur toute la prise : il faut 1 à 3 secondes avant de l\'entendre.';
    textes.firstChild.appendChild(badge);
  }
  textes.lastChild.textContent = carte.terme;
  textes.dataset.aide = carte.aide;
  haut.appendChild(textes);
  haut.appendChild(interrupteur(e.actif, `${carte.nom} : marche / arrêt`, (actif) => {
    changerEffet(piste, carte.cle, `${carte.nom} ${actif ? 'allumé' : 'éteint'}`, (fx) => { fx.actif = actif; });
  }));
  el.appendChild(haut);

  // Réglages en plus selon l'effet
  const reglages = document.createElement('div');
  reglages.className = 'fx-reglages';
  if (carte.cle === 'eq') {
    // Égaliseur graphique : boutons de préréglage + courbe à tirer + curseurs (voir egaliseur.js)
    el.classList.add('fx-carte-large');
    reglages.appendChild(creerEgaliseur(piste.effets.eq, (p) => p.pistes.find((y) => y.id === piste.id)?.effets.eq ?? null,
      undefined, { spectre: () => analyseurPour(piste.id), couleur: piste.couleur }));
  }
  const TYPES = { compresseur: TYPES_COMPRESSEUR, reverb: TYPES_REVERB, echo: TYPES_ECHO }[carte.cle];
  if (TYPES) {
    // Le type : même bouton d'intensité, mais un autre caractère
    const options = Object.entries(TYPES).map(([valeur, t]) => ({ valeur, texte: t.texte, aide: t.aide }));
    const actuel = TYPES[e.type] ? e.type : effetsParDefaut()[carte.cle].type;
    reglages.appendChild(puces(options, actuel, (type) => changerEffet(piste, carte.cle,
      `${carte.nom} : type « ${TYPES[type].texte} »`, (fx) => { fx.type = type; fx.actif = true; })));
  }
  if (carte.cle === 'distorsion') {
    reglages.appendChild(puces([
      { valeur: 'saturee', texte: 'Saturée' },
      { valeur: 'radio', texte: 'Radio / téléphone' },
    ], e.mode, (mode) => changerEffet(piste, 'distorsion', 'Mode de saturation', (fx) => { fx.mode = mode; fx.actif = true; })));
  }
  if (carte.cle === 'harmonies') {
    reglages.appendChild(puces(INTERVALLES, e.intervalle,
      (intervalle) => changerEffet(piste, 'harmonies', 'Intervalle des harmonies', (fx) => { fx.intervalle = intervalle; fx.actif = true; })));
  }
  if (carte.cle === 'vocodeur') {
    reglages.appendChild(puces(STYLES_VOCODEUR, e.style,
      (style) => changerEffet(piste, 'vocodeur', 'Style du vocodeur', (fx) => { fx.style = style; fx.actif = true; })));
  }
  if (reglages.children.length) el.appendChild(reglages);
  return el;
}

/** La barre des préréglages. */
function barrePrereglages(piste) {
  const zone = document.createElement('div');
  zone.className = 'titre-onglet';
  const titre = document.createElement('h2');
  titre.innerHTML = 'Effets · <span></span>';
  titre.querySelector('span').textContent = piste.nom;
  zone.appendChild(titre);
  const libelle = document.createElement('span');
  libelle.className = 'petit-libelle';
  libelle.textContent = 'Préréglages :';
  zone.appendChild(libelle);

  // Magie : analyse la prise et règle tout automatiquement (annulable avec Ctrl + Z)
  const magie = document.createElement('button');
  magie.className = 'puce bouton-magie';
  magie.textContent = '✨ Magie';
  magie.dataset.aide = 'KARTER écoute ta prise et règle tout seul : nettoyage, égaliseur, régularité, autotune (si tu chantes), volume face à l\'instru et mastering. Tu peux ensuite tout retoucher. Ctrl + Z pour annuler.';
  magie.addEventListener('click', async () => {
    magie.disabled = true;
    magie.textContent = '✨ Écoute en cours…';
    try {
      const { resume, avertissements } = await lancerMagie();
      afficherMessage(`Magie appliquée : ${resume.join(', ')}. (Ctrl + Z pour annuler)`, 'succes', 9000);
      for (const a of avertissements) afficherMessage(a, 'erreur', 12000);
    } catch (erreur) {
      afficherMessage(erreur.message, 'erreur', 8000);
      magie.disabled = false;
      magie.textContent = '✨ Magie';
    }
  });
  zone.appendChild(magie);

  const actuel = prereglageActuel(piste);
  for (const pr of tousLesPrereglages()) {
    const b = document.createElement('button');
    b.className = `puce${actuel?.id === pr.id ? ' active' : ''}`;
    b.textContent = pr.nom;
    b.dataset.aide = pr.description;
    b.addEventListener('click', () => {
      appliquerPrereglage(piste.id, pr);
      afficherMessage(`Préréglage « ${pr.nom} » appliqué sur « ${piste.nom} ».`, 'succes', 2500);
    });
    zone.appendChild(b);
  }
  const sauver = document.createElement('button');
  sauver.className = 'puce pointille';
  sauver.textContent = '+ Sauver mes réglages';
  sauver.dataset.aide = 'Garde ces réglages comme préréglage perso, réutilisable dans tous tes projets.';
  sauver.addEventListener('click', async () => {
    const nom = await demanderTexte('Nom du préréglage', '', { texte: 'Par exemple : « Ma voix couplet ».', bouton: 'Sauver' });
    if (!nom) return;
    sauverPrereglagePerso(nom, pisteSelectionnee().effets);
    afficherMessage(`Préréglage « ${nom} » sauvé. Tu le retrouves ici et dans le navigateur.`, 'succes');
    modifier('Préréglage sauvé', () => {}, { historique: false }); // pour tout redessiner
  });
  zone.appendChild(sauver);

  // Avant / Après : le meilleur moyen d'entendre ce que font les effets
  const avant = etat.comparaison === piste.id;
  const ab = document.createElement('button');
  ab.className = `puce bouton-ab${avant ? ' active' : ''}`;
  ab.textContent = avant ? 'Avant (sans effets)' : 'Avant / Après';
  ab.setAttribute('aria-pressed', String(avant));
  ab.dataset.aide = 'Écoute ta voix SANS aucun effet (brute), puis re-clique pour la réentendre AVEC. Raccourci : A. Lance la lecture pour comparer.';
  ab.addEventListener('click', () => basculerComparaison());
  zone.appendChild(ab);

  if (traitementEnAttente(piste)) {
    const calcul = document.createElement('span');
    calcul.className = 'fx-calcul';
    calcul.textContent = 'Calcul des effets…';
    zone.appendChild(calcul);
  }
  return zone;
}

/* ------------------------- L'instru ------------------------- */

// L'onglet montre l'instru (au lieu de la piste sélectionnée) tant qu'on ne choisit pas une autre piste
let vueInstru = null; // null, ou { pisteId } : la piste sélectionnée au moment où on a ouvert l'instru

/** Ouvre l'onglet Effets sur l'égaliseur de l'instru. */
export function montrerEqInstru() {
  vueInstru = { pisteId: pisteSelectionnee()?.id ?? null };
  document.querySelector('.onglet[data-onglet="effets"]')?.click();
}

/** Les deux pastilles « Voix / Instru » en haut de l'onglet. */
function choixCible(piste, surInstru) {
  const zone = document.createElement('div');
  zone.className = 'fx-cible';
  const redessiner = () => document.querySelector('.onglet[data-onglet="effets"]')?.click();
  const options = [];
  if (piste) options.push({ valeur: 'piste', texte: `🎤 ${piste.nom}`, aide: 'Les effets de la piste sélectionnée' });
  options.push({ valeur: 'instru', texte: '🎹 Instru', aide: 'L\'égaliseur de l\'instru' });
  zone.appendChild(puces(options, surInstru ? 'instru' : 'piste', (v) => {
    vueInstru = v === 'instru' ? { pisteId: piste?.id ?? null } : null;
    redessiner();
  }));
  return zone;
}

function panneauInstru(instru) {
  const zone = document.createElement('div');
  const titre = document.createElement('div');
  titre.className = 'titre-onglet';
  titre.innerHTML = '<h2>Effets · Instru</h2>';
  zone.appendChild(titre);
  if (!instru) {
    zone.insertAdjacentHTML('beforeend', '<p class="texte-aide">Importe une instru pour régler son égaliseur.</p>');
    return zone;
  }
  const eq = instru.eq ?? eqInstruParDefaut();
  const carte = document.createElement('div');
  carte.className = `fx-carte fx-carte-large${eq.actif ? '' : ' inactif'}`;
  const haut = document.createElement('div');
  haut.className = 'fx-haut';
  const textes = document.createElement('div');
  textes.className = 'fx-textes';
  textes.innerHTML = '<div class="fx-nom">Égaliseur de l\'instru</div><div class="fx-terme">EQ 5 bandes + coupe-bas</div>';
  textes.dataset.aide = 'Change le son du beat : moins de basses, plus de punch, aigus plus doux… « Place pour la voix » creuse l\'instru en permanence ; le réglage « Place voix » de la table de mixage, lui, ne creuse que quand tu chantes.';
  haut.appendChild(textes);
  haut.appendChild(interrupteur(eq.actif, 'Égaliseur de l\'instru : marche / arrêt',
    (actif) => modifier(`Égaliseur de l'instru ${actif ? 'allumé' : 'éteint'}`, (p) => { if (p.instru) { p.instru.eq ??= eqInstruParDefaut(); p.instru.eq.actif = actif; } })));
  carte.appendChild(haut);
  const reglages = document.createElement('div');
  reglages.className = 'fx-reglages';
  reglages.appendChild(creerEgaliseur(eq, (p) => {
    if (!p.instru) return null;
    p.instru.eq ??= eqInstruParDefaut();
    return p.instru.eq;
  }, PREREGLAGES_EQ_INSTRU, { spectre: () => analyseurPour('instru'), couleur: '#B8B2D0' }));
  carte.appendChild(reglages);
  zone.appendChild(carte);
  return zone;
}

export const ongletEffets = {
  rendre(conteneur) {
    const piste = pisteSelectionnee();
    conteneur.innerHTML = '';
    // Une autre piste a été choisie entre-temps : on revient aux effets de la piste
    if (vueInstru && piste && piste.id !== vueInstru.pisteId) vueInstru = null;
    if (vueInstru || !piste) {
      conteneur.appendChild(choixCible(piste, true));
      if (!piste && !etat.projet.instru) {
        conteneur.innerHTML = '<p class="texte-aide">Ajoute une piste de voix (bouton « + Ajouter une piste ») pour régler ses effets.</p>';
        return;
      }
      conteneur.appendChild(panneauInstru(etat.projet.instru));
      return;
    }
    conteneur.appendChild(choixCible(piste, false));
    conteneur.appendChild(barrePrereglages(piste));
    const grille = document.createElement('div');
    grille.className = 'fx-grille';
    for (const carte of CARTES) {
      if (carte.section) {
        const t = document.createElement('div');
        t.className = 'fx-section-titre';
        t.textContent = carte.section;
        grille.appendChild(t);
      } else {
        grille.appendChild(carteEffet(piste, carte));
      }
    }
    conteneur.appendChild(grille);
    const astuce = document.createElement('p');
    astuce.className = 'astuce';
    astuce.style.marginTop = '10px';
    astuce.innerHTML = 'Astuce : glisse un <b>bouton rond</b> vers le haut ou le bas (Maj = réglage fin). <b>Double-clic</b> = valeur par défaut. Les effets s\'appliquent à la piste sélectionnée.';
    conteneur.appendChild(astuce);
    if (etat.projet.pistes.every((p) => p.prises.length === 0)) {
      astuce.innerHTML += ' Enregistre une prise pour entendre le résultat.';
    }
  },
};
