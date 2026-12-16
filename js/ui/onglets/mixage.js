/* =====================================================================
   mixage.js (onglet) — la table de mixage
   ---------------------------------------------------------------------
   À gauche, la CONSOLE : une "tranche" par son, comme sur une vraie table :
     - l'instru ;
     - chaque piste de voix (volume, gauche/droite, muet, solo, groupe) ;
     - les deux GROUPES (bus) : Backs et Ad-libs. Régler le volume d'un
       groupe règle toutes les pistes du groupe d'un coup ;
     - le MASTER : le morceau entier (égaliseur, compresseur, mastering auto).

   À droite :
     - le DUCKING : l'instru baisse toute seule quand tu chantes ;
     - l'AUTOMATION : une courbe qui fait bouger un réglage pendant le
       morceau (ex. la réverb qui monte sur la fin du refrain).
       Clic = ajouter un point, glisser = le déplacer, double-clic = l'enlever.
   ===================================================================== */

import { etat, modifier, memoriserPourAnnuler, pisteSelectionnee } from '../../etat/etat.js';
import { dureeProjet, nouvelId, creuxParDefaut, roleDuGroupe } from '../../etat/projet.js';
import { valeurAutomation } from '../../audio/graphe.js';
import { lancerMagieMorceau } from '../../audio/magie.js';
import { afficherMessage } from '../messages.js';
import { montrerEqInstru } from './effets.js';
import { boutonRond, interrupteur, curseur, puces, reglageDirect } from '../controles.js';
import { couleurMarqueur } from '../timeline.js';
import { blocReference } from '../comparaison-reference.js';
import { activerReference } from '../../audio/reference.js';
import { regler as reglerMastering, masteringAJour } from '../../audio/mastering.js';
import { CIBLES_MASTERING, cibleDuProjet } from '../../audio/mastering-reglages.js';

const PARAMETRES = {
  volume: { nom: 'Volume', max: 1.5, defaut: 1, format: (v) => `${Math.round(v * 100)} %` },
  reverb: { nom: 'Réverb', max: 1, defaut: 0.3, format: (v) => `${Math.round(v * 100)} %` },
  echo: { nom: 'Écho', max: 1, defaut: 0.3, format: (v) => `${Math.round(v * 100)} %` },
};
let choixAutomation = { pisteId: null, parametre: 'volume' };
let transportRef = null;

const pourcent = (v) => `${Math.round(v * 100)} %`;

/** Un fader vertical (curseur de volume). */
function fader({ valeur, max = 1.5, libelle, reglage }) {
  const zone = document.createElement('div');
  zone.className = 'groupe';
  zone.style.flexDirection = 'column';
  zone.style.alignItems = 'center';
  zone.style.display = 'flex';
  const entree = document.createElement('input');
  Object.assign(entree, { type: 'range', min: 0, max, step: 0.01, value: valeur, className: 'tranche-fader' });
  entree.setAttribute('aria-label', libelle);
  const sortie = document.createElement('span');
  sortie.className = 'tranche-valeur';
  sortie.textContent = pourcent(valeur);
  let enCours = false;
  entree.addEventListener('input', () => {
    if (!enCours) { enCours = true; reglage.debut(); }
    sortie.textContent = pourcent(Number(entree.value));
    reglage.change(Number(entree.value));
  });
  entree.addEventListener('change', () => { enCours = false; reglage.fin(); });
  entree.addEventListener('dblclick', () => { reglage.debut(); entree.value = 1; reglage.change(1); reglage.fin(); });
  zone.append(entree, sortie);
  return zone;
}

function petitBouton(texte, actif, aide, action) {
  const b = document.createElement('button');
  b.className = `btn-piste ${texte.toLowerCase()}`; // classes .m / .s : mêmes couleurs que sur les pistes
  b.textContent = texte;
  b.dataset.aide = aide;
  b.setAttribute('aria-pressed', String(actif));
  b.addEventListener('click', action);
  return b;
}

function tranche(nom, couleur, classe = '') {
  const t = document.createElement('div');
  t.className = `tranche ${classe}`;
  t.style.borderTopColor = couleur;
  const n = document.createElement('div');
  n.className = 'tranche-nom';
  n.textContent = nom;
  n.title = nom;
  t.appendChild(n);
  return t;
}

function ligneBoutons(...boutons) {
  const l = document.createElement('div');
  l.style.display = 'flex';
  l.style.gap = '3px';
  l.append(...boutons);
  return l;
}

/**
 * Le creux de l'instru : un interrupteur et la profondeur (0 à 8 dB).
 * La fréquence est trouvée par « Magie du morceau » (2,5 kHz par défaut).
 */
function reglageCreux(creux) {
  const zone = document.createElement('div');
  zone.className = 'creux-instru';
  const f = creux.frequence < 1000 ? `${creux.frequence} Hz` : `${(creux.frequence / 1000).toLocaleString('fr-FR')} kHz`;
  zone.dataset.aide = `Place pour la voix : quand tu chantes, l'instru baisse un peu vers ${f} (la zone où elle cache ta voix). Le reste de l'instru ne bouge pas. Réglé tout seul par « Magie du morceau ».`;
  const changer = (description, fn) => modifier(description, (pp) => {
    if (!pp.instru) return;
    pp.instru.creux = { ...creuxParDefaut(), ...pp.instru.creux };
    fn(pp.instru.creux);
  });
  const rond = boutonRond({
    valeur: -creux.gain, min: 0, max: 8, pas: 0.5, defaut: 3, couleur: '#5EC4F0',
    libelle: 'Place pour la voix : profondeur du creux dans l\'instru',
    format: (v) => (v < 0.25 ? '0' : `-${v}`),
    reglage: reglageDirect('Place pour la voix', (pp, v) => {
      if (!pp.instru) return;
      pp.instru.creux = { ...creuxParDefaut(), ...pp.instru.creux, gain: -v, actif: true };
    }),
  });
  rond.classList.add('petit');
  const libelle = document.createElement('span');
  libelle.className = 'tranche-valeur';
  libelle.textContent = `Place voix ${f}`;
  zone.append(rond, ligneBoutons(interrupteur(creux.actif, 'Place pour la voix : marche / arrêt',
    (actif) => changer(`Place pour la voix ${actif ? 'allumée' : 'éteinte'}`, (c) => { c.actif = actif; }))), libelle);
  return zone;
}

/* ------------------------------ Console ------------------------------ */

function console_() {
  const p = etat.projet;
  const zone = document.createElement('div');
  zone.className = 'console';

  // Instru
  const ti = tranche(p.instru ? 'Instru' : 'Instru (aucune)', '#8E88A6');
  if (p.instru) {
    ti.appendChild(fader({
      valeur: p.instru.volume, libelle: 'Volume de l\'instru',
      reglage: reglageDirect('Volume de l\'instru', (pp, v) => { if (pp.instru) pp.instru.volume = v; }),
    }));
    ti.appendChild(ligneBoutons(
      petitBouton('M', p.instru.muet, 'Couper l\'instru', () => modifier('Muet instru', (pp) => { pp.instru.muet = !pp.instru.muet; })),
      petitBouton('EQ', false, 'Égaliseur de l\'instru (s\'ouvre dans l\'onglet Effets)', () => montrerEqInstru()),
    ));
    ti.appendChild(reglageCreux(p.instru.creux ?? creuxParDefaut()));
  }
  zone.appendChild(ti);

  // Pistes
  for (const piste of p.pistes) {
    const t = tranche(piste.nom, piste.couleur);
    if (piste.id === pisteSelectionnee()?.id) t.style.borderColor = piste.couleur;
    const changer = (description, fn) => modifier(description, (pp) => { const x = pp.pistes.find((y) => y.id === piste.id); if (x) fn(x); });
    const pan = boutonRond({
      valeur: Math.round(piste.pan * 100), min: -100, max: 100, defaut: 0, couleur: piste.couleur,
      libelle: `Gauche / droite : ${piste.nom}`,
      format: (v) => (Math.abs(v) < 3 ? 'C' : v < 0 ? `G${Math.round(-v)}` : `D${Math.round(v)}`),
      reglage: reglageDirect('Gauche / droite', (pp, v) => { const x = pp.pistes.find((y) => y.id === piste.id); if (x) x.pan = v / 100; }),
    });
    pan.dataset.aide = 'Place la voix à gauche (G), au centre (C) ou à droite (D). Les backs écartés à gauche et à droite = son plus large.';
    pan.classList.add('petit');
    t.appendChild(pan);
    t.appendChild(fader({
      valeur: piste.volume, libelle: `Volume : ${piste.nom}`,
      reglage: reglageDirect(`Volume de ${piste.nom}`, (pp, v) => { const x = pp.pistes.find((y) => y.id === piste.id); if (x) x.volume = v; }),
    }));
    t.appendChild(ligneBoutons(
      petitBouton('M', piste.muet, 'Muet', () => changer('Muet', (x) => { x.muet = !x.muet; })),
      petitBouton('S', piste.solo, 'Solo : n\'écouter que cette piste', () => changer('Solo', (x) => { x.solo = !x.solo; })),
    ));
    const groupe = document.createElement('select');
    groupe.setAttribute('aria-label', `Groupe de ${piste.nom}`);
    groupe.dataset.aide = 'Range la piste dans un groupe (bus) : un seul curseur règle tout le groupe.';
    for (const [valeur, texte] of [['', 'Sans groupe'], ['backs', 'Backs'], ['adlibs', 'Ad-libs']]) {
      const o = document.createElement('option');
      o.value = valeur; o.textContent = texte; o.selected = (piste.groupe ?? '') === valeur;
      groupe.appendChild(o);
    }
    groupe.addEventListener('change', () => changer('Changer de groupe', (x) => { roleDuGroupe(x, groupe.value || null); }));
    t.appendChild(groupe);
    zone.appendChild(t);
  }

  // Groupes
  for (const [cle, nom, couleur] of [['backs', 'Groupe Backs', '#F5A35C'], ['adlibs', 'Groupe Ad-libs', '#5CD6A5']]) {
    const g = p.groupes[cle];
    const membres = p.pistes.filter((x) => x.groupe === cle).length;
    const t = tranche(nom, couleur, 'groupe-bus');
    t.appendChild(fader({
      valeur: g.volume, libelle: `Volume du ${nom}`,
      reglage: reglageDirect(`Volume du ${nom}`, (pp, v) => { pp.groupes[cle].volume = v; }),
    }));
    t.appendChild(ligneBoutons(petitBouton('M', g.muet, `Couper tout le ${nom}`, () => modifier(`Muet ${nom}`, (pp) => { pp.groupes[cle].muet = !pp.groupes[cle].muet; }))));
    const info = document.createElement('span');
    info.className = 'tranche-valeur';
    info.textContent = `${membres} piste${membres > 1 ? 's' : ''}`;
    t.appendChild(info);
    zone.appendChild(t);
  }

  // Master
  const m = p.master;
  const tm = tranche('Master (tout le morceau)', '#A78BFA', 'master');
  const ligne = document.createElement('div');
  ligne.style.display = 'flex';
  ligne.style.gap = '10px';
  ligne.appendChild(fader({
    valeur: m.volume, libelle: 'Volume général',
    reglage: reglageDirect('Volume général', (pp, v) => { pp.master.volume = v; }),
  }));
  const eq = document.createElement('div');
  eq.className = 'mini-eq';
  eq.dataset.aide = 'Égaliseur du morceau entier : Graves / Médiums / Aigus (de -12 à +12 dB).';
  for (const [bande, texte] of [['graves', 'G'], ['mediums', 'M'], ['aigus', 'A']]) {
    const l = document.createElement('label');
    const e = document.createElement('input');
    Object.assign(e, { type: 'range', min: -12, max: 12, step: 1, value: m.eq[bande] });
    e.setAttribute('aria-label', `Égaliseur master : ${bande}`);
    const r = reglageDirect(`EQ master (${bande})`, (pp, v) => { pp.master.eq[bande] = v; });
    let enCours = false;
    e.addEventListener('input', () => { if (!enCours) { enCours = true; r.debut(); } r.change(Number(e.value)); });
    e.addEventListener('change', () => { enCours = false; r.fin(); });
    l.append(e, document.createTextNode(texte));
    eq.appendChild(l);
  }
  ligne.appendChild(eq);
  tm.appendChild(ligne);
  const comp = document.createElement('div');
  comp.style.display = 'flex';
  comp.style.alignItems = 'center';
  comp.style.gap = '6px';
  const rondComp = boutonRond({
    valeur: m.compresseur.valeur, defaut: 30, couleur: '#A78BFA', libelle: 'Compresseur master',
    reglage: reglageDirect('Compresseur master', (pp, v) => { pp.master.compresseur.valeur = v; pp.master.compresseur.actif = true; }),
  });
  rondComp.classList.add('petit');
  comp.append(rondComp, interrupteur(m.compresseur.actif, 'Compresseur master : marche / arrêt',
    (actif) => modifier(`Compresseur master ${actif ? 'allumé' : 'éteint'}`, (pp) => { pp.master.compresseur.actif = actif; })));
  comp.dataset.aide = 'Compresseur du morceau entier : "colle" la voix et l\'instru ensemble.';
  tm.appendChild(comp);
  tm.appendChild(blocMastering(m));
  zone.appendChild(tm);
  return zone;
}

/* ---------------------------- Mastering ---------------------------- */

/**
 * Le mastering automatique (audio/mastering.js) : marche / arrêt, le volume
 * visé (Streaming / Équilibré / Fort) et le bouton qui écoute le mix pour
 * tout régler. Le résultat s'affiche en dessous (LUFS avant → après).
 */
function blocMastering(m) {
  const bloc = document.createElement('div');
  bloc.className = 'bloc-mastering';
  const ligne = document.createElement('label');
  ligne.className = 'grand-interrupteur';
  ligne.style.fontSize = '12px';
  ligne.dataset.aide = 'Mastering automatique : KARTER écoute ton mix, corrige l\'équilibre graves / aigus, le « colle » et le monte au volume choisi, sans jamais saturer. À allumer avant l\'export.';
  ligne.append(interrupteur(m.mastering, 'Mastering automatique', (actif) => modifier(`Mastering auto ${actif ? 'allumé' : 'éteint'}`, (pp) => { pp.master.mastering = actif; })), document.createTextNode('Mastering auto'));
  bloc.appendChild(ligne);

  const cible = cibleDuProjet(etat.projet);
  const choix = puces(Object.entries(CIBLES_MASTERING).map(([valeur, c]) => ({ valeur, texte: c.texte, aide: c.aide })), cible,
    (valeur) => modifier(`Mastering : volume « ${CIBLES_MASTERING[valeur].texte} »`, (pp) => { pp.master.cible = valeur; pp.master.mastering = true; }));
  bloc.appendChild(choix);

  const bouton = document.createElement('button');
  bouton.className = 'btn-secondaire';
  const aJour = masteringAJour();
  bouton.textContent = aJour ? 'Réécouter le mix' : 'Régler d\'après mon mix';
  bouton.dataset.aide = 'KARTER calcule ton morceau, le mesure et règle le mastering (quelques secondes). Il le refait tout seul avant l\'export si le mix a changé.';
  bouton.addEventListener('click', async () => {
    bouton.disabled = true;
    try {
      const { texte } = await reglerMastering((t, f) => { bouton.textContent = `${t} ${Math.round(f * 100)} %`; });
      afficherMessage(texte, 'succes', 9000);
    } catch (erreur) {
      afficherMessage(erreur.message, 'erreur', 7000);
    } finally {
      bouton.disabled = false;
      bouton.textContent = 'Réécouter le mix';
    }
  });
  bloc.appendChild(bouton);

  const rg = m.reglagesMastering;
  const etatTexte = document.createElement('p');
  etatTexte.className = 'texte-aide';
  etatTexte.style.fontSize = '11px';
  etatTexte.textContent = !rg
    ? 'Pas encore réglé : clique sur « Régler d\'après mon mix » (sinon il est fait avant l\'export).'
    : `${aJour ? 'Réglé' : 'Le mix a changé depuis : il sera réécouté avant l\'export'} · ${rg.lufsAvant.toFixed(1)} → ${rg.lufsApres.toFixed(1)} LUFS`;
  bloc.appendChild(etatTexte);
  return bloc;
}

/* ---------------------------- Mix express ---------------------------- */

/**
 * Le MIX EXPRESS : un seul curseur pour 90 % des cas.
 *   0 = instru devant, 100 = voix devant.
 * Il règle ensemble :
 *   - le volume de l'instru (de 1,2 à 0,3) ;
 *   - la force du ducking (l'instru s'efface quand tu chantes : de 20 % à 56 %) ;
 *   - le mastering automatique (allumé, pour que ça sonne "fini").
 * Les faders de la console restent là pour les réglages fins.
 */
const volumeInstruDepuis = (pos) => Math.round((1.2 - 0.009 * pos) * 1000) / 1000; // 3 décimales : le curseur retombe pile sur sa position
const positionDepuisVolume = (vol) => Math.max(0, Math.min(100, Math.round((1.2 - vol) / 0.009)));
function appliquerMixExpress(pp, pos) {
  if (pp.instru) pp.instru.volume = volumeInstruDepuis(pos);
  pp.ducking.actif = true;
  pp.ducking.valeur = Math.round(20 + 0.36 * pos);
  pp.master.mastering = true;
}
const CHOIX_MIX = [
  { valeur: 10, texte: 'Instru devant', aide: 'Instru à fond, voix posée dedans (style club).' },
  { valeur: 50, texte: 'Équilibré', aide: 'Voix et instru à égalité : le bon point de départ.' },
  { valeur: 85, texte: 'Voix devant', aide: 'La voix domine, l\'instru se met en retrait (rap, texte à comprendre).' },
];

function mixExpress() {
  const p = etat.projet;
  const bloc = document.createElement('div');
  bloc.className = 'fx-carte mix-express';
  const nom = document.createElement('div');
  nom.className = 'fx-nom';
  nom.textContent = 'Mix express';
  nom.dataset.aide = 'Un seul réglage pour équilibrer la voix et l\'instru. Pour le détail, utilise les curseurs de la console à gauche.';
  bloc.appendChild(nom);
  const pos = p.instru ? positionDepuisVolume(p.instru.volume) : 50;
  const actuel = CHOIX_MIX.find((c) => c.valeur === pos)?.valeur ?? null;
  bloc.appendChild(puces(CHOIX_MIX, actuel, (valeur) => modifier(`Mix « ${CHOIX_MIX.find((c) => c.valeur === valeur).texte} »`, (pp) => appliquerMixExpress(pp, valeur))));
  bloc.appendChild(curseur({
    nom: 'Instru ↔ Voix', valeur: pos, min: 0, max: 100, defaut: 50,
    format: (v) => (v < 35 ? `Instru ${100 - v} %` : v > 65 ? `Voix ${v} %` : 'Équilibré'),
    reglage: reglageDirect('Mix express', (pp, v) => appliquerMixExpress(pp, v)),
  }));
  return bloc;
}

/* ------------------------- Magie du morceau ------------------------- */

/** Écoute toutes les pistes et règle le mix entier (annulable avec Ctrl + Z). */
function boutonMagieMorceau() {
  const b = document.createElement('button');
  b.className = 'puce bouton-magie magie-morceau';
  b.textContent = '✨ Magie du morceau';
  b.dataset.aide = 'KARTER écoute TOUTES tes pistes : il trouve la voix principale, les backs et les ad-libs, règle chacune (nettoyage, égaliseur, compresseur…), cale les volumes, écarte les backs à gauche et à droite, et creuse l\'instru là où elle cache ta voix. Ctrl + Z pour tout annuler.';
  b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const { lignes, avertissements } = await lancerMagieMorceau((i, n, nom) => { b.textContent = `✨ J'écoute ${nom} (${i}/${n})…`; });
      afficherMessage(`Magie du morceau appliquée. ${lignes.join(' · ')}. (Ctrl + Z pour annuler)`, 'succes', 14000);
      for (const a of avertissements) afficherMessage(a, 'erreur', 12000);
    } catch (erreur) {
      afficherMessage(erreur.message, 'erreur', 8000);
    }
    // L'onglet est redessiné après la modification ; sinon (erreur) on remet le bouton en état
    b.disabled = false;
    b.textContent = '✨ Magie du morceau';
  });
  return b;
}

/* ---------------------------- Automation ---------------------------- */

function panneauDroite() {
  const p = etat.projet;
  const bloc = document.createElement('div');
  bloc.className = 'automation';
  bloc.appendChild(boutonMagieMorceau());
  bloc.appendChild(mixExpress());
  bloc.appendChild(blocReference()); // Comparer avec un morceau pro (A/B)

  // Ducking
  const duck = document.createElement('div');
  duck.className = 'fx-haut';
  duck.innerHTML = '<div class="fx-textes"><div class="fx-nom">L\'instru baisse quand tu chantes</div><div class="fx-terme">Ducking</div></div>';
  duck.querySelector('.fx-textes').dataset.aide = 'Quand ta voix est là, l\'instru baisse un peu pour lui laisser la place, puis remonte entre tes phrases.';
  duck.appendChild(interrupteur(p.ducking.actif, 'Ducking : marche / arrêt', (actif) => modifier(`Ducking ${actif ? 'allumé' : 'éteint'}`, (pp) => { pp.ducking.actif = actif; })));
  bloc.appendChild(duck);
  bloc.appendChild(curseur({
    nom: 'Force', valeur: p.ducking.valeur, min: 0, max: 100, defaut: 40, format: (v) => `${v} %`,
    reglage: reglageDirect('Force du ducking', (pp, v) => { pp.ducking.valeur = v; pp.ducking.actif = true; }),
  }));

  // Automation
  const titre = document.createElement('div');
  titre.className = 'fx-nom';
  titre.textContent = 'Automation';
  titre.dataset.aide = 'Dessine une courbe : le réglage suit la courbe pendant la lecture. Clic = point, glisser = déplacer, double-clic = enlever.';
  bloc.appendChild(titre);
  if (p.pistes.length === 0) { bloc.appendChild(document.createTextNode('Ajoute une piste pour dessiner une automation.')); return bloc; }
  if (!p.pistes.some((x) => x.id === choixAutomation.pisteId)) choixAutomation.pisteId = pisteSelectionnee()?.id ?? p.pistes[0].id;

  const choix = document.createElement('div');
  choix.className = 'ligne-champs';
  const selPiste = document.createElement('select');
  selPiste.setAttribute('aria-label', 'Piste de l\'automation');
  for (const piste of p.pistes) {
    const o = document.createElement('option');
    o.value = piste.id; o.textContent = piste.nom; o.selected = piste.id === choixAutomation.pisteId;
    selPiste.appendChild(o);
  }
  const selParam = document.createElement('select');
  selParam.setAttribute('aria-label', 'Réglage automatisé');
  for (const [cle, { nom }] of Object.entries(PARAMETRES)) {
    const o = document.createElement('option');
    o.value = cle; o.textContent = nom; o.selected = cle === choixAutomation.parametre;
    selParam.appendChild(o);
  }
  const redessiner = () => document.querySelector('.onglet[aria-selected="true"]')?.click();
  selPiste.addEventListener('change', () => { choixAutomation.pisteId = selPiste.value; redessiner(); });
  selParam.addEventListener('change', () => { choixAutomation.parametre = selParam.value; redessiner(); });
  choix.append(selPiste, selParam);
  const effacer = document.createElement('button');
  effacer.className = 'btn-secondaire';
  effacer.textContent = 'Effacer';
  effacer.dataset.aide = 'Supprime cette courbe (le réglage normal reprend la main).';
  effacer.addEventListener('click', () => modifier('Effacer une automation', (pp) => {
    pp.automation = pp.automation.filter((l) => !(l.pisteId === choixAutomation.pisteId && l.parametre === choixAutomation.parametre));
  }));
  choix.appendChild(effacer);
  bloc.appendChild(choix);

  const zone = document.createElement('div');
  zone.className = 'automation-canvas';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', 'Courbe d\'automation');
  zone.appendChild(canvas);
  bloc.appendChild(zone);
  requestAnimationFrame(() => editeurAutomation(canvas));
  return bloc;
}

function editeurAutomation(canvas) {
  const c = canvas.getContext('2d');
  const { pisteId, parametre } = choixAutomation;
  const def = PARAMETRES[parametre];
  const duree = dureeProjet(etat.projet, etat.buffers);
  const lane = () => etat.projet.automation.find((l) => l.pisteId === pisteId && l.parametre === parametre);
  let points = (lane()?.points ?? []).map((pt) => ({ ...pt }));
  let w = 0, h = 0;
  const tVersX = (t) => (t / duree) * w;
  const vVersY = (v) => h - 6 - (v / def.max) * (h - 12);
  const xVersT = (x) => Math.max(0, Math.min(duree, (x / w) * duree));
  const yVersV = (y) => Math.max(0, Math.min(def.max, ((h - 6 - y) / (h - 12)) * def.max));

  function dessiner() {
    if (!canvas.isConnected) return;
    const dpr = window.devicePixelRatio || 1;
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    // Repères : marqueurs du morceau et ligne "100 %"
    for (const m of etat.projet.marqueurs) {
      c.fillStyle = couleurMarqueur(m.nom); c.globalAlpha = 0.5;
      c.fillRect(tVersX(m.position), 0, 1, h); c.globalAlpha = 1;
    }
    c.strokeStyle = '#2A2638'; c.setLineDash([3, 4]);
    c.beginPath(); c.moveTo(0, vVersY(parametre === 'volume' ? 1 : def.defaut)); c.lineTo(w, vVersY(parametre === 'volume' ? 1 : def.defaut)); c.stroke();
    c.setLineDash([]);
    if (points.length === 0) {
      c.fillStyle = '#6E6884'; c.font = '11px Inter, sans-serif';
      c.fillText('Clique pour ajouter un point', 10, 16);
    } else {
      c.strokeStyle = '#A78BFA'; c.lineWidth = 2; c.beginPath();
      c.moveTo(0, vVersY(points[0].v));
      for (const pt of points) c.lineTo(tVersX(pt.t), vVersY(pt.v));
      c.lineTo(w, vVersY(points[points.length - 1].v));
      c.stroke();
      c.fillStyle = '#F5F3FF';
      for (const pt of points) { c.beginPath(); c.arc(tVersX(pt.t), vVersY(pt.v), 4, 0, Math.PI * 2); c.fill(); }
    }
    if (transportRef) {
      c.fillStyle = 'rgba(245,243,255,0.7)';
      c.fillRect(tVersX(transportRef.position()), 0, 1, h);
    }
  }
  const boucle = () => { if (!canvas.isConnected) return; if (transportRef?.enLecture) dessiner(); requestAnimationFrame(boucle); };
  dessiner();
  requestAnimationFrame(boucle);

  const enregistrer = (description, avecHistorique) => {
    const triés = [...points].sort((a, b) => a.t - b.t);
    modifier(description, (pp) => {
      let l = pp.automation.find((x) => x.pisteId === pisteId && x.parametre === parametre);
      if (!l) { l = { id: nouvelId('auto'), pisteId, parametre, points: [] }; pp.automation.push(l); }
      l.points = triés;
      if (triés.length === 0) pp.automation = pp.automation.filter((x) => x !== l);
    }, avecHistorique ? {} : { historique: false });
  };
  const pointSous = (x, y) => points.findIndex((pt) => Math.hypot(tVersX(pt.t) - x, vVersY(pt.v) - y) < 8);

  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let i = pointSous(x, y);
    memoriserPourAnnuler(i < 0 ? 'Ajouter un point d\'automation' : 'Déplacer un point d\'automation');
    if (i < 0) {
      // Nouveau point : sur la courbe existante si on clique près d'elle, sinon là où on clique
      points.push({ t: xVersT(x), v: yVersV(y) });
      i = points.length - 1;
    }
    const pt = points[i];
    const bouger = (ev) => {
      pt.t = xVersT(ev.clientX - r.left);
      pt.v = Math.round(yVersV(ev.clientY - r.top) * 100) / 100;
      points.sort((a, b) => a.t - b.t);
      dessiner();
    };
    const lacher = () => {
      window.removeEventListener('mousemove', bouger);
      window.removeEventListener('mouseup', lacher);
      enregistrer('Automation', false);
    };
    window.addEventListener('mousemove', bouger);
    window.addEventListener('mouseup', lacher);
    dessiner();
  });
  canvas.addEventListener('dblclick', (e) => {
    const r = canvas.getBoundingClientRect();
    // Le double-clic a aussi ajouté un point au premier clic : on enlève le point sous la souris
    const i = pointSous(e.clientX - r.left, e.clientY - r.top);
    if (i < 0) return;
    points.splice(i, 1);
    enregistrer('Enlever un point d\'automation', true);
  });
  canvas.title = `${def.nom} : ${points.length ? def.format(valeurAutomation(points, 0)) : 'pas de courbe'}`;
}

export function creerOngletMixage(transport) {
  transportRef = transport;
  activerReference(transport); // le morceau de référence suit la lecture du projet
  return {
    rendre(conteneur) {
      conteneur.innerHTML = '';
      const disposition = document.createElement('div');
      disposition.className = 'mix-disposition';
      disposition.append(console_(), panneauDroite());
      conteneur.appendChild(disposition);
    },
  };
}
