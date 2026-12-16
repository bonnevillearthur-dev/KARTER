/* =====================================================================
   export.js (onglet) — sortir ton morceau en fichier
   ---------------------------------------------------------------------
   1. QUOI : tout le morceau, la boucle, ou un passage entre deux marqueurs.
   2. FORMAT : WAV (qualité parfaite, gros fichier) ou MP3 (10× plus
      petit, pour envoyer ou écouter sur téléphone).
   3. INFOS (MP3) : titre, artiste, année, pochette : affichés par les
      lecteurs de musique.
   4. EXPORTER : le morceau, ou les pistes séparées (stems) dans un ZIP.

   Les réglages sont gardés dans le projet (sans passer par Annuler).
   ===================================================================== */

import { etat, modifier } from '../../etat/etat.js';
import { nouvelId } from '../../etat/projet.js';
import { exporterMorceau, exporterStems, plageExport } from '../../audio/export.js';
import { afficherMessage } from '../messages.js';

let exportEnCours = false;
let urlPochette = null; // aperçu de l'image (gardé tant que la pochette ne change pas)
let pochetteAffichee = null;

/** Les réglages d'export, avec des valeurs par défaut. */
function reglages() {
  const e = etat.projet.export;
  return {
    format: e.format ?? 'mp3', qualite: e.qualite ?? 320, bits: e.bits ?? 16,
    normaliser: e.normaliser ?? true, zone: e.zone ?? 'tout',
    passage: e.passage ?? { de: null, a: null },
    titre: e.titre ?? '', artiste: e.artiste ?? '', annee: e.annee ?? '',
    pochetteId: e.pochetteId ?? null,
  };
}
const changer = (fn) => modifier('Réglages d\'export', (p) => fn(p.export), { historique: false });

function bloc(titre) {
  const b = document.createElement('div');
  b.className = 'bloc';
  const h = document.createElement('h3');
  h.textContent = titre;
  b.appendChild(h);
  return b;
}

/** Une rangée de boutons "un seul choix" (segments). */
function segments(options, actuel, surChoix, libelle) {
  const zone = document.createElement('div');
  zone.className = 'segments';
  zone.setAttribute('role', 'radiogroup');
  zone.setAttribute('aria-label', libelle);
  for (const { valeur, texte, aide, desactive } of options) {
    const b = document.createElement('button');
    b.className = `puce${valeur === actuel ? ' active' : ''}`;
    b.textContent = texte;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(valeur === actuel));
    b.disabled = Boolean(desactive);
    if (aide) b.dataset.aide = aide;
    b.addEventListener('click', () => surChoix(valeur));
    zone.appendChild(b);
  }
  return zone;
}

function champ(libelle, valeur, surChange, attributs = {}) {
  const l = document.createElement('label');
  l.className = 'champ';
  l.textContent = libelle;
  const e = document.createElement('input');
  Object.assign(e, { type: 'text', value: valeur, ...attributs });
  e.addEventListener('change', () => surChange(e.value.trim()));
  l.appendChild(e);
  return l;
}

const formaterTemps = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export const ongletExport = {
  rendre(conteneur) {
    const p = etat.projet;
    const r = reglages();
    conteneur.innerHTML = '';
    const grille = document.createElement('div');
    grille.className = 'export-disposition';

    // 1. Quoi ?
    const b1 = bloc('1. Quoi exporter ?');
    const aBoucle = p.boucle.fin - p.boucle.debut > 0.2;
    const marqueurs = [...p.marqueurs].sort((a, b) => a.position - b.position);
    b1.appendChild(segments([
      { valeur: 'tout', texte: 'Tout le morceau' },
      { valeur: 'boucle', texte: 'La boucle', desactive: !aBoucle, aide: aBoucle ? 'Le passage de la boucle (sur la règle)' : 'Crée d\'abord une boucle (touche L ou glisse sur la règle)' },
      { valeur: 'passage', texte: 'Un passage', desactive: marqueurs.length === 0, aide: marqueurs.length ? 'Entre deux marqueurs (ex. le refrain)' : 'Ajoute des marqueurs (double-clic sous la règle) pour choisir un passage' },
    ], r.zone, (zone) => changer((e) => { e.zone = zone; }), 'Partie à exporter'));
    if (r.zone === 'passage' && marqueurs.length) {
      const ligne = document.createElement('div');
      ligne.className = 'ligne-champs';
      const choixMarqueur = (libelle, cle, avecFin) => {
        const l = document.createElement('label');
        l.className = 'champ';
        l.textContent = libelle;
        const s = document.createElement('select');
        const options = marqueurs.map((m) => ({ v: m.position, t: `${m.nom} (${formaterTemps(m.position)})` }));
        if (avecFin) options.push({ v: plageExport('tout').fin, t: 'Fin du morceau' });
        else options.unshift({ v: 0, t: 'Début du morceau' });
        for (const { v, t } of options) {
          const o = document.createElement('option');
          o.value = v; o.textContent = t; o.selected = Math.abs((r.passage[cle] ?? -1) - v) < 0.001;
          s.appendChild(o);
        }
        if (r.passage[cle] === null || r.passage[cle] === undefined) s.selectedIndex = avecFin ? Math.min(1, options.length - 1) : 0;
        s.addEventListener('change', () => changer((e) => { e.passage = { ...reglages().passage, [cle]: Number(s.value) }; }));
        l.appendChild(s);
        return { l, s };
      };
      const de = choixMarqueur('De', 'de', false);
      const a = choixMarqueur('Jusqu\'à', 'a', true);
      // On enregistre la sélection affichée si elle n'avait jamais été choisie
      if (r.passage.de === null || r.passage.a === null) {
        r.passage = { de: Number(de.s.value), a: Number(a.s.value) };
        queueMicrotask(() => changer((e) => { e.passage = { ...r.passage }; }));
      }
      ligne.append(de.l, a.l);
      b1.appendChild(ligne);
    }
    const plage = plageExport(r.zone, r.passage);
    const duree = document.createElement('p');
    duree.className = 'petit-libelle';
    duree.textContent = `Durée : ${formaterTemps(plage.fin - plage.debut)}`;
    b1.appendChild(duree);
    const norm = document.createElement('label');
    norm.className = 'case-a-cocher';
    norm.innerHTML = '<input type="checkbox"> Volume optimisé';
    norm.dataset.aide = '"Normaliser" : monte le volume au maximum possible sans saturer.';
    norm.querySelector('input').checked = r.normaliser;
    norm.querySelector('input').addEventListener('change', (ev) => changer((e) => { e.normaliser = ev.target.checked; }));
    b1.appendChild(norm);
    grille.appendChild(b1);

    // 2. Format
    const b2 = bloc('2. Format');
    b2.appendChild(segments([
      { valeur: 'mp3', texte: 'MP3', aide: 'Petit fichier : pour envoyer, écouter sur téléphone, poster.' },
      { valeur: 'wav', texte: 'WAV', aide: 'Qualité parfaite, gros fichier : pour un ingé son ou une distribution.' },
    ], r.format, (format) => changer((e) => { e.format = format; }), 'Format'));
    if (r.format === 'mp3') {
      b2.appendChild(segments([
        { valeur: 128, texte: '128 kbps', aide: 'Le plus léger (qualité correcte)' },
        { valeur: 192, texte: '192 kbps', aide: 'Bon compromis' },
        { valeur: 320, texte: '320 kbps', aide: 'Meilleure qualité MP3 (recommandé)' },
      ], r.qualite, (q) => changer((e) => { e.qualite = q; }), 'Qualité MP3'));
    } else {
      b2.appendChild(segments([
        { valeur: 16, texte: '16 bits', aide: 'Qualité CD' },
        { valeur: 24, texte: '24 bits', aide: 'Qualité studio (fichier plus gros)' },
      ], r.bits, (bits) => changer((e) => { e.bits = bits; }), 'Résolution WAV'));
    }
    const aide = document.createElement('p');
    aide.className = 'texte-aide';
    aide.style.fontSize = '12px';
    aide.textContent = p.master.mastering
      ? 'Mastering auto allumé : KARTER réécoute ton mix si besoin, puis l\'amène au volume choisi dans Mixage, sans saturer.'
      : 'Conseil : allume le « Mastering auto » dans l\'onglet Mixage pour un son plus fort et plus fini.';
    b2.appendChild(aide);
    grille.appendChild(b2);

    // 3. Infos du morceau
    const b3 = bloc('3. Infos du morceau');
    b3.appendChild(champ('Titre', r.titre, (v) => changer((e) => { e.titre = v; }), { placeholder: p.nom }));
    const ligne = document.createElement('div');
    ligne.className = 'ligne-champs';
    ligne.append(
      champ('Artiste', r.artiste, (v) => changer((e) => { e.artiste = v; }), { placeholder: 'Ton nom d\'artiste' }),
      champ('Année', r.annee, (v) => changer((e) => { e.annee = v; }), { inputMode: 'numeric', maxLength: 4 }),
    );
    b3.appendChild(ligne);
    const pochette = document.createElement('div');
    pochette.style.display = 'flex';
    pochette.style.alignItems = 'center';
    pochette.style.gap = '10px';
    const image = document.createElement('img');
    image.className = 'pochette-apercu';
    image.alt = 'Pochette';
    const fichierPochette = r.pochetteId ? etat.fichiers.get(r.pochetteId) : null;
    if (fichierPochette) {
      if (pochetteAffichee !== r.pochetteId) {
        if (urlPochette) URL.revokeObjectURL(urlPochette);
        urlPochette = URL.createObjectURL(new Blob([fichierPochette.octets], { type: fichierPochette.type }));
        pochetteAffichee = r.pochetteId;
      }
      image.src = urlPochette;
    }
    const choisir = document.createElement('button');
    choisir.className = 'btn-secondaire';
    choisir.textContent = fichierPochette ? 'Changer la pochette' : 'Ajouter une pochette';
    choisir.dataset.aide = 'Une image carrée JPEG ou PNG (idéalement 1000 × 1000 pixels), intégrée au MP3.';
    choisir.addEventListener('click', () => document.getElementById('entree-pochette').click());
    pochette.append(image, choisir);
    if (fichierPochette) {
      const retirer = document.createElement('button');
      retirer.className = 'btn-secondaire';
      retirer.textContent = 'Retirer';
      retirer.addEventListener('click', () => changer((e) => { e.pochetteId = null; }));
      pochette.appendChild(retirer);
    }
    b3.appendChild(pochette);
    if (r.format !== 'mp3') {
      const note = document.createElement('p');
      note.className = 'petit-libelle';
      note.textContent = 'Les infos et la pochette sont intégrées aux fichiers MP3.';
      b3.appendChild(note);
    }
    grille.appendChild(b3);

    // 4. Exporter
    const b4 = bloc('4. Exporter');
    const principal = document.createElement('button');
    principal.className = 'btn-principal';
    principal.id = 'btn-lancer-export';
    principal.textContent = `Exporter en ${r.format.toUpperCase()}`;
    const stems = document.createElement('button');
    stems.className = 'btn-secondaire';
    stems.textContent = 'Exporter les pistes séparées (ZIP)';
    stems.dataset.aide = 'Chaque piste dans son propre fichier WAV, avec ses effets : pour un ingé son ou un remix.';
    const progression = document.createElement('div');
    progression.className = 'barre-progression';
    progression.innerHTML = '<div></div>';
    progression.hidden = true;
    const statut = document.createElement('p');
    statut.className = 'petit-libelle';
    statut.setAttribute('aria-live', 'polite');
    const etape = (texte, f) => { statut.textContent = texte; progression.hidden = false; progression.firstChild.style.width = `${Math.round(f * 100)}%`; };
    const lancer = async (fonction, bouton) => {
      if (exportEnCours) return;
      if (!p.instru && p.pistes.every((x) => x.prises.length === 0)) {
        afficherMessage('Rien à exporter : importe une instru ou enregistre une prise d\'abord.', 'erreur');
        return;
      }
      exportEnCours = true;
      principal.disabled = stems.disabled = true;
      const r2 = reglages();
      const fichier = r2.pochetteId ? etat.fichiers.get(r2.pochetteId) : null;
      try {
        const res = await fonction({ ...r2, titre: r2.titre || p.nom, pochette: fichier ? { octets: fichier.octets, type: fichier.type } : null }, etape);
        afficherMessage(`Exporté : « ${res.nom} » (${(res.taille / 1048576).toFixed(1)} Mo). Regarde dans ton dossier Téléchargements.`, 'succes', 8000);
      } catch (erreur) {
        console.error(erreur);
        statut.textContent = '';
        afficherMessage(`L'export a échoué : ${erreur.message}`, 'erreur', 9000);
      } finally {
        exportEnCours = false;
        if (bouton.isConnected) principal.disabled = stems.disabled = false;
      }
    };
    principal.addEventListener('click', () => lancer(exporterMorceau, principal));
    stems.addEventListener('click', () => lancer(exporterStems, stems));
    b4.append(principal, stems, progression, statut);
    grille.appendChild(b4);
    conteneur.appendChild(grille);
  },
};

/** Le champ caché pour choisir une image de pochette (branché une fois au démarrage). */
export function activerChoixPochette() {
  document.getElementById('entree-pochette').addEventListener('change', async (ev) => {
    const f = ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    if (!/^image\/(jpeg|png)$/.test(f.type)) { afficherMessage('La pochette doit être une image JPEG ou PNG.', 'erreur'); return; }
    if (f.size > 5 * 1048576) { afficherMessage('Image trop lourde (5 Mo maximum). Réduis-la avant.', 'erreur'); return; }
    const id = nouvelId('pochette');
    etat.fichiers.set(id, { octets: await f.arrayBuffer(), type: f.type, nom: f.name });
    modifier('Ajouter une pochette', (p) => { p.export.pochetteId = id; });
    afficherMessage('Pochette ajoutée : elle sera intégrée au MP3.', 'succes');
  });
}
