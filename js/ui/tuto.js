/* =====================================================================
   tuto.js — la visite guidée du premier lancement
   ---------------------------------------------------------------------
   Au tout premier lancement, KARTER montre les zones importantes une
   par une : un cadre violet entoure l'élément, une bulle explique.
   On peut passer à tout moment (Échap) et la revoir plus tard
   (touche ? → "Revoir le tuto").
   ===================================================================== */

import { ouvrirTestMicro } from './test-micro.js';

const CLE = 'karter-tuto-vu';

const ETAPES = [
  { cible: null, titre: 'Bienvenue dans KARTER !',
    texte: 'Ton studio pour enregistrer du rap et du chant. Un projet exemple est ouvert : appuie sur Espace pour l\'écouter. On fait le tour en 8 étapes ?' },
  { cible: '#nav-contenu .nav-boutons', titre: '1. Importe ton instru',
    texte: 'Un MP3 ou un WAV. Tu peux aussi le glisser directement sur la timeline. KARTER détecte son tempo et sa tonalité tout seul.' },
  { cible: () => document.getElementById('champ-bpm')?.parentElement?.parentElement, titre: '2. Tempo et tonalité',
    texte: 'Détectés automatiquement. Le tempo cale le métronome et l\'écho ; la tonalité guide l\'autotune. Si ça ne colle pas, corrige ici.' },
  { cible: '#message-micro', titre: '3. Teste ton micro',
    texte: 'Clique ici : KARTER règle le volume du micro pour toi et vérifie le bruit et le décalage. Mets un casque, sinon le micro capte l\'instru.',
    action: { texte: 'Tester maintenant', faire: ouvrirTestMicro } },
  { cible: () => document.querySelector('.piste[data-piste] .piste-entete') ?? document.querySelector('.ajout-piste'), titre: '4. Tes pistes',
    texte: 'Jusqu\'à 16 pistes de voix. Le bouton R "arme" la piste qui va enregistrer. Chaque enregistrement crée une prise : choisis la meilleure sous le nom de la piste.' },
  { cible: '#btn-rec', titre: '5. Enregistre',
    texte: 'Appuie sur REC (ou R) : décompte 1-2-3-4, puis tu rappes. Re-appuie pour arrêter : ta prise se rejoue toute seule.' },
  { cible: '#panneau', titre: '6. Effets, autotune, notes, mixage',
    texte: 'Tout se règle ici, sur la piste sélectionnée. Commence par un préréglage (Voix rap, Voix chant, Voix robot…) puis ajuste avec les boutons ronds. Le bouton orange « Avant / Après » (touche A) te fait entendre la différence.' },
  { cible: '#btn-exporter', titre: '7. Exporte',
    texte: 'En MP3 ou en WAV, avec titre, artiste et pochette. Ton projet, lui, se sauvegarde tout seul dans le navigateur.' },
  { cible: '#btn-annuler', titre: '8. Pas de stress',
    texte: 'Ctrl+Z annule n\'importe quelle action. Appuie sur ? pour voir tous les raccourcis. Laisse la souris sur un bouton pour avoir une explication. À toi de jouer !' },
];

export function tutoDejaVu() {
  try { return localStorage.getItem(CLE) === '1'; } catch { return true; }
}

export function lancerTuto() {
  document.querySelector('.tuto-cible')?.remove();
  document.querySelector('.tuto-bulle')?.remove();
  let index = 0;
  const cadre = document.createElement('div');
  cadre.className = 'tuto-cible';
  const bulle = document.createElement('div');
  bulle.className = 'tuto-bulle';
  bulle.setAttribute('role', 'dialog');
  bulle.setAttribute('aria-modal', 'true');
  document.body.append(cadre, bulle);

  const fermer = () => {
    cadre.remove();
    bulle.remove();
    window.removeEventListener('resize', afficher);
    document.removeEventListener('keydown', clavier, true);
    try { localStorage.setItem(CLE, '1'); } catch { /* rien */ }
  };
  const clavier = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fermer(); }
    if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); suivant(); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); if (index > 0) { index--; afficher(); } }
  };
  const suivant = () => { if (index < ETAPES.length - 1) { index++; afficher(); } else fermer(); };

  function afficher() {
    const etape = ETAPES[index];
    const element = typeof etape.cible === 'function' ? etape.cible() : etape.cible ? document.querySelector(etape.cible) : null;
    const zone = element?.getBoundingClientRect();
    if (zone && zone.width > 0) {
      const marge = 6;
      Object.assign(cadre.style, { display: 'block', left: `${zone.left - marge}px`, top: `${zone.top - marge}px`, width: `${zone.width + marge * 2}px`, height: `${zone.height + marge * 2}px` });
    } else {
      // Pas de cible : on assombrit tout l'écran et la bulle se met au centre
      Object.assign(cadre.style, { display: 'block', left: '50%', top: '40%', width: '0px', height: '0px' });
    }
    bulle.innerHTML = '';
    const compteur = document.createElement('span');
    compteur.className = 'petit-libelle';
    compteur.textContent = `Visite guidée · ${index + 1} / ${ETAPES.length}`;
    const h = document.createElement('h3');
    h.textContent = etape.titre;
    const p = document.createElement('p');
    p.textContent = etape.texte;
    const boutons = document.createElement('div');
    boutons.className = 'modal-boutons';
    const passer = document.createElement('button');
    passer.className = 'btn-secondaire';
    passer.textContent = index === ETAPES.length - 1 ? 'Fermer' : 'Passer';
    passer.addEventListener('click', fermer);
    const ok = document.createElement('button');
    ok.className = 'btn-principal';
    ok.textContent = index === 0 ? 'C\'est parti' : index === ETAPES.length - 1 ? 'Terminer' : 'Suivant';
    ok.addEventListener('click', suivant);
    boutons.append(passer, ok);
    if (etape.action) {
      // Un raccourci : on quitte la visite pour faire l'action tout de suite (on peut revoir le tuto avec ?)
      const direct = document.createElement('button');
      direct.className = 'btn-secondaire';
      direct.textContent = etape.action.texte;
      direct.addEventListener('click', () => { fermer(); etape.action.faire(); });
      boutons.insertBefore(direct, ok);
    }
    bulle.append(h, p, compteur, boutons);

    // Placement de la bulle : à côté de la cible, sans sortir de l'écran
    const lb = bulle.offsetWidth, hb = bulle.offsetHeight;
    let x = window.innerWidth / 2 - lb / 2, y = window.innerHeight * 0.4 - hb / 2;
    if (zone && zone.width > 0) {
      x = zone.left;
      y = zone.bottom + 14;
      if (y + hb > window.innerHeight - 10) y = zone.top - hb - 14;           // au-dessus
      if (y < 10) { y = Math.max(10, zone.top); x = zone.right + 14; }          // à droite
      if (x + lb > window.innerWidth - 10) x = window.innerWidth - lb - 10;
      x = Math.max(10, x);
    }
    bulle.style.left = `${x}px`;
    bulle.style.top = `${y}px`;
    ok.focus();
  }
  window.addEventListener('resize', afficher);
  document.addEventListener('keydown', clavier, true);
  afficher();
}
