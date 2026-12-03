/* =====================================================================
   forme-onde.js — dessiner la forme d'onde d'un son
   ---------------------------------------------------------------------
   Un son de 3 minutes contient ~8 millions d'échantillons : impossible
   de tous les dessiner. On prépare donc un "résumé" : pour chaque bloc
   de 256 échantillons, on garde seulement le plus fort (le "pic").
   On dessine ensuite une barre verticale par pixel.
   ===================================================================== */

const TAILLE_BLOC = 256;
const resumes = new WeakMap(); // AudioBuffer → résumé (calculé une seule fois par son)

function resume(buffer) {
  if (resumes.has(buffer)) return resumes.get(buffer);
  const nbBlocs = Math.ceil(buffer.length / TAILLE_BLOC);
  const pics = new Float32Array(nbBlocs);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const donnees = buffer.getChannelData(c);
    for (let b = 0; b < nbBlocs; b++) {
      let max = pics[b];
      const fin = Math.min(donnees.length, (b + 1) * TAILLE_BLOC);
      for (let i = b * TAILLE_BLOC; i < fin; i++) {
        const v = Math.abs(donnees[i]);
        if (v > max) max = v;
      }
      pics[b] = max;
    }
  }
  resumes.set(buffer, pics);
  return pics;
}

/**
 * Dessine un morceau de son dans un canvas.
 * @param {HTMLCanvasElement} canvas
 * @param {AudioBuffer} buffer
 * @param {number} debut  début du morceau dans le son (secondes)
 * @param {number} duree  durée du morceau (secondes)
 * @param {string} couleur
 */
export function dessinerFormeOnde(canvas, buffer, debut, duree, couleur) {
  const largeur = Math.max(1, Math.min(8192, Math.round(canvas.clientWidth || 100)));
  const hauteur = Math.max(1, Math.round(canvas.clientHeight || 40));
  canvas.width = largeur;
  canvas.height = hauteur;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, largeur, hauteur);
  if (!buffer) return;

  const pics = resume(buffer);
  const blocsParSeconde = buffer.sampleRate / TAILLE_BLOC;
  const premierBloc = debut * blocsParSeconde;
  const blocsParPixel = (duree * blocsParSeconde) / largeur;
  // On agrandit un peu les sons faibles pour qu'ils restent visibles
  let max = 0.05;
  for (let i = Math.floor(premierBloc); i < Math.min(pics.length, premierBloc + duree * blocsParSeconde); i++) max = Math.max(max, pics[i]);
  const echelle = Math.min(4, 0.95 / max);

  ctx.fillStyle = couleur;
  const milieu = hauteur / 2;
  for (let x = 0; x < largeur; x++) {
    const a = Math.floor(premierBloc + x * blocsParPixel);
    const b = Math.max(a + 1, Math.floor(premierBloc + (x + 1) * blocsParPixel));
    let pic = 0;
    for (let i = a; i < b && i < pics.length; i++) if (pics[i] > pic) pic = pics[i];
    const h = Math.max(1, pic * echelle * milieu);
    ctx.fillRect(x, milieu - h, 1, h * 2);
  }
}
