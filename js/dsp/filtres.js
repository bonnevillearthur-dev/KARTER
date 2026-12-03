/* =====================================================================
   filtres.js — filtres audio "à la main" (pour le worker de calcul)
   ---------------------------------------------------------------------
   Dans le navigateur, on a des filtres tout faits (BiquadFilterNode),
   mais ils ne marchent qu'en temps réel. Pour les calculs "hors ligne"
   (nettoyage, analyse…), on a besoin des mêmes filtres en pur JavaScript.

   Un "biquad" est le filtre de base de l'audio : passe-bas (garde les
   graves), passe-haut (garde les aigus)…
   ===================================================================== */

/** Calcule les coefficients d'un filtre biquad (formules classiques de R. Bristow-Johnson). */
function coefficients(type, frequence, sampleRate, q = Math.SQRT1_2) {
  const w0 = (2 * Math.PI * frequence) / sampleRate;
  const alpha = Math.sin(w0) / (2 * q);
  const cosw = Math.cos(w0);
  let b0, b1, b2;
  if (type === 'passe-bas') {
    b0 = (1 - cosw) / 2; b1 = 1 - cosw; b2 = (1 - cosw) / 2;
  } else {
    b0 = (1 + cosw) / 2; b1 = -(1 + cosw); b2 = (1 + cosw) / 2;
  }
  const a0 = 1 + alpha;
  return {
    b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
    a1: (-2 * cosw) / a0, a2: (1 - alpha) / a0,
  };
}

/**
 * Applique un filtre biquad à un signal et renvoie un nouveau signal.
 * @param {Float32Array} signal
 * @param {'passe-bas'|'passe-haut'} type
 */
export function filtrer(signal, type, frequence, sampleRate, q) {
  const { b0, b1, b2, a1, a2 } = coefficients(type, frequence, sampleRate, q);
  const sortie = new Float32Array(signal.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < signal.length; i++) {
    const x = signal[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    sortie[i] = y;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
  }
  return sortie;
}

/**
 * Même filtre, mais SANS décalage dans le temps ("phase nulle") : on filtre
 * une fois dans un sens, puis une fois à l'envers. Possible seulement hors
 * ligne (il faut connaître la suite du son). Indispensable quand on veut
 * soustraire la partie filtrée du son d'origine (dé-esseur) : sinon les
 * deux ne sont plus alignés et la soustraction ajouterait au lieu d'enlever.
 */
export function filtrerPhaseNulle(signal, type, frequence, sampleRate, q) {
  const aller = filtrer(signal, type, frequence, sampleRate, q);
  aller.reverse();
  const retour = filtrer(aller, type, frequence, sampleRate, q);
  return retour.reverse();
}

/**
 * Réduit la fréquence d'échantillonnage (garde 1 échantillon sur "facteur").
 * On filtre d'abord les aigus pour éviter les "faux sons" (repliement).
 * Utile pour accélérer les analyses : la hauteur d'une voix n'a pas besoin des aigus.
 */
export function souschantillonner(signal, facteur, sampleRate) {
  if (facteur <= 1) return signal;
  const coupure = (sampleRate / facteur) * 0.45;
  let filtre = filtrer(signal, 'passe-bas', coupure, sampleRate);
  filtre = filtrer(filtre, 'passe-bas', coupure, sampleRate);
  const sortie = new Float32Array(Math.floor(signal.length / facteur));
  for (let i = 0; i < sortie.length; i++) sortie[i] = filtre[i * facteur];
  return sortie;
}

/** Mélange tous les canaux (gauche, droite…) en un seul (mono). */
export function versMono(canaux) {
  if (canaux.length === 1) return canaux[0];
  const n = canaux[0].length;
  const mono = new Float32Array(n);
  for (const canal of canaux) {
    for (let i = 0; i < n; i++) mono[i] += canal[i] / canaux.length;
  }
  return mono;
}
