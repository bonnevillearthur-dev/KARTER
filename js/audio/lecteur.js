/* =====================================================================
   lecteur.js — fait sonner le projet en suivant le transport
   ---------------------------------------------------------------------
   - Lecture  → on construit le graphe et on lance tous les sons au bon endroit.
   - Pause / Stop → on arrête tout.
   - Saut (clic sur la règle, boucle) → on relance depuis la nouvelle position.
   - Changement d'un réglage (volume, effet…) → on met à jour SANS couper le son.
   - Changement du montage (morceau déplacé…) → on relance la lecture à l'endroit actuel.
   ===================================================================== */

import { obtenirContexte, obtenirSortie } from './moteur.js';
import { construireGraphe } from './graphe.js';
import { sonsDuProjet, projetEcoute } from './sons.js';
import { publierAnalyseursLecture } from './spectre.js';
import { rackLecture } from './plugins.js';
import { etat, surChangement } from '../etat/etat.js';
import { priseActive } from '../etat/projet.js';

export class Lecteur {
  constructor(transport) {
    this.transport = transport;
    this.graphe = null;
    this.signature = '';
    this.versionSons = 0; // augmente quand une version traitée d'une prise est prête

    transport.on('lecture', () => this.demarrer());
    transport.on('saut', () => { if (transport.enLecture) this.demarrer(); });
    transport.on('pause', () => this.arreter());
    transport.on('stop', () => this.arreter());
    transport.on('fin', () => this.arreter());

    surChangement((type) => {
      if (type === 'traitement') this.versionSons++;
      if (!this.graphe || !['projet', 'traitement', 'charge', 'buffers', 'comparaison'].includes(type)) return;
      if (this.calculerSignature() !== this.signature) {
        // Le montage a changé : on relance la lecture là où on en est
        this.demarrer();
      } else {
        this.graphe.mettreAJour(projetEcoute());
      }
    });
  }

  /**
   * La "signature" résume tout ce qui oblige à reconstruire le graphe
   * (morceaux, prises, groupes, automations). Si elle n'a pas changé,
   * une simple mise à jour des réglages suffit.
   */
  calculerSignature() {
    const p = etat.projet;
    return JSON.stringify([
      p.instru?.bufferId,
      // (plugins allumés ou non : un plugin qu'on allume doit être câblé dans le graphe)
      p.pistes.map((piste) => [piste.id, piste.groupe, priseActive(piste)?.clips, (piste.plugins ?? []).some((pl) => pl.actif)]),
      p.automation, p.ducking.actif, this.versionSons, etat.comparaison,
    ]);
  }

  demarrer() {
    const ctx = obtenirContexte();
    const t = this.transport;
    // Si la lecture est programmée dans le futur (décompte, boucle), on démarre à cette heure-là
    const heure = Math.max(t.heureDepart, ctx.currentTime + 0.01);
    const position = Math.max(0, t.positionDepart + (heure - t.heureDepart));

    const ancien = this.graphe;
    this.graphe = construireGraphe(ctx, obtenirSortie(), projetEcoute(), sonsDuProjet({ ecoute: true }),
      { position, heure, analyse: true, racks: rackLecture, silence: t.silencePunch ?? null });
    publierAnalyseursLecture(this.graphe.analyseurs); // pour voir le son en direct dans l'égaliseur
    this.signature = this.calculerSignature();
    // L'ancien graphe s'arrête pile quand le nouveau démarre : aucun trou
    ancien?.arreter(heure);
  }

  arreter() {
    this.graphe?.arreter();
    this.graphe = null;
    publierAnalyseursLecture(null);
  }
}
