/* =====================================================================
   effets-pro.js — brancher les effets "pro" (worklets/effets-worklet.js)
   ---------------------------------------------------------------------
   Le compresseur et la réverb plaque tournent dans un "AudioWorklet" :
   un petit programme qu'il faut d'abord charger dans chaque moteur audio
   (celui de la lecture, puis un nouveau à chaque export).

   Tant que ce n'est pas chargé (les toutes premières millisecondes, ou un
   navigateur trop ancien), KARTER utilise les effets intégrés du
   navigateur : le son marche toujours, juste un peu moins bien.
   ===================================================================== */

const charges = new WeakMap(); // moteur audio → Promise<boolean> (true = effets pro prêts)
const prets = new WeakSet();

/** Charge les effets pro dans un moteur audio (une seule fois par moteur). */
export function preparerEffets(ctx) {
  if (!charges.has(ctx)) {
    const promesse = ctx.audioWorklet
      ? ctx.audioWorklet.addModule(new URL('./worklets/effets-worklet.js', import.meta.url))
        .then(() => { prets.add(ctx); return true; })
        .catch((erreur) => { console.warn('Effets pro indisponibles, effets du navigateur utilisés :', erreur); return false; })
      : Promise.resolve(false);
    charges.set(ctx, promesse);
  }
  return charges.get(ctx);
}

export function effetsPrets(ctx) {
  return prets.has(ctx);
}

/**
 * Un compresseur. Il a les mêmes réglages que celui du navigateur
 * (threshold, ratio, knee, attack, release) : le reste du code ne voit pas
 * la différence. En plus : "opto" (relâche qui s'adapte, pour le type Doux).
 */
export function creerCompresseur(ctx) {
  if (!effetsPrets(ctx)) return ctx.createDynamicsCompressor();
  const noeud = new AudioWorkletNode(ctx, 'karter-compresseur');
  for (const nom of ['threshold', 'ratio', 'knee', 'attack', 'release', 'opto']) noeud[nom] = noeud.parameters.get(nom);
  noeud.sansRetard = true; // contrairement à celui du navigateur (6 ms)
  return noeud;
}

/**
 * Une réverb plaque (Dattorro), ou null si les effets pro ne sont pas prêts.
 * @param {{ taille, rt60, amorti, bande, predelai, niveau }} reglages
 */
export function creerReverbPlaque(ctx, reglages) {
  if (!effetsPrets(ctx)) return null;
  return new AudioWorkletNode(ctx, 'karter-reverb', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: reglages,
  });
}

/**
 * Le limiteur "mur de briques" du mastering : plus rien ne dépasse le plafond.
 * Il retarde le son de 3 ms (il "voit" les pics arriver). Secours : celui du navigateur.
 * Réglage : limiteur.plafond (amplitude, 1 = 0 dB), limiteur.relache (s).
 */
export function creerLimiteur(ctx) {
  if (!effetsPrets(ctx)) {
    const n = ctx.createDynamicsCompressor();
    n.knee.value = 0; n.attack.value = 0.001; n.release.value = 0.06; n.ratio.value = 20;
    n.secours = true;
    return n;
  }
  const n = new AudioWorkletNode(ctx, 'karter-limiteur', { outputChannelCount: [2] });
  n.plafond = n.parameters.get('plafond');
  n.relache = n.parameters.get('relache');
  return n;
}
