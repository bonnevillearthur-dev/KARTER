/* =====================================================================
   plugins-ui.js — les plugins web dans l'onglet "Effets"
   ---------------------------------------------------------------------
   Sous les effets de KARTER, un bloc "Plugins web" :
     - la liste des plugins de la piste, dans l'ordre où le son les
       traverse (flèches pour changer l'ordre) ;
     - un interrupteur marche / arrêt, un bouton "Régler" qui ouvre la
       fenêtre du plugin, un bouton pour le retirer ;
     - "+ Ajouter un plugin" ouvre le catalogue officiel
       (webaudiomodules.com) avec une recherche.
   Le moteur (chargement, câblage, réglages) est dans audio/plugins.js.
   ===================================================================== */

import {
  chargerCatalogue, ajouterPlugin, retirerPlugin, allumerPlugin, deplacerPlugin,
  statutPlugin, creerInterface, memoriserReglages,
} from '../audio/plugins.js';
import { interrupteur } from './controles.js';
import { creerFenetre, confirmer } from './dialogue.js';
import { afficherMessage } from './messages.js';

function bouton(texte, classe, libelle, action) {
  const b = document.createElement('button');
  b.className = classe;
  b.textContent = texte;
  if (libelle) b.setAttribute('aria-label', libelle);
  b.addEventListener('click', action);
  return b;
}

/** Le bloc "Plugins web" d'une piste. */
export function blocPlugins(piste) {
  const zone = document.createElement('div');
  zone.className = 'plugins-zone';

  const titre = document.createElement('div');
  titre.className = 'fx-section-titre';
  titre.textContent = 'Plugins web';
  zone.appendChild(titre);

  const plugins = piste.plugins ?? [];
  plugins.forEach((plugin, i) => {
    const ligne = document.createElement('div');
    ligne.className = `plugin-ligne${plugin.actif ? '' : ' inactif'}`;
    ligne.dataset.plugin = plugin.id;

    ligne.appendChild(interrupteur(plugin.actif, `${plugin.nom} : marche / arrêt`,
      (actif) => allumerPlugin(piste.id, plugin.id, actif)));

    const textes = document.createElement('div');
    textes.className = 'plugin-textes';
    const nom = document.createElement('div');
    nom.className = 'fx-nom';
    nom.textContent = `${i + 1}. ${plugin.nom}`;
    const detail = document.createElement('div');
    detail.className = 'fx-terme';
    const s = statutPlugin(plugin.id);
    detail.textContent = s.statut === 'erreur' ? `⚠ ${s.message}`
      : s.statut === 'chargement' ? 'Chargement…'
      : plugin.editeur || 'Plugin WAM';
    if (s.statut === 'erreur') detail.classList.add('plugin-erreur');
    textes.append(nom, detail);
    ligne.appendChild(textes);

    const regler = bouton('Régler', 'btn-mini-texte', `Ouvrir les réglages de ${plugin.nom}`, () => ouvrirReglages(plugin));
    regler.disabled = s.statut !== 'pret';
    const monter = bouton('↑', 'btn-mini-texte', `Monter ${plugin.nom} (le son le traverse plus tôt)`, () => deplacerPlugin(piste.id, plugin.id, -1));
    monter.disabled = i === 0;
    const descendre = bouton('↓', 'btn-mini-texte', `Descendre ${plugin.nom}`, () => deplacerPlugin(piste.id, plugin.id, 1));
    descendre.disabled = i === plugins.length - 1;
    const retirer = bouton('✕', 'btn-mini-texte', `Retirer ${plugin.nom}`, async () => {
      if (await confirmer(`Retirer « ${plugin.nom} » ?`, 'Ses réglages seront perdus (Ctrl+Z pour revenir en arrière).', { bouton: 'Retirer', danger: true })) {
        retirerPlugin(piste.id, plugin.id);
      }
    });
    ligne.append(regler, monter, descendre, retirer);
    zone.appendChild(ligne);
  });

  zone.appendChild(bouton('+ Ajouter un plugin', 'btn-pointille plugin-ajouter', null, () => ouvrirCatalogue(piste)));

  const aide = document.createElement('p');
  aide.className = 'texte-aide';
  aide.textContent = 'Des effets gratuits faits par d\'autres (norme WAM), téléchargés depuis webaudiomodules.com : il faut internet. '
    + 'Ils agissent après « Voix régulière » et avant le volume. On les entend à l\'écoute et à l\'export, pas dans le retour casque.';
  zone.appendChild(aide);
  return zone;
}

/* ---------------------- Le catalogue ---------------------- */

const sansAccents = (texte) => texte.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

async function ouvrirCatalogue(piste) {
  const { fond, fenetre } = creerFenetre('Ajouter un plugin', `Pour la piste « ${piste.nom} ». Clique sur « Ajouter » : il se met à la fin de la liste.`);
  fenetre.classList.add('modal-catalogue');
  const recherche = document.createElement('input');
  recherche.type = 'text';
  recherche.placeholder = 'Chercher (reverb, delay, distortion…)';
  recherche.setAttribute('aria-label', 'Chercher un plugin');
  const liste = document.createElement('div');
  liste.className = 'catalogue-plugins';
  liste.textContent = 'Chargement du catalogue…';
  const fermerBouton = bouton('Fermer', 'btn-secondaire', null, () => fermer());
  const pied = document.createElement('div');
  pied.className = 'modal-boutons';
  pied.appendChild(fermerBouton);
  fenetre.append(recherche, liste, pied);

  const fermer = () => fond.remove();
  fond.addEventListener('click', (e) => { if (e.target === fond) fermer(); });
  fenetre.addEventListener('keydown', (e) => { if (e.key === 'Escape') fermer(); e.stopPropagation(); });
  recherche.focus();

  let tous;
  try {
    tous = await chargerCatalogue();
  } catch (erreur) {
    console.error(erreur);
    liste.textContent = 'Impossible de joindre le catalogue de webaudiomodules.com. Vérifie ta connexion internet.';
    return;
  }

  const afficher = () => {
    const mots = sansAccents(recherche.value.trim()).split(/\s+/).filter(Boolean);
    const trouves = tous.filter((p) => {
      const texte = sansAccents(`${p.nom} ${p.editeur} ${p.description} ${p.categories.join(' ')} ${p.motsCles}`);
      return mots.every((m) => texte.includes(m));
    });
    liste.innerHTML = '';
    if (trouves.length === 0) { liste.textContent = 'Aucun plugin ne correspond.'; return; }
    for (const p of trouves) {
      const carte = document.createElement('div');
      carte.className = 'catalogue-plugin';
      if (p.vignette) {
        const img = document.createElement('img');
        img.src = p.vignette;
        img.alt = '';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        carte.appendChild(img);
      }
      const textes = document.createElement('div');
      textes.className = 'catalogue-textes';
      const nom = document.createElement('div');
      nom.className = 'fx-nom';
      nom.textContent = p.nom;
      const infos = document.createElement('div');
      infos.className = 'fx-terme';
      infos.textContent = [p.categories.join(', '), p.editeur].filter(Boolean).join(' · ');
      const desc = document.createElement('div');
      desc.className = 'catalogue-description';
      desc.textContent = p.description;
      textes.append(nom, infos, desc);
      carte.appendChild(textes);
      carte.appendChild(bouton('Ajouter', 'btn-principal', `Ajouter ${p.nom}`, () => {
        ajouterPlugin(piste.id, { url: p.url, nom: p.nom, editeur: p.editeur });
        afficherMessage(`« ${p.nom} » ajouté. Il se charge depuis internet…`, 'info');
        fermer();
      }));
      liste.appendChild(carte);
    }
  };
  recherche.addEventListener('input', afficher);
  afficher();
}

/* ---------------------- La fenêtre de réglages ---------------------- */

async function ouvrirReglages(plugin) {
  const { fond, fenetre } = creerFenetre(plugin.nom, 'Tourne les boutons pendant la lecture pour entendre le résultat. Tes réglages sont gardés quand tu fermes.');
  fenetre.classList.add('modal-plugin');
  const cadre = document.createElement('div');
  cadre.className = 'plugin-interface';
  cadre.textContent = 'Ouverture…';
  const pied = document.createElement('div');
  pied.className = 'modal-boutons';
  pied.appendChild(bouton('Fermer', 'btn-principal', null, () => fermer()));
  fenetre.append(cadre, pied);

  let interfacePlugin = null;
  let ferme = false;
  const fermer = async () => {
    if (ferme) return;
    ferme = true;
    fond.remove();
    interfacePlugin?.fermer();
    try {
      if (await memoriserReglages(plugin.id, true)) afficherMessage(`Réglages de « ${plugin.nom} » gardés.`, 'info', 2500);
    } catch (erreur) { console.error(erreur); }
  };
  fond.addEventListener('click', (e) => { if (e.target === fond) fermer(); });
  // Les touches tapées dans le plugin ne doivent pas déclencher les raccourcis de KARTER
  fenetre.addEventListener('keydown', (e) => { if (e.key === 'Escape') fermer(); e.stopPropagation(); });

  try {
    interfacePlugin = await creerInterface(plugin.id);
    if (ferme) { interfacePlugin.fermer(); return; }
    cadre.textContent = '';
    cadre.appendChild(interfacePlugin.gui);
  } catch (erreur) {
    console.error(erreur);
    cadre.textContent = 'Ce plugin n\'a pas pu ouvrir sa fenêtre de réglages.';
  }
}
