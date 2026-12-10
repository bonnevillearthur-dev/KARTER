/* =====================================================================
   egaliseur.js (écran) — l'égaliseur graphique d'une piste
   ---------------------------------------------------------------------
   Trois façons de régler, au choix :
     1. Les BOUTONS de préréglage (comme le bouton ✨ Magie) : un clic
        et la voix est claire, chaude, présente… Ensuite on peut retoucher.
     2. La COURBE : on attrape un point avec la souris et on le monte / le
        descend. Le point rond tout en bas règle le COUPE-BAS (on le
        glisse vers la droite pour couper plus de graves).
        Double-clic sur un point = le remettre à zéro.
     3. Les CURSEURS en dessous, pour régler au chiffre près.

   La définition des bandes (fréquences, types) est dans audio/bandes-eq.js :
   c'est la même que celle du vrai son, donc la courbe dessinée est exacte.
   ===================================================================== */

import { modifier } from '../etat/etat.js';
import { reglageDirect } from './controles.js';
import { BANDES_EQ, COUPE_BAS, F_MIN, F_MAX, GAIN_MAX, courbeEq } from '../audio/bandes-eq.js';

/**
 * Les préréglages d'égaliseur pour la voix.
 * Chacun donne TOUS les réglages (ce qu'il ne cite pas revient à 0).
 */
export const PREREGLAGES_EQ = [
  { id: 'neutre', nom: 'Neutre', aide: 'Tout à zéro : le son tel qu\'il est enregistré.',
    eq: {} },
  { id: 'claire', nom: 'Voix claire', aide: 'Plus de clarté : allège le bas, met les mots en avant et ajoute un peu d\'air.',
    eq: { coupeBas: 90, graves: -3, corps: -3, presence: 3, aigus: 2 } },
  { id: 'chaude', nom: 'Voix chaude', aide: 'Plus de rondeur et de corps, aigus adoucis. Pour le chant doux.',
    eq: { coupeBas: 70, graves: 3, corps: 1, mediums: -1, aigus: -2 } },
  { id: 'presente', nom: 'Voix présente', aide: 'La voix passe devant l\'instru : idéal pour le rap et les textes à comprendre.',
    eq: { coupeBas: 100, graves: -2, corps: -2, mediums: 1, presence: 4, aigus: 1 } },
  { id: 'nettoyer', nom: 'Anti-boue', aide: 'Retire le « flou » dans les graves et le bas des médiums (voix étouffée, micro de casque).',
    eq: { coupeBas: 110, graves: -4, corps: -4 } },
  { id: 'brillant', nom: 'Brillance', aide: 'Ajoute de l\'air et de l\'éclat (attention aux « S » qui sifflent).',
    eq: { presence: 2, aigus: 5 } },
  { id: 'telephone', nom: 'Téléphone', aide: 'Voix de téléphone / radio : seulement les médiums.',
    eq: { coupeBas: 300, graves: -12, mediums: 4, presence: 3, aigus: -9 } },
];

const CLES = ['coupeBas', ...BANDES_EQ.map((b) => b.cle)];
const arrondi = (v) => Math.round(v * 2) / 2; // par pas de 0,5 dB
const formatDb = (v) => `${v > 0 ? '+' : ''}${v} dB`;
const formatHz = (v) => (v > 0 ? `${Math.round(v)} Hz` : 'éteint');

/** Les préréglages d'égaliseur pour l'instru (on règle le beat, pas une voix). */
export const PREREGLAGES_EQ_INSTRU = [
  { id: 'neutre', nom: 'Neutre', aide: 'Tout à zéro : l\'instru telle qu\'elle est.',
    eq: {} },
  { id: 'place', nom: 'Place pour la voix', aide: 'Creuse un peu les médiums et la présence de l\'instru : la voix passe devant sans monter le volume.',
    eq: { mediums: -2, presence: -3 } },
  { id: 'moins-graves', nom: 'Moins de basses', aide: 'Allège les basses et le bas des médiums : utile si l\'instru « bave » ou couvre tout.',
    eq: { graves: -4, corps: -2 } },
  { id: 'punch', nom: 'Plus de punch', aide: 'Plus de basses et un peu d\'éclat : le beat tape plus fort.',
    eq: { graves: 3, corps: -2, aigus: 2 } },
  { id: 'doux', nom: 'Plus doux', aide: 'Adoucit les aigus agressifs (charleys, cymbales).',
    eq: { presence: -2, aigus: -4 } },
  { id: 'lofi', nom: 'Lo-fi', aide: 'Son étouffé façon vieux vinyle / radio lointaine : pour une intro ou un passage calme.',
    eq: { coupeBas: 150, graves: -3, presence: -4, aigus: -10 } },
];

// Le spectre en direct : niveaux (dB) affichés du bas au haut de la zone
const SPECTRE_MIN = -95, SPECTRE_MAX = -15;

/**
 * @param {object} eqActuel  les réglages affichés ({ actif, coupeBas, graves… })
 * @param {(projet: object) => object|null} acces  retrouve CES réglages dans le projet (pour les modifier)
 * @param {object[]} [prereglages]  les boutons de préréglage
 * @param {{ spectre?: () => AnalyserNode|null, couleur?: string }} [options]
 *   spectre : l'analyseur du son APRÈS cet égaliseur (voir audio/spectre.js), pour le voir bouger en direct
 * @returns {HTMLElement}
 */
export function creerEgaliseur(eqActuel, acces, prereglages = PREREGLAGES_EQ, { spectre = () => null, couleur = '#5EC4F0' } = {}) {
  const eq = { ...eqActuel }; // copie locale, mise à jour pendant qu'on glisse
  const racine = document.createElement('div');
  racine.className = 'egaliseur';

  /* ---------- 1. Boutons de préréglage ---------- */
  const rangee = document.createElement('div');
  rangee.className = 'eq-prereglages';
  for (const pr of prereglages) {
    const b = document.createElement('button');
    b.className = 'puce eq-pr';
    b.textContent = pr.nom;
    b.dataset.aide = pr.aide;
    const identique = CLES.every((c) => (eq[c] ?? 0) === (pr.eq[c] ?? 0));
    b.classList.toggle('active', eq.actif && identique);
    b.addEventListener('click', () => modifier(`Égaliseur « ${pr.nom} »`, (p) => {
      const x = acces(p);
      if (!x) return;
      for (const c of CLES) x[c] = pr.eq[c] ?? 0;
      x.actif = true;
    }));
    rangee.appendChild(b);
  }
  racine.appendChild(rangee);

  /* ---------- 2. La courbe ---------- */
  const zone = document.createElement('div');
  zone.className = 'eq-zone';
  const canvas = document.createElement('canvas');
  canvas.className = 'eq-canvas';
  canvas.setAttribute('aria-label', 'Courbe de l\'égaliseur : glisse les points pour régler');
  zone.appendChild(canvas);
  racine.appendChild(zone);

  const HAUT = 12, BAS = 30, GAUCHE = 8, DROITE = 8;
  let w = 0, h = 0;
  const logRange = Math.log(F_MAX / F_MIN);
  const xDe = (f) => GAUCHE + (Math.log(f / F_MIN) / logRange) * (w - GAUCHE - DROITE);
  const fDe = (x) => F_MIN * Math.exp(((x - GAUCHE) / (w - GAUCHE - DROITE)) * logRange);
  const yDe = (g) => HAUT + ((GAIN_MAX - g) / (2 * GAIN_MAX)) * (h - HAUT - BAS);
  const gDe = (y) => GAIN_MAX - ((y - HAUT) / (h - HAUT - BAS)) * 2 * GAIN_MAX;
  const yCoupe = () => h - 13;

  /** Où est chaque point déplaçable à l'écran. */
  const points = () => [
    { cle: 'coupeBas', x: xDe(eq.coupeBas > 0 ? eq.coupeBas : F_MIN), y: yCoupe(), couleur: '#8E88A6' },
    ...BANDES_EQ.map((b) => ({ cle: b.cle, x: xDe(b.f), y: yDe(eq[b.cle] ?? 0), couleur: b.couleur })),
  ];

  // La courbe de l'EQ ne change que quand on règle : on la garde en mémoire (le spectre, lui, est redessiné 60 fois par seconde)
  let courbeMemo = { cle: '', freqs: null, db: null };
  const courbe = (N) => {
    const cle = JSON.stringify([eq, N]);
    if (courbeMemo.cle !== cle) {
      const freqs = new Float32Array(N);
      for (let i = 0; i < N; i++) freqs[i] = F_MIN * Math.exp((i / (N - 1)) * logRange);
      courbeMemo = { cle, freqs, db: courbeEq({ ...eq, actif: true }, freqs) };
    }
    return courbeMemo;
  };

  let donnees = null;
  /** Le son en direct : un relief rempli derrière la courbe (graves à gauche, aigus à droite). */
  function dessinerSpectre(c, analyseur) {
    const n = analyseur.frequencyBinCount;
    if (!donnees || donnees.length !== n) donnees = new Float32Array(n);
    analyseur.getFloatFrequencyData(donnees);
    const sr = analyseur.context.sampleRate;
    const largeurCase = sr / analyseur.fftSize;
    const bas = h - BAS, plage = bas - HAUT;
    const yNiveau = (db) => bas - Math.max(0, Math.min(1, (db - SPECTRE_MIN) / (SPECTRE_MAX - SPECTRE_MIN))) * plage;
    // Le niveau à une fréquence : entre deux cases (graves), on interpole ; sinon on prend le plus fort de la colonne
    const niveau = (f0, f1) => {
      const a = f0 / largeurCase, b = f1 / largeurCase;
      if (Math.floor(b) <= Math.floor(a) + 1) {
        const i = Math.min(n - 2, Math.floor(a)), t = a - i;
        return donnees[i] * (1 - t) + donnees[i + 1] * t;
      }
      let max = -Infinity;
      for (let i = Math.ceil(a); i <= Math.min(n - 1, Math.floor(b)); i++) if (donnees[i] > max) max = donnees[i];
      return max;
    };
    const PAS = 2;
    c.beginPath();
    c.moveTo(GAUCHE, bas);
    for (let x = GAUCHE; x <= w - DROITE; x += PAS) c.lineTo(x, yNiveau(niveau(fDe(x), fDe(x + PAS))));
    c.lineTo(w - DROITE, bas);
    c.closePath();
    const degrade = c.createLinearGradient(0, HAUT, 0, bas);
    degrade.addColorStop(0, `${couleur}88`);
    degrade.addColorStop(1, `${couleur}10`);
    c.fillStyle = degrade;
    c.fill();
    c.strokeStyle = `${couleur}cc`;
    c.lineWidth = 1;
    c.stroke();
  }

  function dessiner() {
    if (!canvas.isConnected) return;
    const dpr = window.devicePixelRatio || 1;
    w = canvas.clientWidth; h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    c.font = '10px Inter, sans-serif';

    // Quadrillage : lignes de dB et de fréquences
    for (const g of [-12, -6, 0, 6, 12]) {
      c.strokeStyle = g === 0 ? '#3A3550' : '#252236';
      c.beginPath(); c.moveTo(GAUCHE, yDe(g)); c.lineTo(w - DROITE, yDe(g)); c.stroke();
      c.fillStyle = '#6E6884';
      if (g !== 0) c.fillText(`${g > 0 ? '+' : ''}${g}`, GAUCHE + 2, yDe(g) - 2);
    }
    for (const [f, nom] of [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']]) {
      c.strokeStyle = '#252236';
      c.beginPath(); c.moveTo(xDe(f), HAUT); c.lineTo(xDe(f), h - BAS); c.stroke();
      c.fillStyle = '#6E6884';
      c.fillText(nom, xDe(f) - 6, h - BAS + 12);
    }

    // Le son en direct (s'il joue), derrière la courbe
    const analyseur = spectre();
    if (analyseur) {
      dessinerSpectre(c, analyseur);
      c.fillStyle = couleur;
      c.fillText('● son en direct', w - DROITE - 78, HAUT + 10);
    } else {
      c.fillStyle = '#6E6884';
      c.fillText('Lance la lecture pour voir le son', w - DROITE - 170, HAUT + 10);
    }

    // La courbe (calculée avec les vrais filtres)
    const N = Math.max(60, Math.floor(w / 3));
    const { freqs, db } = courbe(N);
    const chemin = () => {
      c.beginPath();
      for (let i = 0; i < N; i++) {
        const y = yDe(Math.max(-GAIN_MAX, Math.min(GAIN_MAX, db[i])));
        if (i === 0) c.moveTo(xDe(freqs[i]), y); else c.lineTo(xDe(freqs[i]), y);
      }
    };
    c.globalAlpha = eq.actif ? 1 : 0.35;
    chemin();
    c.lineTo(xDe(F_MAX), yDe(0)); c.lineTo(xDe(F_MIN), yDe(0)); c.closePath();
    c.fillStyle = 'rgba(167,139,250,0.18)'; c.fill();
    chemin();
    c.strokeStyle = '#A78BFA'; c.lineWidth = 2; c.stroke();

    // Les points
    for (const pt of points()) {
      const coupe = pt.cle === 'coupeBas';
      const actif = coupe ? eq.coupeBas > 0 : (eq[pt.cle] ?? 0) !== 0;
      c.beginPath(); c.arc(pt.x, pt.y, coupe ? 6 : 7, 0, Math.PI * 2);
      c.fillStyle = actif ? pt.couleur : '#1B1829'; c.fill();
      c.lineWidth = 2; c.strokeStyle = pt.couleur; c.stroke();
    }
    // Étiquette du coupe-bas
    c.fillStyle = '#8E88A6';
    c.fillText(eq.coupeBas > 0 ? `Coupe-bas ${eq.coupeBas} Hz` : 'Coupe-bas (glisse le point →)', GAUCHE + 22, h - 9);
    c.globalAlpha = 1;
  }

  /* ---------- 3. Les curseurs ---------- */
  const curseurs = document.createElement('div');
  curseurs.className = 'eq-curseurs';
  const reglagesDe = {};
  const entrees = {};
  const valeursTexte = {};

  /** Écrit une valeur dans l'état (sans historique à chaque pixel : voir reglageDirect). */
  const reglageDe = (cle, nom) => {
    reglagesDe[cle] ??= reglageDirect(`Égaliseur (${nom})`, (p, v) => {
      const fx = acces(p);
      if (fx) { fx[cle] = v; fx.actif = true; }
    });
    return reglagesDe[cle];
  };
  const afficher = (cle) => {
    const v = eq[cle] ?? 0;
    entrees[cle].value = v;
    valeursTexte[cle].textContent = cle === 'coupeBas' ? formatHz(v) : formatDb(v);
  };
  const synchro = () => { for (const c of CLES) afficher(c); eq.actif = true; dessiner(); };

  const ajouterCurseur = (cle, nom, min, max, pas, aide, couleur) => {
    const l = document.createElement('label');
    l.className = 'eq-curseur';
    l.dataset.aide = aide;
    const n = document.createElement('span');
    n.className = 'eq-nom';
    n.textContent = nom;
    n.style.color = couleur;
    const e = document.createElement('input');
    Object.assign(e, { type: 'range', min, max, step: pas, value: eq[cle] ?? 0 });
    e.setAttribute('aria-label', `Égaliseur : ${nom}`);
    const v = document.createElement('span');
    v.className = 'eq-valeur';
    entrees[cle] = e; valeursTexte[cle] = v;
    let enCours = false;
    const r = reglageDe(cle, nom);
    e.addEventListener('input', () => {
      if (!enCours) { enCours = true; r.debut(); }
      eq[cle] = Number(e.value);
      r.change(eq[cle]);
      synchro();
    });
    e.addEventListener('change', () => { enCours = false; r.fin(); });
    e.addEventListener('dblclick', () => { r.debut(); eq[cle] = 0; r.change(0); r.fin(); synchro(); });
    l.append(n, e, v);
    curseurs.appendChild(l);
  };
  ajouterCurseur('coupeBas', 'Coupe-bas', 0, COUPE_BAS.max, 5, 'Coupe les sons plus graves que cette fréquence (souffle, bruits de pas). 0 = éteint. Pour une voix : 80 à 120 Hz.', '#8E88A6');
  for (const b of BANDES_EQ) ajouterCurseur(b.cle, b.nom, -GAIN_MAX, GAIN_MAX, 0.5, b.aide, b.couleur);
  racine.appendChild(curseurs);
  for (const c of CLES) afficher(c);

  /* ---------- Souris : attraper un point et le glisser ---------- */
  let attrape = null;
  const pointSous = (x, y) => {
    let meilleur = null, dist = 16;
    for (const pt of points()) {
      const d = Math.hypot(pt.x - x, pt.y - y);
      if (d < dist) { dist = d; meilleur = pt; }
    }
    return meilleur;
  };
  const position = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  canvas.addEventListener('pointerdown', (e) => {
    const [x, y] = position(e);
    const pt = pointSous(x, y);
    if (!pt) return;
    attrape = pt.cle;
    canvas.setPointerCapture(e.pointerId);
    const nom = attrape === 'coupeBas' ? 'Coupe-bas' : BANDES_EQ.find((b) => b.cle === attrape).nom;
    reglageDe(attrape, nom).debut();
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    const [x, y] = position(e);
    if (!attrape) { canvas.style.cursor = pointSous(x, y) ? (pointSous(x, y).cle === 'coupeBas' ? 'ew-resize' : 'ns-resize') : 'default'; return; }
    let v;
    if (attrape === 'coupeBas') {
      const f = fDe(x);
      v = f < F_MIN * 1.3 ? 0 : Math.round(Math.min(COUPE_BAS.max, f) / 5) * 5; // tout à gauche = éteint
    } else {
      v = arrondi(Math.max(-GAIN_MAX, Math.min(GAIN_MAX, gDe(y))));
    }
    if (v === eq[attrape]) return;
    eq[attrape] = v;
    reglagesDe[attrape].change(v);
    synchro();
  });
  const lacher = () => {
    if (!attrape) return;
    reglagesDe[attrape].fin();
    attrape = null;
  };
  canvas.addEventListener('pointerup', lacher);
  canvas.addEventListener('pointercancel', lacher);
  canvas.addEventListener('dblclick', (e) => {
    const [x, y] = position(e);
    const pt = pointSous(x, y);
    if (!pt) return;
    const nom = pt.cle === 'coupeBas' ? 'Coupe-bas' : BANDES_EQ.find((b) => b.cle === pt.cle).nom;
    const r = reglageDe(pt.cle, nom);
    r.debut(); eq[pt.cle] = 0; r.change(0); r.fin();
    synchro();
  });

  // Le canvas n'a une taille qu'une fois affiché : on dessine alors, et à chaque changement de taille
  requestAnimationFrame(dessiner);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(dessiner).observe(zone);

  // Animation du son en direct : on redessine à chaque image tant que quelque chose joue,
  // une dernière fois quand ça s'arrête, et on s'arrête quand l'égaliseur quitte l'écran
  let enDirect = false, dejaAffiche = false;
  const creation = performance.now();
  const animer = () => {
    if (canvas.isConnected) {
      dejaAffiche = true;
      const maintenant = Boolean(spectre());
      if (maintenant || maintenant !== enDirect) dessiner();
      enDirect = maintenant;
    } else if (dejaAffiche || performance.now() - creation > 2000) {
      return; // l'égaliseur a quitté l'écran (ou n'y est jamais arrivé) : fin de l'animation
    }
    requestAnimationFrame(animer);
  };
  requestAnimationFrame(animer);
  return racine;
}
