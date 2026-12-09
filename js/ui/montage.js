/* =====================================================================
   montage.js — couper, dupliquer, supprimer un morceau de voix
   ---------------------------------------------------------------------
   Un "morceau" (clip) est une fenêtre sur une prise :
       { debut: où il commence sur la timeline,
         offset: à partir d'où on lit dans la prise,
         duree: combien de temps il dure }
   Couper un morceau en deux = créer deux fenêtres côte à côte.
   Le son lui-même n'est jamais abîmé : on peut toujours rallonger.
   ===================================================================== */

import { etat, modifier, selectionner } from '../etat/etat.js';
import { nouvelId, priseActive } from '../etat/projet.js';
import { trouverClip } from './pistes.js';
import { afficherMessage } from './messages.js';

export function actionsMontage(transport) {
  /** Le morceau sélectionné, ou celui sous la tête de lecture sur la piste sélectionnée. */
  function cible() {
    if (etat.selection.clip) {
      const trouve = trouverClip(etat.projet, etat.selection.clip);
      if (trouve) return trouve;
    }
    const piste = etat.projet.pistes.find((p) => p.id === etat.selection.piste);
    const prise = piste && priseActive(piste);
    const t = transport.position();
    const clip = prise?.clips.find((c) => t > c.debut && t < c.debut + c.duree);
    return clip ? { piste, prise, clip } : null;
  }

  return {
    couper() {
      const trouve = cible();
      const t = transport.position();
      if (!trouve || t <= trouve.clip.debut + 0.02 || t >= trouve.clip.debut + trouve.clip.duree - 0.02) {
        afficherMessage('Pour couper : place la tête de lecture au milieu d\'un morceau de voix, sélectionne-le, puis appuie sur C.');
        return;
      }
      const nouveauId = nouvelId('clip');
      modifier('Couper un morceau', (p) => {
        const { prise, clip } = trouverClip(p, trouve.clip.id);
        const avant = t - clip.debut;
        prise.clips.push({ ...clip, id: nouveauId, debut: t, offset: clip.offset + avant, duree: clip.duree - avant });
        clip.duree = avant;
      });
      selectionner({ clip: nouveauId });
    },

    dupliquer() {
      const trouve = cible();
      if (!trouve) { afficherMessage('Sélectionne d\'abord un morceau de voix (clic dessus) pour le dupliquer.'); return; }
      const nouveauId = nouvelId('clip');
      modifier('Dupliquer un morceau', (p) => {
        const { prise, clip } = trouverClip(p, trouve.clip.id);
        prise.clips.push({ ...clip, id: nouveauId, debut: clip.debut + clip.duree });
      });
      selectionner({ clip: nouveauId });
    },

    /**
     * Coupe EN UNE FOIS tous les morceaux de toutes les pistes qui passent sous la
     * tête de lecture (pratique pour séparer couplet et refrain sur toutes les voix).
     */
    couperTout() {
      const t = transport.position();
      const coupables = [];
      for (const piste of etat.projet.pistes) {
        for (const prise of piste.prises) {
          for (const clip of prise.clips) {
            if (t > clip.debut + 0.02 && t < clip.debut + clip.duree - 0.02) coupables.push(clip.id);
          }
        }
      }
      if (!coupables.length) {
        afficherMessage('Rien à couper ici : place la tête de lecture au milieu d\'un morceau de voix.');
        return;
      }
      modifier('Couper tous les morceaux', (p) => {
        for (const id of coupables) {
          const { prise, clip } = trouverClip(p, id);
          const avant = t - clip.debut;
          prise.clips.push({ ...clip, id: nouvelId('clip'), debut: t, offset: clip.offset + avant, duree: clip.duree - avant });
          clip.duree = avant;
        }
      });
      afficherMessage(`${coupables.length} morceau${coupables.length > 1 ? 'x' : ''} coupé${coupables.length > 1 ? 's' : ''} à la tête de lecture.`, 'succes', 2500);
    },

    /**
     * Décale le morceau sélectionné (ou celui sous la tête de lecture) de "delta" secondes.
     * Négatif = plus tôt, positif = plus tard. Jamais avant le début du morceau de musique (0 s).
     */
    decaler(delta) {
      const trouve = cible();
      if (!trouve) { afficherMessage('Sélectionne d\'abord un morceau de voix (clic dessus) pour le décaler.'); return; }
      modifier('Décaler un morceau', (p) => {
        const { clip } = trouverClip(p, trouve.clip.id);
        clip.debut = Math.max(0, clip.debut + delta);
      });
      if (!etat.selection.clip) selectionner({ clip: trouve.clip.id });
    },

    supprimer() {
      const trouve = etat.selection.clip && trouverClip(etat.projet, etat.selection.clip);
      if (!trouve) return;
      modifier('Supprimer un morceau', (p) => {
        const { prise } = trouverClip(p, trouve.clip.id);
        prise.clips = prise.clips.filter((c) => c.id !== trouve.clip.id);
      });
      selectionner({ clip: null });
    },
  };
}
