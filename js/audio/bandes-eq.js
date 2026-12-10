/* =====================================================================
   bandes-eq.js — la définition de l'égaliseur de chaque piste
   ---------------------------------------------------------------------
   Un égaliseur (EQ) change le volume de certaines fréquences seulement :
   on baisse les graves "boueux", on monte la présence pour mieux
   comprendre les mots, etc.

   L'égaliseur d'une piste a 6 réglages, de gauche (graves) à droite
   (aigus) sur l'écran :
     - COUPE-BAS : coupe tout ce qui est plus grave qu'une fréquence
       (souffle du micro, bruits de pas, "pops"). 0 = éteint.
     - GRAVES   : le corps de la voix (étagère : monte/baisse tout le bas)
     - CORPS    : le bas des médiums (trop = voix "dans une boîte" / boueuse)
     - MÉDIUMS  : le milieu de la voix
     - PRÉSENCE : l'intelligibilité, les consonnes (4 kHz)
     - AIGUS    : la brillance, l'air (étagère : monte/baisse tout le haut)

   Ce fichier sert à DEUX endroits, pour que l'écran et le son soient
   toujours d'accord :
     - graphe.js : crée les vrais filtres audio ;
     - ui/egaliseur.js : dessine la courbe et calcule sa forme.
   ===================================================================== */

/** Les 5 bandes réglables en dB (de -12 à +12). */
export const BANDES_EQ = [
  { cle: 'graves', nom: 'Graves', type: 'lowshelf', f: 200, q: 0.7071, couleur: '#F5A35C',
    aide: 'Le corps de la voix. Trop = voix boueuse, pas assez = voix fine.' },
  { cle: 'corps', nom: 'Corps', type: 'peaking', f: 450, q: 1, couleur: '#F472B6',
    aide: 'Le bas des médiums. Baisse-le si la voix sonne « dans une boîte » ou étouffée.' },
  { cle: 'mediums', nom: 'Médiums', type: 'peaking', f: 1500, q: 0.8, couleur: '#A78BFA',
    aide: 'Le milieu de la voix. Trop = son nasillard, pas assez = voix lointaine.' },
  { cle: 'presence', nom: 'Présence', type: 'peaking', f: 4000, q: 1, couleur: '#5EC4F0',
    aide: 'Les consonnes : monte-la pour mieux comprendre les paroles et faire passer la voix devant l\'instru.' },
  { cle: 'aigus', nom: 'Aigus', type: 'highshelf', f: 6000, q: 0.7071, couleur: '#5CD6A5',
    aide: 'La brillance et l\'« air ». Trop = voix agressive, qui siffle.' },
];

/** Le coupe-bas : de 20 à 300 Hz (0 = éteint). */
export const COUPE_BAS = { min: 20, max: 300, defaut: 80 };

/** Plage de l'écran de l'égaliseur. */
export const F_MIN = 20;
export const F_MAX = 20000;
export const GAIN_MAX = 12;

/** Valeur d'une bande (0 si le réglage n'existe pas encore : vieux projets). */
export const gainBande = (eq, cle) => (eq.actif ? (eq[cle] ?? 0) : 0);

/** Fréquence du coupe-bas réellement appliquée (10 Hz = pratiquement inaudible = "éteint"). */
export const frequenceCoupeBas = (eq) => (eq.actif && eq.coupeBas > 0 ? eq.coupeBas : 10);

let contexteCalcul = null;

/**
 * La courbe de l'égaliseur : combien de dB chaque fréquence reçoit au total.
 * @param {object} eq  { actif, coupeBas, graves, corps, mediums, presence, aigus }
 * @param {Float32Array} frequences  les fréquences à mesurer (Hz)
 * @returns {Float32Array}  gain en dB pour chaque fréquence
 */
export function courbeEq(eq, frequences) {
  contexteCalcul ??= new OfflineAudioContext(1, 1, 48000); // un contexte "pour du calcul" : ne fait aucun bruit
  const total = new Float32Array(frequences.length);
  const magnitude = new Float32Array(frequences.length);
  const phase = new Float32Array(frequences.length);
  const filtres = [];
  const coupe = contexteCalcul.createBiquadFilter();
  coupe.type = 'highpass';
  coupe.frequency.value = frequenceCoupeBas({ ...eq, actif: true });
  coupe.Q.value = 0.7071;
  filtres.push(coupe);
  for (const b of BANDES_EQ) {
    const f = contexteCalcul.createBiquadFilter();
    f.type = b.type;
    f.frequency.value = b.f;
    f.Q.value = b.q;
    f.gain.value = eq[b.cle] ?? 0;
    filtres.push(f);
  }
  for (const f of filtres) {
    f.getFrequencyResponse(frequences, magnitude, phase);
    for (let i = 0; i < total.length; i++) total[i] += 20 * Math.log10(Math.max(1e-6, magnitude[i]));
  }
  return total;
}
