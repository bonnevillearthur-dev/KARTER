/* =====================================================================
   navigateur.js — la colonne de gauche (repliable avec B)
   ---------------------------------------------------------------------
   On y trouve :
     - des boutons rapides (importer une instru, ajouter une piste, tester le micro) ;
     - les préréglages d'effets : un clic = appliqué à la piste sélectionnée ;
     - (étape 10) tes projets sauvegardés et tes instrus déjà importées.

   Chaque "section" est une petite fonction qui fabrique son bloc.
   D'autres fichiers peuvent ajouter leur section avec ajouterSection().
   ===================================================================== */

import { surChangement, pisteSelectionnee } from '../etat/etat.js';
import { PREREGLAGES, prereglagesPerso, prereglageActuel, appliquerPrereglage, supprimerPrereglagePerso } from '../etat/prereglages.js';
import { ajouterPiste } from './pistes.js';
import { ouvrirTestMicro } from './test-micro.js';
import { afficherMessage } from './messages.js';
import { confirmer } from './dialogue.js';

const sections = []; // { ordre, fabriquer: () => HTMLElement }

/** Ajoute une section au navigateur (ordre : plus petit = plus haut). */
export function ajouterSection(ordre, fabriquer) {
  sections.push({ ordre, fabriquer });
  sections.sort((a, b) => a.ordre - b.ordre);
  rendre();
}

/** Fabrique un bloc "titre + lignes". */
export function blocSection(titre) {
  const bloc = document.createElement('section');
  bloc.className = 'nav-section';
  const h3 = document.createElement('h3');
  h3.textContent = titre;
  bloc.appendChild(h3);
  return bloc;
}

/** Une ligne cliquable, avec éventuellement un petit bouton à droite (supprimer…). */
export function ligneNav({ texte, detail, actif, aide, action, boutonMini }) {
  const ligne = document.createElement('div');
  ligne.className = 'nav-ligne';
  const b = document.createElement('button');
  b.className = `nav-item${actif ? ' actif' : ''}`;
  b.textContent = texte;
  if (detail) {
    const s = document.createElement('small');
    s.textContent = detail;
    b.appendChild(s);
  }
  if (aide) b.dataset.aide = aide;
  b.addEventListener('click', action);
  ligne.appendChild(b);
  if (boutonMini) {
    const m = document.createElement('button');
    m.className = 'btn-mini';
    m.setAttribute('aria-label', boutonMini.libelle);
    m.dataset.aide = boutonMini.libelle;
    m.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    m.addEventListener('click', (e) => { e.stopPropagation(); boutonMini.action(); });
    ligne.appendChild(m);
  }
  return ligne;
}

/* --------------------------- Sections --------------------------- */

function sectionBoutons() {
  const zone = document.createElement('div');
  zone.className = 'nav-boutons';
  const boutons = [
    ['Importer une instru', 'Un MP3 ou un WAV (tu peux aussi le glisser sur la timeline)', () => document.getElementById('entree-instru').click()],
    ['+ Ajouter une piste', 'Une nouvelle piste de voix (16 maximum)', () => ajouterPiste()],
    ['Tester le micro', 'Règle le niveau du micro automatiquement', ouvrirTestMicro],
  ];
  for (const [texte, aide, action] of boutons) {
    const b = document.createElement('button');
    b.className = 'btn-secondaire';
    b.textContent = texte;
    b.dataset.aide = aide;
    b.addEventListener('click', action);
    zone.appendChild(b);
  }
  return zone;
}

function sectionPrereglages() {
  const piste = pisteSelectionnee();
  const bloc = blocSection('Préréglages de voix');
  const actuel = piste ? prereglageActuel(piste) : null;
  const appliquer = (pr) => () => {
    if (!piste) { afficherMessage('Ajoute d\'abord une piste de voix.', 'erreur'); return; }
    appliquerPrereglage(piste.id, pr);
    afficherMessage(`Préréglage « ${pr.nom} » appliqué sur « ${piste.nom} ».`, 'succes', 2500);
  };
  for (const pr of PREREGLAGES) {
    bloc.appendChild(ligneNav({ texte: pr.nom, actif: actuel?.id === pr.id, aide: pr.description, action: appliquer(pr) }));
  }
  const perso = prereglagesPerso();
  if (perso.length) {
    const h = document.createElement('h3');
    h.textContent = 'Mes préréglages';
    h.style.marginTop = '8px';
    bloc.appendChild(h);
    for (const pr of perso) {
      bloc.appendChild(ligneNav({
        texte: pr.nom, actif: actuel?.id === pr.id, aide: 'Ton préréglage perso', action: appliquer(pr),
        boutonMini: {
          libelle: `Supprimer le préréglage ${pr.nom}`,
          action: async () => {
            if (!(await confirmer('Supprimer ce préréglage ?', `« ${pr.nom} » sera effacé (les pistes qui l'utilisent gardent leurs réglages).`, { bouton: 'Supprimer', danger: true }))) return;
            supprimerPrereglagePerso(pr.id);
            rendre();
          },
        },
      }));
    }
  }
  const p = document.createElement('p');
  p.className = 'nav-vide';
  p.textContent = piste ? `S'applique à : ${piste.nom}` : 'Aucune piste sélectionnée';
  bloc.appendChild(p);
  return bloc;
}

/* ---------------------------- Affichage ---------------------------- */

function rendre() {
  const conteneur = document.getElementById('nav-contenu');
  if (!conteneur) return;
  conteneur.innerHTML = '';
  for (const { fabriquer } of sections) {
    const el = fabriquer();
    if (el) conteneur.appendChild(el);
  }
}

export function activerNavigateur() {
  ajouterSection(0, sectionBoutons);
  ajouterSection(10, sectionPrereglages);
  surChangement((type, details) => {
    if (type === 'projet' && details?.leger) return;
    if (['projet', 'charge', 'selection'].includes(type)) rendre();
  });
}

export { rendre as rendreNavigateur };
