/* =====================================================================
   effets-worklet.js — les effets "pro" de KARTER (calculés échantillon
   par échantillon, dans le fil audio du navigateur)
   ---------------------------------------------------------------------
   Deux effets, écrits d'après des méthodes publiées et libres d'emploi :

   1. COMPRESSEUR ("karter-compresseur")
      D'après l'article de référence de D. Giannoulis, M. Massberg et
      J. D. Reiss, « Digital Dynamic Range Compressor Design — A Tutorial
      and Analysis » (Journal of the Audio Engineering Society, 2012),
      la base de la plupart des compresseurs gratuits :
        - mesure du niveau en décibels, courbe avec "genou" doux ;
        - détecteur "lissé découplé" : attaque et relâche indépendantes,
          sans pompage bizarre ;
        - le détecteur n'écoute pas les basses (filtre à 90 Hz) : un
          "pop" ou une respiration grave ne fait pas plonger la voix ;
        - mode "opto" (type Doux) : plus il a compressé, plus il relâche
          lentement, comme les vieux compresseurs à cellule lumineuse ;
        - AUCUN retard ajouté (le compresseur du navigateur retarde le
          son de 6 ms, ce qui s'entend dans le retour casque).
      Mêmes réglages que le compresseur du navigateur (threshold, ratio,
      knee, attack, release) et même gain de compensation automatique,
      pour qu'il le remplace sans rien changer au reste.

   2. RÉVERB PLAQUE ("karter-reverb")
      L'algorithme de J. Dattorro, « Effect Design, Part 1: Reverberator
      and Other Filters » (Journal of the AES, 1997) : la réverb à
      "plaque" des studios, dense et douce, utilisée dans d'innombrables
      effets gratuits. 4 diffuseurs à l'entrée, puis une boucle en "8"
      avec deux lignes de retard modulées : la queue ne "sonne" pas
      métallique. Taille, durée, couleur et pré-délai changent selon le
      type de pièce.
   ===================================================================== */

/* ---------------------------- Compresseur ---------------------------- */

class Compresseur extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'threshold', defaultValue: -24, minValue: -100, maxValue: 0, automationRate: 'k-rate' },
      { name: 'ratio', defaultValue: 4, minValue: 1, maxValue: 20, automationRate: 'k-rate' },
      { name: 'knee', defaultValue: 6, minValue: 0, maxValue: 40, automationRate: 'k-rate' },
      { name: 'attack', defaultValue: 0.005, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'release', defaultValue: 0.15, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'opto', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.yL = 0;  // réduction de gain lissée (dB, positive)
    this.y1 = 0;  // étage intermédiaire du détecteur
    // Filtre passe-haut du détecteur (Butterworth 90 Hz, 2e ordre)
    const w = 2 * Math.PI * 90 / sampleRate;
    const cos = Math.cos(w), alpha = Math.sin(w) / Math.SQRT2;
    const a0 = 1 + alpha;
    this.hp = { b0: (1 + cos) / 2 / a0, b1: -(1 + cos) / a0, b2: (1 + cos) / 2 / a0, a1: -2 * cos / a0, a2: (1 - alpha) / a0 };
    this.hpEtat = [0, 0, 0, 0];
  }

  /** La courbe : combien de dB enlever pour un niveau xG (dB). */
  static reduction(xG, T, R, W) {
    if (2 * (xG - T) < -W) return 0;
    if (W > 0 && 2 * Math.abs(xG - T) <= W) {
      const d = xG - T + W / 2;
      return -((1 / R - 1) * d * d) / (2 * W);
    }
    return (xG - T) * (1 - 1 / R);
  }

  process(entrees, sorties, p) {
    const entree = entrees[0];
    const sortie = sorties[0];
    if (!entree || entree.length === 0) return true;
    const T = p.threshold[0], R = Math.max(1, p.ratio[0]), W = p.knee[0];
    const opto = p.opto[0] > 0.5;
    // Le gain est recalculé toutes les 16 échantillons (0,3 ms) puis glissé en douceur
    // d'un échantillon à l'autre : même son, 5 fois moins de calcul.
    const PAS = 16;
    const aA = Math.exp(-PAS / (Math.max(0.0001, p.attack[0]) * sampleRate));
    const relBase = Math.max(0.005, p.release[0]);
    // Gain de compensation automatique, comme le compresseur du navigateur :
    // 60 % de ce qu'il enlèverait à un son à 0 dB
    const makeup = 0.6 * Compresseur.reduction(0, T, R, W);
    const { b0, b1, b2, a1, a2 } = this.hp;
    const h = this.hpEtat;
    let x1 = h[0], x2 = h[1], y1f = h[2], y2f = h[3];
    const n = entree[0].length;
    const e0 = entree[0], e1 = entree.length > 1 ? entree[1] : null;
    let g = this.g ?? 1;
    for (let debut = 0; debut < n; debut += PAS) {
      const fin = Math.min(n, debut + PAS);
      // Détecteur : la voix (moyenne des canaux), sans les basses ; on garde le plus fort du petit bloc
      let crete = 0;
      for (let i = debut; i < fin; i++) {
        const xs = e1 ? (e0[i] + e1[i]) * 0.5 : e0[i];
        const y = b0 * xs + b1 * x1 + b2 * x2 - a1 * y1f - a2 * y2f;
        x2 = x1; x1 = xs; y2f = y1f; y1f = y;
        const a = y < 0 ? -y : y;
        if (a > crete) crete = a;
      }
      const xG = 20 * Math.log10(crete + 1e-9);
      const xL = Compresseur.reduction(xG, T, R, W);
      // Relâche : plus lente quand il a beaucoup compressé (opto)
      const rel = opto ? relBase * (1 + this.yL / 6) : relBase;
      const aR = Math.exp(-PAS / (rel * sampleRate));
      this.y1 = Math.max(xL, aR * this.y1 + (1 - aR) * xL);
      this.yL = aA * this.yL + (1 - aA) * this.y1;
      const cible = Math.pow(10, (makeup - this.yL) / 20);
      const pas = (cible - g) / (fin - debut);
      for (let c = 0; c < sortie.length; c++) {
        const ent = entree[c] ?? e0, sor = sortie[c];
        let gc = g;
        for (let i = debut; i < fin; i++) { gc += pas; sor[i] = ent[i] * gc; }
      }
      g = cible;
    }
    this.g = g;
    // "Anti-dénormaux" : on remet à zéro ce qui est infime
    if (Math.abs(y1f) < 1e-20) { y1f = 0; y2f = 0; }
    h[0] = x1; h[1] = x2; h[2] = y1f; h[3] = y2f;
    return true;
  }
}
registerProcessor('karter-compresseur', Compresseur);

/* ---------------------------- Réverb plaque ---------------------------- */

/**
 * Une ligne de retard rapide : tampon de taille "puissance de 2" (on remplace
 * le calcul du reste de la division par un simple masque binaire).
 */
function ligne(longueur) {
  let taille = 2;
  while (taille < longueur + 4) taille *= 2;
  return { t: new Float32Array(taille), m: taille - 1, pos: 0, L: Math.round(longueur) };
}

class ReverbPlaque extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions ?? {};
    const taille = o.taille ?? 0.8;
    const k = (sampleRate / 29761) * taille; // longueurs de l'article (à 29 761 Hz) → notre fréquence
    const L = (n) => Math.max(2, Math.round(n * k));
    this.pre = ligne(Math.max(2, Math.round((o.predelai ?? 0.01) * sampleRate)));
    this.bande = o.bande ?? 0.75;          // couleur de l'entrée (1 = brillant)
    this.amorti = o.amorti ?? 0.4;         // les aigus s'éteignent plus vite (0 = brillant)
    // 4 diffuseurs d'entrée (passe-tout)
    this.diff = [ligne(L(142)), ligne(L(107)), ligne(L(379)), ligne(L(277))];
    this.gDiff = [0.75, 0.75, 0.625, 0.625];
    // Durée : on règle la "décroissance" pour que le son baisse de 60 dB en "rt60" secondes
    // (un tour complet de la boucle traverse 4 fois la décroissance)
    const boucle = (672 + 4453 + 1800 + 3720 + 908 + 4217 + 2656 + 3163) * k / sampleRate;
    this.decroissance = Math.min(0.97, Math.pow(10, (-3 * boucle) / (4 * (o.rt60 ?? 1.5))));
    this.excursion = 16 * (sampleRate / 29761);
    // La boucle : à gauche passe-tout modulé → retard → amorti → passe-tout → retard, pareil à droite
    this.apG = ligne(L(672) + this.excursion + 2); this.longApG = L(672);
    this.dG1 = ligne(L(4453)); this.apG2 = ligne(L(1800)); this.dG2 = ligne(L(3720));
    this.apD = ligne(L(908) + this.excursion + 2); this.longApD = L(908);
    this.dD1 = ligne(L(4217)); this.apD2 = ligne(L(2656)); this.dD2 = ligne(L(3163));
    this.lpEntree = 0; this.lpG = 0; this.lpD = 0;
    this.retourG = 0; this.retourD = 0;
    this.phase = 0;
    this.pasPhase = (2 * Math.PI * 0.9) / sampleRate; // modulation lente (0,9 Hz)
    this.niveau = o.niveau ?? 0.6;
    // Points de lecture de la sortie (article, tableau 2), mis à l'échelle
    const T = (n) => Math.round(n * k);
    this.prisesG = [[this.dD1, T(266), 1], [this.dD1, T(2974), 1], [this.apD2, T(1913), -1], [this.dD2, T(1996), 1],
      [this.dG1, T(1990), -1], [this.apG2, T(187), -1], [this.dG2, T(1066), -1]];
    this.prisesD = [[this.dG1, T(353), 1], [this.dG1, T(3627), 1], [this.apG2, T(1228), -1], [this.dG2, T(2673), 1],
      [this.dD1, T(2111), -1], [this.apD2, T(335), -1], [this.dD2, T(121), -1]];
  }

  process(entrees, sorties) {
    const entree = entrees[0];
    const sortie = sorties[0];
    const n = sortie[0].length;
    const sG = sortie[0], sD = sortie[1] ?? sortie[0];
    const dec = this.decroissance, am = this.amorti, bw = this.bande;
    const canaux = entree ? entree.length : 0;
    const pre = this.pre, diff = this.diff, gDiff = this.gDiff;
    const apG = this.apG, dG1 = this.dG1, apG2 = this.apG2, dG2 = this.dG2;
    const apD = this.apD, dD1 = this.dD1, apD2 = this.apD2, dD2 = this.dD2;
    const prisesG = this.prisesG, prisesD = this.prisesD;

    // Lire la valeur écrite il y a d échantillons (entier), puis écrire
    const lire = (l, d) => l.t[(l.pos - 1 - d) & l.m];
    const ecrire = (l, v) => { l.t[l.pos] = v; l.pos = (l.pos + 1) & l.m; };
    // Passe-tout : y = v + g·w, w = x − g·v (v = sortie de la ligne de longueur d)
    const passeTout = (l, x, g, d) => {
      const v = l.t[(l.pos - d) & l.m];
      const w = x - g * v;
      l.t[l.pos] = w; l.pos = (l.pos + 1) & l.m;
      return v + g * w;
    };
    // Même chose avec une longueur fractionnaire (lecture interpolée) pour la modulation
    const passeToutModule = (l, x, g, d) => {
      const i = Math.floor(d), f = d - i;
      const a = l.t[(l.pos - i) & l.m], b = l.t[(l.pos - i - 1) & l.m];
      const v = a + (b - a) * f;
      const w = x - g * v;
      l.t[l.pos] = w; l.pos = (l.pos + 1) & l.m;
      return v + g * w;
    };

    for (let i = 0; i < n; i++) {
      let x = 0;
      if (canaux === 1) x = entree[0][i];
      else if (canaux > 1) x = (entree[0][i] + entree[1][i]) * 0.5;
      ecrire(pre, x);
      let v = lire(pre, pre.L - 1);
      this.lpEntree += bw * (v - this.lpEntree);
      v = this.lpEntree;
      for (let j = 0; j < 4; j++) v = passeTout(diff[j], v, gDiff[j], diff[j].L);

      // Modulation lente des deux premiers diffuseurs de la boucle
      this.phase += this.pasPhase;
      if (this.phase > 6.283185307179586) this.phase -= 6.283185307179586;
      const m = Math.sin(this.phase) * this.excursion * 0.5;

      // Moitié gauche de la boucle
      let g = passeToutModule(apG, v + this.retourD * dec, -0.7, this.longApG + this.excursion * 0.5 + m);
      ecrire(dG1, g);
      g = lire(dG1, dG1.L - 1);
      this.lpG += (1 - am) * (g - this.lpG);
      g = passeTout(apG2, this.lpG * dec, 0.5, apG2.L);
      ecrire(dG2, g);
      const finG = lire(dG2, dG2.L - 1);

      // Moitié droite
      let d = passeToutModule(apD, v + this.retourG * dec, -0.7, this.longApD + this.excursion * 0.5 - m);
      ecrire(dD1, d);
      d = lire(dD1, dD1.L - 1);
      this.lpD += (1 - am) * (d - this.lpD);
      d = passeTout(apD2, this.lpD * dec, 0.5, apD2.L);
      ecrire(dD2, d);
      const finD = lire(dD2, dD2.L - 1);

      this.retourG = finG;
      this.retourD = finD;

      let yG = 0, yD = 0;
      for (let j = 0; j < 7; j++) { const pr = prisesG[j]; yG += pr[2] * lire(pr[0], pr[1]); }
      for (let j = 0; j < 7; j++) { const pr = prisesD[j]; yD += pr[2] * lire(pr[0], pr[1]); }
      sG[i] = yG * this.niveau;
      if (sD !== sG) sD[i] = yD * this.niveau;
    }
    // Anti-dénormaux
    if (Math.abs(this.lpG) < 1e-20) this.lpG = 0;
    if (Math.abs(this.lpD) < 1e-20) this.lpD = 0;
    return true;
  }
}
registerProcessor('karter-reverb', ReverbPlaque);

/* ---------------------------- Limiteur ---------------------------- */

/*
   3. LIMITEUR "mur de briques" ("karter-limiteur")
      Le dernier maillon du mastering : AUCUN échantillon ne dépasse le
      plafond, sans grésiller. Méthode classique des limiteurs gratuits
      (décrite par exemple par Signalsmith Audio, « Designing a
      brick-wall limiter ») :
        - le son est retardé de 3 ms ("anticipation") ;
        - pour chaque échantillon on calcule le gain nécessaire, on garde
          le plus petit des 3 ms à venir, puis on lisse sur 3 ms : le
          gain descend en douceur AVANT le pic et l'atteint pile ;
        - il remonte ensuite doucement (relâche).
      Il surveille aussi les pics ENTRE deux échantillons ("pic réel",
      true peak) : le lecteur MP3 ou la carte son reconstruit une courbe
      continue qui peut dépasser les échantillons. On calcule ces points
      intermédiaires (à 1/4, 1/2 et 3/4) comme la norme BS.1770 : filtre
      d'interpolation de 12 points (le même que dsp/lufs.js).
*/
const TP_DEMI = 6, TP_TAPS = 12;
/** Les coefficients des 3 points intermédiaires (sinus cardinal fenêtré, comme dsp/lufs.js). */
const TP_COEFS = (() => {
  const c = new Float32Array(3 * TP_TAPS);
  for (let p = 1; p < 4; p++) {
    let somme = 0;
    for (let k = 0; k < TP_TAPS; k++) {
      const t = k - TP_DEMI + 1 - p / 4;
      const v = (Math.sin(Math.PI * t) / (Math.PI * t)) * (0.5 + 0.5 * Math.cos(Math.PI * t / TP_DEMI));
      c[(p - 1) * TP_TAPS + k] = v; somme += v;
    }
    for (let k = 0; k < TP_TAPS; k++) c[(p - 1) * TP_TAPS + k] /= somme;
  }
  return c;
})();
/**
 * Le pic réel autour de l'échantillon h[pos-6] (h : les 12 derniers échantillons, en boucle ;
 * pos : la prochaine case à écrire). "seuil" : en dessous, inutile de calculer.
 */
function picReel(h, pos, seuil) {
  const b = h[(pos + TP_DEMI - 1) % TP_TAPS], c = h[(pos + TP_DEMI) % TP_TAPS];
  let m = Math.max(Math.abs(b), Math.abs(c));
  if (m < seuil) return m;
  for (let p = 0; p < 3 * TP_TAPS; p += TP_TAPS) {
    let v = 0;
    for (let k = 0; k < TP_TAPS; k++) v += TP_COEFS[p + k] * h[(pos + k) % TP_TAPS];
    if (v > m) m = v; else if (-v > m) m = -v;
  }
  return m;
}
class Limiteur extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'plafond', defaultValue: 1, minValue: 0.01, maxValue: 1, automationRate: 'k-rate' }, // en amplitude (1 = 0 dB)
      { name: 'relache', defaultValue: 0.08, minValue: 0.005, maxValue: 2, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.L = Math.max(8, Math.round(0.003 * sampleRate));
    // Retard du son : L échantillons, pour que le gain (minimum puis moyenne sur L) tombe pile sur chaque pic
    // (L - 1 pour l'anticipation, + 6 car le pic réel se mesure avec 6 échantillons d'avance)
    this.R = this.L + 5;
    this.audio = [new Float32Array(this.R), new Float32Array(this.R)];
    this.histG = new Float32Array(TP_TAPS); this.histD = new Float32Array(TP_TAPS); this.posHist = 0;
    this.posAudio = 0;
    this.gainRelache = 1;
    // File "minimum glissant" (indices et valeurs) sur L échantillons
    this.fileIdx = new Int32Array(this.L * 2 + 4);
    this.fileVal = new Float32Array(this.L * 2 + 4);
    this.tete = 0; this.queue = 0; this.n = 0;
    // Moyenne glissante sur L échantillons
    this.boite = new Float32Array(this.L).fill(1);
    this.posBoite = 0;
    this.somme = this.L;
  }

  process(entrees, sorties, p) {
    const entree = entrees[0];
    const sortie = sorties[0];
    const nb = sortie[0].length;
    const plafond = p.plafond[0];
    const aR = Math.exp(-1 / (p.relache[0] * sampleRate));
    const L = this.L, taille = this.fileIdx.length;
    for (let i = 0; i < nb; i++) {
      const g0 = entree?.[0]?.[i] ?? 0;
      const d0 = entree?.[1]?.[i] ?? g0;
      // Pic réel autour d'un échantillon d'il y a 6 échantillons (il faut les voisins des deux côtés)
      this.histG[this.posHist] = g0; this.histD[this.posHist] = d0;
      this.posHist = (this.posHist + 1) % TP_TAPS;
      const seuil = plafond * 0.5;
      const pic = Math.max(picReel(this.histG, this.posHist, seuil), picReel(this.histD, this.posHist, seuil));
      // 1. Gain nécessaire pour cet échantillon, avec une relâche (l'attaque est gérée plus bas)
      const besoin = pic > plafond ? plafond / pic : 1;
      this.gainRelache = besoin < this.gainRelache ? besoin : aR * this.gainRelache + (1 - aR) * besoin;
      // 2. Minimum sur les L derniers échantillons (file monotone)
      const t = this.n++;
      while (this.queue !== this.tete && this.fileVal[(this.queue - 1 + taille) % taille] >= this.gainRelache) this.queue = (this.queue - 1 + taille) % taille;
      this.fileIdx[this.queue] = t; this.fileVal[this.queue] = this.gainRelache; this.queue = (this.queue + 1) % taille;
      while (this.fileIdx[this.tete] <= t - L) this.tete = (this.tete + 1) % taille;
      const minimum = this.fileVal[this.tete];
      // 3. Moyenne sur L échantillons : la descente est douce et finit pile sur le pic
      this.somme += minimum - this.boite[this.posBoite];
      this.boite[this.posBoite] = minimum;
      this.posBoite = (this.posBoite + 1) % L;
      const gain = Math.min(1, this.somme / L);
      // 4. Le son retardé (voir this.R)
      const ancienG = this.audio[0][this.posAudio], ancienD = this.audio[1][this.posAudio];
      this.audio[0][this.posAudio] = g0; this.audio[1][this.posAudio] = d0;
      this.posAudio = (this.posAudio + 1) % this.R;
      sortie[0][i] = ancienG * gain;
      if (sortie[1]) sortie[1][i] = ancienD * gain;
    }
    // La somme glissante accumule des erreurs d'arrondi : on la recalcule de temps en temps
    if (this.n % 48000 < nb) { let s = 0; for (const v of this.boite) s += v; this.somme = s; }
    return true;
  }
}
registerProcessor('karter-limiteur', Limiteur);
