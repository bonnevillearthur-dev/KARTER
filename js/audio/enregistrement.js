/* =====================================================================
   enregistrement.js — le déroulé complet d'un enregistrement
   ---------------------------------------------------------------------
   1. On vérifie qu'il y a une piste armée et que le micro est ouvert.
   2. Décompte 1-2-3-4 (si activé) : 4 clics, puis la lecture démarre.
   3. Pendant que l'instru joue, le micro capte la voix (avec retour casque).
   4. À l'arrêt, on "recale" la voix grâce à la latence mesurée, on la
      découpe (une prise par tour de boucle) et on l'ajoute à la piste.
   5. Relecture automatique : la prise se rejoue pour que tu l'écoutes.

   MODE PUNCH (voir punch.js) : la lecture démarre une mesure avant la
   zone choisie, s'arrête toute seule juste après, et seul le passage
   chanté DANS la zone remplace l'ancien (rangé dans « Meilleure prise »).

   LA LATENCE, C'EST QUOI ?
   Le son met quelques millisecondes à sortir dans ton casque, et ta voix
   quelques millisecondes à entrer dans l'ordi. Sans correction, la voix
   enregistrée serait légèrement en retard sur l'instru. On la décale
   donc de cette durée pour qu'elle tombe pile au bon endroit.
   ===================================================================== */

import { reveillerAudio, obtenirContexte } from './moteur.js';
import * as micro from './micro.js';
import { etat, modifier, notifier, pisteParId, selectionner } from '../etat/etat.js';
import { nouvelId, priseActive } from '../etat/projet.js';
import { appliquerPassage, NOM_COMP } from '../etat/comp.js';
import { punch, zonePunch, preRoll, POST_ROLL } from './punch.js';
import { afficherMessage } from '../ui/messages.js';
import { ajouterPiste } from '../ui/pistes.js';

let instance = null;

/**
 * Termine proprement l'enregistrement en cours (s'il y en a un) et attend
 * que la prise soit rangée. À appeler AVANT de changer de projet.
 */
export async function terminerEnregistrement() {
  if (!instance) return;
  if (instance.enCours) await instance.arreter({ relecture: false });
  else if (instance.arret) await instance.arret;
}

/** Met la lecture en pause (pour le test du micro : l'instru fausserait les mesures). */
export function mettreEnPause() {
  if (instance && !instance.enCours && instance.transport.enLecture) instance.transport.pause();
}

/** Vrai pendant qu'une prise est en train d'être enregistrée. */
export function enregistrementEnCours() {
  return Boolean(instance?.enCours);
}

export class Enregistrement {
  /**
   * @param {object} options  { transport, metronome, decompteActif(), retourActif(), surEtat(enCours) }
   */
  constructor(options) {
    Object.assign(this, options);
    this.enCours = null;
    this.arret = null; // la promesse de l'arrêt en cours (pour pouvoir l'attendre)
    instance = this;
    // Stop / Pause (boutons à l'écran, changement de projet…) arrêtent aussi l'enregistrement
    this.transport.on('pause', () => { if (this.enCours) this.arreter(); });
    this.transport.on('stop', () => { if (this.enCours) this.arreter({ relecture: false }); });
  }

  basculer() {
    return this.enCours ? this.arreter() : this.demarrer();
  }

  async demarrer() {
    const t = this.transport;
    // 1. La piste
    let piste = pisteParId(etat.pisteArmee) ?? pisteParId(etat.selection.piste);
    if (!piste) piste = etat.projet.pistes[0] ?? ajouterPiste();
    if (!piste) return;
    etat.pisteArmee = piste.id;
    selectionner({ piste: piste.id });

    // 1 bis. Mode punch : il faut une zone, et une prise à corriger
    const zone = punch.actif ? zonePunch() : null;
    if (punch.actif) {
      if (!zone) {
        afficherMessage('Punch : choisis d\'abord le passage à refaire en glissant sur la règle (les numéros de mesure).', 'info', 7000);
        return;
      }
      if (!priseActive(piste)?.clips.length) {
        afficherMessage(`Punch : « ${piste.nom} » n'a pas encore de prise à corriger. Éteins PUNCH et enregistre d'abord une prise entière.`, 'info', 7000);
        return;
      }
    }

    // 2. Le micro
    const ctx = await reveillerAudio();
    if (!micro.microOuvert()) {
      const resultat = await micro.ouvrirMicro();
      if (!resultat.ok) { afficherMessage(resultat.message, 'erreur', 9000); return; }
      if (!micro.reglagesMicro.teste) {
        afficherMessage('Astuce : fais le test du micro (clique sous les vumètres) pour régler le niveau automatiquement.', 'info', 6000);
      }
    }
    if (!etat.projet.instru) {
      afficherMessage('Pas d\'instru : tu enregistres sur le métronome seul. Tu pourras importer une instru après.', 'info', 5000);
    }

    // 3. Décompte puis départ
    if (t.enLecture) t.pause();
    // Punch : on repart une mesure avant la zone (le "pré-roll") pour se mettre dans le rythme
    if (zone) t.allerA(Math.max(0, zone.debut - preRoll()));
    const position = t.position();
    const dureeTemps = 60 / etat.projet.bpm;
    const decompte = this.decompteActif();
    const heureDepart = ctx.currentTime + 0.15 + (decompte ? 4 * dureeTemps : 0);
    if (decompte) {
      this.metronome.jouerDecompte(heureDepart, 4, dureeTemps);
      this.afficherDecompte(ctx, heureDepart, dureeTemps);
    }

    const boucle = etat.projet.boucle;
    // Même règle que le transport (transport.js → surveiller) : si la tête est avant la fin de la
    // boucle, la lecture finira par tourner en rond dedans → une prise par tour
    // (en punch, la zone sert de zone à refaire : on ne tourne pas en rond)
    const enBoucle = !zone && boucle.active && boucle.fin - boucle.debut > 0.2 && position < boucle.fin;
    const encours = { pisteId: piste.id, position, heureDepart, enBoucle, boucle: { ...boucle }, punch: zone };
    this.enCours = encours;

    micro.demarrerCapture();
    micro.reglerRetour(this.retourActif(), piste);
    t.sansFin = !enBoucle;
    t.ignorerBoucle = Boolean(zone);
    // Punch : dans la zone, on n'entend plus l'ancienne prise (seulement avant, pour se caler)
    t.silencePunch = zone ? { pisteId: piste.id, debut: zone.debut, fin: zone.fin } : null;
    t.enregistre = true; // bloque les sauts (clic sur la règle…) pendant la prise
    await t.lecture(heureDepart);
    this.surEtat(true);

    // Punch : arrêt automatique un peu après la fin de la zone
    if (zone) {
      const delai = (heureDepart + (zone.fin + POST_ROLL - position) - ctx.currentTime) * 1000;
      this.minuterieFin = setTimeout(() => { if (this.enCours === encours) this.arreter(); }, Math.max(0, delai));
    }
  }

  /** @param {{ relecture?: boolean }} options  relecture = réécouter la prise juste après */
  arreter(options = {}) {
    if (!this.enCours) return this.arret ?? Promise.resolve();
    this.arret = this.terminer(options).finally(() => { this.arret = null; });
    return this.arret;
  }

  async terminer({ relecture = true } = {}) {
    const encours = this.enCours;
    this.enCours = null;
    const t = this.transport;
    t.enregistre = false;
    t.ignorerBoucle = false;
    t.silencePunch = null;
    clearTimeout(this.minuterieFin);
    const ctx = obtenirContexte();
    const heureArret = ctx.currentTime;
    t.pause();
    t.sansFin = false;
    micro.reglerRetour(false, null);
    this.surEtat(false);
    document.querySelector('.decompte')?.remove();

    const { echantillons, tempsDebut, saturations } = await micro.arreterCapture();
    if (heureArret < encours.heureDepart + 0.3 || tempsDebut === null) {
      this.metronome.annulerDecompte();
      afficherMessage('Enregistrement annulé (arrêté pendant le décompte).');
      t.allerA(encours.position);
      return;
    }

    // 4. Recalage : quel échantillon correspond au moment où la lecture a démarré ?
    const sr = ctx.sampleRate;
    const latence = micro.latenceTotale();
    const debut = Math.max(0, Math.round((encours.heureDepart - tempsDebut + latence) * sr));
    const fin = Math.min(echantillons.length, Math.round((heureArret - tempsDebut + latence) * sr));
    if (fin - debut < sr * 0.3) {
      afficherMessage('Enregistrement trop court : rien n\'a été gardé.');
      return;
    }
    const voix = echantillons.subarray(debut, fin);
    if (encours.punch) { this.rangerPunch(encours, voix, sr, saturations, relecture); return; }

    // Découpage : en boucle, chaque tour devient une prise séparée
    const segments = [];
    if (encours.enBoucle) {
      const { debut: bDebut, fin: bFin } = encours.boucle;
      let curseur = 0;
      let positionTimeline = encours.position;
      while (curseur < voix.length) {
        const longueur = Math.round((bFin - positionTimeline) * sr);
        const morceau = voix.subarray(curseur, Math.min(voix.length, curseur + longueur));
        if (morceau.length > sr * 0.5 || segments.length === 0) segments.push({ donnees: morceau, position: positionTimeline });
        curseur += longueur;
        positionTimeline = bDebut;
      }
    } else {
      segments.push({ donnees: voix, position: encours.position });
    }

    // 5. On crée les prises (si la piste a été supprimée entre-temps, on en crée une : rien n'est perdu)
    let piste = pisteParId(encours.pisteId);
    if (!piste) {
      piste = ajouterPiste();
      if (!piste) { afficherMessage('La piste a été supprimée pendant l\'enregistrement et aucune piste ne peut être ajoutée : prise perdue.', 'erreur', 9000); return; }
      afficherMessage(`La piste d'origine a été supprimée : la prise est rangée sur « ${piste.nom} ».`, 'info', 7000);
    }
    let numero = piste.prises.filter((p) => !p.comp && !p.punch).length; // la meilleure prise et les punchs ne comptent pas
    const nouvelles = segments.map(({ donnees, position }) => {
      const buffer = ctx.createBuffer(1, donnees.length, sr);
      buffer.copyToChannel(donnees, 0);
      const bufferId = nouvelId('son');
      etat.buffers.set(bufferId, buffer);
      numero++;
      return {
        id: nouvelId('prise'),
        nom: `Prise ${numero}`,
        bufferId,
        notes: null,
        clips: [{ id: nouvelId('clip'), bufferId, debut: position, offset: 0, duree: buffer.duration, nom: `Prise ${numero}` }],
      };
    });
    // Prise active : le dernier tour COMPLET (le petit bout du tour interrompu ne compte pas)
    let indexActif = nouvelles.length - 1;
    if (encours.enBoucle && nouvelles.length > 1) {
      const tour = encours.boucle.fin - encours.boucle.debut;
      if (segments[indexActif].donnees.length / sr < tour * 0.9) indexActif--;
    }
    modifier(nouvelles.length > 1 ? `Enregistrer ${nouvelles.length} prises` : 'Enregistrer une prise', (p) => {
      const x = p.pistes.find((pp) => pp.id === piste.id);
      x.prises.push(...nouvelles);
      x.priseActive = nouvelles[indexActif].id;
    });
    notifier('buffers');

    const texte = nouvelles.length > 1
      ? `${nouvelles.length} prises enregistrées (une par tour de boucle). Choisis la meilleure sous le nom de la piste.`
      : `${nouvelles[0].nom} enregistrée sur « ${piste.nom} ».`;
    afficherMessage(texte, 'succes', 6000);
    if (saturations > 3) {
      afficherMessage(`Attention : ta voix a saturé ${saturations} fois. Recule un peu du micro ou refais le test du micro pour baisser le niveau.`, 'erreur', 9000);
    }

    // Relecture automatique : on réécoute depuis le début de la prise
    if (!relecture) return;
    t.allerA(segments[indexActif].position);
    t.lecture();
  }

  /**
   * Fin d'un PUNCH : tout ce qui a été capté devient une prise « Punch N » (on la garde
   * entière, pré-roll compris : tu pourras t'en resservir), puis SEULE la zone choisie
   * remplace l'ancien passage dans la « Meilleure prise » (voir etat/comp.js).
   */
  rangerPunch(encours, voix, sr, saturations, relecture) {
    const t = this.transport;
    const ctx = obtenirContexte();
    const { debut: zDebut, fin: zFin } = encours.punch;
    const finVoix = encours.position + voix.length / sr;
    if (finVoix < zDebut + 0.1) {
      afficherMessage('Punch arrêté avant la zone à refaire : rien n\'a été remplacé.', 'info', 6000);
      t.allerA(encours.position);
      return;
    }
    const piste = pisteParId(encours.pisteId);
    if (!piste) {
      afficherMessage('La piste a été supprimée pendant le punch : rien n\'a été remplacé.', 'erreur', 8000);
      return;
    }

    const buffer = ctx.createBuffer(1, voix.length, sr);
    buffer.copyToChannel(voix, 0);
    const bufferId = nouvelId('son');
    etat.buffers.set(bufferId, buffer);
    const nom = `Punch ${piste.prises.filter((p) => p.punch).length + 1}`;
    const nouvelle = {
      id: nouvelId('prise'),
      nom,
      bufferId,
      notes: null,
      punch: true, // marque : prise faite en mode punch (elle ne couvre qu'un passage)
      clips: [{ id: nouvelId('clip'), bufferId, debut: encours.position, offset: 0, duree: buffer.duration, nom }],
    };
    // Si on a arrêté avant la fin de la zone, on ne remplace que ce qui a été chanté
    const fin = Math.min(zFin, finVoix);
    modifier('Punch : refaire un passage', (p) => {
      const x = p.pistes.find((pp) => pp.id === piste.id);
      x.prises.push(nouvelle);
      appliquerPassage(x, nouvelle.id, zDebut, fin);
    });
    notifier('buffers');

    afficherMessage(`Passage refait : il remplace l'ancien dans « ★ ${NOM_COMP} ». Ta version d'avant est toujours dans la liste des prises (sous le nom de la piste).`, 'succes', 8000);
    if (saturations > 3) {
      afficherMessage(`Attention : ta voix a saturé ${saturations} fois. Recule un peu du micro ou refais le test du micro pour baisser le niveau.`, 'erreur', 9000);
    }
    if (!relecture) return;
    t.allerA(Math.max(0, zDebut - preRoll()));
    t.lecture();
  }

  /** Les gros chiffres 4-3-2-1 au milieu de l'écran pendant le décompte. */
  afficherDecompte(ctx, heureDepart, dureeTemps) {
    const el = document.createElement('div');
    el.className = 'decompte';
    el.setAttribute('aria-live', 'assertive');
    document.body.appendChild(el);
    for (let i = 0; i < 4; i++) {
      const delai = (heureDepart - (4 - i) * dureeTemps - ctx.currentTime) * 1000;
      setTimeout(() => { if (el.isConnected) el.textContent = String(4 - i); }, Math.max(0, delai));
    }
    setTimeout(() => el.remove(), Math.max(0, (heureDepart - ctx.currentTime) * 1000));
  }
}
