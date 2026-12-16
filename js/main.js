/* =====================================================================
   main.js — le point de départ de KARTER
   ---------------------------------------------------------------------
   C'est le "chef d'orchestre" : il crée chaque morceau de l'appli
   (transport, lecteur, timeline, panneau…) et branche les boutons
   de l'écran sur les bonnes actions.

   Organisation des fichiers :
     js/etat/   → les données du projet, Annuler / Rétablir, la sauvegarde
     js/audio/  → tout ce qui produit ou traite du son
     js/dsp/    → les calculs audio "purs" (analyse, autotune, nettoyage…)
     js/ui/     → tout ce qui concerne l'affichage et les boutons
   ===================================================================== */

import { etat, modifier, surChangement, annuler, retablir, peutAnnuler, peutRetablir, basculerComparaison, pisteParId } from './etat/etat.js';
import { Transport } from './audio/transport.js';
import { Metronome } from './audio/metronome.js';
import { Lecteur } from './audio/lecteur.js';
import { niveauSortie } from './audio/moteur.js';
import { importerFichierInstru } from './audio/instru.js';
import { calculsEnCours } from './audio/traitement.js';
import { NOMS_NOTES } from './dsp/gammes.js';
import { Timeline } from './ui/timeline.js';
import { Panneau } from './ui/panneau.js';
import { creerVumetre, afficherNiveau } from './ui/vumetres.js';
import { afficherMessage } from './ui/messages.js';
import { activerRaccourcis } from './ui/raccourcis.js';
import { activerBullesAide } from './ui/aide.js';
import { actionsMontage } from './ui/montage.js';
import { Enregistrement } from './audio/enregistrement.js';
import { microOuvert, niveauMicro, niveauBrutMicro, fermerMicro, reglagesMicro, basculerRetour, reglerRetour, retardRetour } from './audio/micro.js';
import { ouvrirTestMicro } from './ui/test-micro.js';
import { activerPrisesTraitees, sonTraite } from './audio/prises-traitees.js';
import { activerNavigateur } from './ui/navigateur.js';
import { ongletEffets } from './ui/onglets/effets.js';
import { ongletAutotune } from './ui/onglets/autotune.js';
import { creerOngletNotes } from './ui/onglets/notes.js';
import { creerOngletMixage } from './ui/onglets/mixage.js';
import { ongletExport, activerChoixPochette } from './ui/onglets/export.js';
import { activerDucking } from './audio/ducking.js';
import { activerPlugins } from './audio/plugins.js';
import { activerSauvegardeAuto, ouvrirDernierProjet, sauvegarderMaintenant } from './etat/sauvegarde.js';
import { activerProjets, ouvrirProjetExemple } from './ui/projets.js';
import { lancerTuto, tutoDejaVu } from './ui/tuto.js';
import { activerPunch } from './ui/punch.js';
import { basculerEcouteReference } from './audio/reference.js';

// Raccourci pratique : $('btn-lecture') au lieu de document.getElementById('btn-lecture')
const $ = (id) => document.getElementById(id);

/* ---------- 0. Ménage : l'ancienne appli muscu ----------
   L'ancienne appli installait un "service worker" qui gardait ses fichiers
   en cache. Si ton navigateur l'a encore, on le désinstalle. */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((liste) => liste.forEach((sw) => sw.unregister()));
  if (window.caches) caches.keys().then((cles) => cles.filter((c) => c.startsWith('mon-coach')).forEach((c) => caches.delete(c)));
}

/* ---------- 1. On crée les morceaux de l'appli ---------- */
const transport = new Transport();
const metronome = new Metronome(transport);
new Lecteur(transport);
const timeline = new Timeline(transport);
timeline.pistes.fournisseurTraite = sonTraite; // les formes d'onde montrent la voix traitée (nettoyée, autotunée…)
activerPrisesTraitees();
activerDucking();
activerChoixPochette();
const panneau = new Panneau({
  effets: ongletEffets,
  autotune: ongletAutotune,
  notes: creerOngletNotes(transport),
  mixage: creerOngletMixage(transport),
  export: ongletExport,
});
activerNavigateur();
activerProjets(transport);
activerSauvegardeAuto();
activerPlugins();
const montage = actionsMontage(transport);
activerPunch(); // bouton PUNCH + touche P : refaire seulement un passage
const estActif = (id) => $(id).getAttribute('aria-pressed') === 'true';
const enregistrement = new Enregistrement({
  transport,
  metronome,
  decompteActif: () => estActif('btn-decompte'),
  retourActif: () => estActif('btn-retour'),
  surEtat: (enCours) => {
    $('btn-rec').classList.toggle('en-cours', enCours);
    $('texte-rec').textContent = enCours ? 'STOP' : 'REC';
    $('tete-lecture').classList.toggle('enregistrement', enCours);
    if (enCours) prevenirRetardRetour();
  },
});

creerVumetre($('vumetre-micro'));
creerVumetre($('vumetre-sortie'));
activerBullesAide();

/* ---------- 2. Les boutons du transport ---------- */
$('btn-lecture').addEventListener('click', () => transport.lecture());
$('btn-pause').addEventListener('click', () => transport.pause());
$('btn-stop').addEventListener('click', () => transport.stop());

const majBoutonLecture = () => $('btn-lecture').classList.toggle('actif', transport.enLecture);
['lecture', 'pause', 'stop', 'fin'].forEach((evt) => transport.on(evt, majBoutonLecture));
transport.on('fin', () => afficherMessage('Fin du projet. Appuie sur Stop pour revenir au début.'));

/* ---------- 3. Tempo et tonalité ---------- */
const champBpm = $('champ-bpm');
champBpm.addEventListener('change', () => {
  const valeur = Math.round(Number(champBpm.value));
  if (!Number.isFinite(valeur) || valeur < 40 || valeur > 240) {
    afficherMessage('Le tempo doit être entre 40 et 240 BPM. La plupart des sons de rap sont entre 70 et 160.', 'erreur');
    champBpm.value = etat.projet.bpm;
    return;
  }
  modifier('Changer le tempo', (p) => { p.bpm = valeur; p.bpmDetecte = false; });
});
champBpm.addEventListener('keydown', (e) => { if (e.key === 'Enter') champBpm.blur(); });

const choixTonalite = $('choix-tonalite');
for (const mode of ['mineur', 'majeur']) {
  NOMS_NOTES.forEach((nom, racine) => {
    const option = document.createElement('option');
    option.value = `${racine}-${mode}`;
    option.textContent = `${nom} ${mode}`;
    choixTonalite.appendChild(option);
  });
}
choixTonalite.addEventListener('change', () => {
  const [racine, mode] = choixTonalite.value.split('-');
  modifier('Changer la tonalité', (p) => { p.tonalite = { racine: Number(racine), mode }; p.tonaliteDetectee = false; });
});

/* ---------- 4. Les bascules (métronome, décompte, boucle, retour casque) ---------- */
function basculerMetronome() {
  const actif = metronome.basculer();
  $('btn-metronome').setAttribute('aria-pressed', String(actif));
}
$('btn-metronome').addEventListener('click', basculerMetronome);

function basculerBoucle() {
  const b = etat.projet.boucle;
  if (b.fin - b.debut < 0.2) {
    // Pas encore de boucle : on en crée une de 4 mesures à partir de la tête de lecture
    const mesure = 4 * 60 / etat.projet.bpm;
    const debut = Math.floor(transport.position() / mesure) * mesure;
    modifier('Activer la boucle', (p) => { p.boucle = { active: true, debut, fin: debut + 4 * mesure }; });
    afficherMessage('Boucle de 4 mesures créée. Glisse sur la règle (les numéros de mesure) pour choisir un autre passage.');
  } else {
    modifier(b.active ? 'Couper la boucle' : 'Activer la boucle', (p) => { p.boucle.active = !p.boucle.active; });
  }
}
$('btn-boucle').addEventListener('click', basculerBoucle);
$('btn-decompte').addEventListener('click', () => $('btn-decompte').setAttribute('aria-pressed', String(!estActif('btn-decompte'))));

/* Retour casque : le bouton coupe / rallume (le mode "avec effets" ou "rapide" se choisit
   dans le test du micro). Le réglage est gardé pour chaque micro. */
const pisteRetour = () => pisteParId(enregistrement.enCours?.pisteId) ?? pisteParId(etat.pisteArmee) ?? etat.projet.pistes[0];
function afficherBoutonRetour() {
  $('btn-retour').setAttribute('aria-pressed', String(reglagesMicro.retour !== 'coupe'));
}
$('btn-retour').addEventListener('click', () => {
  basculerRetour();
  // Pendant une prise, le changement s'entend tout de suite
  if (enregistrement.enCours) reglerRetour(reglagesMicro.retour !== 'coupe', pisteRetour());
  afficherMessage(reglagesMicro.retour === 'coupe'
    ? 'Retour casque coupé : KARTER ne te renvoie plus ta voix (utile avec l\'écoute directe de ta carte son).'
    : `Retour casque allumé${reglagesMicro.retour === 'rapide' ? ' (rapide : sans compresseur ni autotune en direct)' : ''}.`, 'info', 3500);
});
// La bulle d'aide du bouton donne le retard réel, calculé au moment où on la regarde
$('btn-retour').addEventListener('mouseenter', () => {
  const textes = {
    effets: 'Retour casque : tu t\'entends avec les effets pendant que tu enregistres.',
    rapide: 'Retour casque RAPIDE : sans compresseur ni autotune en direct, pour moins de retard.',
    coupe: 'Retour casque coupé (écoute directe de ta carte son). Clique pour le rallumer.',
  };
  let texte = textes[reglagesMicro.retour] ?? textes.effets;
  if (reglagesMicro.retour !== 'coupe' && microOuvert()) {
    const r = retardRetour(pisteRetour());
    texte += ` Retard dans ton casque : environ ${r.ms} ms${r.mesure ? '' : ' (estimé : mesure-le dans le test du micro)'}.`;
  }
  $('btn-retour').dataset.aide = texte;
});
window.addEventListener('karter:retour-change', afficherBoutonRetour);
afficherBoutonRetour();

/** Au début d'une prise : si tu vas t'entendre avec un gros retard, on te le dit (une fois par session). */
let retardDejaSignale = false;
function prevenirRetardRetour() {
  if (retardDejaSignale || reglagesMicro.retour === 'coupe' || !microOuvert()) return;
  const r = retardRetour(pisteRetour());
  if (r.ms < 35) return;
  retardDejaSignale = true;
  const conseil = r.effets > 0 && reglagesMicro.retour !== 'rapide'
    ? ` Les effets en ajoutent ${r.effets} : passe en retour « rapide » (test du micro, étape Latence).`
    : ' Si ta carte son a une écoute directe (bouton MIX / DIRECT), utilise-la et coupe le retour casque.';
  afficherMessage(`Tu t'entends avec environ ${r.ms} ms de retard dans le casque : ça peut donner une impression d'écho. Ta prise, elle, sera bien calée.${conseil}`, 'info', 9000);
}

/* ---------- 5. Annuler / Rétablir ---------- */
function faireAnnuler() {
  const description = annuler();
  afficherMessage(description ? `Annulé : ${description}` : 'Rien à annuler.');
}
function faireRetablir() {
  const description = retablir();
  afficherMessage(description ? `Rétabli : ${description}` : 'Rien à rétablir.');
}
$('btn-annuler').addEventListener('click', faireAnnuler);
$('btn-retablir').addEventListener('click', faireRetablir);

/* ---------- 6. Importer une instru (bouton ou glisser-déposer) ---------- */
$('entree-instru').addEventListener('change', async (e) => {
  const fichier = e.target.files[0];
  e.target.value = ''; // pour pouvoir réimporter le même fichier
  if (fichier) await importerFichierInstru(fichier);
});

const zoneDepot = $('zone-depot');
let compteurSurvol = 0; // dragenter/dragleave se déclenchent sur chaque élément survolé : on compte
const contientFichier = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
$('timeline').addEventListener('dragenter', (e) => { if (contientFichier(e)) { compteurSurvol++; zoneDepot.hidden = false; } });
$('timeline').addEventListener('dragleave', (e) => { if (contientFichier(e) && --compteurSurvol <= 0) { compteurSurvol = 0; zoneDepot.hidden = true; } });
$('timeline').addEventListener('dragover', (e) => { if (contientFichier(e)) e.preventDefault(); });
$('timeline').addEventListener('drop', async (e) => {
  if (!contientFichier(e)) return;
  e.preventDefault();
  compteurSurvol = 0;
  zoneDepot.hidden = true;
  const fichier = e.dataTransfer.files[0];
  if (fichier) await importerFichierInstru(fichier);
});

/* ---------- 7. Navigateur repliable et panneau redimensionnable ---------- */
const btnDeplier = document.createElement('button');
btnDeplier.className = 'btn-mini btn-deplier';
btnDeplier.setAttribute('aria-label', 'Déplier le navigateur');
btnDeplier.dataset.aide = 'Déplier le navigateur (B)';
btnDeplier.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
btnDeplier.hidden = true;
$('timeline').appendChild(btnDeplier);

function basculerNavigateur() {
  const replie = $('app').classList.toggle('nav-replie');
  btnDeplier.hidden = !replie;
  timeline.rendre();
}
$('btn-replier').addEventListener('click', basculerNavigateur);
btnDeplier.addEventListener('click', basculerNavigateur);

// La poignée au-dessus du panneau : on la glisse pour changer sa hauteur
const poignee = $('poignee-panneau');
const reglerHauteurPanneau = (h) => {
  const max = window.innerHeight - 260;
  document.documentElement.style.setProperty('--hauteur-panneau', `${Math.max(150, Math.min(max, h))}px`);
  panneau.redimensionne();
};
poignee.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const bouger = (ev) => reglerHauteurPanneau(window.innerHeight - ev.clientY);
  const lacher = () => { window.removeEventListener('mousemove', bouger); window.removeEventListener('mouseup', lacher); };
  window.addEventListener('mousemove', bouger);
  window.addEventListener('mouseup', lacher);
});
poignee.addEventListener('dblclick', () => {
  const actuelle = $('panneau').getBoundingClientRect().height;
  reglerHauteurPanneau(actuelle > window.innerHeight * 0.5 ? 310 : window.innerHeight - 260);
});

/* ---------- 8. Enregistrement et micro ---------- */
$('btn-rec').addEventListener('click', () => enregistrement.basculer());
$('message-micro').addEventListener('click', ouvrirTestMicro);
$('btn-exporter').addEventListener('click', () => panneau.ouvrir('export'));

/* ---------- 9. Mise à jour de l'affichage quand le projet change ---------- */
surChangement((type) => {
  if (type === 'historique') {
    $('btn-annuler').disabled = !peutAnnuler();
    $('btn-retablir').disabled = !peutRetablir();
  }
  if (type === 'projet' || type === 'charge') {
    const p = etat.projet;
    if (document.activeElement !== champBpm) champBpm.value = p.bpm;
    $('bpm-detecte').hidden = !p.bpmDetecte;
    choixTonalite.value = `${p.tonalite.racine}-${p.tonalite.mode}`;
    $('tonalite-detectee').hidden = !p.tonaliteDetectee;
    $('btn-boucle').setAttribute('aria-pressed', String(p.boucle.active));
  }
});

/* ---------- 9 bis. Les boutons de montage (sous la timeline) ---------- */
$('mt-couper').addEventListener('click', montage.couper);
$('mt-couper-tout').addEventListener('click', montage.couperTout);
$('mt-dupliquer').addEventListener('click', montage.dupliquer);
$('mt-supprimer').addEventListener('click', montage.supprimer);
// Décalage fin : 10 ms. Décalage "grille" : un temps du morceau (60 / BPM secondes).
$('mt-decale-fin-moins').addEventListener('click', () => montage.decaler(-0.01));
$('mt-decale-fin-plus').addEventListener('click', () => montage.decaler(0.01));
$('mt-decale-temps-moins').addEventListener('click', () => montage.decaler(-60 / etat.projet.bpm));
$('mt-decale-temps-plus').addEventListener('click', () => montage.decaler(60 / etat.projet.bpm));

/* ---------- 10. Les raccourcis clavier ---------- */
activerRaccourcis({
  espace: () => (enregistrement.enCours ? enregistrement.arreter() : transport.basculer()),
  entree: () => (enregistrement.enCours ? enregistrement.arreter() : transport.stop()),
  r: () => enregistrement.basculer(),
  m: basculerMetronome,
  l: basculerBoucle,
  b: basculerNavigateur,
  c: montage.couper,
  a: () => afficherMessage(basculerComparaison()
    ? 'AVANT : tu entends la voix brute, sans aucun effet. Re-appuie sur A pour revenir.'
    : 'APRÈS : tu entends la voix avec tous ses effets.', 'info', 3000),
  suppr: montage.supprimer,
  x: basculerEcouteReference, // Mon mix ↔ morceau de référence (onglet Mixage)
  'ctrl+d': montage.dupliquer,
  'ctrl+z': faireAnnuler,
  'ctrl+y': faireRetablir,
  'ctrl+s': async () => {
    const ok = await sauvegarderMaintenant();
    afficherMessage(ok
      ? 'Projet sauvegardé dans le navigateur. Pour une copie en fichier : « Enregistrer… » dans le navigateur à gauche.'
      : 'Sauvegarde impossible : enregistre ton projet en fichier .karter (navigateur à gauche).', ok ? 'succes' : 'erreur');
  },
});
document.getElementById('btn-revoir-tuto').addEventListener('click', () => {
  document.getElementById('modal-raccourcis').hidden = true;
  lancerTuto();
});

/* ---------- 11. La boucle d'affichage ----------
   requestAnimationFrame demande au navigateur d'appeler notre fonction
   juste avant chaque rafraîchissement de l'écran (environ 60 fois par seconde).
   C'est là qu'on met à jour tout ce qui bouge : compteur, tête de lecture, vumètres. */
function formaterTemps(secondes) {
  const s = Math.max(0, secondes);
  const minutes = Math.floor(s / 60);
  const reste = s - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${reste.toFixed(1).padStart(4, '0')}`;
}

/** Vumètre du micro + message "trop fort / trop faible" (on garde le pic affiché 1,2 s). */
let picMaintenu = 0;
let heurePic = 0;
let satureDansLaPrise = false; // reste allumé jusqu'à la fin de la prise : on ne peut pas le rater
function majMicro() {
  if (!microOuvert()) return;
  // Si la carte son sature (niveau brut au maximum), on l'affiche même quand le gain de KARTER est bas
  const niveau = niveauBrutMicro() >= 0.99 ? 1 : niveauMicro();
  afficherNiveau($('vumetre-micro'), niveau);
  const maintenant = performance.now();
  if (niveau >= picMaintenu || maintenant - heurePic > 1200) { picMaintenu = niveau; heurePic = maintenant; }
  if (!enregistrement.enCours) satureDansLaPrise = false;
  else if (niveau >= 0.98) satureDansLaPrise = true;
  const message = $('message-micro');
  let texte = 'Micro : parle pour tester';
  let classe = '';
  if (picMaintenu >= 0.98) { texte = 'Trop fort : ça sature !'; classe = 'alerte'; }
  else if (satureDansLaPrise) { texte = 'A saturé pendant la prise : recule un peu'; classe = 'alerte'; }
  else if (picMaintenu >= 0.75) { texte = 'Micro : un peu fort'; classe = 'attention'; }
  else if (picMaintenu >= 0.12) { texte = 'Niveau du micro : parfait'; classe = 'ok'; }
  else if (picMaintenu >= 0.02) { texte = 'Micro : un peu faible'; classe = 'attention'; }
  if (message.textContent !== texte) { message.textContent = texte; message.className = `vumetre-message ${classe}`; }
}

let derniereMesure = '';
function boucleAffichage() {
  const position = transport.position();
  $('compteur-temps').textContent = formaterTemps(position);
  const { mesure, temps } = transport.mesureEtTemps(position);
  const texteMesure = `Mesure ${mesure} · temps ${temps}`;
  if (texteMesure !== derniereMesure) { $('compteur-mesure').textContent = texteMesure; derniereMesure = texteMesure; }

  timeline.mettreAJour();
  afficherNiveau($('vumetre-sortie'), niveauSortie());
  majMicro();
  $('indicateur-calcul').hidden = calculsEnCours() === 0;
  requestAnimationFrame(boucleAffichage);
}
requestAnimationFrame(boucleAffichage);

/* ---------- 12. Démarrage ----------
   - Si tu as déjà travaillé sur un projet : on le rouvre.
   - Tout premier lancement : projet exemple + visite guidée.
   - Sinon : un projet vide. */
/* ------------------------- Garde-fous ------------------------- */

// Un bug inattendu : on le signale gentiment (au plus un message toutes les 8 s),
// le détail technique reste dans la console (F12) pour le corriger.
let derniereErreur = -Infinity;
function signalerErreur(raison) {
  console.error('Erreur inattendue :', raison);
  if (performance.now() - derniereErreur < 8000) return;
  derniereErreur = performance.now();
  afficherMessage('Petit souci interne. Si quelque chose ne répond plus : Ctrl+Z, ou recharge la page (F5) — ton projet est sauvegardé.', 'erreur', 8000);
}
window.addEventListener('error', (e) => signalerErreur(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => signalerErreur(e.reason));

// Micro débranché (ou coupé par Windows) : on arrête proprement, en gardant ce qui a été capté
window.addEventListener('karter:micro-perdu', async () => {
  if (enregistrement.enCours) await enregistrement.arreter();
  fermerMicro();
  afficherMessage('Le micro s\'est déconnecté. Rebranche-le puis refais le test du micro (clique sous les vumètres).', 'erreur', 10000);
});

// Navigateur trop ancien ou incomplet
const manques = [
  !window.AudioWorkletNode && 'l\'enregistrement',
  !window.indexedDB && 'la sauvegarde automatique',
  !window.OfflineAudioContext && 'l\'export',
].filter(Boolean);
if (manques.length) {
  afficherMessage(`Ton navigateur ne gère pas ${manques.join(', ')}. Utilise Google Chrome ou Microsoft Edge à jour.`, 'erreur', 15000);
}

async function demarrer() {
  modifier('Démarrage', () => {}, { historique: false }); // premier affichage
  try {
    if (await ouvrirDernierProjet()) return;
    if (!tutoDejaVu()) {
      await ouvrirProjetExemple();
      lancerTuto();
      return;
    }
  } catch (erreur) {
    console.error('Démarrage :', erreur);
  }
  await sauvegarderMaintenant();
}
demarrer();

// Pour les tests automatiques et la curiosité : on expose l'état dans la console (F12)
window.karter = { etat, transport, timeline, panneau, enregistrement };
