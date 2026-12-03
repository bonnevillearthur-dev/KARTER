/* =====================================================================
   controles.js — les boutons réutilisables des onglets
   ---------------------------------------------------------------------
   - boutonRond   : le "potentiomètre" qu'on tourne en glissant la souris
                    vers le haut (plus) ou vers le bas (moins).
                    Double-clic = valeur par défaut. Molette et flèches marchent aussi.
   - interrupteur : marche / arrêt.
   - curseur      : une barre horizontale avec sa valeur affichée.
   - puces        : un choix parmi quelques options (ex. "Saturée / Radio").

   LE RÉGLAGE EN DIRECT (fonction reglageDirect) :
   Pendant qu'on tourne un bouton, le projet change 60 fois par seconde.
   On ne veut PAS 60 entrées dans Annuler : on mémorise l'état une seule
   fois au début du geste, puis on modifie "sans historique" et en mode
   "léger" (seul le son suit). À la fin, on redessine tout une fois.
   ===================================================================== */

import { modifier, memoriserPourAnnuler } from '../etat/etat.js';

const SVG = 'http://www.w3.org/2000/svg';

/**
 * Prépare les 3 temps d'un réglage en continu.
 * @param {string} description          "Réverb", "Volume"… (pour Annuler)
 * @param {(projet, valeur) => void} appliquer
 */
export function reglageDirect(description, appliquer) {
  let commence = false; // on ne mémorise pour Annuler que si la valeur a vraiment bougé
  return {
    debut: () => { commence = false; },
    change: (valeur) => {
      if (!commence) { memoriserPourAnnuler(description); commence = true; }
      modifier(description, (p) => appliquer(p, valeur), { historique: false, leger: true });
    },
    fin: () => {
      if (commence) modifier(description, () => {}, { historique: false });
      commence = false;
    },
  };
}

/**
 * Un bouton rond.
 * @param {object} o
 * @param {number} o.valeur
 * @param {number} [o.min=0] @param {number} [o.max=100] @param {number} [o.defaut]
 * @param {number} [o.pas=1]
 * @param {string} [o.couleur]  couleur de l'arc
 * @param {string} o.libelle    texte pour les lecteurs d'écran ("Intensité de la réverb")
 * @param {(v:number) => string} [o.format]  texte affiché au centre
 * @param {{ debut, change, fin }} o.reglage  voir reglageDirect()
 */
export function boutonRond(o) {
  const min = o.min ?? 0, max = o.max ?? 100, pas = o.pas ?? 1;
  const defaut = o.defaut ?? min;
  const format = o.format ?? ((v) => String(Math.round(v)));
  let valeur = o.valeur;

  const el = document.createElement('div');
  el.className = 'bouton-rond';
  el.tabIndex = 0;
  el.setAttribute('role', 'slider');
  el.setAttribute('aria-label', o.libelle);
  el.setAttribute('aria-valuemin', min);
  el.setAttribute('aria-valuemax', max);

  // Le dessin : un arc de fond (270°) et un arc coloré qui montre la valeur
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 56 56');
  svg.setAttribute('aria-hidden', 'true');
  const fond = document.createElementNS(SVG, 'path');
  const arc = document.createElementNS(SVG, 'path');
  const texte = document.createElementNS(SVG, 'text');
  fond.setAttribute('fill', 'none'); fond.setAttribute('stroke', '#3A3549'); fond.setAttribute('stroke-width', '5');
  arc.setAttribute('fill', 'none'); arc.setAttribute('stroke', o.couleur ?? 'var(--violet)'); arc.setAttribute('stroke-width', '5');
  texte.setAttribute('x', '28'); texte.setAttribute('y', '32'); texte.setAttribute('text-anchor', 'middle');
  svg.append(fond, arc, texte);
  el.appendChild(svg);

  // Coordonnées d'un point de l'arc : l'angle va de -135° (min) à +135° (max)
  const point = (f) => {
    const angle = ((-135 + 270 * f) - 90) * Math.PI / 180;
    return [28 + 22 * Math.cos(angle), 28 + 22 * Math.sin(angle)];
  };
  const chemin = (f0, f1) => {
    const [x0, y0] = point(f0);
    const [x1, y1] = point(f1);
    const grand = (f1 - f0) * 270 > 180 ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A 22 22 0 ${grand} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  fond.setAttribute('d', chemin(0, 1));

  function afficher() {
    const f = (valeur - min) / (max - min);
    // Pour un réglage "centré" (ex. pitch de -12 à +12), l'arc part du milieu
    const centre = min < 0 && max > 0 ? (0 - min) / (max - min) : 0;
    const [a, b] = f >= centre ? [centre, f] : [f, centre];
    arc.setAttribute('d', b - a < 0.004 ? '' : chemin(a, b));
    texte.textContent = format(valeur);
    el.setAttribute('aria-valuenow', valeur);
    el.setAttribute('aria-valuetext', format(valeur));
  }
  afficher();

  const borner = (v) => Math.max(min, Math.min(max, Math.round(v / pas) * pas));
  function changer(v) {
    v = borner(v);
    if (v === valeur) return;
    valeur = v;
    afficher();
    o.reglage.change(valeur);
  }

  // Glisser vers le haut/bas : 200 px pour parcourir toute la plage (Maj = réglage fin)
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.focus();
    el.setPointerCapture(e.pointerId);
    const departY = e.clientY;
    const departValeur = valeur;
    o.reglage.debut();
    const bouger = (ev) => {
      const sensibilite = ev.shiftKey ? 800 : 200;
      changer(departValeur + ((departY - ev.clientY) / sensibilite) * (max - min));
    };
    const lacher = () => {
      el.removeEventListener('pointermove', bouger);
      el.removeEventListener('pointerup', lacher);
      el.removeEventListener('pointercancel', lacher);
      o.reglage.fin();
    };
    el.addEventListener('pointermove', bouger);
    el.addEventListener('pointerup', lacher);
    el.addEventListener('pointercancel', lacher);
  });
  el.addEventListener('dblclick', () => { o.reglage.debut(); changer(defaut); o.reglage.fin(); });
  // Molette : un geste = une entrée dans Annuler (on regroupe les crans proches)
  let finMolette = null;
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!finMolette) o.reglage.debut();
    clearTimeout(finMolette);
    changer(valeur + (e.deltaY < 0 ? 1 : -1) * Math.max(pas, (max - min) / 50));
    finMolette = setTimeout(() => { finMolette = null; o.reglage.fin(); }, 400);
  }, { passive: false });
  el.addEventListener('keydown', (e) => {
    const sens = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!sens) return;
    e.preventDefault();
    e.stopPropagation();
    o.reglage.debut();
    changer(valeur + sens * Math.max(pas, (max - min) / (e.shiftKey ? 100 : 20)));
    o.reglage.fin();
  });
  return el;
}

/** Un interrupteur marche / arrêt. */
export function interrupteur(actif, libelle, surBascule) {
  const b = document.createElement('button');
  b.className = 'interrupteur';
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-checked', String(actif));
  b.setAttribute('aria-label', libelle);
  b.addEventListener('click', () => surBascule(!(b.getAttribute('aria-checked') === 'true')));
  return b;
}

/**
 * Un curseur horizontal avec son nom et sa valeur.
 * @param {object} o  { nom, valeur, min, max, pas, defaut, format, reglage }
 */
export function curseur(o) {
  const format = o.format ?? ((v) => String(v));
  const ligne = document.createElement('label');
  ligne.className = 'fx-curseur';
  const nom = document.createElement('span');
  nom.textContent = o.nom;
  const entree = document.createElement('input');
  Object.assign(entree, { type: 'range', min: o.min, max: o.max, step: o.pas ?? 1, value: o.valeur });
  const sortie = document.createElement('output');
  sortie.textContent = format(o.valeur);
  let enCours = false;
  entree.addEventListener('pointerdown', () => { enCours = true; o.reglage.debut(); });
  entree.addEventListener('input', () => {
    if (!enCours) { enCours = true; o.reglage.debut(); } // au clavier
    sortie.textContent = format(Number(entree.value));
    o.reglage.change(Number(entree.value));
  });
  entree.addEventListener('change', () => { enCours = false; o.reglage.fin(); });
  entree.addEventListener('dblclick', () => {
    if (o.defaut === undefined) return;
    o.reglage.debut();
    entree.value = o.defaut;
    sortie.textContent = format(o.defaut);
    o.reglage.change(o.defaut);
    o.reglage.fin();
  });
  ligne.append(nom, entree, sortie);
  return ligne;
}

/**
 * Un choix parmi plusieurs options, sous forme de petites pastilles.
 * @param {{ valeur: string, texte: string, aide?: string }[]} options
 */
export function puces(options, valeurActuelle, surChoix) {
  const zone = document.createElement('div');
  zone.className = 'fx-choix';
  zone.setAttribute('role', 'radiogroup');
  for (const { valeur, texte, aide } of options) {
    const b = document.createElement('button');
    b.className = `puce${valeur === valeurActuelle ? ' active' : ''}`;
    b.textContent = texte;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(valeur === valeurActuelle));
    if (aide) b.dataset.aide = aide;
    b.addEventListener('click', () => surChoix(valeur));
    zone.appendChild(b);
  }
  return zone;
}
