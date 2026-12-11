/* =====================================================================
   test-micro.js — l'assistant "Test du micro"
   ---------------------------------------------------------------------
   4 étapes :
     1. Mettre son casque (sinon le micro capte l'instru).
     2. Choisir son micro et vérifier que la barre bouge.
     3. Réglage automatique du niveau : on rappe 5 secondes, KARTER règle
        le volume d'entrée pour que la voix soit forte sans saturer.
     4. Latence : un réglage fin si la voix est en avance ou en retard.
   ===================================================================== */

import * as micro from '../audio/micro.js';
import { mesurerLatence } from '../audio/mesure-latence.js';
import { etat, pisteParId } from '../etat/etat.js';
import { afficherMessage } from './messages.js';

const NB_SEGMENTS = 24;

export function ouvrirTestMicro() {
  let etape = 1;
  let animation = null;
  const fond = document.createElement('div');
  fond.className = 'fond-modal';
  const fenetre = document.createElement('div');
  fenetre.className = 'modal';
  fenetre.setAttribute('role', 'dialog');
  fenetre.setAttribute('aria-modal', 'true');
  fond.appendChild(fenetre);
  document.body.appendChild(fond);

  const fermer = () => {
    cancelAnimationFrame(animation);
    micro.reglerRetour(false, null);
    fond.remove();
  };
  fond.addEventListener('keydown', (e) => { if (e.key === 'Escape') fermer(); e.stopPropagation(); });

  /** Un grand vumètre qui suit le niveau du micro. */
  function grandVumetre() {
    const vu = document.createElement('div');
    vu.className = 'grand-vumetre';
    vu.setAttribute('role', 'meter');
    vu.setAttribute('aria-label', 'Niveau du micro');
    for (let i = 0; i < NB_SEGMENTS; i++) vu.appendChild(document.createElement('i'));
    const segments = [...vu.children];
    const tourner = () => {
      const allumes = Math.round(micro.niveauMicro() * NB_SEGMENTS);
      segments.forEach((s, i) => { s.className = i < allumes ? (i < 16 ? 'vert' : i < 21 ? 'jaune' : 'rouge') : ''; });
      animation = requestAnimationFrame(tourner);
    };
    cancelAnimationFrame(animation);
    tourner();
    return vu;
  }

  function entete(titre, texte) {
    fenetre.innerHTML = `<div class="etapes-test">${[1, 2, 3, 4].map((n) => `<span class="${n <= etape ? 'faite' : ''}"></span>`).join('')}</div>`;
    const h2 = document.createElement('h2');
    h2.textContent = `${etape}/4 · ${titre}`;
    const p = document.createElement('p');
    p.textContent = texte;
    fenetre.append(h2, p);
  }

  function boutons(liste) {
    const zone = document.createElement('div');
    zone.className = 'modal-boutons';
    for (const { texte, classe = 'btn-secondaire', action, desactive } of liste) {
      const b = document.createElement('button');
      b.className = classe;
      b.textContent = texte;
      b.disabled = Boolean(desactive);
      b.addEventListener('click', action);
      zone.appendChild(b);
    }
    fenetre.appendChild(zone);
    return zone;
  }

  async function afficher() {
    cancelAnimationFrame(animation);
    if (etape === 1) {
      entete('Mets ton casque', 'Pour enregistrer, il faut un casque ou des écouteurs. Sinon, le micro capte aussi l\'instru qui sort des enceintes, et ta voix sera noyée dedans.');
      const label = document.createElement('label');
      label.className = 'case-a-cocher';
      label.innerHTML = '<input type="checkbox"> J\'ai mis mon casque';
      fenetre.appendChild(label);
      const zone = boutons([
        { texte: 'Plus tard', action: fermer },
        { texte: 'Suivant', classe: 'btn-principal', desactive: true, action: async () => { etape = 2; afficher(); } },
      ]);
      label.querySelector('input').addEventListener('change', (e) => { zone.lastChild.disabled = !e.target.checked; });
      return;
    }

    if (etape === 2) {
      entete('Choisis ton micro', 'Parle ou rappe : la barre doit bouger. Si elle ne bouge pas, choisis un autre micro dans la liste.');
      const resultat = await micro.ouvrirMicro();
      if (!resultat.ok) {
        const p = document.createElement('p');
        p.style.color = 'var(--alerte)';
        p.textContent = resultat.message;
        fenetre.appendChild(p);
        boutons([{ texte: 'Fermer', action: fermer }, { texte: 'Réessayer', classe: 'btn-principal', action: afficher }]);
        return;
      }
      const choix = document.createElement('select');
      choix.setAttribute('aria-label', 'Micro');
      for (const m of await micro.listerMicros()) {
        const o = document.createElement('option');
        o.value = m.id;
        o.textContent = m.nom;
        o.selected = m.id === micro.reglagesMicro.appareil;
        choix.appendChild(o);
      }
      choix.addEventListener('change', async () => { await micro.ouvrirMicro(choix.value); afficher(); });
      fenetre.append(choix, grandVumetre());
      // On s'entend dans le casque pendant le test
      micro.reglerRetour(true, pisteParId(etat.pisteArmee) ?? etat.projet.pistes[0]);
      boutons([
        { texte: 'Retour', action: () => { etape = 1; afficher(); } },
        { texte: 'Suivant', classe: 'btn-principal', action: () => { etape = 3; afficher(); } },
      ]);
      return;
    }

    if (etape === 3) {
      entete('Réglage automatique du niveau', 'Clique sur « Commencer », puis rappe ou chante ton passage le plus fort pendant 5 secondes, à la distance où tu enregistreras (environ une main du micro).');
      const vu = grandVumetre();
      const info = document.createElement('p');
      info.setAttribute('aria-live', 'polite');
      fenetre.append(vu, info);
      const zone = boutons([
        { texte: 'Retour', action: () => { etape = 2; afficher(); } },
        { texte: 'Passer', action: () => { etape = 4; afficher(); } },
        {
          texte: 'Commencer', classe: 'btn-principal', action: async () => {
            [...zone.children].forEach((b) => { b.disabled = true; });
            const resultat = await mesurerNiveau(info);
            info.textContent = resultat;
            [...zone.children].forEach((b) => { b.disabled = false; });
            zone.lastChild.textContent = 'Recommencer';
            const suivant = document.createElement('button');
            suivant.className = 'btn-principal';
            suivant.textContent = 'Suivant';
            suivant.addEventListener('click', () => { etape = 4; afficher(); });
            zone.appendChild(suivant);
          },
        },
      ]);
      return;
    }

    // Étape 4
    entete('Décalage (latence)', 'KARTER corrige tout seul le petit retard entre ton casque et ton micro. Si après un enregistrement ta voix te semble en retard ou en avance sur l\'instru, ajuste ici, puis réenregistre.');
    const estime = Math.round((micro.latenceTotale() - micro.reglagesMicro.latenceManuelleMs / 1000) * 1000);
    const ligne = document.createElement('label');
    ligne.className = 'fx-curseur';
    ligne.style.gridTemplateColumns = '120px 1fr 60px';
    // Plage large : une carte son USB sous Windows peut avoir plus de 150 ms de retard
    ligne.innerHTML = `Correction en plus<input type="range" min="-200" max="600" step="5" value="${micro.reglagesMicro.latenceManuelleMs}"><output>${micro.reglagesMicro.latenceManuelleMs} ms</output>`;
    const curseur = ligne.querySelector('input');
    curseur.addEventListener('input', () => {
      micro.reglagesMicro.latenceManuelleMs = Number(curseur.value);
      micro.sauverReglagesMicro(); // gardé même si on ferme avec Échap
      ligne.querySelector('output').textContent = `${curseur.value} ms`;
    });
    const aide = document.createElement('p');
    aide.textContent = `Latence estimée par le navigateur : environ ${estime} ms (souvent faux avec une carte son USB). Voix en retard → augmente. Voix en avance → diminue.`;

    // Mesure automatique : KARTER envoie des bips dans le casque et écoute quand le micro les reçoit
    const mesure = document.createElement('div');
    mesure.className = 'mesure-latence';
    const explication = document.createElement('p');
    explication.textContent = 'Plus simple : pose l\'écouteur de ton casque contre le micro, puis clique. KARTER envoie quelques petits bips (4 secondes) et calcule tout seul le bon réglage.';
    const bouton = document.createElement('button');
    bouton.className = 'btn-principal';
    bouton.textContent = 'Mesurer automatiquement';
    const resultat = document.createElement('p');
    resultat.className = 'petit-libelle';
    bouton.addEventListener('click', async () => {
      bouton.disabled = true;
      bouton.textContent = 'Écoute des bips…';
      resultat.textContent = '';
      try {
        const { ms } = await mesurerLatence();
        // La correction manuelle = latence réelle mesurée − ce que le navigateur estimait déjà
        const manuel = Math.max(-200, Math.min(600, Math.round(ms - estime)));
        micro.reglagesMicro.latenceManuelleMs = manuel;
        micro.sauverReglagesMicro();
        curseur.value = String(manuel);
        ligne.querySelector('output').textContent = `${manuel} ms`;
        resultat.textContent = `Latence réelle mesurée : ${Math.round(ms)} ms. Réglage appliqué (${manuel} ms). Refais un enregistrement pour vérifier.`;
      } catch (erreur) {
        resultat.textContent = erreur.message;
      } finally {
        bouton.disabled = false;
        bouton.textContent = 'Mesurer automatiquement';
      }
    });
    mesure.append(explication, bouton, resultat);
    fenetre.append(ligne, aide, mesure);
    boutons([
      { texte: 'Retour', action: () => { etape = 3; afficher(); } },
      {
        texte: 'Terminer', classe: 'btn-principal', action: () => {
          micro.reglagesMicro.teste = true;
          micro.sauverReglagesMicro();
          fermer();
          afficherMessage('Micro prêt ! Arme une piste (bouton R) et appuie sur REC.', 'succes');
        },
      },
    ]);
  }

  /** Mesure le niveau pendant 5 s et règle le gain d'entrée. */
  async function mesurerNiveau(info) {
    let pic = 0;
    const debut = performance.now();
    await new Promise((resoudre) => {
      const mesurer = () => {
        const reste = 5 - (performance.now() - debut) / 1000;
        info.textContent = `Vas-y… ${Math.ceil(Math.max(0, reste))} s`;
        pic = Math.max(pic, micro.niveauBrutMicro()); // niveau mesuré AVANT le gain : le résultat ne dépend pas du réglage actuel
        // Toutes les 30 ms : l'analyseur voit les 43 dernières ms, on ne rate donc aucun pic
        if (reste > 0) setTimeout(mesurer, 30); else resoudre();
      };
      mesurer();
    });
    if (pic < 0.003) return 'Je n\'ai rien entendu. Vérifie que le bon micro est choisi (étape précédente) et qu\'il n\'est pas coupé.';
    if (pic >= 0.99) {
      micro.reglerGain(0.5);
      return 'Ton micro sature déjà avant KARTER. J\'ai baissé le niveau, mais baisse aussi le volume du micro dans les réglages son de Windows.';
    }
    // Objectif : que ton passage le plus fort atteigne la moitié du maximum (marge de sécurité)
    const gain = Math.max(0.25, Math.min(8, 0.5 / pic));
    micro.reglerGain(gain);
    if (gain >= 8) return 'Ton micro est très faible. J\'ai monté le niveau au maximum : rapproche-toi du micro ou monte son volume dans Windows.';
    return `Niveau réglé ! (gain × ${gain.toFixed(1)}). Ta voix sera forte sans saturer.`;
  }

  afficher();
}
