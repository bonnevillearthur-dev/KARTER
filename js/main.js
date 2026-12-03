/* =====================================================================
   main.js — le point de départ de KARTER
   ---------------------------------------------------------------------
   C'est le "chef d'orchestre" : il crée chaque morceau de l'appli
   (transport, métronome, timeline, panneau…) et branche les boutons
   de l'écran sur les bonnes actions.

   Organisation des fichiers :
     js/audio/  → tout ce qui produit ou traite du son
     js/ui/     → tout ce qui concerne l'affichage et les boutons
   ===================================================================== */

import { Transport } from './audio/transport.js';
import { Metronome } from './audio/metronome.js';
import { niveauSortie } from './audio/moteur.js';
import { Timeline } from './ui/timeline.js';
import { Panneau } from './ui/panneau.js';
import { creerVumetre, afficherNiveau } from './ui/vumetres.js';
import { afficherMessage } from './ui/messages.js';
import { activerRaccourcis } from './ui/raccourcis.js';

// Raccourci pratique : $('btn-lecture') au lieu de document.getElementById('btn-lecture')
const $ = (id) => document.getElementById(id);

/* ---------- 0. Ménage : l'ancienne appli muscu ----------
   L'ancienne appli installait un "service worker" qui gardait ses fichiers
   en cache. Si ton navigateur l'a encore, on le désinstalle pour qu'il
   n'affiche plus l'ancienne version. */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((liste) => liste.forEach((sw) => sw.unregister()));
  if (window.caches) {
    caches.keys().then((cles) => cles.filter((c) => c.startsWith('mon-coach')).forEach((c) => caches.delete(c)));
  }
}

/* ---------- 1. On crée les morceaux de l'appli ---------- */
const transport = new Transport();
const metronome = new Metronome(transport);
const timeline = new Timeline(transport);
new Panneau();

creerVumetre($('vumetre-micro'));
creerVumetre($('vumetre-sortie'));

/* ---------- 2. Les boutons du transport ---------- */
$('btn-lecture').addEventListener('click', () => transport.lecture());
$('btn-pause').addEventListener('click', () => transport.pause());
$('btn-stop').addEventListener('click', () => transport.stop());

// Le bouton Lecture reste "allumé" en violet pendant la lecture
const majBoutonLecture = () => $('btn-lecture').classList.toggle('actif', transport.enLecture);
['lecture', 'pause', 'stop', 'fin'].forEach((evt) => transport.on(evt, majBoutonLecture));
transport.on('fin', () => afficherMessage('Fin du projet atteinte. Appuie sur Stop pour revenir au début.'));

/* ---------- 3. Le tempo (BPM) ---------- */
const champBpm = $('champ-bpm');
champBpm.addEventListener('change', () => {
  const valeur = Number(champBpm.value);
  if (!Number.isFinite(valeur) || valeur < 40 || valeur > 240) {
    afficherMessage('Le tempo doit être entre 40 et 240 BPM. La plupart des sons de rap sont entre 70 et 160.', 'erreur');
  }
  transport.changerBpm(valeur);
  champBpm.value = transport.bpm; // on réaffiche la valeur réellement appliquée
});
// Touche Entrée dans le champ : on valide et on rend la main au clavier
champBpm.addEventListener('keydown', (e) => { if (e.key === 'Enter') champBpm.blur(); });

/* ---------- 4. Le métronome ---------- */
function basculerMetronome() {
  const actif = metronome.basculer();
  $('btn-metronome').setAttribute('aria-pressed', String(actif));
  $('etat-metronome').textContent = actif ? 'Activé' : 'Coupé';
}
$('btn-metronome').addEventListener('click', basculerMetronome);

/* ---------- 5. Le navigateur repliable ---------- */
// Petit bouton qui apparaît dans la timeline pour redéplier le navigateur
const btnDeplier = document.createElement('button');
btnDeplier.className = 'btn-mini btn-deplier';
btnDeplier.setAttribute('aria-label', 'Déplier le navigateur');
btnDeplier.title = 'Déplier le navigateur (B)';
btnDeplier.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
btnDeplier.hidden = true;
$('timeline').appendChild(btnDeplier);

function basculerNavigateur() {
  const replie = $('app').classList.toggle('nav-replie');
  btnDeplier.hidden = !replie;
}
$('btn-replier').addEventListener('click', basculerNavigateur);
btnDeplier.addEventListener('click', basculerNavigateur);

/* ---------- 6. Les boutons pas encore codés ----------
   Plutôt qu'un bouton qui ne fait rien (frustrant !), on explique quand il arrivera. */
$('btn-rec').addEventListener('click', () =>
  afficherMessage('L\'enregistrement arrive à l\'étape 3. Avant, on pourra importer une instru (étape 2).'));
$('btn-importer').addEventListener('click', () =>
  afficherMessage('L\'import d\'instru arrive à l\'étape 2 : c\'est la prochaine !'));
$('btn-exporter').addEventListener('click', () =>
  afficherMessage('L\'export WAV / MP3 arrive à l\'étape 9.'));
document.querySelectorAll('.nav-item').forEach((item) =>
  item.addEventListener('click', () => afficherMessage('Les préréglages et les projets arrivent aux étapes 5 et 10.')));

/* ---------- 7. Les raccourcis clavier ---------- */
activerRaccourcis({
  lectureOuPause: () => transport.basculer(),
  stop: () => transport.stop(),
  metronome: basculerMetronome,
  navigateur: basculerNavigateur,
});

/* ---------- 8. La boucle d'affichage ----------
   requestAnimationFrame demande au navigateur d'appeler notre fonction
   juste avant chaque rafraîchissement de l'écran (environ 60 fois par seconde).
   C'est là qu'on met à jour tout ce qui bouge : compteur, tête de lecture, vumètre. */
function formaterTemps(secondes) {
  const minutes = Math.floor(secondes / 60);
  const reste = secondes - minutes * 60;
  // padStart ajoute des zéros devant : 5 → "05"
  return `${String(minutes).padStart(2, '0')}:${reste.toFixed(1).padStart(4, '0')}`;
}

let derniereMesureAffichee = '';
function boucleAffichage() {
  transport.verifierFin();

  const position = transport.position();
  $('compteur-temps').textContent = formaterTemps(position);

  const { mesure, temps } = transport.mesureEtTemps(position);
  const texteMesure = `Mesure ${mesure} · temps ${temps}`;
  if (texteMesure !== derniereMesureAffichee) { // on ne touche à l'écran que si ça change
    $('compteur-mesure').textContent = texteMesure;
    derniereMesureAffichee = texteMesure;
  }

  timeline.mettreAJour();
  afficherNiveau($('vumetre-sortie'), niveauSortie());

  requestAnimationFrame(boucleAffichage);
}
requestAnimationFrame(boucleAffichage);

afficherMessage('Bienvenue dans KARTER ! Appuie sur Espace pour lancer le métronome, ou sur ? pour voir les raccourcis.', 'info', 6000);
