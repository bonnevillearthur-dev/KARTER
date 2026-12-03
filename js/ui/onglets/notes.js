/* =====================================================================
   notes.js (onglet) — l'éditeur de notes, pour corriger à la main
   ---------------------------------------------------------------------
   On analyse la prise active de la piste sélectionnée : la courbe de
   hauteur de ta voix (en gris) est découpée en NOTES (les rectangles).

   - Glisser une note vers le haut / le bas : elle change de note
     (aimantée au demi-ton ; Alt = réglage libre).
   - Flèches ↑ ↓ : un demi-ton.
   - Double-clic : la note revient comme tu l'as chantée.
   - Outil "Couper" : clique dans une note pour la couper en deux.
   - "Fusionner" : colle la note sélectionnée avec la suivante.
   - "Lissage" : réduit le vibrato (la voix devient plus droite).
   - "Écouter" : un petit synthé joue la note visée.
   - Ctrl + molette : zoom. Molette : défiler.

   La ligne violette montre ce que tu entendras (après autotune + notes).
   Les notes modifiées sont prioritaires sur l'autotune automatique.
   ===================================================================== */

import { etat, modifier, notifier, pisteSelectionnee, selectionner, surChangement } from '../../etat/etat.js';
import { priseActive, nouvelId } from '../../etat/projet.js';
import { demanderCalcul } from '../../audio/traitement.js';
import { obtenirContexte, obtenirSortie, reveillerAudio } from '../../audio/moteur.js';
import { hzVersMidi, midiVersHz, nomNote, dansGamme, aimanterGamme } from '../../dsp/gammes.js';
import { hauteurVoulue } from '../../dsp/autotune.js';
import { curseur, reglageDirect } from '../controles.js';
import { afficherMessage } from '../messages.js';

const courbes = new Map();   // bufferId → { pas, f0 } (la courbe de hauteur, gardée en mémoire)
const enAnalyse = new Set();
const MARGE_GAUCHE = 46;      // place pour les noms de notes
let outil = 'deplacer';       // 'deplacer' ou 'couper'
let vue = null;               // { bufferId, debut, fin } : la partie de la prise affichée
let transportRef = null;

/* ------------------------------------------------------------------ */
/*                               Analyse                               */
/* ------------------------------------------------------------------ */

function lancerAnalyse(piste, prise) {
  if (enAnalyse.has(prise.bufferId)) return;
  const brut = etat.buffers.get(prise.bufferId);
  if (!brut) return;
  enAnalyse.add(prise.bufferId);
  const echantillons = brut.getChannelData(0).slice();
  demanderCalcul('analyser-hauteur', { echantillons, sampleRate: brut.sampleRate, cleSon: prise.bufferId }, [echantillons.buffer])
    .then(({ pas, f0, notes }) => {
      courbes.set(prise.bufferId, { pas, f0 });
      const actuelle = etat.projet.pistes.find((x) => x.id === piste.id)?.prises.find((x) => x.id === prise.id);
      if (actuelle && !actuelle.notes) {
        modifier('Analyse des notes', (p) => {
          const pr = p.pistes.find((x) => x.id === piste.id)?.prises.find((x) => x.id === prise.id);
          if (pr) pr.notes = notes.map((n) => ({ id: nouvelId('note'), ...n, cible: Math.round(n.moyenne), lissage: 0, modifiee: false }));
        }, { historique: false });
      } else {
        notifier('selection'); // juste pour redessiner avec la courbe
      }
    })
    .catch((e) => afficherMessage(`Analyse des notes impossible : ${e.message}`, 'erreur'))
    .finally(() => enAnalyse.delete(prise.bufferId));
}

/** Moyenne (MIDI) de la courbe entre deux instants : sert quand on coupe ou fusionne. */
function moyenneEntre(courbe, debut, fin) {
  const valeurs = [];
  for (let i = Math.floor(debut / courbe.pas); i < fin / courbe.pas && i < courbe.f0.length; i++) {
    if (courbe.f0[i] > 0) valeurs.push(hzVersMidi(courbe.f0[i]));
  }
  valeurs.sort((a, b) => a - b);
  return valeurs.length ? valeurs[valeurs.length >> 1] : null;
}

/** Position (MIDI) où la note est affichée : sa cible si on l'a modifiée, sinon comme chantée. */
const hauteurAffichee = (n) => (n.modifiee ? n.cible : n.moyenne);

/** Modifie les notes de la prise active (une entrée dans Annuler). */
function changerNotes(piste, prise, description, fn) {
  modifier(description, (p) => {
    const pr = p.pistes.find((x) => x.id === piste.id)?.prises.find((x) => x.id === prise.id);
    if (pr?.notes) fn(pr.notes, pr);
  });
}

/* ------------------------------------------------------------------ */
/*                               Dessin                                */
/* ------------------------------------------------------------------ */

function creerEditeur(zone, piste, prise, courbe) {
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Éditeur de notes : flèches haut et bas pour changer la note sélectionnée');
  zone.appendChild(canvas);
  const ctx2d = canvas.getContext('2d');
  const duree = etat.buffers.get(prise.bufferId)?.duration ?? 1;
  if (!vue || vue.bufferId !== prise.bufferId) vue = { bufferId: prise.bufferId, debut: 0, fin: duree };
  const notes = prise.notes;
  // Début de la prise sur la timeline du morceau (pour la tête de lecture)
  const clip = prise.clips[0];
  const origine = clip ? clip.debut - clip.offset : 0;

  // Plage de notes affichée
  let bas = Infinity, haut = -Infinity;
  for (const n of notes) { bas = Math.min(bas, n.moyenne, n.cible); haut = Math.max(haut, n.moyenne, n.cible); }
  if (!Number.isFinite(bas)) { bas = 55; haut = 67; }
  bas = Math.floor(bas) - 3; haut = Math.ceil(haut) + 3;
  if (haut - bas < 14) { const m = (haut + bas) / 2; bas = Math.floor(m - 7); haut = Math.ceil(m + 7); }

  let largeur = 0, hauteur = 0;
  const tVersX = (t) => MARGE_GAUCHE + ((t - vue.debut) / (vue.fin - vue.debut)) * (largeur - MARGE_GAUCHE);
  const xVersT = (x) => vue.debut + ((x - MARGE_GAUCHE) / (largeur - MARGE_GAUCHE)) * (vue.fin - vue.debut);
  const midiVersY = (m) => hauteur - ((m - bas + 0.5) / (haut - bas + 1)) * hauteur;
  const hauteurRangee = () => hauteur / (haut - bas + 1);

  let glisse = null; // note en cours de glissement : { id, cible }

  function dessiner() {
    if (!canvas.isConnected) return;
    const dpr = window.devicePixelRatio || 1;
    largeur = canvas.clientWidth; hauteur = canvas.clientHeight;
    if (canvas.width !== Math.round(largeur * dpr) || canvas.height !== Math.round(hauteur * dpr)) {
      canvas.width = Math.round(largeur * dpr); canvas.height = Math.round(hauteur * dpr);
    }
    const c = ctx2d;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, largeur, hauteur);
    const { racine, mode } = etat.projet.tonalite;
    const rh = hauteurRangee();

    // Rangées de demi-tons (plus claires = notes de la gamme)
    c.font = '10px Inter, sans-serif';
    c.textBaseline = 'middle';
    for (let m = bas; m <= haut; m++) {
      const y = midiVersY(m);
      const gamme = dansGamme(m, racine, mode);
      c.fillStyle = gamme ? '#16141F' : '#0E0D14';
      c.fillRect(MARGE_GAUCHE, y - rh / 2, largeur - MARGE_GAUCHE, rh);
      c.fillStyle = m % 12 === racine ? '#A78BFA' : gamme ? '#8E88A6' : '#4A4560';
      if (rh >= 11 || m % 12 === racine) c.fillText(nomNote(m), 6, y);
    }
    c.fillStyle = '#2A2638';
    c.fillRect(MARGE_GAUCHE - 1, 0, 1, hauteur);

    // Graduation du temps (toutes les secondes, ou plus si on a zoomé)
    const pasT = vue.fin - vue.debut > 30 ? 5 : vue.fin - vue.debut > 8 ? 1 : 0.5;
    c.fillStyle = '#6E6884';
    for (let t = Math.ceil(vue.debut / pasT) * pasT; t < vue.fin; t += pasT) {
      const x = tVersX(t);
      c.fillRect(x, 0, 1, 6);
      c.fillText(`${t.toFixed(pasT < 1 ? 1 : 0)} s`, x + 3, 8);
    }

    // Courbes : chantée (gris) et entendue (violet)
    if (courbe) {
      const at = piste.autotune.actif ? { ...piste.autotune, racine, mode } : null;
      const notesVues = glisse ? notes.map((n) => (n.id === glisse.id ? { ...n, cible: glisse.cible, modifiee: true } : n)) : notes;
      const entendue = hauteurVoulue(courbe.f0, courbe.pas, at, notesVues);
      const tracer = (valeurs, couleur, epaisseur, versMidi) => {
        c.strokeStyle = couleur; c.lineWidth = epaisseur; c.beginPath();
        let enCours = false;
        const i0 = Math.max(0, Math.floor(vue.debut / courbe.pas));
        const i1 = Math.min(valeurs.length, Math.ceil(vue.fin / courbe.pas));
        for (let i = i0; i < i1; i++) {
          if (courbe.f0[i] <= 0) { enCours = false; continue; }
          const x = tVersX(i * courbe.pas), y = midiVersY(versMidi(valeurs[i]));
          if (enCours) c.lineTo(x, y); else c.moveTo(x, y);
          enCours = true;
        }
        c.stroke();
      };
      tracer(courbe.f0, '#6E6884', 1, hzVersMidi);
      tracer(entendue, '#C4B5FD', 1.6, (v) => v);
    }

    // Les notes
    for (const n of notes) {
      const x0 = tVersX(n.debut), x1 = tVersX(n.fin);
      if (x1 < MARGE_GAUCHE || x0 > largeur) continue;
      const enGlisse = glisse?.id === n.id;
      const modifiee = n.modifiee || enGlisse;
      const m = enGlisse ? glisse.cible : hauteurAffichee(n);
      const y = midiVersY(m);
      const selection = etat.selection.note === n.id;
      if (modifiee && Math.abs(m - n.moyenne) > 0.05) {
        // Fantôme : où la note était chantée
        c.strokeStyle = 'rgba(167,139,250,0.35)'; c.setLineDash([3, 3]); c.lineWidth = 1;
        c.strokeRect(x0, midiVersY(n.moyenne) - rh * 0.35, x1 - x0, rh * 0.7);
        c.setLineDash([]);
      }
      c.fillStyle = modifiee ? 'rgba(124,58,237,0.85)' : 'rgba(167,139,250,0.22)';
      c.strokeStyle = selection ? '#FFFFFF' : modifiee ? '#A78BFA' : 'rgba(167,139,250,0.6)';
      c.lineWidth = selection ? 2 : 1;
      const h = Math.max(6, rh * 0.7);
      c.beginPath();
      c.roundRect(x0, y - h / 2, Math.max(3, x1 - x0), h, 3);
      c.fill(); c.stroke();
      if (x1 - x0 > 34) {
        c.fillStyle = '#FFFFFF';
        c.fillText(nomNote(m), x0 + 4, y);
      }
    }

    // Tête de lecture
    if (transportRef) {
      const t = transportRef.position() - origine;
      if (t >= vue.debut && t <= vue.fin) {
        c.fillStyle = '#F5F3FF';
        c.fillRect(tVersX(t), 0, 1, hauteur);
      }
    }
  }

  // Redessin continu tant que l'éditeur est affiché (pour la tête de lecture)
  const boucle = () => {
    if (!canvas.isConnected) return;
    if (transportRef?.enLecture || glisse) dessiner();
    requestAnimationFrame(boucle);
  };
  requestAnimationFrame(() => { dessiner(); boucle(); });

  /** La note sous la souris (ou null). */
  function noteSous(x, y) {
    // On mesure ici aussi : l'éditeur vient peut-être d'être recréé et pas encore dessiné
    largeur = canvas.clientWidth; hauteur = canvas.clientHeight;
    const t = xVersT(x);
    const rh = Math.max(8, hauteurRangee());
    return notes.find((n) => t >= n.debut && t <= n.fin && Math.abs(midiVersY(hauteurAffichee(n)) - y) <= rh * 0.6)
      ?? notes.find((n) => t >= n.debut && t <= n.fin) ?? null;
  }

  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const note = noteSous(x, y);
    if (!note) { selectionner({ note: null }); return; }
    if (outil === 'couper') { couperNote(piste, prise, courbe, note, xVersT(x)); return; }
    etat.selection.note = note.id; // sans tout redessiner pendant le geste
    canvas.focus();
    const departY = e.clientY;
    const depart = hauteurAffichee(note);
    glisse = { id: note.id, cible: depart };
    let bouge = false;
    const bouger = (ev) => {
      const ecart = (departY - ev.clientY) / hauteurRangee();
      if (Math.abs(departY - ev.clientY) > 2) bouge = true;
      glisse.cible = ev.altKey ? Math.round((depart + ecart) * 10) / 10 : Math.round(depart + ecart);
    };
    const lacher = () => {
      window.removeEventListener('mousemove', bouger);
      window.removeEventListener('mouseup', lacher);
      const cible = glisse.cible;
      glisse = null;
      if (bouge && Math.abs(cible - depart) > 0.001) {
        changerNotes(piste, prise, 'Déplacer une note', (liste) => {
          const n = liste.find((x) => x.id === note.id);
          if (n) { n.cible = cible; n.modifiee = true; }
        });
      } else {
        notifier('selection');
      }
    };
    window.addEventListener('mousemove', bouger);
    window.addEventListener('mouseup', lacher);
  });

  canvas.addEventListener('dblclick', (e) => {
    const r = canvas.getBoundingClientRect();
    const note = noteSous(e.clientX - r.left, e.clientY - r.top);
    if (!note) return;
    changerNotes(piste, prise, 'Remettre une note comme chantée', (liste) => {
      const n = liste.find((x) => x.id === note.id);
      if (n) { n.cible = Math.round(n.moyenne); n.lissage = 0; n.modifiee = false; }
    });
  });

  canvas.addEventListener('keydown', (e) => {
    const sens = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    const note = notes.find((n) => n.id === etat.selection.note);
    if (!sens || !note) return;
    e.preventDefault();
    e.stopPropagation();
    changerNotes(piste, prise, 'Déplacer une note', (liste) => {
      const n = liste.find((x) => x.id === note.id);
      if (n) { n.cible = Math.round(hauteurAffichee(n)) + sens; n.modifiee = true; }
    });
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const largeurVue = vue.fin - vue.debut;
    if (e.ctrlKey || e.metaKey) {
      const r = canvas.getBoundingClientRect();
      const t = xVersT(e.clientX - r.left);
      const facteur = e.deltaY < 0 ? 0.8 : 1.25;
      const nouvelle = Math.max(0.5, Math.min(duree, largeurVue * facteur));
      vue.debut = Math.max(0, Math.min(duree - nouvelle, t - (t - vue.debut) * (nouvelle / largeurVue)));
      vue.fin = vue.debut + nouvelle;
    } else {
      const decalage = ((e.deltaX || e.deltaY) / 400) * largeurVue;
      vue.debut = Math.max(0, Math.min(duree - largeurVue, vue.debut + decalage));
      vue.fin = vue.debut + largeurVue;
    }
    dessiner();
  }, { passive: false });

  canvas.style.cursor = outil === 'couper' ? 'col-resize' : 'pointer';
  return { dessiner };
}

/* ------------------------------------------------------------------ */
/*                           Actions sur les notes                     */
/* ------------------------------------------------------------------ */

function couperNote(piste, prise, courbe, note, t) {
  if (t - note.debut < 0.04 || note.fin - t < 0.04) { afficherMessage('Trop près du bord de la note pour couper.'); return; }
  changerNotes(piste, prise, 'Couper une note', (liste) => {
    const i = liste.findIndex((x) => x.id === note.id);
    if (i < 0) return;
    const n = liste[i];
    const a = { ...n, fin: t, moyenne: moyenneEntre(courbe, n.debut, t) ?? n.moyenne };
    const b = { ...n, id: nouvelId('note'), debut: t, moyenne: moyenneEntre(courbe, t, n.fin) ?? n.moyenne };
    if (!n.modifiee) { a.cible = Math.round(a.moyenne); b.cible = Math.round(b.moyenne); }
    liste.splice(i, 1, a, b);
  });
}

function fusionnerNote(piste, prise, courbe) {
  const notes = prise.notes;
  const i = notes.findIndex((n) => n.id === etat.selection.note);
  if (i < 0 || i >= notes.length - 1) { afficherMessage('Sélectionne une note qui a une note juste après elle.'); return; }
  changerNotes(piste, prise, 'Fusionner deux notes', (liste) => {
    const a = liste[i], b = liste[i + 1];
    const moyenne = moyenneEntre(courbe, a.debut, b.fin) ?? a.moyenne;
    liste.splice(i, 2, { ...a, fin: b.fin, moyenne, cible: a.modifiee || b.modifiee ? a.cible : Math.round(moyenne), modifiee: a.modifiee || b.modifiee });
  });
}

/** Joue la note visée avec un petit synthé (pour vérifier à l'oreille). */
async function ecouterNote(note) {
  await reveillerAudio();
  const ctx = obtenirContexte();
  const osc = ctx.createOscillator();
  const filtre = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.value = midiVersHz(hauteurAffichee(note));
  filtre.type = 'lowpass'; filtre.frequency.value = 1800;
  const t = ctx.currentTime;
  const duree = Math.min(1.5, Math.max(0.3, note.fin - note.debut));
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.18, t + 0.02);
  gain.gain.setValueAtTime(0.18, t + duree - 0.08);
  gain.gain.linearRampToValueAtTime(0, t + duree);
  osc.connect(filtre).connect(gain).connect(obtenirSortie());
  osc.start(t);
  osc.stop(t + duree + 0.02);
}

/* ------------------------------------------------------------------ */
/*                                L'onglet                             */
/* ------------------------------------------------------------------ */

function bouton(texte, aide, action, { actif = false, desactive = false } = {}) {
  const b = document.createElement('button');
  b.className = `puce${actif ? ' active' : ''}`;
  b.textContent = texte;
  b.dataset.aide = aide;
  b.disabled = desactive;
  b.addEventListener('click', action);
  return b;
}

export function creerOngletNotes(transport) {
  transportRef = transport;
  return {
    rendre(conteneur) {
      conteneur.innerHTML = '';
      const piste = pisteSelectionnee();
      const prise = piste ? priseActive(piste) : null;
      const barre = document.createElement('div');
      barre.className = 'notes-barre';
      const titre = document.createElement('h2');
      titre.className = 'titre-notes';
      titre.innerHTML = 'Notes · <span></span>';
      titre.querySelector('span').textContent = piste ? `${piste.nom}${prise ? ` — ${prise.nom}` : ''}` : '';
      barre.appendChild(titre);
      conteneur.appendChild(barre);
      // Ligne d'infos : toujours présente (même vide) pour que l'éditeur ne saute pas quand on sélectionne
      const infos = document.createElement('div');
      infos.className = 'notes-infos';
      conteneur.appendChild(infos);
      const zone = document.createElement('div');
      zone.className = 'notes-zone';
      conteneur.appendChild(zone);

      const vide = (texte) => {
        const v = document.createElement('div');
        v.className = 'notes-vide';
        v.textContent = texte;
        zone.appendChild(v);
      };
      if (!piste || !prise) { vide('Enregistre une prise sur la piste sélectionnée : ses notes apparaîtront ici.'); return; }
      const courbe = courbes.get(prise.bufferId);
      if (!prise.notes || !courbe) {
        lancerAnalyse(piste, prise);
        vide('Analyse de ta voix en cours… (quelques secondes)');
        return;
      }
      if (prise.notes.length === 0) { vide('Aucune note chantée détectée dans cette prise (rap parlé ?). L\'éditeur sert surtout pour le chant.'); return; }

      // Barre d'outils
      const note = prise.notes.find((n) => n.id === etat.selection.note) ?? null;
      barre.append(
        bouton('Déplacer', 'Glisse les notes vers le haut ou le bas', () => { outil = 'deplacer'; notifier('selection'); }, { actif: outil === 'deplacer' }),
        bouton('Couper', 'Clique dans une note pour la couper en deux', () => { outil = 'couper'; notifier('selection'); }, { actif: outil === 'couper' }),
        bouton('Fusionner', 'Colle la note sélectionnée avec la suivante', () => fusionnerNote(piste, prise, courbe), { desactive: !note }),
        bouton('Écouter la note', 'Un petit synthé joue la note visée', () => ecouterNote(note), { desactive: !note }),
        bouton('Tout mettre dans la gamme', 'Place chaque note sur la note juste la plus proche (comme un autotune, note par note)', () => {
          const { racine, mode } = etat.projet.tonalite;
          changerNotes(piste, prise, 'Mettre les notes dans la gamme', (liste) => {
            for (const n of liste) { n.cible = aimanterGamme(n.moyenne, racine, mode); n.modifiee = true; }
          });
        }),
        bouton('Réinitialiser', 'Remet toutes les notes comme tu les as chantées', () => {
          changerNotes(piste, prise, 'Réinitialiser les notes', (liste) => {
            for (const n of liste) { n.cible = Math.round(n.moyenne); n.lissage = 0; n.modifiee = false; }
          });
        }),
      );

      // Infos et lissage de la note sélectionnée
      if (note) {
        const info = document.createElement('span');
        info.className = 'petit-libelle';
        const cents = Math.round((note.moyenne - Math.round(note.moyenne)) * 100);
        const justesse = Math.abs(cents) < 15 ? 'juste' : cents > 0 ? `un peu haut : +${cents} centièmes` : `un peu bas : ${cents} centièmes`;
        info.textContent = `Chantée : ${nomNote(note.moyenne)} (${justesse})${note.modifiee ? ` → ${nomNote(note.cible)}` : ''}`;
        infos.appendChild(info);
        const lissage = curseur({
          nom: 'Lissage', valeur: note.lissage ?? 0, min: 0, max: 100, defaut: 0, format: (v) => `${v}%`,
          reglage: reglageDirect('Lisser le vibrato', (p, v) => {
            const n = p.pistes.find((x) => x.id === piste.id)?.prises.find((x) => x.id === prise.id)?.notes?.find((x) => x.id === note.id);
            if (!n) return;
            if (!n.modifiee) { n.cible = n.moyenne; n.modifiee = true; } // lisser sans changer la note
            n.lissage = v;
          }),
        });
        lissage.dataset.aide = 'Réduit le vibrato de la note : 100 % = voix parfaitement droite.';
        lissage.style.width = '240px';
        infos.appendChild(lissage);
      } else {
        const aide = document.createElement('span');
        aide.className = 'astuce';
        aide.textContent = 'Clique sur une note pour la sélectionner. Double-clic = la remettre comme chantée. Ctrl + molette = zoom.';
        infos.appendChild(aide);
      }
      this.editeur = creerEditeur(zone, piste, prise, courbe);
    },
    redimensionne() { this.editeur?.dessiner(); },
  };
}

// Une nouvelle prise ou un projet rechargé : les anciennes courbes ne servent plus forcément
surChangement((type) => { if (type === 'charge') { courbes.clear(); vue = null; } });
