/* =====================================================================
   comparaison-reference.js — le bloc « Comparer avec un morceau pro »
   (onglet Mixage)
   ---------------------------------------------------------------------
   On y trouve :
     - le bouton pour importer le morceau de référence ;
     - le choix « Mon mix / Référence » (aussi avec la touche X) ;
     - le volume ressenti (LUFS) des deux, et de combien on a baissé
       la référence pour une comparaison honnête ;
     - le décalage, pour que le refrain de la référence tombe en même
       temps que le tien ;
     - l'équilibre graves / médiums / aigus des deux morceaux.
   Toute la logique audio est dans audio/reference.js.
   ===================================================================== */

import {
  reference, surReference, ecouter, importerReference, retirerReference,
  mesurerMix, reglerDecalage, reglerEgalisation, gainEgalisation,
} from '../audio/reference.js';
import { puces, interrupteur } from './controles.js';

const nombre = (v, chiffres = 1) => v.toLocaleString('fr-FR', { minimumFractionDigits: chiffres, maximumFractionDigits: chiffres });
const lufs = (v) => (Number.isFinite(v) ? `${nombre(v)} LUFS` : 'silence');

// Un seul écouteur pour toute la séance : il redessine le bloc s'il est affiché
let ecouteurPose = false;
function poserEcouteur() {
  if (ecouteurPose) return;
  ecouteurPose = true;
  surReference(() => {
    const bloc = document.querySelector('.bloc-reference');
    if (bloc) remplir(bloc);
  });
}

/** Crée le bloc (appelé à chaque fois que l'onglet Mixage se redessine). */
export function blocReference() {
  poserEcouteur();
  const bloc = document.createElement('div');
  bloc.className = 'fx-carte bloc-reference';
  remplir(bloc);
  return bloc;
}

function element(balise, classe, texte) {
  const el = document.createElement(balise);
  if (classe) el.className = classe;
  if (texte !== undefined) el.textContent = texte;
  return el;
}

function bouton(texte, aide, action, classe = 'btn-secondaire') {
  const b = element('button', classe, texte);
  if (aide) b.dataset.aide = aide;
  b.addEventListener('click', action);
  return b;
}

/** Bouton « Importer… » : un champ fichier caché, ouvert par le bouton. */
function boutonImporter(texte) {
  const entree = document.createElement('input');
  Object.assign(entree, { type: 'file', accept: 'audio/*,.mp3,.wav,.ogg,.m4a,.flac', hidden: true });
  entree.addEventListener('change', async () => {
    const fichier = entree.files[0];
    entree.value = ''; // pour pouvoir réimporter le même fichier
    if (fichier) await importerReference(fichier);
  });
  const b = bouton(texte, 'Choisis un morceau du commerce que tu aimes (MP3, WAV…). Il reste juste le temps de la séance : il n\'est pas enregistré dans ton projet.', () => entree.click());
  const zone = element('span');
  zone.append(b, entree);
  return zone;
}

function remplir(bloc) {
  bloc.innerHTML = '';
  const haut = element('div', 'fx-textes');
  haut.append(element('div', 'fx-nom', 'Comparer avec un morceau pro'), element('div', 'fx-terme', 'Morceau de référence (A/B)'));
  haut.dataset.aide = 'Importe un morceau que tu aimes et passe de ton mix à lui d\'un clic (touche X). Les deux sont mis au même volume : tu compares le SON, pas le volume.';
  bloc.appendChild(haut);

  if (!reference.buffer) {
    bloc.appendChild(element('p', 'petit-libelle ref-explication',
      'Écoute ton mix à côté d\'un morceau que tu aimes : tu entendras tout de suite ce qui manque (basses, brillance de la voix…). KARTER les met au même volume pour que la comparaison soit honnête.'));
    bloc.appendChild(boutonImporter('Importer un morceau…'));
    return;
  }

  // Le nom + changer / retirer
  const ligneNom = element('div', 'ref-ligne');
  const nom = element('span', 'ref-nom', `🎧 ${reference.nom}`);
  nom.title = reference.nom;
  ligneNom.append(nom, boutonImporter('Changer'), bouton('Retirer', 'Enlève la référence : tu retrouves ton projet seul.', retirerReference));
  bloc.appendChild(ligneNom);

  // Le choix A / B
  const ligneAB = element('div', 'ref-ligne');
  ligneAB.appendChild(puces([
    { valeur: 'mix', texte: 'Mon mix', aide: 'Tu entends ton projet.' },
    { valeur: 'reference', texte: 'Référence', aide: 'Tu entends le morceau pro, au même endroit et au même volume que ton mix.' },
  ], reference.ecoute, ecouter));
  ligneAB.appendChild(element('span', 'petit-libelle', 'Touche X pour basculer · pendant la lecture'));
  bloc.appendChild(ligneAB);

  bloc.appendChild(volumes());
  bloc.appendChild(decalage());
  const tonal = equilibre();
  if (tonal) bloc.appendChild(tonal);
}

/* ---------- Les volumes (LUFS) ---------- */
function volumes() {
  const zone = element('div', 'ref-volumes');
  const { mesure, mix, enMesure } = reference;

  const ligne = (texte, valeur, enCours) => {
    const l = element('div', 'ref-volume');
    l.append(element('span', 'petit-libelle', texte), element('strong', '', enCours ? 'mesure…' : valeur));
    return l;
  };
  const valeurMix = mix ? `${lufs(mix.integre)}${reference.mixPerime ? ' (ancien)' : ''}` : '?';
  zone.append(
    ligne('Ton mix', valeurMix, enMesure === 'mix'),
    ligne('Référence', mesure ? lufs(mesure.integre) : '?', enMesure === 'reference'),
  );
  zone.dataset.aide = 'Le volume RESSENTI, en LUFS (la mesure de Spotify, YouTube…). Repères : -14 LUFS = niveau de Spotify et YouTube ; un morceau rap du commerce est souvent entre -9 et -6 LUFS (très compressé).';

  const remesurer = bouton(reference.mixPerime || !mix ? 'Mesurer mon mix' : 'Remesurer mon mix',
    'Calcule ton morceau entier (comme pour l\'export) et mesure son volume. À refaire après avoir changé ton mix.',
    () => mesurerMix());
  remesurer.disabled = !!enMesure;
  if (reference.mixPerime) remesurer.classList.add('ref-a-refaire');
  zone.appendChild(remesurer);

  // L'explication en une phrase
  const r = mesure?.integre, m = mix?.integre;
  let phrase = '';
  if (Number.isFinite(r) && Number.isFinite(m)) {
    const ecart = r - m;
    const gain = gainEgalisation();
    if (!reference.egaliser) {
      phrase = `Volumes NON égalisés : la référence est ${nombre(Math.abs(ecart))} dB ${ecart >= 0 ? 'plus forte' : 'moins forte'} que ton mix. Attention, l'oreille préfère toujours le plus fort !`;
    } else if (Math.abs(ecart) < 0.5) {
      phrase = 'Ton mix et la référence ont déjà le même volume ressenti.';
    } else if (ecart > 0) {
      phrase = `La référence est ${nombre(ecart)} dB plus forte que ton mix : KARTER la baisse d'autant, pour que tu compares le son, pas le volume.`
        + (ecart > 4 ? ' (Pour sonner aussi fort qu\'elle à l\'export, allume « Mastering auto » sur le master.)' : '');
    } else {
      phrase = `Ton mix est ${nombre(-ecart)} dB plus fort que la référence : KARTER monte la référence de ${nombre(20 * Math.log10(gain))} dB`
        + (gain >= 2 ? ' (au maximum, pour ne pas la faire saturer).' : '.');
    }
    if (reference.mixPerime) phrase += ' Ton mix a changé depuis la mesure : clique « Mesurer mon mix ».';
  } else if (mesure && !mix && enMesure !== 'mix') {
    phrase = 'Clique « Mesurer mon mix » pour mettre les deux au même volume.';
  }
  if (phrase) zone.appendChild(element('p', 'petit-libelle ref-explication', phrase));

  const egal = element('label', 'ref-ligne petit-libelle');
  egal.append(interrupteur(reference.egaliser, 'Même volume ressenti', reglerEgalisation), document.createTextNode('Même volume ressenti (conseillé)'));
  egal.dataset.aide = 'Allumé : la référence est mise au même volume ressenti que ton mix. Éteint : tu l\'entends à son volume d\'origine (souvent bien plus fort).';
  zone.appendChild(egal);
  return zone;
}

/* ---------- Le décalage ---------- */
function decalage() {
  const zone = element('div', 'ref-ligne ref-decalage');
  zone.dataset.aide = 'Si le refrain de la référence n\'arrive pas en même temps que le tien, décale-la. Ex. +20 s : quand ton projet est à 0:10, la référence joue à 0:30.';
  zone.appendChild(element('span', 'petit-libelle', 'Décalage'));
  const pas = (s) => bouton(`${s > 0 ? '+' : '−'}${Math.abs(s)} s`, null, () => reglerDecalage(reference.decalage + s), 'puce');
  const entree = document.createElement('input');
  Object.assign(entree, { type: 'number', step: 0.1, value: reference.decalage, className: 'ref-entree' });
  entree.setAttribute('aria-label', 'Décalage de la référence, en secondes');
  entree.addEventListener('change', () => {
    const v = Number(entree.value);
    if (Number.isFinite(v)) reglerDecalage(v);
  });
  zone.append(pas(-5), pas(-1), entree, element('span', 'petit-libelle', 's'), pas(1), pas(5));
  return zone;
}

/* ---------- L'équilibre tonal (graves / médiums / aigus) ---------- */
const BANDES = [
  ['graves', 'Graves', 'de graves'],
  ['mediums', 'Médiums', 'de médiums'],
  ['aigus', 'Aigus', 'd\'aigus'],
];
function equilibre() {
  const a = reference.mix?.tonal, b = reference.mesure?.tonal;
  if (!a || !b || !Number.isFinite(reference.mix.integre)) return null;
  const zone = element('div', 'ref-tonal');
  const titre = element('div', 'petit-libelle', 'Équilibre des fréquences');
  titre.dataset.aide = 'Quelle part du son est dans les graves (basse, 808), les médiums (le cœur de la voix) et les aigus (brillance, « s », cymbales). Le volume général ne compte pas ici : seule la répartition compte.';
  zone.appendChild(titre);
  // -40 dB (presque rien) → barre vide ; 0 dB (tout le son) → barre pleine
  const largeur = (v) => `${Math.max(2, Math.min(100, 100 + (Number.isFinite(v) ? v : -40) * 2.5))}%`;
  const conseils = [];
  for (const [cle, nom, de] of BANDES) {
    const l = element('div', 'ref-bande');
    const barres = element('div', 'ref-barres');
    const barreMix = element('div', 'ref-barre mix');
    barreMix.style.width = largeur(a[cle]);
    barreMix.title = `Ton mix : ${nombre(a[cle])} dB`;
    const barreRef = element('div', 'ref-barre pro');
    barreRef.style.width = largeur(b[cle]);
    barreRef.title = `Référence : ${nombre(b[cle])} dB`;
    barres.append(barreMix, barreRef);
    const ecart = a[cle] - b[cle];
    l.append(element('span', 'ref-bande-nom', nom), barres,
      element('span', 'ref-ecart', Number.isFinite(ecart) ? `${ecart > 0 ? '+' : ''}${nombre(ecart)} dB` : ''));
    zone.appendChild(l);
    if (Math.abs(ecart) >= 3) conseils.push(`${ecart > 0 ? 'plus' : 'moins'} ${de}`);
  }
  const legende = element('div', 'petit-libelle ref-legende');
  legende.innerHTML = '<span class="ref-pastille mix"></span>Ton mix <span class="ref-pastille pro"></span>Référence';
  zone.appendChild(legende);
  zone.appendChild(element('p', 'petit-libelle ref-explication', conseils.length
    ? `Ton mix a ${conseils.length > 1 ? `${conseils.slice(0, -1).join(', ')} et ${conseils.at(-1)}` : conseils[0]} que la référence (écart de 3 dB ou plus). Ce n'est pas une faute : c'est une piste à écouter.`
    : 'La répartition graves / médiums / aigus de ton mix est proche de celle de la référence.'));
  return zone;
}
