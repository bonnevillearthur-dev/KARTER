/* =====================================================================
   timeline.js — la règle, le zoom, la boucle, les marqueurs et la tête de lecture
   ---------------------------------------------------------------------
   Tout est placé en PIXELS à partir du temps en secondes :
       x = secondes × pixelsParSeconde
   Zoomer, c'est simplement changer pixelsParSeconde.

   Les pistes elles-mêmes (en-têtes, morceaux de voix) sont gérées par
   pistes.js ; ce fichier s'occupe du "cadre" autour.
   ===================================================================== */

import { etat, modifier, surChangement } from '../etat/etat.js';
import { dureeProjet, dureeMesure, dureeTemps, nouvelId } from '../etat/projet.js';
import { Pistes } from './pistes.js';
import { punch } from '../audio/punch.js';
import { demanderTexte, confirmer } from './dialogue.js';

const NOMS_MARQUEURS = ['Intro', 'Couplet 1', 'Refrain', 'Couplet 2', 'Refrain', 'Pont', 'Refrain', 'Outro'];

/** Couleur d'un marqueur selon son nom (Refrain en orange, Couplet en violet…) */
export function couleurMarqueur(nom) {
  const n = nom.toLowerCase();
  if (n.startsWith('refrain')) return '#F5A35C';
  if (n.startsWith('couplet')) return '#A78BFA';
  if (n.startsWith('pont')) return '#5EC4F0';
  if (n.startsWith('intro') || n.startsWith('outro')) return '#8E88A6';
  return '#5CD6A5';
}

export class Timeline {
  constructor(transport) {
    this.transport = transport;
    this.defilement = document.getElementById('defilement');
    this.contenu = document.getElementById('contenu-timeline');
    this.regleMesures = document.getElementById('regle-mesures');
    this.regleMarqueurs = document.getElementById('regle-marqueurs');
    this.teteLecture = document.getElementById('tete-lecture');
    this.pixelsParSeconde = 30;
    this.modeAjuste = true; // true = le zoom s'adapte pour montrer tout le morceau
    this.apercuBoucle = null; // boucle en cours de sélection (avant de lâcher la souris)

    this.pistes = new Pistes(this);

    document.getElementById('btn-zoom-plus').addEventListener('click', () => this.zoomer(1.5));
    document.getElementById('btn-zoom-moins').addEventListener('click', () => this.zoomer(1 / 1.5));
    document.getElementById('btn-zoom-ajuster').addEventListener('click', () => { this.modeAjuste = true; this.rendre(); });

    // Ctrl + molette = zoom, centré sur la souris
    this.defilement.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      this.zoomer(e.deltaY < 0 ? 1.25 : 0.8, e.clientX);
    }, { passive: false });

    // Si la fenêtre change de taille, on réajuste le zoom
    new ResizeObserver(() => { if (this.modeAjuste) this.rendre(); }).observe(this.defilement);

    this.activerRegle();
    this.activerMarqueurs();

    surChangement((type, details) => {
      if (type === 'projet' && details?.leger) return; // simple réglage de son : rien à redessiner
      if (['projet', 'charge', 'selection', 'buffers', 'traitement', 'punch'].includes(type)) this.rendre();
    });
    this.rendre();
  }

  /* ---------- Conversions temps ↔ pixels ---------- */

  largeurEntete() {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--largeur-entete-piste')) || 210;
  }
  secVersX(secondes) { return secondes * this.pixelsParSeconde; }
  xVersSec(x) { return x / this.pixelsParSeconde; }

  /** Position (en secondes) sous la souris, à partir d'un événement souris. */
  secondesSousSouris(evenement, element) {
    const zone = element.getBoundingClientRect();
    return Math.max(0, this.xVersSec(evenement.clientX - zone.left));
  }

  /** "Aimante" un temps sur la grille : le temps (beat) le plus proche, ou la mesure. */
  aimanter(secondes, { mesure = false, libre = false } = {}) {
    if (libre) return Math.max(0, secondes);
    const pas = mesure ? dureeMesure(etat.projet) : dureeTemps(etat.projet);
    return Math.max(0, Math.round(secondes / pas) * pas);
  }

  zoomer(facteur, sourisX = null) {
    const zone = this.defilement.getBoundingClientRect();
    const ancre = sourisX ?? zone.left + zone.width / 2;
    const secondesAncre = this.xVersSec(this.defilement.scrollLeft + ancre - zone.left - this.largeurEntete());
    this.pixelsParSeconde = Math.max(3, Math.min(600, this.pixelsParSeconde * facteur));
    this.modeAjuste = false;
    this.rendre();
    // On garde le même endroit sous la souris après le zoom
    this.defilement.scrollLeft = this.secVersX(secondesAncre) + this.largeurEntete() - (ancre - zone.left);
  }

  /* ---------- Affichage ---------- */

  rendre() {
    const projet = etat.projet;
    const duree = dureeProjet(projet, etat.buffers);
    const entete = this.largeurEntete();
    if (this.modeAjuste) {
      const visible = Math.max(200, this.defilement.clientWidth - entete - 16);
      this.pixelsParSeconde = visible / duree;
    }
    const largeurMesure = this.secVersX(dureeMesure(projet));
    this.contenu.style.width = `${entete + this.secVersX(duree)}px`;
    this.contenu.style.setProperty('--largeur-mesure', `${largeurMesure}px`);
    this.contenu.style.setProperty('--largeur-temps', `${largeurMesure / 4}px`);

    this.rendreRegle(duree, largeurMesure);
    this.rendreMarqueurs();
    this.pistes.rendre();
    this.mettreAJour();
  }

  rendreRegle(duree, largeurMesure) {
    const nbMesures = Math.round(duree / dureeMesure(etat.projet));
    // On n'écrit un numéro que s'il y a assez de place (au moins 34 px entre deux numéros)
    const tous = Math.max(1, Math.ceil(34 / largeurMesure));
    const morceaux = [];
    for (let i = 0; i < nbMesures; i += tous) {
      morceaux.push(`<span class="num-mesure" style="left:${i * largeurMesure}px;width:${largeurMesure * tous}px">${i + 1}</span>`);
    }
    const b = this.apercuBoucle ?? etat.projet.boucle;
    if (b.fin > b.debut) {
      const actif = this.apercuBoucle || etat.projet.boucle.active;
      // En mode punch, la même zone devient « la zone à refaire » : on la montre en rouge
      const classe = punch.actif ? 'punch' : (actif ? '' : 'inactive');
      morceaux.push(`<div class="zone-boucle ${classe}" style="left:${this.secVersX(b.debut)}px;width:${this.secVersX(b.fin - b.debut)}px"></div>`);
    }
    morceaux.push('<div class="repere-tete" id="repere-tete"></div>');
    this.regleMesures.innerHTML = morceaux.join('');
    this.repereTete = document.getElementById('repere-tete');
  }

  rendreMarqueurs() {
    this.regleMarqueurs.innerHTML = '';
    for (const m of etat.projet.marqueurs) {
      const bouton = document.createElement('button');
      bouton.className = 'marqueur';
      bouton.textContent = m.nom;
      bouton.style.left = `${this.secVersX(m.position)}px`;
      bouton.style.background = couleurMarqueur(m.nom);
      bouton.dataset.aide = 'Clic : aller ici. Double-clic : renommer. Clic droit : supprimer.';
      bouton.addEventListener('click', (e) => { e.stopPropagation(); this.transport.allerA(m.position); });
      bouton.addEventListener('dblclick', async (e) => {
        e.stopPropagation();
        const nom = await demanderTexte('Renommer le marqueur', m.nom);
        if (nom) modifier('Renommer un marqueur', (p) => { p.marqueurs.find((x) => x.id === m.id).nom = nom; });
      });
      bouton.addEventListener('contextmenu', async (e) => {
        e.preventDefault();
        if (await confirmer('Supprimer ce marqueur ?', `« ${m.nom} » sera retiré de la timeline.`, { bouton: 'Supprimer', danger: true })) {
          modifier('Supprimer un marqueur', (p) => { p.marqueurs = p.marqueurs.filter((x) => x.id !== m.id); });
        }
      });
      this.regleMarqueurs.appendChild(bouton);
    }
  }

  /** Place la tête de lecture (appelé ~60 fois par seconde). */
  mettreAJour() {
    const x = this.secVersX(Math.max(0, this.transport.position()));
    this.teteLecture.style.left = `${this.largeurEntete() + x}px`;
    if (this.repereTete) this.repereTete.style.left = `${x}px`;

    // Pendant la lecture, la vue suit la tête de lecture
    if (this.transport.enLecture && !this.modeAjuste) {
      const visibleDebut = this.defilement.scrollLeft;
      const visibleFin = visibleDebut + this.defilement.clientWidth - this.largeurEntete();
      if (x > visibleFin - 30 || x < visibleDebut) this.defilement.scrollLeft = Math.max(0, x - 60);
    }
  }

  /* ---------- La règle : clic = se déplacer, glisser = choisir la boucle ---------- */

  activerRegle() {
    this.regleMesures.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const depart = this.secondesSousSouris(e, this.regleMesures);
      let glisse = false;

      const bouger = (ev) => {
        const actuel = this.secondesSousSouris(ev, this.regleMesures);
        if (!glisse && Math.abs(this.secVersX(actuel - depart)) < 5) return;
        glisse = true;
        const options = { mesure: !ev.altKey, libre: false };
        const a = this.aimanter(Math.min(depart, actuel), options);
        const b = this.aimanter(Math.max(depart, actuel), options);
        this.apercuBoucle = { debut: a, fin: Math.max(b, a + dureeTemps(etat.projet)) };
        this.rendreRegle(dureeProjet(etat.projet, etat.buffers), this.secVersX(dureeMesure(etat.projet)));
        this.mettreAJour();
      };
      const lacher = () => {
        window.removeEventListener('mousemove', bouger);
        window.removeEventListener('mouseup', lacher);
        if (glisse && this.apercuBoucle) {
          const { debut, fin } = this.apercuBoucle;
          this.apercuBoucle = null;
          modifier('Choisir la boucle', (p) => { p.boucle = { active: true, debut, fin }; });
        } else {
          this.transport.allerA(this.aimanter(depart, { libre: e.altKey }));
        }
      };
      window.addEventListener('mousemove', bouger);
      window.addEventListener('mouseup', lacher);
    });
  }

  /* ---------- Les marqueurs : double-clic pour en ajouter ---------- */

  activerMarqueurs() {
    this.regleMarqueurs.addEventListener('dblclick', async (e) => {
      if (e.target !== this.regleMarqueurs) return;
      const position = this.aimanter(this.secondesSousSouris(e, this.regleMarqueurs), { mesure: true });
      const suggestion = NOMS_MARQUEURS[etat.projet.marqueurs.length % NOMS_MARQUEURS.length];
      const nom = await demanderTexte('Nouveau marqueur', suggestion, { texte: 'Donne un nom à ce passage du morceau.', bouton: 'Ajouter' });
      if (!nom) return;
      modifier('Ajouter un marqueur', (p) => {
        p.marqueurs.push({ id: nouvelId('marqueur'), nom, position });
        p.marqueurs.sort((a, b) => a.position - b.position);
      });
    });
  }
}
