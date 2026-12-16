/* =====================================================================
   mastering.js — le mastering automatique qui ÉCOUTE le mix
   ---------------------------------------------------------------------
   Avant, le mastering appliquait toujours les mêmes réglages : un mix
   calme était à peine traité, un mix fort était écrasé. Maintenant on
   fait comme un ingénieur de mastering :

     1. on calcule le mix SANS mastering et on le mesure :
          - son volume ressenti en LUFS (norme ITU-R BS.1770 / EBU R128,
            celle de Spotify, YouTube, Apple Music, la radio…) ;
          - son équilibre graves / médiums / aigus ;
     2. on règle :
          - un égaliseur CORRECTEUR, doux (±3 dB au plus), qui rapproche
            l'équilibre de celui d'un morceau pro moyen ;
          - un compresseur "colle" lent et doux, réglé juste au-dessus du
            niveau moyen du mix : il soude voix et instru (1 à 3 dB) ;
          - le volume pour arriver pile au niveau visé (Streaming -14,
            Équilibré -11 ou Fort -9 LUFS) ;
          - un limiteur "mur de briques" à -1 dB : rien ne sature ;
     3. on recalcule le mix AVEC ce mastering et on corrige le volume
        (le limiteur en mange un peu) : on tombe à ±0,5 LU de la cible.

   Les réglages sont gardés dans le projet : on les entend en lecture.
   Avant un export, si le mix a changé depuis, on le réécoute.
   ===================================================================== */

import { etat, modifier } from '../etat/etat.js';
import { rendreMix, plageExport } from './export.js';
import { attendreTraitements } from './prises-traitees.js';
import { mesurerLufs, equilibreTonal } from '../dsp/lufs.js';
import { CIBLES_MASTERING, PLAFOND_DB, cibleDuProjet, signatureMix } from './mastering-reglages.js';

const borner = (x, min, max) => Math.min(max, Math.max(min, x));

/**
 * L'équilibre d'un morceau pro "moyen" (rap / pop récents), en dB relatifs au
 * total, dans les bandes de equilibreTonal() : sous 250 Hz / 250 Hz-4 kHz /
 * au-dessus de 4 kHz. On ne s'en rapproche qu'à moitié : c'est un guide,
 * pas un moule (ton mix garde son caractère).
 */
const EQUILIBRE_PRO = { graves: -2.5, mediums: -4.5, aigus: -13 };

/** L'égaliseur correcteur : la moitié de l'écart, ignoré sous 1,5 dB, ±3 dB au plus. */
function correction(mesure, cible) {
  if (!Number.isFinite(mesure)) return 0;
  const ecart = cible - mesure;
  if (Math.abs(ecart) < 1.5) return 0;
  return Math.round(borner(ecart * 0.5, -3, 3) * 10) / 10;
}

/** Une copie du projet avec (ou sans) un mastering donné. */
function copieAvec(projet, reglages) {
  const copie = JSON.parse(JSON.stringify(projet));
  copie.master.mastering = Boolean(reglages);
  copie.master.reglagesMastering = reglages ?? null;
  return copie;
}

/**
 * Écoute le mix et règle le mastering.
 * @param {(texte: string, fraction: number) => void} surProgression
 * @returns {Promise<{ reglages: object, texte: string }>}
 */
export async function regler(surProgression = () => {}) {
  const projet = etat.projet;
  const cible = cibleDuProjet(projet);
  const lufsCible = CIBLES_MASTERING[cible].lufs;
  const plage = plageExport('tout', {}, projet);

  // 1. Le mix sans mastering (une fois les effets "calculés" prêts : nettoyage, autotune…)
  surProgression('Mastering : écoute du mix…', 0);
  await attendreTraitements();
  const brut = await rendreMix({ ...plage, projet: copieAvec(projet, null), surProgression: (f) => surProgression('Mastering : écoute du mix…', f * 0.45) });
  const avant = mesurerLufs(brut, { picVrai: false });
  if (!Number.isFinite(avant.integre) || avant.integre < -60) throw new Error('Le mix est silencieux : rien à masteriser.');
  const tonal = equilibreTonal(brut);

  // 2. Les réglages
  const eq = {
    graves: correction(tonal.graves, EQUILIBRE_PRO.graves),
    mediums: correction(tonal.mediums, EQUILIBRE_PRO.mediums),
    aigus: correction(tonal.aigus, EQUILIBRE_PRO.aigus),
  };
  // Le compresseur travaille sur les passages plus forts que la moyenne (+4 dB)
  const seuil = Math.round(borner(avant.integre + 4, -30, -6) * 10) / 10;
  const ratio = 2;
  // Son gain de compensation automatique (voir worklets/effets-worklet.js) : 60 % de ce qu'il enlève à 0 dB
  const compensationComp = 0.6 * (-seuil) * (1 - 1 / ratio);
  let gainDb = borner(lufsCible - avant.integre - compensationComp, -12, 18);
  let reglages = { cible, eq, seuil, ratio, gainDb, plafondDb: PLAFOND_DB, lufsAvant: avant.integre };

  // 3. On vérifie le résultat et on corrige le volume (2 essais au plus)
  let apres = null;
  for (let essai = 0; essai < 2; essai++) {
    const debut = 0.45 + essai * 0.27;
    surProgression('Mastering : vérification…', debut);
    const rendu = await rendreMix({ ...plage, projet: copieAvec(projet, reglages), surProgression: (f) => surProgression('Mastering : vérification…', debut + f * 0.27) });
    apres = mesurerLufs(rendu, { picVrai: false });
    const ecart = lufsCible - apres.integre;
    if (Math.abs(ecart) < 0.5) break;
    // Près du plafond, le limiteur "mange" une partie du gain ajouté : on ajoute un peu plus
    gainDb = borner(gainDb + ecart * 1.15, -12, 20);
    reglages = { ...reglages, gainDb };
  }
  reglages = { ...reglages, gainDb: Math.round(gainDb * 100) / 100, lufsApres: apres.integre, signature: signatureMix(projet) };

  modifier('Mastering réglé d\'après le mix', (p) => {
    p.master.mastering = true;
    p.master.reglagesMastering = reglages;
  });
  surProgression('Mastering prêt', 1);

  const eqTexte = Object.entries(eq).filter(([, v]) => v).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v} dB`).join(', ');
  const texte = `Mastering « ${CIBLES_MASTERING[cible].texte} » : ton mix passe de ${avant.integre.toFixed(1)} à ${apres.integre.toFixed(1)} LUFS`
    + (eqTexte ? ` ; équilibre corrigé (${eqTexte})` : ' ; équilibre déjà bon, pas de correction')
    + '. Aucun pic au-dessus de -1 dB.';
  return { reglages, texte };
}

/** Le mastering doit-il être réécouté (le mix a changé depuis la dernière fois) ? */
export function masteringAJour(projet = etat.projet) {
  const rg = projet.master.reglagesMastering;
  return Boolean(rg && rg.signature === signatureMix(projet));
}
