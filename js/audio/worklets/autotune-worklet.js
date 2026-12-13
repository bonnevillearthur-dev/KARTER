/* =====================================================================
   autotune-worklet.js — l'autotune EN DIRECT, pour le retour casque
   ---------------------------------------------------------------------
   Pendant l'enregistrement, on veut s'entendre déjà autotuné (ça aide à
   chanter "avec" l'effet). Mais en direct, on n'a que quelques
   millisecondes : impossible d'utiliser la méthode précise (psola.js).
   On utilise donc une méthode plus simple et plus rapide :

   1. DÉTECTION : toutes les 256 échantillons (~5 ms), on mesure la
      hauteur sur les 43 derniers ms (méthode YIN simplifiée, sur une
      version ralentie à ~12 kHz).
   2. CORRECTION : la note la plus proche dans la gamme, atteinte plus
      ou moins vite (réglage "vitesse"). Avec "flex", on laisse passer ce
      qui est déjà presque juste et les glissés (voir dsp/autotune.js).
   3. DÉCALAGE : un "décaleur à deux têtes de lecture". On relit le son
      dans une mémoire tampon un peu plus vite (note plus aiguë) ou plus
      lentement (plus grave). Quand une tête arrive au bout, l'autre
      prend le relais en fondu : on n'entend pas la coupure.

   4. VOCODEUR EN DIRECT (si l'effet Vocodeur est allumé sur la piste) :
      version "temps réel" de dsp/vocodeur.js. Au lieu de la FFT, on
      utilise 16 filtres "passe-bande" pour la voix et 16 pour le synthé ;
      un "suiveur d'enveloppe" mesure en continu l'énergie de chaque
      bande de la voix et la donne à la même bande du synthé.

   IMPORTANT : l'ENREGISTREMENT reste sans effet. Ce que tu entends ici
   est juste pour ton confort ; l'autotune "après coup", plus propre,
   est appliqué sur la prise ensuite.
   ===================================================================== */

const GAMMES = { majeur: [0, 2, 4, 5, 7, 9, 11], mineur: [0, 2, 3, 5, 7, 8, 10] };
const TAILLE = 8192;          // mémoire tampon circulaire (puissance de 2)
const MASQUE = TAILLE - 1;

function aimanter(midi, racine, mode) {
  const base = Math.round(midi);
  let meilleur = base, ecartMin = Infinity;
  for (let n = base - 2; n <= base + 2; n++) {
    if (!GAMMES[mode].includes((((n - racine) % 12) + 12) % 12)) continue;
    const e = Math.abs(n - midi);
    if (e < ecartMin) { ecartMin = e; meilleur = n; }
  }
  return meilleur;
}

/** Monte (ou descend) de N notes dans la gamme (pour le style "Chœur" du vocodeur). */
function decalerDegres(n, degres, racine, mode) {
  let x = aimanter(n, racine, mode);
  const pas = degres > 0 ? 1 : -1;
  for (let restants = Math.abs(degres); restants > 0;) {
    x += pas;
    if (GAMMES[mode].includes((((x - racine) % 12) + 12) % 12)) restants--;
  }
  return x;
}

/** Un filtre passe-bande (biquad) : ne laisse passer qu'une zone de fréquences. */
function creerPasseBande(f, q) {
  const w = (2 * Math.PI * f) / sampleRate;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return { b0: alpha / a0, a1: (-2 * Math.cos(w)) / a0, a2: (1 - alpha) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}
function filtrer(f, x) {
  const y = f.b0 * (x - f.x2) - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
  return y;
}

/** Le vocodeur temps réel. */
class VocodeurDirect {
  constructor() {
    const NB = 16;
    this.bandesVoix = [];
    this.bandesSynthe = [];
    for (let b = 0; b < NB; b++) {
      const f = 150 * Math.pow(7000 / 150, b / (NB - 1));
      this.bandesVoix.push(creerPasseBande(f, 4));
      this.bandesSynthe.push(creerPasseBande(f, 4));
    }
    this.envVoix = new Float32Array(NB);
    this.envSynthe = new Float32Array(NB);
    this.attaque = 1 - Math.exp(-1 / (0.001 * sampleRate));
    this.relache = 1 - Math.exp(-1 / (0.015 * sampleRate));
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
    // Le synthé : dents de scie (version simple, sans anti-repliement : c'est juste pour le casque)
    let porteuse = 0;
    for (const o of this.oscillateurs) {
      o.phase += o.f / sampleRate;
      if (o.phase >= 1) o.phase -= 1;
      porteuse += (2 * o.phase - 1) * o.volume;
    }
    this.graine = (this.graine * 16807) % 2147483647;
    porteuse += ((this.graine / 2147483647) * 2 - 1) * (0.06 + (1 - this.voise) * 0.5);

    let sortie = 0;
    for (let b = 0; b < this.bandesVoix.length; b++) {
      const v = Math.abs(filtrer(this.bandesVoix[b], x));
      const c = filtrer(this.bandesSynthe[b], porteuse);
      const ac = Math.abs(c);
      this.envVoix[b] += (v - this.envVoix[b]) * (v > this.envVoix[b] ? this.attaque : this.relache);
      this.envSynthe[b] += (ac - this.envSynthe[b]) * (ac > this.envSynthe[b] ? this.attaque : this.relache);
      sortie += c * (this.envVoix[b] / (this.envSynthe[b] + 1e-4));
    }
    const m = Math.max(0, Math.min(1, valeur / 100));
    return x * Math.cos((m * Math.PI) / 2) + Math.max(-1, Math.min(1, sortie * 0.6)) * Math.sin((m * Math.PI) / 2);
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
    this.petit = new Float32Array(this.W + this.tauMax);
    this.d = new Float32Array(this.tauMax + 1);
    // Correction
    this.correction = 0;  // en demi-tons
    this.flex = new Flex();
    this.ratio = 1;
    // Décaleur : longueur de la fenêtre de relecture (~25 ms).
    // C'est elle qui fixe le RETARD du retour casque : on entend la voix avec environ une
    // demi-fenêtre de retard (~12 ms). Plus court = moins de retard, mais elle doit rester plus
    // longue qu'une vibration de la voix la plus grave (≈ 14 ms à 70 Hz), sinon ça grésille.
    this.L = Math.round(sampleRate * 0.025);
    this.marge = 16;      // la tête de lecture reste au moins 16 échantillons derrière l'écriture (0,3 ms)
    this.phase = 0;       // de 0 à 1 : position de la tête 1 dans sa fenêtre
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
    for (let tau = 1; tau <= tauMax; tau++) {
      let somme = 0;
      for (let j = 0; j < W; j++) { const e = petit[j] - petit[j + tau]; somme += e * e; }
      cumul += somme;
      d[tau] = cumul > 0 ? (somme * tau) / cumul : 1;
    }
    for (let tau = tauMin; tau < tauMax; tau++) {
      if (d[tau] < 0.15) {
        while (tau + 1 < tauMax && d[tau + 1] < d[tau]) tau++;
        const a = d[tau - 1], b = d[tau], c = d[tau + 1];
        const den = a - 2 * b + c;
        const p = tau + (den !== 0 ? Math.max(-1, Math.min(1, (a - c) / (2 * den))) : 0);
        return this.fs / p;
      }
    }
    return 0;
  }

  /** Lit la mémoire tampon "retard" échantillons en arrière (avec interpolation). */
  lire(retard) {
    const position = this.ecriture - retard;
    const i = Math.floor(position);
    const f = position - i;
    return this.tampon[i & MASQUE] * (1 - f) + this.tampon[(i + 1) & MASQUE] * f;
  }

  process(entrees, sorties) {
    const entree = entrees[0]?.[0];
    const sortie = sorties[0][0];
    if (!sortie) return true;
    const r = this.reglages;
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
        if (vocodeur) this.vocodeur.suivreNote(this.noteDetectee, r.vocodeur, r.racine, r.mode, r.demiTons || 0);
        if (f > 0 && r.actif) {
          const midi = 69 + 12 * Math.log2(f / 440);
          const versNote = (m) => aimanter(m, r.racine, r.mode);
          const voulue = (versNote(midi) - midi) * this.flex.poids(r.flex, midi, 256 / sampleRate, versNote);
          // Vitesse : 100 = saut immédiat, 0 = rejoint la note en ~250 ms
          const tau = 0.2 * Math.pow(1 - r.vitesse / 100, 3); // même courbe que dsp/autotune.js
          const alpha = tau > 0 ? 1 - Math.exp(-(256 / sampleRate) / tau) : 1;
          this.correction += (voulue - this.correction) * alpha;
        } else {
          this.correction *= 0.9; // pas de note : on relâche doucement
          this.flex.reinitialiser();
        }
        this.ratio = Math.pow(2, (this.correction * r.intensite / 100) / 12);
      }

      if (!r.actif) { sortie[i] = vocodeur ? this.vocodeur.traiter(x, this.noteDetectee > 0, r.vocodeur.valeur) : x; continue; }

      // 3. Deux têtes de lecture décalées d'une demi-fenêtre, en fondu croisé
      //    Le retard change de (1 − ratio) échantillon à chaque échantillon :
      //    ratio > 1 → le retard diminue → on relit plus vite → note plus aiguë.
      this.phase += (1 - this.ratio) / this.L;
      this.phase -= Math.floor(this.phase);
      const p2 = (this.phase + 0.5) % 1;
      const retard1 = this.marge + this.phase * this.L;
      const retard2 = this.marge + p2 * this.L;
      const g1 = Math.sin(Math.PI * this.phase);  // fondu : 0 aux bords, 1 au milieu
      const g2 = Math.sin(Math.PI * p2);
      const y = this.lire(retard1) * g1 * g1 + this.lire(retard2) * g2 * g2;
      sortie[i] = vocodeur ? this.vocodeur.traiter(y, this.noteDetectee > 0, r.vocodeur.valeur) : y;
    }
    return true;
  }
}

registerProcessor('karter-autotune', Autotune);
