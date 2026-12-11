/* =====================================================================
   autotune.js (onglet) — régler l'autotune de la piste sélectionnée
   ---------------------------------------------------------------------
   - Interrupteur général + 4 préréglages (Naturel, Pop, Trap, Robot).
   - « Voix d'artiste » : combos autotune + vocodeur + effets en un clic.
   - Vitesse : lente = naturel, rapide = effet robot.
   - Intensité : 100 % = pile sur la note.
   - Flex : laisse passer le presque juste et les glissés ; corrige
     seulement les notes tenues vraiment fausses.
   - "En direct" : tu t'entends autotuné dans le casque pendant que tu
     enregistres (la prise, elle, reste brute : rien n'est perdu).
   - "Après coup" : la correction est appliquée aux prises déjà
     enregistrées, automatiquement (calcul de 1 à 3 secondes).

   L'autotune corrige vers les notes de la TONALITÉ du projet (en haut
   de l'écran). Si la tonalité est fausse, la voix sera tirée vers de
   mauvaises notes : c'est la première chose à vérifier.
   ===================================================================== */

import { etat, modifier, pisteSelectionnee } from '../../etat/etat.js';
import { nomTonalite } from '../../dsp/gammes.js';
import { traitementEnAttente } from '../../audio/prises-traitees.js';
import { boutonRond, interrupteur, puces, reglageDirect } from '../controles.js';

const PREREGLAGES_AT = [
  { valeur: 'naturel', texte: 'Naturel', vitesse: 20, intensite: 80, flex: 50, aide: 'Corrige discrètement : on garde le vibrato et les glissés.' },
  { valeur: 'pop', texte: 'Pop', vitesse: 55, intensite: 100, flex: 25, aide: 'Voix bien juste, encore humaine.' },
  // « Trap » : un tout petit glissé (~5 ms) entre les notes, c'est le son des rappeurs chantants
  { valeur: 'trap', texte: 'Trap', vitesse: 90, intensite: 100, flex: 0, aide: 'Voix collée aux notes avec un micro-glissé : le son rap / trap.' },
  { valeur: 'robot', texte: 'Robot', vitesse: 100, intensite: 100, flex: 0, aide: 'L\'effet autotune "à fond" : la voix saute de note en note.' },
];

/**
 * Les « voix d'artiste » : un clic règle l'autotune ET les effets qui vont avec
 * (vocodeur, doublage, réverb…). Chaque combo est un point de départ : tu peux
 * ensuite retoucher chaque bouton.
 *   at      = réglages de l'autotune
 *   effets  = réglages des effets à appliquer par-dessus ceux de la piste
 */
const VOIX_ARTISTE = [
  { valeur: 'tpain', texte: 'T-Pain', aide: 'Autotune à fond + voix doublée : le classique des années 2010.',
    at: { vitesse: 100, intensite: 100 }, effets: { doublage: { actif: true, valeur: 45 }, vocodeur: { actif: false } } },
  { valeur: 'trapmelo', texte: 'Trap mélo', aide: 'Autotune trap + doublage + écho : voix planante de rap mélodique.',
    at: { vitesse: 90, intensite: 100 }, effets: { doublage: { actif: true, valeur: 60 }, echo: { actif: true, valeur: 30 }, reverb: { actif: true, valeur: 30 }, vocodeur: { actif: false } } },
  { valeur: 'daft', texte: 'Robot électro', aide: 'Autotune à fond + vocodeur : ta voix devient un synthé qui parle (Daft Punk).',
    at: { vitesse: 100, intensite: 100 }, effets: { vocodeur: { actif: true, valeur: 85, style: 'robot' }, doublage: { actif: false } } },
  { valeur: 'choeur', texte: 'Chœur de robots', aide: 'Vocodeur en accord : ta voix chante un accord entier.',
    at: { vitesse: 100, intensite: 100 }, effets: { vocodeur: { actif: true, valeur: 70, style: 'choeur' }, reverb: { actif: true, valeur: 30 } } },
  { valeur: 'cristal', texte: 'Cristal', aide: 'Vocodeur en accord au-dessus : un chœur brillant et aérien.',
    at: { vitesse: 95, intensite: 100 }, effets: { vocodeur: { actif: true, valeur: 60, style: 'aigu' }, reverb: { actif: true, valeur: 35 } } },
  { valeur: 'geant', texte: 'Géant', aide: 'Vocodeur grave : voix de monstre, avec un autotune léger pour rester juste.',
    at: { vitesse: 60, intensite: 90 }, effets: { vocodeur: { actif: true, valeur: 80, style: 'grave' } } },
];

function changer(piste, description, fn) {
  modifier(description, (p) => {
    const x = p.pistes.find((pp) => pp.id === piste.id);
    if (x) fn(x.autotune);
  });
}

function carte(titre) {
  const c = document.createElement('div');
  c.className = 'fx-carte';
  if (titre) {
    const h = document.createElement('div');
    h.className = 'fx-nom';
    h.textContent = titre;
    c.appendChild(h);
  }
  return c;
}

function paragraphe(texte, classe = 'texte-aide') {
  const p = document.createElement('p');
  p.className = classe;
  p.textContent = texte;
  return p;
}

export const ongletAutotune = {
  rendre(conteneur) {
    const piste = pisteSelectionnee();
    conteneur.innerHTML = '';
    if (!piste) {
      conteneur.appendChild(paragraphe('Ajoute une piste de voix pour régler son autotune.'));
      return;
    }
    const at = piste.autotune;
    const p = etat.projet;

    // Titre
    const titre = document.createElement('div');
    titre.className = 'titre-onglet';
    titre.innerHTML = '<h2>Autotune · <span></span></h2>';
    titre.querySelector('span').textContent = piste.nom;
    if (at.actif && traitementEnAttente(piste)) {
      const c = document.createElement('span');
      c.className = 'fx-calcul';
      c.textContent = 'Correction des prises en cours…';
      titre.appendChild(c);
    }
    conteneur.appendChild(titre);

    const grille = document.createElement('div');
    grille.className = 'at-disposition';

    // 1. Marche / arrêt, tonalité, préréglages
    const c1 = carte();
    c1.classList.toggle('inactif', !at.actif);
    const ligne = document.createElement('div');
    ligne.className = 'grand-interrupteur';
    ligne.appendChild(interrupteur(at.actif, 'Autotune : marche / arrêt', (actif) => changer(piste, `Autotune ${actif ? 'allumé' : 'éteint'}`, (a) => { a.actif = actif; })));
    ligne.append(document.createTextNode('Autotune'));
    c1.appendChild(ligne);
    const ton = paragraphe('', 'texte-aide');
    ton.innerHTML = 'Corrige vers la gamme de <b></b>';
    ton.querySelector('b').textContent = nomTonalite(p.tonalite) + (p.tonaliteDetectee ? ' (détectée)' : '');
    c1.appendChild(ton);
    const changerTon = document.createElement('button');
    changerTon.className = 'btn-secondaire';
    changerTon.textContent = 'Changer la tonalité';
    changerTon.dataset.aide = 'La tonalité se règle en haut de l\'écran. Si la voix part sur de mauvaises notes, c\'est souvent elle.';
    changerTon.addEventListener('click', () => document.getElementById('choix-tonalite').focus());
    c1.appendChild(changerTon);
    const actuel = PREREGLAGES_AT.find((x) => x.vitesse === at.vitesse && x.intensite === at.intensite && x.flex === (at.flex ?? 0))?.valeur;
    c1.appendChild(puces(PREREGLAGES_AT, at.actif ? actuel : null, (valeur) => {
      const pr = PREREGLAGES_AT.find((x) => x.valeur === valeur);
      changer(piste, `Autotune « ${pr.texte} »`, (a) => { a.actif = true; a.vitesse = pr.vitesse; a.intensite = pr.intensite; a.flex = pr.flex; });
    }));
    grille.appendChild(c1);

    // 2. Les trois boutons ronds
    const c2 = carte('Réglages');
    c2.classList.toggle('inactif', !at.actif);
    const boutons = document.createElement('div');
    boutons.className = 'at-boutons';
    const bloc = (element, nom, detail) => {
      const b = document.createElement('div');
      b.className = 'at-bouton';
      const n = document.createElement('strong');
      n.textContent = nom;
      const d = document.createElement('small');
      d.textContent = detail;
      b.append(element, n, d);
      return b;
    };
    const reglage = (nom, champ) => reglageDirect(nom, (projet, v) => {
      const a = projet.pistes.find((pp) => pp.id === piste.id)?.autotune;
      if (a) { a[champ] = v; a.actif = true; }
    });
    const blocFlex = bloc(boutonRond({ valeur: at.flex ?? 0, defaut: 0, couleur: '#A78BFA', libelle: 'Flex de l\'autotune', reglage: reglage('Flex de l\'autotune', 'flex') }),
      'Flex', 'tout corriger ← → laisser vivre');
    blocFlex.dataset.aide = 'Plus il est haut, plus l\'autotune laisse passer ce qui est déjà presque juste et les glissés entre les notes : il ne corrige que les notes tenues vraiment fausses.';
    boutons.append(
      bloc(boutonRond({ valeur: at.vitesse, defaut: 50, couleur: '#A78BFA', libelle: 'Vitesse de l\'autotune', reglage: reglage('Vitesse de l\'autotune', 'vitesse') }),
        'Vitesse', 'naturel ← → robot'),
      bloc(boutonRond({ valeur: at.intensite, defaut: 100, couleur: '#A78BFA', libelle: 'Intensité de l\'autotune', format: (v) => `${Math.round(v)}%`, reglage: reglage('Intensité de l\'autotune', 'intensite') }),
        'Intensité', 'force de la correction'),
      blocFlex,
    );
    c2.appendChild(boutons);
    grille.appendChild(c2);

    // 3. En direct / après coup
    const c3 = carte();
    const direct = document.createElement('div');
    direct.className = 'fx-haut';
    direct.innerHTML = '<div class="fx-textes"><div class="fx-nom">En direct dans le casque</div><div class="fx-terme">Pendant l\'enregistrement</div></div>';
    direct.appendChild(interrupteur(at.direct, 'Autotune en direct dans le casque', (actif) => changer(piste, `Autotune en direct ${actif ? 'allumé' : 'éteint'}`, (a) => { a.direct = actif; })));
    c3.appendChild(direct);
    c3.appendChild(paragraphe('Tu t\'entends déjà corrigé pendant que tu chantes. La prise reste enregistrée sans effet : tu peux tout changer après.'));
    c3.appendChild(paragraphe(`Après coup : ${at.actif ? 'la correction est appliquée' : 'quand l\'autotune est allumé, la correction s\'applique'} à toutes les prises de « ${piste.nom} ».`));
    const versNotes = document.createElement('button');
    versNotes.className = 'btn-secondaire';
    versNotes.textContent = 'Corriger note par note →';
    versNotes.dataset.aide = 'Ouvre l\'éditeur de notes : déplace chaque note à la main.';
    versNotes.addEventListener('click', () => document.querySelector('.onglet[data-onglet="notes"]').click());
    c3.appendChild(versNotes);
    grille.appendChild(c3);

    // 4. Voix d'artiste : autotune + vocodeur + effets en un clic
    const c4 = carte('Voix d\'artiste (autotune + vocodeur en un clic)');
    c4.appendChild(puces(VOIX_ARTISTE, null, (valeur) => {
      const v = VOIX_ARTISTE.find((x) => x.valeur === valeur);
      modifier(`Voix « ${v.texte} »`, (proj) => {
        const x = proj.pistes.find((pp) => pp.id === piste.id);
        if (!x) return;
        Object.assign(x.autotune, { flex: 0 }, v.at, { actif: true });
        for (const [cle, reglages] of Object.entries(v.effets)) Object.assign(x.effets[cle], reglages);
      });
    }));
    c4.appendChild(paragraphe('Un clic règle tout. Ensuite, retouche les boutons ci-dessus, ou le vocodeur dans l\'onglet Effets. Ctrl + Z pour revenir en arrière.'));
    grille.appendChild(c4);

    conteneur.appendChild(grille);
  },
};
