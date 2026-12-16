/* =====================================================================
   pistes.js — les pistes de la timeline
   ---------------------------------------------------------------------
   Pour chaque piste on dessine :
     - un EN-TÊTE à gauche : couleur, nom, choix de la prise, boutons
       M (muet), S (solo), R (armée pour l'enregistrement) ;
     - une ZONE à droite avec les morceaux de voix ("clips").

   Les morceaux se manipulent à la souris :
     - glisser le morceau        → le déplacer (aimanté sur les temps ; Alt = libre)
     - glisser vers une autre piste → le changer de piste
     - glisser un bord            → le raccourcir / rallonger
   L'en-tête se glisse vers le haut ou le bas pour réordonner les pistes.

   MEILLEURE PRISE : le petit bouton ▾ à côté du choix de la prise déplie,
   sous la piste, une ligne par prise enregistrée. On glisse sur une de ces
   lignes pour prendre CE passage de CETTE prise (voir etat/comp.js).
   ===================================================================== */

import { etat, modifier, notifier, selectionner } from '../etat/etat.js';
import { COULEURS_PISTES, MAX_PISTES, nouvellePiste, nouvelId, priseActive, ROLES_PISTE, changerRole } from '../etat/projet.js';
import { dessinerFormeOnde } from './forme-onde.js';
import { demanderTexte, confirmer } from './dialogue.js';
import { afficherMessage } from './messages.js';
import { montrerEqInstru } from './onglets/effets.js';
import { appliquerPassage, bornesPassage, compDe, couverture, estComp, NOM_COMP, passageSous, prisesSources } from '../etat/comp.js';

const NOMS_PISTES = [
  { nom: 'Voix principale', role: 'lead' },
  { nom: 'Backs', role: 'back' },
  { nom: 'Ad-libs', role: 'adlib' },
  { nom: 'Harmonies', role: 'back' },
];

/** Ajoute une piste au projet (nom et groupe choisis automatiquement). */
export function ajouterPiste() {
  const p = etat.projet;
  if (p.pistes.length >= MAX_PISTES) {
    afficherMessage(`Maximum ${MAX_PISTES} pistes. Supprime une piste dont tu ne te sers plus pour en ajouter une.`, 'erreur');
    return null;
  }
  const modele = NOMS_PISTES.find((m) => !p.pistes.some((piste) => piste.nom === m.nom))
    ?? { nom: `Voix ${p.pistes.length + 1}`, role: 'auto' };
  const piste = nouvellePiste(modele.nom, p.pistes.length);
  changerRole(piste, modele.role);
  modifier('Ajouter une piste', (projet) => { projet.pistes.push(piste); });
  etat.pisteArmee = piste.id;
  selectionner({ piste: piste.id, clip: null });
  return piste;
}

/** Retrouve un morceau (clip) et la piste/prise qui le contient. */
export function trouverClip(projet, clipId) {
  for (const piste of projet.pistes) {
    for (const prise of piste.prises) {
      const clip = prise.clips.find((c) => c.id === clipId);
      if (clip) return { piste, prise, clip };
    }
  }
  return null;
}

/** Vrai si la piste a de quoi faire une « meilleure prise » (au moins 2 prises, ou déjà un mélange). */
function peutMelanger(piste) {
  return prisesSources(piste).length >= 2 || Boolean(compDe(piste));
}

export class Pistes {
  constructor(timeline) {
    this.timeline = timeline;
    this.conteneur = document.getElementById('pistes');
    this.gesteEnCours = false; // pendant un glisser, on ne redessine pas tout
    this.pisteGlissee = null;
    this.lanesOuvertes = new Set(); // pistes dont on montre toutes les prises (réglage d'écran, pas dans le projet)
  }

  rendre() {
    if (this.gesteEnCours) return;
    this.conteneur.innerHTML = '';
    this.conteneur.appendChild(this.rangeeInstru());
    for (const piste of etat.projet.pistes) {
      this.conteneur.appendChild(this.rangeePiste(piste));
      if (this.lanesOuvertes.has(piste.id) && peutMelanger(piste)) this.conteneur.append(...this.rangeesPrises(piste));
    }
    this.conteneur.appendChild(this.rangeeAjout());
    // Les formes d'onde se dessinent une fois les éléments posés (on a besoin de leur taille)
    requestAnimationFrame(() => this.dessinerFormesOnde());
  }

  dessinerFormesOnde() {
    for (const canvas of this.conteneur.querySelectorAll('canvas[data-buffer]')) {
      const piste = etat.projet.pistes.find((p) => p.id === canvas.dataset.piste);
      const bufferId = canvas.dataset.buffer;
      const buffer = (piste && this.fournisseurTraite?.(piste, bufferId)) ?? etat.buffers.get(bufferId);
      dessinerFormeOnde(canvas, buffer, Number(canvas.dataset.offset), Number(canvas.dataset.duree), canvas.dataset.couleur);
    }
  }

  /* ------------------------- Rangée de l'instru ------------------------- */

  rangeeInstru() {
    const instru = etat.projet.instru;
    const buffer = instru ? etat.buffers.get(instru.bufferId) : null;
    const rangee = document.createElement('div');
    rangee.className = 'piste piste-instru';
    rangee.innerHTML = `
      <div class="piste-entete" style="cursor:default">
        <span class="piste-couleur" style="background:#8E88A6"></span>
        <div class="piste-infos">
          <div class="piste-nom">Instru</div>
          <div class="piste-sous-titre"></div>
        </div>
        <div class="piste-boutons">
          <button class="btn-piste m" aria-pressed="${instru?.muet ? 'true' : 'false'}" aria-label="Couper l'instru" data-aide="Muet : couper l'instru">M</button>
          <button class="btn-piste" data-action="eq" aria-label="Égaliseur de l'instru" data-aide="Égaliseur de l'instru : moins de basses, plus de punch, place pour la voix…">EQ</button>
          <button class="btn-piste" data-action="importer" aria-label="Changer d'instru" data-aide="Importer une autre instru">
            <svg viewBox="0 0 24 24" style="width:12px;height:12px" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
          </button>
        </div>
      </div>
      <div class="piste-zone"></div>`;
    rangee.querySelector('.piste-sous-titre').textContent = instru ? instru.nom : 'Aucun fichier';
    const zone = rangee.querySelector('.piste-zone');
    const muet = rangee.querySelector('.m');
    muet.disabled = !instru;
    muet.addEventListener('click', () => modifier('Couper l\'instru', (p) => { p.instru.muet = !p.instru.muet; }));
    rangee.querySelector('[data-action="importer"]').addEventListener('click', () => document.getElementById('entree-instru').click());
    const boutonEq = rangee.querySelector('[data-action="eq"]');
    boutonEq.disabled = !instru;
    boutonEq.setAttribute('aria-pressed', String(Boolean(instru?.eq?.actif && ['coupeBas', 'graves', 'corps', 'mediums', 'presence', 'aigus'].some((c) => instru.eq[c]))));
    boutonEq.addEventListener('click', () => montrerEqInstru());

    if (buffer) {
      const clip = document.createElement('div');
      clip.className = 'clip clip-instru';
      clip.style.left = '0px';
      clip.style.width = `${this.timeline.secVersX(buffer.duration)}px`;
      clip.style.borderColor = '#8E88A6';
      clip.style.background = '#8E88A61f';
      clip.innerHTML = '<div class="clip-titre"></div>';
      clip.querySelector('.clip-titre').textContent = instru.nom;
      clip.appendChild(this.canvasOnde(null, instru.bufferId, 0, buffer.duration, '#8E88A6'));
      zone.appendChild(clip);
    } else {
      const vide = document.createElement('div');
      vide.className = 'instru-vide';
      vide.innerHTML = '<strong>Commence par importer une instru</strong><span>Glisse un MP3 ou un WAV ici, ou</span>';
      const bouton = document.createElement('button');
      bouton.className = 'btn-secondaire';
      bouton.textContent = 'Choisir un fichier';
      bouton.addEventListener('click', () => document.getElementById('entree-instru').click());
      vide.appendChild(bouton);
      zone.appendChild(vide);
    }
    zone.addEventListener('mousedown', (e) => this.clicZoneVide(e, zone, null));
    return rangee;
  }

  canvasOnde(pisteId, bufferId, offset, duree, couleur) {
    const canvas = document.createElement('canvas');
    Object.assign(canvas.dataset, { buffer: bufferId, offset, duree, couleur, piste: pisteId ?? '' });
    return canvas;
  }

  /* ------------------------- Rangée d'une piste ------------------------- */

  rangeePiste(piste) {
    const rangee = document.createElement('div');
    rangee.className = 'piste';
    rangee.dataset.piste = piste.id;
    if (etat.selection.piste === piste.id) rangee.classList.add('selectionnee');

    const entete = document.createElement('div');
    entete.className = 'piste-entete';
    entete.draggable = true;
    entete.innerHTML = `
      <button class="piste-couleur" aria-label="Changer la couleur" data-aide="Changer la couleur de la piste"></button>
      <div class="piste-infos">
        <div class="piste-nom" data-aide="Double-clic pour renommer"></div>
        <div class="piste-sous-titre"></div>
      </div>
      <div class="piste-boutons">
        <button class="btn-piste m" aria-label="Muet" data-aide="Muet : couper cette piste">M</button>
        <button class="btn-piste s" aria-label="Solo" data-aide="Solo : écouter cette piste seule">S</button>
        <button class="btn-piste r" aria-label="Armer pour enregistrer" data-aide="Armer : c'est sur cette piste que REC enregistre">R</button>
        <button class="btn-piste btn-suppr-piste" aria-label="Supprimer la piste">Supprimer</button>
      </div>`;
    const couleur = entete.querySelector('.piste-couleur');
    couleur.style.background = piste.couleur;
    entete.querySelector('.piste-nom').textContent = piste.nom;
    entete.querySelector('.m').setAttribute('aria-pressed', String(piste.muet));
    entete.querySelector('.s').setAttribute('aria-pressed', String(piste.solo));
    entete.querySelector('.r').setAttribute('aria-pressed', String(etat.pisteArmee === piste.id));

    // Sous-titre : le rôle de la piste, puis le choix de la prise (s'il y en a)
    const sous = entete.querySelector('.piste-sous-titre');
    const role = document.createElement('select');
    role.className = 'choix-role';
    role.setAttribute('aria-label', `Rôle de ${piste.nom}`);
    role.dataset.aide = 'Le rôle de la piste : voix principale, back ou ad-lib. Ça la range dans le bon groupe de la table de mixage, et « Magie du morceau » la règle en conséquence.';
    for (const r of ROLES_PISTE) {
      const option = document.createElement('option');
      option.value = r.valeur;
      option.textContent = r.court;
      option.title = r.aide;
      option.selected = (piste.role ?? 'auto') === r.valeur;
      role.appendChild(option);
    }
    role.addEventListener('change', () => modifier(`Rôle : ${ROLES_PISTE.find((r) => r.valeur === role.value).texte}`, (p) => {
      const x = p.pistes.find((y) => y.id === piste.id);
      if (x) changerRole(x, role.value);
    }));
    role.addEventListener('mousedown', (e) => e.stopPropagation());
    role.addEventListener('click', (e) => e.stopPropagation());
    sous.appendChild(role);
    if (piste.prises.length > 0) {
      const choix = document.createElement('select');
      choix.className = 'choix-prise';
      choix.setAttribute('aria-label', 'Prise utilisée');
      choix.dataset.aide = 'Choisis la meilleure prise : seule celle-ci est jouée';
      piste.prises.forEach((prise, i) => {
        const option = document.createElement('option');
        option.value = prise.id;
        option.textContent = estComp(prise) ? `★ ${prise.nom}` : `${prise.nom} (${i + 1}/${piste.prises.length})`;
        option.selected = prise.id === piste.priseActive;
        choix.appendChild(option);
      });
      choix.addEventListener('change', () => modifier('Changer de prise', (p) => {
        p.pistes.find((x) => x.id === piste.id).priseActive = choix.value;
      }));
      choix.addEventListener('mousedown', (e) => e.stopPropagation());
      sous.appendChild(choix);
      // Le bouton qui déplie toutes les prises sous la piste (pour faire la meilleure prise)
      if (peutMelanger(piste)) {
        const ouvert = this.lanesOuvertes.has(piste.id);
        const lanes = document.createElement('button');
        lanes.className = 'btn-piste btn-lanes';
        lanes.textContent = ouvert ? '▴' : '▾';
        lanes.setAttribute('aria-pressed', String(ouvert));
        lanes.setAttribute('aria-label', ouvert ? 'Replier les prises' : 'Voir toutes les prises');
        lanes.dataset.aide = 'Meilleure prise : montre toutes tes prises sous la piste. Glisse sur une prise pour prendre ce passage (une phrase, un mot…).';
        lanes.addEventListener('mousedown', (e) => e.stopPropagation());
        lanes.addEventListener('click', (e) => {
          e.stopPropagation();
          if (ouvert) this.lanesOuvertes.delete(piste.id);
          else {
            this.lanesOuvertes.add(piste.id);
            afficherMessage('Glisse sur une prise pour prendre ce passage dans ta « Meilleure prise ». Un simple clic remplace la phrase sous la souris.', 'info', 7000);
          }
          this.rendre();
        });
        sous.appendChild(lanes);
      }
    } else {
      const vide = document.createElement('span');
      vide.textContent = 'Aucune prise';
      sous.appendChild(vide);
    }

    // Les boutons
    const changer = (description, fn) => modifier(description, (p) => fn(p.pistes.find((x) => x.id === piste.id)));
    entete.addEventListener('click', () => selectionner({ piste: piste.id }));
    couleur.addEventListener('click', (e) => {
      e.stopPropagation();
      const i = COULEURS_PISTES.indexOf(piste.couleur);
      changer('Changer la couleur', (x) => { x.couleur = COULEURS_PISTES[(i + 1) % COULEURS_PISTES.length]; });
    });
    entete.querySelector('.piste-nom').addEventListener('dblclick', async () => {
      const nom = await demanderTexte('Renommer la piste', piste.nom);
      if (nom) changer('Renommer la piste', (x) => { x.nom = nom; });
    });
    entete.querySelector('.m').addEventListener('click', () => changer('Muet', (x) => { x.muet = !x.muet; }));
    entete.querySelector('.s').addEventListener('click', () => changer('Solo', (x) => { x.solo = !x.solo; }));
    entete.querySelector('.r').addEventListener('click', () => {
      etat.pisteArmee = etat.pisteArmee === piste.id ? null : piste.id;
      selectionner({ piste: piste.id });
    });
    entete.querySelector('.btn-suppr-piste').addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await confirmer(`Supprimer « ${piste.nom} » ?`,
        'La piste et toutes ses prises seront retirées. Tu pourras revenir en arrière avec Ctrl+Z.',
        { bouton: 'Supprimer', danger: true });
      if (ok) {
        modifier('Supprimer une piste', (p) => {
          p.pistes = p.pistes.filter((x) => x.id !== piste.id);
          p.automation = p.automation.filter((a) => a.pisteId !== piste.id);
        });
      }
    });

    // Réordonner en glissant l'en-tête
    entete.addEventListener('dragstart', (e) => {
      this.pisteGlissee = piste.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', piste.id);
    });
    rangee.addEventListener('dragover', (e) => {
      if (!this.pisteGlissee || this.pisteGlissee === piste.id) return;
      e.preventDefault();
      rangee.classList.add('cible-depot');
    });
    rangee.addEventListener('dragleave', () => rangee.classList.remove('cible-depot'));
    rangee.addEventListener('drop', (e) => {
      rangee.classList.remove('cible-depot');
      const id = this.pisteGlissee;
      this.pisteGlissee = null;
      if (!id || id === piste.id) return;
      e.preventDefault();
      modifier('Réordonner les pistes', (p) => {
        const deplacee = p.pistes.find((x) => x.id === id);
        p.pistes = p.pistes.filter((x) => x.id !== id);
        p.pistes.splice(p.pistes.findIndex((x) => x.id === piste.id), 0, deplacee);
      });
    });
    entete.addEventListener('dragend', () => { this.pisteGlissee = null; });

    // La zone avec les morceaux
    const zone = document.createElement('div');
    zone.className = 'piste-zone';
    const prise = priseActive(piste);
    for (const clip of prise?.clips ?? []) zone.appendChild(this.elementClip(piste, clip));
    zone.addEventListener('mousedown', (e) => this.clicZoneVide(e, zone, piste));

    rangee.append(entete, zone);
    return rangee;
  }

  /* ------------------- Les prises dépliées (meilleure prise) ------------------- */

  /** Une ligne par prise enregistrée, sous la piste. */
  rangeesPrises(piste) {
    const comp = compDe(piste);
    const lignes = [];
    for (const prise of prisesSources(piste)) {
      const rangee = document.createElement('div');
      rangee.className = 'piste lane-prise';
      rangee.dataset.lane = prise.id;

      const entete = document.createElement('div');
      entete.className = 'lane-entete';
      if (prise.id === piste.priseActive) entete.classList.add('active');
      const nom = document.createElement('span');
      nom.className = 'lane-nom';
      nom.textContent = prise.nom;
      const ecouter = document.createElement('button');
      ecouter.className = 'lane-ecouter';
      ecouter.textContent = prise.id === piste.priseActive ? 'Écoutée' : 'Écouter';
      ecouter.disabled = prise.id === piste.priseActive;
      ecouter.dataset.aide = `Écouter « ${prise.nom} » en entier. Pour revenir au mélange, choisis « ★ ${NOM_COMP} » sous le nom de la piste.`;
      ecouter.addEventListener('click', () => modifier('Changer de prise', (p) => {
        const x = p.pistes.find((y) => y.id === piste.id);
        if (x) x.priseActive = prise.id;
      }));
      entete.append(nom, ecouter);

      const zone = document.createElement('div');
      zone.className = 'piste-zone lane-zone';
      zone.dataset.aide = `Glisse ici pour prendre ce passage de « ${prise.nom} ». Clic : prendre la phrase sous la souris. Alt : sans aimant.`;
      for (const clip of prise.clips) {
        const el = document.createElement('div');
        el.className = 'clip clip-lane';
        el.style.left = `${this.timeline.secVersX(clip.debut)}px`;
        el.style.width = `${Math.max(4, this.timeline.secVersX(clip.duree))}px`;
        el.style.borderColor = piste.couleur;
        el.style.background = `${piste.couleur}14`;
        el.appendChild(this.canvasOnde(piste.id, clip.bufferId, clip.offset, clip.duree, piste.couleur));
        zone.appendChild(el);
      }
      // En surbrillance : les passages de cette prise qui sont dans la meilleure prise
      for (const c of comp?.clips ?? []) {
        if (c.source !== prise.id) continue;
        const { debut, fin } = bornesPassage(c);
        const bande = document.createElement('div');
        bande.className = 'lane-utilise';
        bande.style.left = `${this.timeline.secVersX(debut)}px`;
        bande.style.width = `${Math.max(2, this.timeline.secVersX(fin - debut))}px`;
        bande.style.borderColor = piste.couleur;
        zone.appendChild(bande);
      }
      zone.addEventListener('mousedown', (e) => this.gesteLane(e, zone, piste, prise));
      rangee.append(entete, zone);
      lignes.push(rangee);
    }
    return lignes;
  }

  /** Glisser sur une prise dépliée = choisir un passage ; simple clic = la phrase sous la souris. */
  gesteLane(e, zone, piste, prise) {
    if (e.button !== 0) return;
    e.preventDefault();
    const t = this.timeline;
    const depart = t.secondesSousSouris(e, zone);
    let passage = null;
    let apercu = null;
    this.gesteEnCours = true;

    const bouger = (ev) => {
      const actuel = t.secondesSousSouris(ev, zone);
      if (!passage && Math.abs(t.secVersX(actuel - depart)) < 5) return;
      const libre = ev.altKey; // Alt = placement libre, sans aimant
      const debut = t.aimanter(Math.min(depart, actuel), { libre });
      const fin = Math.max(t.aimanter(Math.max(depart, actuel), { libre }), debut + 0.05);
      passage = { debut, fin };
      if (!apercu) { apercu = document.createElement('div'); apercu.className = 'lane-apercu'; zone.appendChild(apercu); }
      apercu.style.left = `${t.secVersX(debut)}px`;
      apercu.style.width = `${t.secVersX(fin - debut)}px`;
    };
    const lacher = () => {
      window.removeEventListener('mousemove', bouger);
      window.removeEventListener('mouseup', lacher);
      this.gesteEnCours = false;
      apercu?.remove();
      if (!passage) {
        // Simple clic : on remplace la phrase (le passage entre deux raccords) qui est sous la souris
        const reference = compDe(piste) ?? priseActive(piste);
        passage = reference && passageSous(reference, depart);
        if (!passage) {
          afficherMessage('Rien à remplacer ici. Glisse sur la prise pour choisir le passage à prendre.');
          return;
        }
      }
      this.choisirPassage(piste, prise, passage.debut, passage.fin);
    };
    window.addEventListener('mousemove', bouger);
    window.addEventListener('mouseup', lacher);
  }

  /** Met le passage [debut, fin] de « prise » dans la meilleure prise de la piste. */
  choisirPassage(piste, prise, debut, fin) {
    const present = couverture(prise, debut, fin);
    if (present < 0.02) {
      afficherMessage(`« ${prise.nom} » n'a pas de voix à cet endroit : rien n'a été changé.`);
      return;
    }
    const premiereFois = !compDe(piste);
    modifier(`Meilleure prise : un passage de ${prise.nom}`, (p) => {
      const x = p.pistes.find((y) => y.id === piste.id);
      if (x) appliquerPassage(x, prise.id, debut, fin);
    });
    if (present < fin - debut - 0.05) {
      afficherMessage(`« ${prise.nom} » ne couvre pas tout ce passage : il y aura un blanc là où elle n'a rien.`, 'info', 6000);
    } else if (premiereFois) {
      afficherMessage(`« ★ ${NOM_COMP} » créée : c'est elle que tu entends maintenant. Tes prises d'origine ne sont pas modifiées.`, 'succes', 7000);
    }
  }

  rangeeAjout() {
    const rangee = document.createElement('div');
    rangee.className = 'ajout-piste';
    const bloc = document.createElement('div');
    const bouton = document.createElement('button');
    bouton.className = 'btn-pointille';
    bouton.textContent = `+ Ajouter une piste (${etat.projet.pistes.length} / ${MAX_PISTES})`;
    bouton.disabled = etat.projet.pistes.length >= MAX_PISTES;
    bouton.addEventListener('click', ajouterPiste);
    bloc.appendChild(bouton);
    rangee.appendChild(bloc);
    return rangee;
  }

  /** Clic dans une zone vide : on sélectionne la piste et on déplace la tête de lecture. */
  clicZoneVide(e, zone, piste) {
    if (e.button !== 0 || e.target !== zone) return;
    selectionner({ piste: piste?.id ?? etat.selection.piste, clip: null });
    const t = this.timeline;
    t.transport.allerA(t.aimanter(t.secondesSousSouris(e, zone), { libre: e.altKey }));
  }

  /* ------------------------- Un morceau de voix ------------------------- */

  elementClip(piste, clip) {
    const t = this.timeline;
    const el = document.createElement('div');
    el.className = 'clip';
    if (etat.selection.clip === clip.id) el.classList.add('selectionne');
    el.style.left = `${t.secVersX(clip.debut)}px`;
    el.style.width = `${Math.max(4, t.secVersX(clip.duree))}px`;
    el.style.borderColor = piste.couleur;
    el.style.background = `${piste.couleur}26`;
    el.innerHTML = '<div class="clip-bord gauche"></div><div class="clip-titre"></div><div class="clip-bord droite"></div>';
    el.querySelector('.clip-titre').textContent = clip.nom ?? '';
    el.appendChild(this.canvasOnde(piste.id, clip.bufferId, clip.offset, clip.duree, piste.couleur));
    el.addEventListener('mousedown', (e) => this.commencerGeste(e, el, piste, clip));
    return el;
  }

  /** Début d'un glisser sur un morceau : déplacement ou redimensionnement. */
  commencerGeste(e, el, piste, clip) {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    // On bloque le redessin AVANT de sélectionner : sinon l'élément qu'on
    // glisse serait remplacé par un nouveau et le retour visuel serait perdu
    this.gesteEnCours = true;
    selectionner({ piste: piste.id, clip: clip.id });
    document.querySelectorAll('.clip.selectionne').forEach((c) => c.classList.remove('selectionne'));
    el.classList.add('selectionne');

    const t = this.timeline;
    const type = e.target.classList.contains('gauche') ? 'gauche' : e.target.classList.contains('droite') ? 'droite' : 'deplacer';
    const departX = e.clientX;
    const origine = { ...clip };
    const buffer = etat.buffers.get(clip.bufferId);
    const dureeSon = buffer ? buffer.duration : clip.offset + clip.duree;
    let resultat = null;
    let pisteCible = piste.id;

    const bouger = (ev) => {
      const dt = t.xVersSec(ev.clientX - departX);
      const libre = ev.altKey;
      if (type === 'deplacer') {
        const debut = t.aimanter(origine.debut + dt, { libre });
        resultat = { debut };
        el.style.left = `${t.secVersX(debut)}px`;
        // Changer de piste : on regarde quelle piste est sous la souris
        const sous = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.piste[data-piste]');
        document.querySelectorAll('.piste.cible-depot').forEach((r) => r.classList.remove('cible-depot'));
        if (sous && sous.dataset.piste !== piste.id) sous.classList.add('cible-depot');
        pisteCible = sous ? sous.dataset.piste : piste.id;
      } else if (type === 'gauche') {
        let debut = t.aimanter(origine.debut + dt, { libre });
        debut = Math.max(origine.debut - origine.offset, Math.min(debut, origine.debut + origine.duree - 0.05));
        const decalage = debut - origine.debut;
        resultat = { debut, offset: origine.offset + decalage, duree: origine.duree - decalage };
        el.style.left = `${t.secVersX(resultat.debut)}px`;
        el.style.width = `${t.secVersX(resultat.duree)}px`;
      } else {
        let fin = t.aimanter(origine.debut + origine.duree + dt, { libre });
        fin = Math.max(origine.debut + 0.05, Math.min(fin, origine.debut + dureeSon - origine.offset));
        resultat = { duree: fin - origine.debut };
        el.style.width = `${t.secVersX(resultat.duree)}px`;
      }
    };

    const lacher = () => {
      window.removeEventListener('mousemove', bouger);
      window.removeEventListener('mouseup', lacher);
      document.querySelectorAll('.piste.cible-depot').forEach((r) => r.classList.remove('cible-depot'));
      this.gesteEnCours = false;
      if (!resultat) { notifier('selection'); return; }
      const description = type === 'deplacer' ? 'Déplacer un morceau' : 'Redimensionner un morceau';
      modifier(description, (p) => {
        const trouve = trouverClip(p, clip.id);
        if (!trouve) return;
        Object.assign(trouve.clip, resultat);
        if (type === 'deplacer' && pisteCible !== trouve.piste.id) {
          // On le retire de sa prise et on l'ajoute à la prise active de l'autre piste
          trouve.prise.clips = trouve.prise.clips.filter((c) => c.id !== clip.id);
          const cible = p.pistes.find((x) => x.id === pisteCible);
          let priseCible = priseActive(cible);
          if (!priseCible) {
            priseCible = { id: nouvelId('prise'), nom: 'Montage', bufferId: null, clips: [], notes: null };
            cible.prises.push(priseCible);
            cible.priseActive = priseCible.id;
          }
          priseCible.clips.push(trouve.clip);
          etat.selection.piste = cible.id;
        }
      });
    };
    window.addEventListener('mousemove', bouger);
    window.addEventListener('mouseup', lacher);
  }
}
