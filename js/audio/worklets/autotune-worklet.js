/* =====================================================================
   autotune-worklet.js — l'autotune EN DIRECT, pour le retour casque
   ---------------------------------------------------------------------
   Pendant l'enregistrement, on veut s'entendre déjà autotuné (ça aide à
   chanter "avec" l'effet). Mais en direct, on n'a que quelques
   millisecondes : impossible d'utiliser la méthode précise (psola.js).
   On utilise donc une méthode plus simple et plus rapide :

   1. DÉTECTION : toutes les 256 échantillons (~5 ms), on mesure la
      hauteur sur les 43 derniers ms (méthode YIN simplifiée, sur une
      version ralentie à ~12 kHz). Parmi tous les "creux" trouvés, on
      préfère le plus net, et on se méfie des sauts d'une octave d'une
      mesure à l'autre (les erreurs d'octave font des "couacs").
   2. CORRECTION : la note la plus proche dans la gamme, atteinte plus
      ou moins vite (réglage "vitesse"). Avec "flex", on laisse passer ce
      qui est déjà presque juste et les glissés (voir dsp/autotune.js).
      Comme dans dsp/autotune.js : on ne change de note visée que si la
      voix est nettement plus près d'une autre (pas de gargouillis entre
      deux notes), et une consonne ne remet pas la correction à zéro.
   3. DÉCALAGE : un "décaleur à deux têtes de lecture". On relit le son
      dans une mémoire tampon un peu plus vite (note plus aiguë) ou plus
      lentement (plus grave). Quand une tête arrive au bout, l'autre
      prend le relais en fondu : on n'entend pas la coupure.
      Amélioration "synchrone" : l'écart entre les deux têtes est un
      nombre ENTIER de vibrations de la voix. Pendant le fondu, les deux
      têtes lisent donc des cycles "en phase" : pas d'effet de
      chorus / de son qui "bat" (le défaut classique de ce décaleur).

   4. VOCODEUR EN DIRECT (si l'effet Vocodeur est allumé sur la piste) :
      version "temps réel" de dsp/vocodeur.js. Au lieu de la FFT, on
      utilise 20 filtres "passe-bande" pour la voix et 20 pour le synthé ;
      un "suiveur d'enveloppe" mesure en continu l'énergie de chaque
      bande de la voix et la donne à la même bande du synthé. Les aigus
      de la vraie voix passent en plus pendant les consonnes ("s", "ch")
      pour que les paroles restent compréhensibles.

   IMPORTANT : l'ENREGISTREMENT reste sans effet. Ce que tu entends ici
   est juste pour ton confort ; l'autotune "après coup", plus propre,
   est appliqué sur la prise ensuite.

   RETARD : au plus ~12,5 ms + 0,3 ms (jamais plus qu'avant). Avec une
   voix assez aiguë, la fenêtre synchrone est un peu plus courte : le
   retard baisse un peu.
   ===================================================================== */

const GAMMES = { majeur: [0, 2, 4, 5, 7, 9, 11], mineur: [0, 2, 3, 5, 7, 8, 10], chromatique: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const TAILLE = 8192;          // mémoire tampon circulaire (puissance de 2)
const MASQUE = TAILLE - 1;
const HYSTERESIS = 0.2;       // demi-ton (même valeur que dsp/autotune.js)
const TROU_NOUVELLE_PHRASE = 0.08; // s

function aimanter(midi, racine, mode) {
  const base = Math.round(midi);
  const gamme = GAMMES[mode] ?? GAMMES.mineur;
  let meilleur = base, ecartMin = Infinity;
  for (let n = base - 2; n <= base + 2; n++) {
    if (!gamme.includes((((n - racine) % 12) + 12) % 12)) continue;
    const e = Math.abs(n - midi);
    if (e < ecartMin) { ecartMin = e; meilleur = n; }
  }
  return meilleur;
}

/** Monte (ou descend) de N notes dans la gamme (pour le style "Chœur" du vocodeur). */
function decalerDegres(n, degres, racine, mode) {
  const gamme = GAMMES[mode] ?? GAMMES.mineur;
  let x = aimanter(n, racine, mode);
  const pas = degres > 0 ? 1 : -1;
  for (let restants = Math.abs(degres); restants > 0;) {
    x += pas;
    if (gamme.includes((((x - racine) % 12) + 12) % 12)) restants--;
  }
  return x;
}

/** Un filtre biquad (formules de R. Bristow-Johnson) : passe-bande ou passe-haut. */
function creerPasseBande(f, q) {
  const w = (2 * Math.PI * f) / sampleRate;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return { b0: alpha / a0, b1: 0, b2: -alpha / a0, a1: (-2 * Math.cos(w)) / a0, a2: (1 - alpha) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}
function creerPasseHaut(f, q) {
  const w = (2 * Math.PI * f) / sampleRate;
  const alpha = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  const a0 = 1 + alpha;
  return { b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: (-2 * c) / a0, a2: (1 - alpha) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}
function filtrer(f, x) {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
  return y;
}

/** Dent de scie "polyBLEP" : le saut est adouci (pas de sifflements parasites dans les aigus). */
function polyBlep(t, dt) {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

/** Le vocodeur temps réel. */
class VocodeurDirect {
  constructor() {
    const NB = 20;
    this.bandesVoix = [];
    this.bandesSynthe = [];
    for (let b = 0; b < NB; b++) {
      const f = 120 * Math.pow(8000 / 120, b / (NB - 1));
      this.bandesVoix.push(creerPasseBande(f, 4.5));
      this.bandesSynthe.push(creerPasseBande(f, 4.5));
    }
    this.envVoix = new Float32Array(NB);
    this.envSynthe = new Float32Array(NB);
    this.attaque = 1 - Math.exp(-1 / (0.001 * sampleRate));
    this.relache = 1 - Math.exp(-1 / (0.015 * sampleRate));
    this.aigus = creerPasseHaut(4500, 0.7);  // les aigus de la vraie voix (consonnes)
    this.oscillateurs = [];   // [{ f, phase, volume }]
    this.voise = 0;
    this.noteTenue = -1;
    this.graine = 777;
  }

  /** Nouvelle note détectée (MIDI), ou 0 si aucune. */
  suivreNote(midi, reglages, racine, mode, demiTons) {
    if (midi <= 0) return;
    const note = aimanter(midi, racine, mode);
    const cle = `${note}|${reglages.style}|${demiTons}`;
    if (cle === this.noteTenue) return;
    this.noteTenue = cle;
    const notes = reglages.style === 'choeur'
      ? [[note, 1], [decalerDegres(note, -2, racine, mode), 0.8], [decalerDegres(note, -4, racine, mode), 0.75], [note - 12, 0.55]]
      : reglages.style === 'aigu'
        // « Aigu » : la note + tierce et quinte AU-DESSUS + l'octave du dessus (même chose que vocodeur.js)
        ? [[note, 1], [decalerDegres(note, 2, racine, mode), 0.8], [decalerDegres(note, 4, racine, mode), 0.75], [note + 12, 0.5]]
        : reglages.style === 'grave' ? [[note - 12, 1], [note - 24, 0.7]] : [[note, 1]];
    const anciens = this.oscillateurs;
    this.oscillateurs = notes.map(([n, v], i) => ({
      f: 440 * Math.pow(2, (n + demiTons - 69) / 12), phase: anciens[i]?.phase ?? Math.random(), volume: v * 0.5,
    }));
  }

  traiter(x, voisee, valeur) {
    this.voise += ((voisee ? 1 : 0) - this.voise) * 0.002;
    // Le synthé : dents de scie adoucies (polyBLEP)
    let porteuse = 0;
    for (const o of this.oscillateurs) {
      const dt = o.f / sampleRate;
      o.phase += dt;
      if (o.phase >= 1) o.phase -= 1;
      porteuse += (2 * o.phase - 1 - polyBlep(o.phase, dt)) * o.volume;
    }
    this.graine = (this.graine * 16807) % 2147483647;
    porteuse += ((this.graine / 2147483647) * 2 - 1) * (0.03 + (1 - this.voise) * 0.4);

    let sortie = 0;
    for (let b = 0; b < this.bandesVoix.length; b++) {
      const v = Math.abs(filtrer(this.bandesVoix[b], x));
      const c = filtrer(this.bandesSynthe[b], porteuse);
      const ac = Math.abs(c);
      this.envVoix[b] += (v - this.envVoix[b]) * (v > this.envVoix[b] ? this.attaque : this.relache);
      this.envSynthe[b] += (ac - this.envSynthe[b]) * (ac > this.envSynthe[b] ? this.attaque : this.relache);
      // Gain plafonné : une bande où le synthé n'a presque rien ne doit pas souffler fort
      sortie += c * Math.min(30, this.envVoix[b] / (this.envSynthe[b] + 1e-4));
    }
    // Les aigus de la vraie voix : un peu pendant les voyelles, beaucoup pendant les consonnes
    const aigus = filtrer(this.aigus, x) * (0.3 + 0.7 * (1 - this.voise));
    const m = Math.max(0, Math.min(1, valeur / 100));
    return x * Math.cos((m * Math.PI) / 2) + Math.max(-1, Math.min(1, sortie * 0.6 + aigus)) * Math.sin((m * Math.PI) / 2);
  }
}

const lisse = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** FLEX : copie de la classe Flex de dsp/autotune.js (un worklet vit à part). */
class Flex {
  constructor() { this.reinitialiser(); }
  reinitialiser() { this.centre = null; this.mouvement = 0; }
  poids(flex, midi, dt, versNote) {
    const f = Math.max(0, Math.min(1, (flex ?? 0) / 100));
    if (f <= 0) return 1;
    if (this.centre === null) this.centre = midi;
    const avant = this.centre;
    this.centre += (midi - this.centre) * (1 - Math.exp(-dt / 0.08));
    const vitesse = Math.abs(this.centre - avant) / dt;
    this.mouvement += (vitesse - this.mouvement) * (1 - Math.exp(-dt / 0.05));
    const seuil = 0.45 * f;
    const tolerance = lisse(seuil * 0.4, seuil, Math.abs(versNote(this.centre) - this.centre));
    const tenue = 1 - f * lisse(3, 12, this.mouvement);
    return tolerance * tenue;
  }
}

class Autotune extends AudioWorkletProcessor {
  constructor() {
    super();
    this.reglages = { racine: 0, mode: 'mineur', vitesse: 50, intensite: 100, flex: 0, actif: false, vocodeur: null, demiTons: 0 };
    this.vocodeur = new VocodeurDirect();
    this.noteDetectee = 0;
    this.port.onmessage = (e) => Object.assign(this.reglages, e.data);
    this.tampon = new Float32Array(TAILLE);
    this.ecriture = 0;
    this.compteur = 0;
    // Détection
    this.facteur = Math.max(1, Math.round(sampleRate / 12000));
    this.fs = sampleRate / this.facteur;
    this.tauMin = Math.floor(this.fs / 1000);
    this.tauMax = Math.ceil(this.fs / 70);
    this.W = this.tauMax + 32;
    this.petit = new Float32Array(this.W + this.tauMax + 2);
    this.d = new Float32Array(this.tauMax + 2);
    this.fPrecedente = 0;
    // Correction
    this.correction = 0;  // en demi-tons
    this.flex = new Flex();
    this.noteVisee = null;
    this.trou = 1;        // durée sans note (s)
    this.ratio = 1;
    // Décaleur : deux têtes de lecture. Chaque tête a un retard "d" (en échantillons) qui
    // glisse entre "bas" et "haut". Fenêtre maximale ~25 ms : elle fixe le RETARD du retour
    // casque (environ une demi-fenêtre, ~12 ms).
    this.Lmax = Math.round(sampleRate * 0.025);
    this.marge = 16;      // la tête de lecture reste au moins 16 échantillons derrière l'écriture (0,3 ms)
    this.periode = 0;     // période de la voix (échantillons), 0 = inconnue
    const L = this.Lmax;
    this.tetes = [
      { d: this.marge + L / 2, bas: this.marge, haut: this.marge + L },
      { d: this.marge, bas: this.marge, haut: this.marge + L },
    ];
  }

  /** Hauteur (Hz) des dernières ~43 ms, ou 0 si pas de note claire. */
  detecter() {
    const { facteur, petit, d, W, tauMin, tauMax } = this;
    const n = petit.length;
    // Version ralentie : moyenne de "facteur" échantillons (filtre simple contre les faux aigus)
    let energie = 0;
    for (let i = 0; i < n; i++) {
      let s = 0;
      const base = this.ecriture - (n - i) * facteur;
      for (let k = 0; k < facteur; k++) s += this.tampon[(base + k) & MASQUE];
      petit[i] = s / facteur;
      energie += petit[i] * petit[i];
    }
    if (Math.sqrt(energie / n) < 0.004) return 0; // silence
    let cumul = 0;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      let somme = 0;
      for (let j = 0; j < W; j++) { const e = petit[j] - petit[j + tau]; somme += e * e; }
      cumul += somme;
      d[tau] = cumul > 0 ? (somme * tau) / cumul : 1;
    }
    // Tous les creux nets ; on garde le meilleur "coût" :
    //   profondeur + petite pénalité par octave plus grave que le 1er creux (idée de pYIN)
    //   + pénalité si on saute d'une octave par rapport à la mesure précédente.
    let meilleurCout = Infinity, meilleurF = 0, premier = 0;
    for (let tau = Math.max(2, tauMin); tau <= tauMax; tau++) {
      if (!(d[tau] < 0.2 && d[tau] < d[tau - 1] && d[tau] <= d[tau + 1])) continue;
      const a = d[tau - 1], b = d[tau], c = d[tau + 1];
      const den = a - 2 * b + c;
      const p = tau + (den > 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))) : 0);
      if (!premier) premier = p;
      const f = this.fs / p;
      let cout = b + 0.04 * Math.log2(p / premier);
      if (this.fPrecedente > 0) {
        const saut = Math.abs(12 * Math.log2(f / this.fPrecedente));
        if (Math.abs(saut - 12) < 1.5 || Math.abs(saut - 24) < 1.5) cout += 0.08;
      }
      if (cout < meilleurCout) { meilleurCout = cout; meilleurF = f; }
    }
    if (meilleurCout > 0.17) meilleurF = 0;
    this.fPrecedente = meilleurF;
    return meilleurF;
  }

  /** Lit la mémoire tampon "retard" échantillons en arrière (avec interpolation). */
  lire(retard) {
    const position = this.ecriture - retard;
    const i = Math.floor(position);
    const f = position - i;
    return this.tampon[i & MASQUE] * (1 - f) + this.tampon[(i + 1) & MASQUE] * f;
  }

  /** Une tête arrive au bout de sa course : elle repart à une demi-fenêtre de l'autre (gain nul à ce moment). */
  relancer(tete, autre) {
    // Demi-fenêtre = un nombre entier de périodes de la voix (≤ 12,5 ms), sinon 12,5 ms
    const demiMax = this.Lmax / 2;
    const demi = this.periode > 0 && this.periode <= demiMax ? this.periode * Math.floor(demiMax / this.periode) : demiMax;
    // On vise "l'autre tête ± une demi-fenêtre" (les deux lisent alors des cycles en phase),
    // mais toujours DANS la fenêtre [marge, marge + 2 × demi] : le retard ne peut pas grimper.
    if (this.ratio > 1) {
      // Lecture plus rapide : le retard diminue. On part d'en haut et on descend jusqu'à la marge.
      tete.d = Math.min(autre.d + demi, this.marge + 2 * demi);
      tete.haut = tete.d;
      tete.bas = this.marge;
    } else {
      // Lecture plus lente : le retard augmente. On part d'en bas et on monte jusqu'en haut.
      tete.d = Math.max(this.marge, Math.min(autre.d - demi, this.marge + demi));
      tete.bas = tete.d;
      tete.haut = this.marge + 2 * demi;
    }
  }

  process(entrees, sorties) {
    const entree = entrees[0]?.[0];
    const sortie = sorties[0][0];
    if (!sortie) return true;
    const r = this.reglages;
    const dtMesure = 256 / sampleRate;
    for (let i = 0; i < sortie.length; i++) {
      const x = entree ? entree[i] : 0;
      this.tampon[this.ecriture & MASQUE] = x;
      this.ecriture++;

      const vocodeur = r.vocodeur?.actif;
      // 1 et 2. Toutes les 256 échantillons : nouvelle mesure et nouvelle correction
      if (++this.compteur >= 256) {
        this.compteur = 0;
        const f = r.actif || vocodeur ? this.detecter() : 0;
        this.noteDetectee = f > 0 ? 69 + 12 * Math.log2(f / 440) : 0;
        this.periode = f > 0 ? sampleRate / f : 0;
        if (vocodeur) this.vocodeur.suivreNote(this.noteDetectee, r.vocodeur, r.racine, r.mode, r.demiTons || 0);
        if (f > 0 && r.actif) {
          // Après une vraie pause : nouvelle phrase, on repart de zéro
          if (this.trou > TROU_NOUVELLE_PHRASE) { this.correction = 0; this.flex.reinitialiser(); this.noteVisee = null; }
          this.trou = 0;
          const midi = this.noteDetectee;
          const versNote = (m) => aimanter(m, r.racine, r.mode);
          // Hystérésis : on ne change de note visée que si la voix est nettement plus près d'une autre
          const proche = versNote(midi);
          if (this.noteVisee === null || (Math.abs(midi - this.noteVisee) - Math.abs(midi - proche) > HYSTERESIS) || Math.abs(midi - this.noteVisee) > 1.5) this.noteVisee = proche;
          const voulue = (this.noteVisee - midi) * this.flex.poids(r.flex, midi, dtMesure, versNote);
          // Vitesse : 100 = saut immédiat, 0 = rejoint la note en ~250 ms
          const tau = 0.2 * Math.pow(1 - r.vitesse / 100, 3); // même courbe que dsp/autotune.js
          const alpha = tau > 0 ? 1 - Math.exp(-dtMesure / tau) : 1;
          this.correction += (voulue - this.correction) * alpha;
        } else {
          this.trou += dtMesure;
          // Petite consonne : on garde la correction. Vraie pause : on relâche doucement.
          if (this.trou > TROU_NOUVELLE_PHRASE) { this.correction *= 0.9; this.flex.reinitialiser(); }
        }
        this.ratio = Math.pow(2, (this.correction * r.intensite / 100) / 12);
      }

      if (!r.actif) { sortie[i] = vocodeur ? this.vocodeur.traiter(x, this.noteDetectee > 0, r.vocodeur.valeur) : x; continue; }

      // 3. Deux têtes de lecture en fondu croisé.
      //    Le retard change de (1 − ratio) échantillon à chaque échantillon :
      //    ratio > 1 → le retard diminue → on relit plus vite → note plus aiguë.
      const [t1, t2] = this.tetes;
      const glisse = 1 - this.ratio;
      t1.d += glisse; t2.d += glisse;
      if (t1.d < t1.bas || t1.d > t1.haut) this.relancer(t1, t2);
      if (t2.d < t2.bas || t2.d > t2.haut) this.relancer(t2, t1);
      // Fondu : 0 aux bords de la course, 1 au milieu
      const s1 = Math.sin((Math.PI * (t1.d - t1.bas)) / Math.max(1, t1.haut - t1.bas));
      const s2 = Math.sin((Math.PI * (t2.d - t2.bas)) / Math.max(1, t2.haut - t2.bas));
      const g1 = s1 * s1, g2 = s2 * s2;
      const y = (this.lire(t1.d) * g1 + this.lire(t2.d) * g2) / Math.max(0.5, g1 + g2);
      sortie[i] = vocodeur ? this.vocodeur.traiter(y, this.noteDetectee > 0, r.vocodeur.valeur) : y;
    }
    return true;
  }
}

registerProcessor('karter-autotune', Autotune);
