/* =====================================================================
   projets.js — gérer ses projets depuis le navigateur
   ---------------------------------------------------------------------
   Sections ajoutées au navigateur (colonne de gauche) :
     - "Mon projet" : son nom (double-clic pour renommer), Nouveau,
       Enregistrer en fichier .karter, Ouvrir un fichier .karter ;
     - "Mes projets" : les projets sauvegardés dans le navigateur ;
     - "Mes instrus" : les instrus déjà importées, réutilisables d'un clic.
   ===================================================================== */

import { etat, modifier, chargerProjet, notifier, surChangement } from '../etat/etat.js';
import { nouveauProjet } from '../etat/projet.js';
import {
  listerProjets, listerInstrus, ouvrirProjet, supprimerProjet, sauvegarderMaintenant,
  creerFichierKarter, ouvrirFichierKarter, lireSon, libererMemoire,
} from '../etat/sauvegarde.js';
import { chargerInstru } from '../audio/instru.js';
import { creerProjetExemple } from '../audio/demo.js';
import { telecharger, nomDeFichier } from '../audio/formats.js';
import { ajouterSection, blocSection, ligneNav, rendreNavigateur } from './navigateur.js';
import { demanderTexte, confirmer } from './dialogue.js';
import { afficherMessage } from './messages.js';
import { terminerEnregistrement } from '../audio/enregistrement.js';

let transportRef = null;
let cacheProjets = [];
let cacheInstrus = [];

async function rafraichirListes() {
  [cacheProjets, cacheInstrus] = await Promise.all([listerProjets(), listerInstrus()]);
  rendreNavigateur();
}

/* ------------------------------ Actions ------------------------------ */

/**
 * Avant de quitter le projet actuel : on termine l'enregistrement en cours,
 * on arrête la lecture et on sauvegarde. Si la sauvegarde échoue, on prévient
 * (sinon les derniers changements seraient perdus). Renvoie true pour continuer.
 */
async function quitterProjetActuel() {
  await terminerEnregistrement();
  transportRef?.stop();
  if (await sauvegarderMaintenant()) return true;
  return confirmer('Sauvegarde impossible',
    'Ton projet actuel n\'a pas pu être sauvegardé dans le navigateur. Si tu continues, tes derniers changements seront perdus. Conseil : annule, puis « Enregistrer… » pour en faire un fichier .karter.',
    { bouton: 'Continuer quand même', danger: true });
}

export async function nouveauProjetVide() {
  if (!(await quitterProjetActuel())) return;
  const projet = nouveauProjet('Nouveau projet');
  libererMemoire(projet);
  chargerProjet(projet);
  notifier('buffers');
  await sauvegarderMaintenant({ forcer: true });
  rafraichirListes();
  afficherMessage('Nouveau projet créé. Commence par importer une instru.', 'succes');
}

export async function ouvrirProjetExemple() {
  if (!(await quitterProjetActuel())) return;
  afficherMessage('Création du projet exemple…', 'info', 2000);
  const { projet, sons } = await creerProjetExemple();
  for (const { id, buffer, fichier } of sons) {
    etat.buffers.set(id, buffer);
    if (fichier) etat.fichiers.set(id, fichier);
  }
  libererMemoire(projet);
  chargerProjet(projet);
  notifier('buffers');
  await sauvegarderMaintenant();
  rafraichirListes();
}

async function ouvrir(id) {
  if (id === etat.projet.id) return;
  if (!(await quitterProjetActuel())) return;
  let resultat = false;
  try {
    resultat = await ouvrirProjet(id);
  } catch (erreur) {
    // Base de données inaccessible, projet abîmé… : un message plutôt qu'un clic qui ne fait rien
    console.error('Ouverture du projet :', erreur);
  }
  if (!resultat) { afficherMessage('Impossible d\'ouvrir ce projet.', 'erreur'); return; }
  afficherMessage(`Projet « ${etat.projet.nom} » ouvert.`, 'succes', 2500);
  if (resultat.manquants) afficherMessage(`${resultat.manquants} son(s) introuvable(s) dans la sauvegarde.`, 'erreur', 7000);
  rafraichirListes();
}

async function renommer() {
  const nom = await demanderTexte('Nom du projet', etat.projet.nom, { bouton: 'Renommer' });
  if (!nom || nom === etat.projet.nom) return;
  modifier('Renommer le projet', (p) => { p.nom = nom; });
  await sauvegarderMaintenant();
  rafraichirListes();
}

export async function enregistrerFichier() {
  await sauvegarderMaintenant();
  const blob = creerFichierKarter();
  telecharger(blob, `${nomDeFichier(etat.projet.nom, 'projet')}.karter`);
  afficherMessage(`Fichier « ${etat.projet.nom}.karter » enregistré (${(blob.size / 1048576).toFixed(1)} Mo). Garde-le précieusement : c'est ta copie de sécurité.`, 'succes', 7000);
}

/* ------------------------------ Sections ------------------------------ */

function bouton(texte, aide, action) {
  const b = document.createElement('button');
  b.className = 'btn-mini-texte';
  b.textContent = texte;
  b.dataset.aide = aide;
  b.addEventListener('click', action);
  return b;
}

function sectionMonProjet() {
  const bloc = blocSection('Mon projet');
  bloc.appendChild(ligneNav({ texte: etat.projet.nom, actif: true, aide: 'Double-clic (ou clic) pour renommer le projet', action: renommer }));
  const ligne = document.createElement('div');
  ligne.className = 'nav-actions';
  ligne.append(
    bouton('Nouveau', 'Créer un projet vide (le projet actuel reste sauvegardé)', nouveauProjetVide),
    bouton('Enregistrer…', 'Télécharger le projet en fichier .karter (copie de sécurité, ou pour le transférer sur un autre PC)', enregistrerFichier),
    bouton('Ouvrir…', 'Ouvrir un fichier .karter', () => document.getElementById('entree-projet').click()),
  );
  bloc.appendChild(ligne);
  return bloc;
}

function sectionMesProjets() {
  const bloc = blocSection('Mes projets');
  const autres = cacheProjets;
  if (autres.length === 0) {
    const p = document.createElement('p');
    p.className = 'nav-vide';
    p.textContent = 'Sauvegardés automatiquement ici.';
    bloc.appendChild(p);
  }
  for (const pr of autres.slice(0, 30)) {
    const date = new Date(pr.dateModif).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
    bloc.appendChild(ligneNav({
      texte: pr.nom, detail: date, actif: pr.id === etat.projet.id,
      aide: pr.id === etat.projet.id ? 'Le projet ouvert' : 'Ouvrir ce projet',
      action: () => ouvrir(pr.id),
      boutonMini: pr.id === etat.projet.id ? null : {
        libelle: `Supprimer le projet ${pr.nom}`,
        action: async () => {
          if (!(await confirmer('Supprimer ce projet ?', `« ${pr.nom} » sera effacé du navigateur. Ça ne peut pas être annulé (sauf si tu as un fichier .karter).`, { bouton: 'Supprimer', danger: true }))) return;
          await supprimerProjet(pr.id);
          rafraichirListes();
        },
      },
    }));
  }
  bloc.appendChild(ligneNav({ texte: 'Projet exemple', detail: '(recréer)', aide: 'Un petit morceau tout prêt pour découvrir KARTER', action: ouvrirProjetExemple }));
  return bloc;
}

function sectionMesInstrus() {
  if (cacheInstrus.length === 0) return null;
  const bloc = blocSection('Mes instrus');
  for (const ins of cacheInstrus.slice(0, 20)) {
    bloc.appendChild(ligneNav({
      texte: ins.nom.replace(/\.[a-z0-9]+$/i, ''), actif: etat.projet.instru?.nom === ins.nom,
      aide: 'Utiliser cette instru dans le projet actuel',
      action: async () => {
        const entree = await lireSon(ins.id);
        if (!entree?.fichier) { afficherMessage('Instru introuvable.', 'erreur'); return; }
        await chargerInstru(entree.fichier.octets, entree.fichier.nom, entree.fichier.type);
      },
    }));
  }
  return bloc;
}

/* ------------------------------ Démarrage ------------------------------ */

export function activerProjets(transport) {
  transportRef = transport;
  ajouterSection(5, sectionMonProjet);
  ajouterSection(20, sectionMesProjets);
  ajouterSection(30, sectionMesInstrus);
  document.getElementById('entree-projet').addEventListener('change', async (e) => {
    const fichier = e.target.files[0];
    e.target.value = '';
    if (!fichier) return;
    if (!(await quitterProjetActuel())) return;
    try {
      const projet = await ouvrirFichierKarter(fichier);
      afficherMessage(`Projet « ${projet.nom} » ouvert depuis le fichier.`, 'succes');
      rafraichirListes();
    } catch (erreur) {
      afficherMessage(`Impossible d'ouvrir ce fichier : ${erreur.message}`, 'erreur', 7000);
    }
  });
  // Les listes se mettent à jour après chaque sauvegarde (le nom, la date…) — au plus toutes les 5 s
  let derniere = 0;
  surChangement((type, details) => {
    if (type === 'sauvegarde-erreur') afficherMessage(details, 'erreur', 12000);
    if (type === 'sauvegarde' && performance.now() - derniere > 5000) { derniere = performance.now(); rafraichirListes(); }
    if (type === 'charge') document.title = `${etat.projet.nom} · KARTER`;
    if (type === 'projet') document.title = `${etat.projet.nom} · KARTER`;
  });
  rafraichirListes();
}
