/* =====================================================================
   niveau-prises.js — le "niveau d'entrée automatique" des prises
   ---------------------------------------------------------------------
   Le problème : si ta voix est enregistrée trop bas (ou trop fort), les
   effets réagissent mal. Le compresseur, par exemple, ne se déclenche
   qu'au-dessus d'un certain niveau : sur une voix très faible, il ne fait
   presque rien. Et le volume de la piste ne suffit plus à la placer
   au-dessus de l'instru.

   La solution des ingénieurs du son ("gain staging") : on ramène chaque
   prise à un niveau standard AVANT les effets. On mesure ta voix (le
   niveau de ses passages forts, par tranches de 50 ms) et on calcule le
   gain qui l'amène à NIVEAU_CIBLE. Chaque prise a son propre gain : deux
   prises enregistrées à des niveaux différents sonnent pareil (pratique
   pour la "Meilleure prise" qui mélange des passages de plusieurs prises).

   Le son enregistré n'est jamais modifié : le gain s'applique à l'écoute
   et à l'export (graphe.js). Les anciens projets gardent leur son
   (l'option y est éteinte), les nouvelles pistes l'ont allumée.
   ===================================================================== */

/** Le niveau visé pour la voix (passages forts, en dB) : celui d'une prise bien réglée. */
export const NIVEAU_CIBLE = -14;
const GAIN_MIN_DB = -12;
const GAIN_MAX_DB = 24;

const cache = new WeakMap(); // AudioBuffer → { voixDb, gainDb }

/** Le niveau des passages forts de la voix (90e percentile des tranches de 50 ms, en dB). */
export function niveauVoix(buffer) {
  if (!cache.has(buffer)) {
    const d = buffer.getChannelData(0);
    const n = Math.max(1, Math.round(buffer.sampleRate * 0.05));
    const niveaux = [];
    for (let debut = 0; debut + n <= d.length; debut += n) {
      let s = 0;
      for (let i = debut; i < debut + n; i++) s += d[i] * d[i];
      const db = 10 * Math.log10(s / n + 1e-12);
      if (db > -70) niveaux.push(db); // les silences ne comptent pas
    }
    niveaux.sort((a, b) => a - b);
    const voixDb = niveaux.length ? niveaux[Math.floor(0.9 * (niveaux.length - 1))] : NIVEAU_CIBLE;
    const gainDb = Math.min(GAIN_MAX_DB, Math.max(GAIN_MIN_DB, NIVEAU_CIBLE - voixDb));
    cache.set(buffer, { voixDb, gainDb });
  }
  return cache.get(buffer);
}

/** Le gain (multiplicateur) à appliquer à une prise : 1 si l'option est éteinte. */
export function gainNiveau(piste, buffer) {
  if (!piste?.niveauAuto || !buffer) return 1;
  return Math.pow(10, niveauVoix(buffer).gainDb / 20);
}
