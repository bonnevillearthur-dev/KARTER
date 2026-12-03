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
      ou moins vite (réglage "vitesse").
   3. DÉCALAGE : un "décaleur à deux têtes de lecture". On relit le son
      dans une mémoire tampon un peu plus vite (note plus aiguë) ou plus
      lentement (plus grave). Quand une tête arrive au bout, l'autre
      prend le relais en fondu : on n'entend pas la coupure.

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

class Autotune extends AudioWorkletProcessor {
  constructor() {
    super();
    this.reglages = { racine: 0, mode: 'mineur', vitesse: 50, intensite: 100, actif: false };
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
    this.ratio = 1;
    // Décaleur : longueur de la fenêtre de relecture (~35 ms)
    this.L = Math.round(sampleRate * 0.035);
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

      // 1 et 2. Toutes les 256 échantillons : nouvelle mesure et nouvelle correction
      if (++this.compteur >= 256) {
        this.compteur = 0;
        const f = r.actif ? this.detecter() : 0;
        if (f > 0) {
          const midi = 69 + 12 * Math.log2(f / 440);
          const voulue = aimanter(midi, r.racine, r.mode) - midi;
          // Vitesse : 100 = saut immédiat, 0 = rejoint la note en ~250 ms
          const tau = 0.25 * Math.pow(1 - r.vitesse / 100, 2);
          const alpha = tau > 0 ? 1 - Math.exp(-(256 / sampleRate) / tau) : 1;
          this.correction += (voulue - this.correction) * alpha;
        } else {
          this.correction *= 0.9; // pas de note : on relâche doucement
        }
        this.ratio = Math.pow(2, (this.correction * r.intensite / 100) / 12);
      }

      if (!r.actif) { sortie[i] = x; continue; }

      // 3. Deux têtes de lecture décalées d'une demi-fenêtre, en fondu croisé
      //    Le retard change de (1 − ratio) échantillon à chaque échantillon :
      //    ratio > 1 → le retard diminue → on relit plus vite → note plus aiguë.
      this.phase += (1 - this.ratio) / this.L;
      this.phase -= Math.floor(this.phase);
      const p2 = (this.phase + 0.5) % 1;
      const retard1 = 64 + this.phase * this.L;
      const retard2 = 64 + p2 * this.L;
      const g1 = Math.sin(Math.PI * this.phase);  // fondu : 0 aux bords, 1 au milieu
      const g2 = Math.sin(Math.PI * p2);
      sortie[i] = (this.lire(retard1) * g1 * g1 + this.lire(retard2) * g2 * g2);
    }
    return true;
  }
}

registerProcessor('karter-autotune', Autotune);
