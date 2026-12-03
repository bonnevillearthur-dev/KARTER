/* =====================================================================
   panneau.js — le panneau à onglets en bas de l'écran
   ---------------------------------------------------------------------
   Un seul panneau, 5 onglets : on change le contenu sans changer de page.
   À l'étape 1, chaque onglet explique ce qu'il contiendra et à quelle
   étape il sera codé.
   ===================================================================== */

// Le contenu de chaque onglet. Plus tard, chaque onglet aura son propre fichier.
const CONTENUS = {
  effets: {
    titre: 'Effets',
    texte: 'Ici tu donneras du style à ta voix : préréglages en 1 clic (« Voix rap », « Voix chant »…), '
      + 'gros boutons « Écho », « Grosse voix », « Voix plus régulière »… et un curseur « intensité » pour chaque effet.',
    etape: 5,
  },
  autotune: {
    titre: 'Autotune',
    texte: 'Corrige la justesse de ta voix, du naturel au très marqué. La tonalité détectée sur ton instru '
      + 'sera pré-remplie. Tu pourras l\'entendre en direct dans ton casque.',
    etape: 6,
  },
  notes: {
    titre: 'Notes',
    texte: 'L\'éditeur de notes : tu verras la courbe de ta voix et tu pourras corriger chaque note à la souris '
      + '(la déplacer, lisser le vibrato, la couper en deux…).',
    etape: 7,
  },
  mixage: {
    titre: 'Mixage',
    texte: 'Règle le volume de chaque piste, regroupe tes backs et tes ad-libs, fais baisser l\'instru '
      + 'quand tu rappes, et lance le mastering automatique.',
    etape: 9,
  },
  export: {
    titre: 'Export',
    texte: 'Exporte ton morceau en WAV ou en MP3 (avec titre, artiste et pochette), ou chaque piste séparément.',
    etape: 9,
  },
};

export class Panneau {
  constructor() {
    this.contenu = document.getElementById('panneau-contenu');
    this.onglets = document.querySelectorAll('.onglet');

    this.onglets.forEach((onglet) => {
      onglet.addEventListener('click', () => this.ouvrir(onglet.dataset.onglet));
    });
    this.ouvrir('effets');
  }

  /** Affiche l'onglet demandé et met en valeur son bouton. */
  ouvrir(nom) {
    this.onglets.forEach((onglet) => {
      onglet.setAttribute('aria-selected', String(onglet.dataset.onglet === nom));
    });
    const { titre, texte, etape } = CONTENUS[nom];
    this.contenu.innerHTML = `
      <h2 class="panneau-titre">${titre}</h2>
      <p class="panneau-texte">${texte}</p>
      <span class="badge-etape">Arrive à l'étape ${etape}</span>`;
  }
}
