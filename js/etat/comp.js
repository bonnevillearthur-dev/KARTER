/* =====================================================================
   comp.js — la « meilleure prise » : un mélange de plusieurs prises
   ---------------------------------------------------------------------
   Dans un studio, on appelle ça le "comping" : tu as chanté le couplet
   4 fois, la phrase 1 est parfaite dans la prise 2, la phrase 2 dans la
   prise 4… On colle les meilleurs passages bout à bout pour faire UNE
   prise parfaite.

   COMMENT C'EST RANGÉ ?
   La meilleure prise est une prise comme les autres (dans piste.prises),
   avec juste une marque comp: true. Elle n'a PAS de son à elle : ses
   morceaux (clips) sont des fenêtres sur le son des autres prises
   (même bufferId, même offset). Chaque morceau retient de quelle prise
   il vient (clip.source) pour qu'on puisse l'afficher.
   Conséquences :
     - rien n'est recopié : pas de mémoire en plus, la sauvegarde ne change pas ;
     - Annuler / Rétablir marchent tout seuls (c'est du texte dans le projet) ;
     - les effets calculés (nettoyage, autotune…) sont calculés par son
       (bufferId) : les morceaux de la meilleure prise les ont aussi.

   LES RACCORDS (fondus croisés)
   Le lecteur (audio/graphe.js) fait déjà un fondu de 5 ms au début et à
   la fin de chaque morceau. Pour qu'un raccord entre deux prises ne fasse
   ni "clic" ni petit trou, le morceau ajouté déborde de 5 ms de chaque
   côté sur ses voisins : pendant ces 5 ms, l'ancien baisse pendant que
   le nouveau monte. C'est un "fondu croisé". Le morceau retient ce
   débord (clip.debordDebut / clip.debordFin) pour qu'on retrouve
   toujours l'endroit exact du raccord.
   ===================================================================== */

import { nouvelId } from './projet.js';

/** Durée du raccord (s). Doit rester égale au fondu de chaque morceau dans audio/graphe.js. */
// 15 ms de fondu croisé à chaque raccord (graphe.js le fait "à puissance constante" : pas de creux de volume)
export const FONDU = 0.015;

export const NOM_COMP = 'Meilleure prise';

/** Vrai si cette prise est une « meilleure prise » (un mélange d'autres prises). */
export function estComp(prise) {
  return Boolean(prise?.comp);
}

/** Les vraies prises de la piste (celles qui ont été enregistrées), sans la meilleure prise. */
export function prisesSources(piste) {
  return piste.prises.filter((p) => !p.comp);
}

/** La meilleure prise de la piste, ou null si elle n'existe pas encore. */
export function compDe(piste) {
  return piste.prises.find((p) => p.comp) ?? null;
}

/**
 * Renvoie la meilleure prise de la piste (en la créant si besoin) et la rend active.
 * Nouvelle meilleure prise = une copie de la prise écoutée en ce moment : on part de
 * ce qu'on entend, puis on remplace des passages.
 * À appeler DANS modifier(), sur le projet qu'on modifie.
 */
export function obtenirComp(piste) {
  let comp = compDe(piste);
  if (!comp) {
    const base = piste.prises.find((p) => p.id === piste.priseActive) ?? prisesSources(piste)[0] ?? null;
    comp = {
      id: nouvelId('prise'),
      nom: NOM_COMP,
      comp: true,
      // Son "principal" (utilisé par l'analyse des notes et Magie du morceau) : celui de la prise de départ
      bufferId: base?.bufferId ?? base?.clips[0]?.bufferId ?? null,
      notes: null,
      clips: (base?.clips ?? []).map((c) => ({ ...c, id: nouvelId('clip'), source: c.source ?? base.id, nom: c.nom ?? base.nom })),
    };
    piste.prises.push(comp);
  }
  piste.priseActive = comp.id;
  return comp;
}

/** Combien de secondes de son une prise a entre debut et fin (0 = rien du tout à cet endroit). */
export function couverture(prise, debut, fin) {
  let total = 0;
  for (const c of prise.clips) total += Math.max(0, Math.min(fin, c.debut + c.duree) - Math.max(debut, c.debut));
  return total;
}

/**
 * LE GESTE DE BASE : « entre debut et fin, je veux entendre la prise sourceId ».
 * 1. On découpe la meilleure prise : tout ce qui était entre debut et fin s'en va.
 * 2. On y met à la place les morceaux de la prise choisie (avec 5 ms de débord
 *    de chaque côté pour le fondu croisé).
 * À appeler DANS modifier(). Renvoie le nombre de secondes réellement remplies.
 */
export function appliquerPassage(piste, sourceId, debut, fin) {
  const source = piste.prises.find((p) => p.id === sourceId && !p.comp);
  if (!source || fin - debut < 0.02) return 0;
  const comp = obtenirComp(piste);

  // 1. On "troue" la meilleure prise entre debut et fin
  const restants = [];
  for (const c of comp.clips) {
    const finC = c.debut + c.duree;
    if (finC <= debut || c.debut >= fin) { restants.push(c); continue; }
    // (un côté coupé n'a plus de débord : c'est le nouveau morceau qui déborde dessus)
    // (fonduFin / fonduDebut : il s'efface pendant que le nouveau morceau arrive, sur toute la durée du fondu)
    if (c.debut < debut) restants.push({ ...c, duree: debut - c.debut, debordFin: 0, fonduFin: FONDU });
    if (finC > fin) restants.push({ ...c, id: nouvelId('clip'), debut: fin, offset: c.offset + (fin - c.debut), duree: finC - fin, debordDebut: 0, fonduDebut: FONDU });
  }

  // 2. Les morceaux de la prise choisie, débordant de FONDU de chaque côté
  let rempli = 0;
  for (const s of source.clips) {
    const d = Math.max(debut - FONDU, s.debut);
    const f = Math.min(fin + FONDU, s.debut + s.duree);
    if (f - d < 0.02) continue;
    restants.push({
      id: nouvelId('clip'), bufferId: s.bufferId, debut: d, offset: s.offset + (d - s.debut), duree: f - d,
      nom: source.nom, source: source.id,
      debordDebut: Math.max(0, debut - d), debordFin: Math.max(0, f - fin), // le fondu croisé (FONDU)
    });
    rempli += Math.min(f, fin) - Math.max(d, debut);
  }

  // Les tout petits restes (les 5 ms de débord d'un ancien raccord) ne servent plus : on les retire
  comp.clips = restants
    .filter((c) => c.duree > FONDU * 2 && c.duree - (c.debordDebut ?? 0) - (c.debordFin ?? 0) > 0.001)
    .sort((a, b) => a.debut - b.debut);
  return rempli;
}

/** Les vraies limites d'un morceau : sans ses 5 ms de débord sur ses voisins (le fondu croisé). */
export function bornesPassage(clip) {
  return { debut: clip.debut + (clip.debordDebut ?? 0), fin: clip.debut + clip.duree - (clip.debordFin ?? 0) };
}

/** Le passage (entre deux raccords) qui se trouve à l'instant t dans une prise, ou null. */
export function passageSous(prise, t) {
  const sous = prise.clips.filter((c) => t >= c.debut && t < c.debut + c.duree);
  if (!sous.length) return null;
  // Dans un fondu croisé, deux morceaux se chevauchent : on prend celui qui commence le plus tard
  const clip = sous.reduce((a, b) => (b.debut > a.debut ? b : a));
  return { ...bornesPassage(clip), source: clip.source ?? null };
}
