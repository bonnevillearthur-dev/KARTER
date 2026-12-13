/* =====================================================================
   test-micro.js — l'assistant "Test du micro"
   ---------------------------------------------------------------------
   6 étapes :
     1. Mettre son casque (sinon le micro capte l'instru).
     2. Choisir son micro et vérifier que la barre bouge.
     3. Niveau : d'abord 2 secondes de silence (KARTER écoute le bruit de
        la pièce), puis 5 secondes à fond. KARTER règle le volume d'entrée
        pour que la voix soit forte sans saturer.
     4. Écoute-toi : on enregistre 5 secondes et on les rejoue. C'est la
        seule vraie preuve que le micro sonne bien.
     5. Latence : mesure automatique (bips) ou réglage à la main.
     6. Bilan : un voyant par point vérifié, avec un conseil si besoin.
   ===================================================================== */

import * as micro from '../audio/micro.js';
import { mesurerLatence } from '../audio/mesure-latence.js';
import { obtenirContexte, obtenirSortie } from '../audio/moteur.js';
import { mettreEnPause } from '../audio/enregistrement.js';
import { etat, pisteParId } from '../etat/etat.js';
import { afficherMessage } from './messages.js';
import { DB_MIN, fractionVumetre, couleurSegment, niveauVersDb } from './vumetres.js';

const NB_SEGMENTS = 24;
const NB_ETAPES = 6;
// La zone à viser sur le vumètre quand on rappe fort : entre -18 et -6 dB
const CIBLE_DB = [-18, -6];

/** Écart (en dB) entre la voix et le bruit de la pièce → un verdict simple. */
function verdictBruit(ecartDb) {
  if (ecartDb >= 40) return { classe: 'ok', texte: 'Pièce calme : parfait.' };
  if (ecartDb >= 25) return { classe: 'attention', texte: 'Un peu de bruit de fond (ventilateur, PC…). Allume « Réduction de bruit » dans les effets de ta piste.' };
  return { classe: 'alerte', texte: 'Beaucoup de bruit de fond. Éloigne le micro du PC, coupe ventilateur et fenêtre, et rapproche-toi du micro.' };
}

export function ouvrirTestMicro() {
  let etape = 1;
  let animation = null;
  let lecture = null;       // la réécoute en cours (étape 4)
  let dernierEssai = null;  // le dernier enregistrement d'essai (pour le réécouter)
  const bilan = {};         // ce qu'on a mesuré, affiché à la fin
  mettreEnPause();          // l'instru fausserait les mesures

  const fond = document.createElement('div');
  fond.className = 'fond-modal';
  const fenetre = document.createElement('div');
  fenetre.className = 'modal';
  fenetre.setAttribute('role', 'dialog');
  fenetre.setAttribute('aria-modal', 'true');
  fond.appendChild(fenetre);
  document.body.appendChild(fond);

  // Un micro branché ou débranché pendant qu'on choisit : la liste se met à jour toute seule
  const surBranchement = () => { if (etape === 2) afficher(); };
  navigator.mediaDevices?.addEventListener?.('devicechange', surBranchement);

  const arreterLecture = () => { try { lecture?.stop(); } catch { /* déjà finie */ } lecture = null; };
  const fermer = () => {
    cancelAnimationFrame(animation);
    arreterLecture();
    navigator.mediaDevices?.removeEventListener?.('devicechange', surBranchement);
    micro.reglerRetour(false, null);
    fond.remove();
  };
  fond.addEventListener('keydown', (e) => { if (e.key === 'Escape') fermer(); e.stopPropagation(); });

  const pisteRetour = () => pisteParId(etat.pisteArmee) ?? etat.projet.pistes[0];

  /**
   * Un grand vumètre (échelle en dB, 2 dB par segment) qui suit le niveau du micro.
   * @param {{ brut?: boolean, cible?: boolean, aChaqueImage?: Function }} options
   *   brut  = niveau AVANT le gain de KARTER (ce que la carte son envoie)
   *   cible = encadre la zone à viser quand on rappe fort
   *   aChaqueImage = une fonction appelée à chaque image (pour animer autre chose en même temps)
   */
  function grandVumetre({ brut = false, cible = false, aChaqueImage = null } = {}) {
    const vu = document.createElement('div');
    vu.className = 'grand-vumetre';
    vu.setAttribute('role', 'meter');
    vu.setAttribute('aria-label', 'Niveau du micro');
    for (let i = 0; i < NB_SEGMENTS; i++) {
      const segment = document.createElement('i');
      const db = DB_MIN + ((i + 1) / NB_SEGMENTS) * -DB_MIN;
      if (cible && db > CIBLE_DB[0] && db <= CIBLE_DB[1]) segment.dataset.cible = '1';
      vu.appendChild(segment);
    }
    const segments = [...vu.children];
    const tourner = () => {
      const niveau = brut ? micro.niveauBrutMicro() : micro.niveauMicro();
      const allumes = Math.round(fractionVumetre(niveau) * NB_SEGMENTS);
      segments.forEach((s, i) => { s.className = i < allumes ? couleurSegment(i, NB_SEGMENTS) : ''; });
      aChaqueImage?.();
      animation = requestAnimationFrame(tourner);
    };
    cancelAnimationFrame(animation);
    tourner();
    return vu;
  }

  function entete(titre, texte) {
    const numeros = Array.from({ length: NB_ETAPES }, (_, i) => i + 1);
    fenetre.innerHTML = `<div class="etapes-test">${numeros.map((n) => `<span class="${n <= etape ? 'faite' : ''}"></span>`).join('')}</div>`;
    const h2 = document.createElement('h2');
    h2.textContent = `${etape}/${NB_ETAPES} · ${titre}`;
    const p = document.createElement('p');
    p.textContent = texte;
    fenetre.append(h2, p);
  }

  function paragraphe(texte, classe = '') {
    const p = document.createElement('p');
    if (classe) p.className = classe;
    p.textContent = texte;
    return p;
  }

  /**
   * Le choix de l'entrée, pour une carte son à 2 entrées (ex. MiniFuse 2) :
   * un petit niveau par entrée (pour voir où le micro est branché) + une liste de choix.
   * Renvoie { bloc, animer } : "animer" met les niveaux à jour (appelé à chaque image).
   */
  function blocEntree() {
    const bloc = document.createElement('div');
    bloc.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:10px';
    bloc.appendChild(paragraphe('Ta carte son a 2 entrées. Parle : la barre qui bouge te montre où ton micro est branché. Choisis cette entrée, ou laisse « Automatique » : KARTER la trouve tout seul.', 'petit-libelle'));

    // Un petit niveau par entrée
    const lignes = [1, 2].map((numero) => {
      const ligne = document.createElement('div');
      ligne.style.cssText = 'display:grid;grid-template-columns:70px 1fr;gap:8px;align-items:center;font-size:12px';
      const nom = document.createElement('span');
      nom.textContent = `Entrée ${numero}`;
      const barre = document.createElement('div');
      barre.style.cssText = 'height:8px;border-radius:4px;background:var(--ligne-2);overflow:hidden';
      const remplissage = document.createElement('div');
      remplissage.style.cssText = 'height:100%;width:0;background:var(--vert)';
      barre.appendChild(remplissage);
      ligne.append(nom, barre);
      bloc.appendChild(ligne);
      return { ligne, remplissage };
    });

    const choixEntree = document.createElement('select');
    choixEntree.setAttribute('aria-label', 'Entrée de la carte son');
    for (const [valeur, texte] of [['auto', 'Automatique'], ['1', 'Entrée 1'], ['2', 'Entrée 2'], ['les-deux', 'Les deux']]) {
      const o = document.createElement('option');
      o.value = valeur;
      o.textContent = texte;
      o.selected = valeur === micro.reglagesMicro.entree;
      choixEntree.appendChild(o);
    }
    // Pas besoin de rouvrir le micro : KARTER bascule juste d'entrée
    choixEntree.addEventListener('change', () => micro.choisirEntree(choixEntree.value));

    const statut = paragraphe('', 'petit-libelle');
    statut.setAttribute('aria-live', 'polite');
    bloc.append(choixEntree, statut);

    const animer = () => {
      const niveaux = micro.niveauxVoiesMicro();
      const etatActuel = micro.etatEntree();
      lignes.forEach(({ ligne, remplissage }, i) => {
        remplissage.style.width = `${Math.round(fractionVumetre(niveaux[i]) * 100)}%`;
        // L'entrée qui n'est pas utilisée est grisée
        const utilisee = etatActuel.voies === 'les-deux' || etatActuel.voies === String(i + 1);
        ligne.style.opacity = utilisee ? '1' : '0.45';
      });
      const texte = texteEntree(etatActuel);
      if (statut.textContent !== texte) statut.textContent = texte; // on ne réécrit que si ça change
    };
    return { bloc, animer };
  }

  /** Une phrase simple qui dit quelle entrée KARTER utilise, et pourquoi. */
  function texteEntree({ mode, voies, enEcoute, raison }) {
    if (mode === 'auto') {
      if (enEcoute) return 'Automatique : parle ou rappe quelques secondes, KARTER cherche où arrive ton micro…';
      if (raison === 'une-seule') return `Automatique : ton micro est sur l'entrée ${voies}. L'autre entrée, vide, est coupée (moins de souffle).`;
      if (raison === 'identiques') return 'Automatique : ton micro envoie le même son sur les 2 voies. KARTER n\'en garde qu\'une (sinon le niveau serait doublé).';
      if (raison === 'differentes') return 'Automatique : du son arrive sur les 2 entrées (2 micros ?). KARTER garde les deux.';
      return voies === 'les-deux' ? 'Automatique : les 2 entrées sont utilisées.' : `Automatique : entrée ${voies}.`;
    }
    if (mode === 'les-deux') return 'Les 2 entrées sont additionnées. Avec un seul micro, choisis plutôt son entrée : il y aura moins de souffle.';
    return `Seule l'entrée ${mode} est utilisée.`;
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

  const aller = (n) => { arreterLecture(); etape = n; afficher(); };

  /** Appelle "tic(secondes restantes)" toutes les 30 ms pendant "duree" secondes. */
  function chrono(duree, tic) {
    const debut = performance.now();
    return new Promise((resoudre) => {
      const tourner = () => {
        const reste = duree - (performance.now() - debut) / 1000;
        tic(Math.ceil(Math.max(0, reste)));
        // Toutes les 30 ms : l'analyseur voit les 43 dernières ms, on ne rate donc aucun pic
        if (reste > 0 && fond.isConnected) setTimeout(tourner, 30); else resoudre();
      };
      tourner();
    });
  }

  async function afficher() {
    cancelAnimationFrame(animation);
    if (etape === 1) {
      entete('Mets ton casque', 'Pour enregistrer, il faut un casque ou des écouteurs. Sinon, le micro capte aussi l\'instru qui sort des enceintes, et ta voix sera noyée dedans.');
      fenetre.appendChild(paragraphe('Préfère un casque à fil : en Bluetooth, le son arrive en retard et tu ne seras pas calé sur l\'instru.', 'petit-libelle'));
      const label = document.createElement('label');
      label.className = 'case-a-cocher';
      label.innerHTML = '<input type="checkbox"> J\'ai mis mon casque';
      fenetre.appendChild(label);
      const zone = boutons([
        { texte: 'Plus tard', action: fermer },
        { texte: 'Suivant', classe: 'btn-principal', desactive: true, action: () => aller(2) },
      ]);
      label.querySelector('input').addEventListener('change', (e) => { zone.lastChild.disabled = !e.target.checked; });
      return;
    }

    if (etape === 2) {
      entete('Choisis ton micro', 'Parle ou rappe : la barre doit bouger. Si elle ne bouge pas, choisis un autre micro dans la liste.');
      const resultat = await micro.ouvrirMicro();
      if (etape !== 2 || !fond.isConnected) return; // on a changé d'étape pendant l'ouverture
      if (!resultat.ok) {
        const p = paragraphe(resultat.message);
        p.style.color = 'var(--alerte)';
        fenetre.appendChild(p);
        boutons([{ texte: 'Fermer', action: fermer }, { texte: 'Réessayer', classe: 'btn-principal', action: afficher }]);
        return;
      }
      bilan.micro = resultat.nom;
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
      fenetre.appendChild(choix);
      // Un micro jamais testé alors qu'un autre l'a été : ses réglages repartent de zéro
      if (resultat.nouveau) {
        fenetre.appendChild(paragraphe('Nouveau micro : refais le niveau (étape 3) et la latence (étape 5) avec celui-ci. Les réglages de ton autre micro restent en mémoire.', 'avertissement-test'));
      }
      // Carte son à 2 entrées : on choisit laquelle utiliser (n'apparaît que s'il y a vraiment 2 voies)
      const entree = micro.nombreVoiesMicro() === 2 ? blocEntree() : null;
      if (entree) fenetre.appendChild(entree.bloc);
      fenetre.appendChild(grandVumetre({ aChaqueImage: entree?.animer }));
      if (micro.estBluetooth(resultat.nom)) {
        fenetre.appendChild(paragraphe('Ce micro a l\'air d\'être en Bluetooth : le son sera en retard et de qualité « téléphone ». Si tu peux, choisis un micro à fil (USB ou carte son).', 'avertissement-test'));
      }
      // On s'entend dans le casque pendant le test
      micro.reglerRetour(true, pisteRetour());
      boutons([
        { texte: 'Retour', action: () => aller(1) },
        { texte: 'Suivant', classe: 'btn-principal', action: () => aller(3) },
      ]);
      return;
    }

    if (etape === 3) {
      entete('Règle le niveau', 'Rappe ou chante ton passage le plus fort, à la distance où tu enregistreras (environ une main du micro) : la barre doit monter dans la zone encadrée, sans toucher le rouge.');
      fenetre.appendChild(paragraphe('Ta carte son ou ton micro a un bouton GAIN ? Tourne-le maintenant pour arriver dans la zone : c\'est le réglage le plus propre. Ensuite clique sur « Commencer » : KARTER écoute 2 secondes de silence, puis 5 secondes de ta voix, et ajuste le reste tout seul.', 'petit-libelle'));
      const vu = grandVumetre({ brut: true, cible: true });
      const info = paragraphe('');
      info.className = 'resultat-test';
      info.setAttribute('aria-live', 'polite');
      fenetre.append(vu, info);
      const zone = boutons([
        { texte: 'Retour', action: () => aller(2) },
        { texte: 'Passer', action: () => aller(4) },
        {
          texte: 'Commencer', classe: 'btn-principal', action: async () => {
            [...zone.children].forEach((b) => { b.disabled = true; });
            const resultat = await mesurerNiveau(info);
            if (etape !== 3 || !fond.isConnected) return;
            info.textContent = resultat;
            [...zone.children].forEach((b) => { b.disabled = false; });
            zone.children[2].textContent = 'Recommencer';
            zone.children[2].className = 'btn-secondaire';
            if (zone.children.length < 4) {
              const suivant = document.createElement('button');
              suivant.className = 'btn-principal';
              suivant.textContent = 'Suivant';
              suivant.addEventListener('click', () => aller(4));
              zone.appendChild(suivant);
            }
          },
        },
      ]);
      return;
    }

    if (etape === 4) {
      entete('Écoute-toi', 'Le meilleur test, c\'est ton oreille. Clique sur « Enregistrer 5 s », rappe quelques mots : KARTER te les rejoue juste après.');
      micro.reglerRetour(true, pisteRetour());
      const vu = grandVumetre();
      const info = paragraphe('');
      info.className = 'resultat-test';
      info.setAttribute('aria-live', 'polite');
      fenetre.append(vu, info);
      const zone = boutons([
        { texte: 'Retour', action: () => aller(3) },
        { texte: 'Réécouter', desactive: !dernierEssai, action: () => rejouer(info) },
        {
          texte: 'Enregistrer 5 s', action: async () => {
            [...zone.children].forEach((b) => { b.disabled = true; });
            await enregistrerEssai(info);
            if (etape !== 4 || !fond.isConnected) return;
            [...zone.children].forEach((b) => { b.disabled = false; });
            zone.children[1].disabled = !dernierEssai;
          },
        },
        { texte: 'Suivant', classe: 'btn-principal', action: () => aller(5) },
      ]);
      return;
    }

    if (etape === 5) {
      entete('Décalage (latence)', 'KARTER corrige tout seul le petit retard entre ton casque et ton micro. Le plus fiable est de le mesurer : ça prend 6 secondes.');
      const estime = Math.round((micro.latenceTotale() - micro.reglagesMicro.latenceManuelleMs / 1000) * 1000);

      // Mesure automatique : KARTER envoie des bips dans le casque et écoute quand le micro les reçoit
      const mesure = document.createElement('div');
      mesure.className = 'mesure-latence';
      const explication = paragraphe('Retire le casque de tes oreilles (les bips sont forts), pose un écouteur contre le micro, puis clique. KARTER envoie quelques bips et calcule le bon réglage.');
      const bouton = document.createElement('button');
      bouton.className = 'btn-principal';
      bouton.textContent = 'Mesurer automatiquement';
      const resultat = paragraphe('', 'petit-libelle');
      resultat.setAttribute('aria-live', 'polite');

      const ligne = document.createElement('label');
      ligne.className = 'fx-curseur';
      ligne.style.gridTemplateColumns = '120px 1fr 60px';
      // Plage large : une carte son USB sous Windows peut avoir plus de 150 ms de retard
      ligne.innerHTML = `Correction en plus<input type="range" min="-200" max="900" step="5" value="${micro.reglagesMicro.latenceManuelleMs}"><output>${micro.reglagesMicro.latenceManuelleMs} ms</output>`;
      const curseur = ligne.querySelector('input');
      curseur.addEventListener('input', () => {
        micro.reglagesMicro.latenceManuelleMs = Number(curseur.value);
        micro.sauverReglagesMicro(); // gardé même si on ferme avec Échap
        ligne.querySelector('output').textContent = `${curseur.value} ms`;
      });
      const aide = paragraphe(`Ou à la main, après un enregistrement : voix en retard sur l'instru → augmente ; voix en avance → diminue. (Le navigateur estime environ ${estime} ms, souvent faux avec une carte son USB.)`, 'petit-libelle');

      bouton.addEventListener('click', async () => {
        bouton.disabled = true;
        bouton.textContent = 'Écoute des bips…';
        resultat.textContent = '';
        try {
          const { ms, tresGrande } = await mesurerLatence();
          // La correction manuelle = latence réelle mesurée − ce que le navigateur estimait déjà
          const manuel = Math.max(-200, Math.min(900, Math.round(ms - estime)));
          micro.reglagesMicro.latenceManuelleMs = manuel;
          micro.sauverReglagesMicro();
          bilan.latenceMs = Math.round(ms);
          curseur.value = String(manuel);
          ligne.querySelector('output').textContent = `${manuel} ms`;
          resultat.textContent = `Latence réelle mesurée : ${Math.round(ms)} ms. Réglage appliqué : ta voix sera calée sur l'instru.`
            + (tresGrande ? ' C\'est un très gros retard (typique du Bluetooth) : avec un casque à fil, ce sera bien plus confortable.' : '');
          majRetour();
        } catch (erreur) {
          resultat.textContent = erreur.message;
        } finally {
          bouton.disabled = false;
          bouton.textContent = 'Mesurer automatiquement';
        }
      });
      mesure.append(explication, bouton, resultat);

      // Le retour casque : comment tu t'entends pendant la prise (et avec quel retard)
      const blocRetour = document.createElement('div');
      blocRetour.className = 'choix-retour';
      const titreRetour = document.createElement('b');
      titreRetour.textContent = 'Dans ton casque pendant la prise';
      const choix = document.createElement('div');
      choix.className = 'choix-retour-boutons';
      choix.setAttribute('role', 'radiogroup');
      choix.setAttribute('aria-label', 'Retour casque');
      const OPTIONS_RETOUR = [
        { mode: 'effets', texte: 'Avec les effets', aide: 'Tu t\'entends avec tous les effets de la piste (compresseur, autotune en direct…). Le plus agréable, si le retard reste faible.' },
        { mode: 'rapide', texte: 'Rapide', aide: 'Sans le compresseur ni l\'autotune en direct, les deux effets qui retardent ta voix. Le retard le plus court possible avec KARTER.' },
        { mode: 'coupe', texte: 'Écoute directe de ma carte son', aide: 'KARTER ne te renvoie pas ta voix : tu t\'entends par la carte son (bouton MIX ou DIRECT MONITOR), sans aucun retard. Mais sans effets.' },
      ];
      const boutonsRetour = OPTIONS_RETOUR.map((o) => {
        const b = document.createElement('button');
        b.className = 'puce';
        b.textContent = o.texte;
        b.dataset.aide = o.aide;
        b.setAttribute('role', 'radio');
        b.addEventListener('click', () => {
          micro.choisirModeRetour(o.mode);
          // On s'entend dans le nouveau mode tout de suite (sauf pendant la mesure : pas de larsen)
          if (o.mode !== 'coupe' && !bouton.disabled) micro.reglerRetour(true, pisteRetour());
          majRetour();
        });
        choix.appendChild(b);
        return { ...o, b };
      });
      const infoRetour = paragraphe('', 'petit-libelle');
      infoRetour.setAttribute('aria-live', 'polite');
      function majRetour() {
        const mode = micro.reglagesMicro.retour;
        for (const o of boutonsRetour) {
          o.b.setAttribute('aria-checked', String(o.mode === mode));
          o.b.classList.toggle('active', o.mode === mode);
        }
        if (mode === 'coupe') {
          infoRetour.textContent = 'Retour de KARTER coupé. Allume l\'écoute directe sur ta carte son, sinon tu ne t\'entendras pas. (Les effets s\'entendront à la réécoute.)';
          return;
        }
        const r = micro.retardRetour(pisteRetour());
        const base = `Tu t'entendras avec environ ${r.ms} ms de retard`
          + (r.effets ? ` (${r.carteSon} ms pour la carte son + ${r.effets} ms pour les effets)` : '')
          + (r.mesure ? '.' : ', d\'après le navigateur : fais la mesure pour être sûr.');
        const conseil = r.ms < 20 ? ' C\'est imperceptible.'
          : r.ms < 35 ? ' La plupart des gens ne le remarquent pas.'
            : r.effets && mode !== 'rapide' ? ' C\'est assez pour sentir un écho : essaie « Rapide ».'
              : ' C\'est assez pour sentir un écho : si ta carte son a une écoute directe, choisis-la.';
        infoRetour.textContent = base + conseil;
      }
      majRetour();
      blocRetour.append(titreRetour, choix, infoRetour);
      fenetre.append(mesure, ligne, aide, blocRetour);
      boutons([
        { texte: 'Retour', action: () => aller(4) },
        { texte: 'Suivant', classe: 'btn-principal', action: () => aller(6) },
      ]);
      return;
    }

    // Étape 6 : le bilan
    entete('Bilan', 'Voilà ce que KARTER a vérifié. Vert : rien à faire. Orange ou rouge : suis le conseil, puis refais le test si tu veux.');
    const liste = document.createElement('ul');
    liste.className = 'bilan-test';
    for (const { classe, titre, texte } of lignesBilan()) {
      const li = document.createElement('li');
      li.className = classe;
      const b = document.createElement('b');
      b.textContent = titre;
      const span = document.createElement('span');
      span.textContent = texte;
      li.append(b, span);
      liste.appendChild(li);
    }
    fenetre.appendChild(liste);
    boutons([
      { texte: 'Retour', action: () => aller(5) },
      {
        texte: 'Terminer', classe: 'btn-principal', action: () => {
          micro.reglagesMicro.teste = true;
          micro.reglagesMicro.bilan = { ...bilan, date: Date.now() };
          micro.sauverReglagesMicro();
          fermer();
          afficherMessage('Micro prêt ! Arme une piste (bouton R) et appuie sur REC.', 'succes');
        },
      },
    ]);
  }

  /** Les lignes du bilan : { classe: ok | attention | alerte | neutre, titre, texte }. */
  function lignesBilan() {
    const lignes = [];
    const nom = bilan.micro || micro.nomMicro() || 'Micro';
    lignes.push(micro.estBluetooth(nom)
      ? { classe: 'attention', titre: 'Micro', texte: `${nom} — Bluetooth : son en retard et de moins bonne qualité. Préfère un micro à fil.` }
      : { classe: 'ok', titre: 'Micro', texte: nom });

    if (bilan.picDb === undefined) {
      lignes.push({ classe: 'neutre', titre: 'Niveau', texte: 'Pas mesuré (étape 3 passée).' });
    } else if (bilan.satureSource) {
      lignes.push({ classe: 'alerte', titre: 'Niveau', texte: 'Ton micro sature avant KARTER. Baisse le bouton GAIN de ta carte son (ou le volume du micro dans Windows), puis refais le test.' });
    } else if (bilan.gain >= 4) {
      lignes.push({ classe: 'attention', titre: 'Niveau', texte: `Micro faible : KARTER amplifie × ${bilan.gain.toFixed(1)}, ce qui monte aussi le souffle. Monte le GAIN de ta carte son ou rapproche-toi.` });
    } else {
      lignes.push({ classe: 'ok', titre: 'Niveau', texte: `Réglé (gain × ${bilan.gain.toFixed(1)}) : ta voix sera forte sans saturer.` });
    }

    if (bilan.ecartDb === undefined) {
      lignes.push({ classe: 'neutre', titre: 'Bruit de fond', texte: 'Pas mesuré.' });
    } else {
      lignes.push({ titre: 'Bruit de fond', ...verdictBruit(bilan.ecartDb) });
    }

    if (bilan.saturationsEssai === undefined) {
      lignes.push({ classe: 'neutre', titre: 'Essai', texte: 'Pas d\'enregistrement d\'essai (étape 4).' });
    } else if (bilan.saturationsEssai > 0) {
      lignes.push({ classe: 'alerte', titre: 'Essai', texte: 'Ta voix a saturé pendant l\'essai. Recule un peu du micro ou refais l\'étape 3.' });
    } else {
      lignes.push({ classe: 'ok', titre: 'Essai', texte: 'Enregistrement d\'essai propre, sans saturation.' });
    }

    if (bilan.latenceMs === undefined) {
      lignes.push({ classe: 'neutre', titre: 'Latence', texte: 'Pas mesurée : KARTER se fie au navigateur. Si ta voix est décalée sur l\'instru, reviens faire la mesure (étape 5).' });
    } else if (bilan.latenceMs > 40) {
      lignes.push({ classe: 'attention', titre: 'Latence', texte: `${bilan.latenceMs} ms, corrigée dans les prises. Mais tu t'entendras avec ce retard dans le casque : si ça te gêne pour rapper, choisis « Rapide » ou « Écoute directe de ma carte son » à l'étape Latence.` });
    } else {
      lignes.push({ classe: 'ok', titre: 'Latence', texte: `${bilan.latenceMs} ms, corrigée automatiquement.` });
    }
    return lignes;
  }

  /** Écoute 2 s de silence puis 5 s de voix, et règle le gain d'entrée. */
  async function mesurerNiveau(info) {
    // 1. Le bruit de la pièce (niveau moyen, AVANT le gain)
    const moyennes = [];
    await chrono(2, (reste) => {
      info.textContent = `Chut… ne fais aucun bruit (${reste} s)`;
      moyennes.push(micro.moyenneBruteMicro());
    });
    moyennes.sort((a, b) => a - b);
    const bruit = moyennes[moyennes.length >> 1] ?? 0; // la médiane : un petit bruit isolé ne compte pas

    // 2. La voix au plus fort (pic, AVANT le gain : le résultat ne dépend pas du réglage actuel)
    let pic = 0;
    await chrono(5, (reste) => {
      info.textContent = `Vas-y, à fond ! ${reste} s`;
      pic = Math.max(pic, micro.niveauBrutMicro());
    });

    if (pic < 0.003) return 'Je n\'ai rien entendu. Vérifie que le bon micro est choisi (étape précédente) et qu\'il n\'est pas coupé.';
    bilan.picDb = niveauVersDb(pic);
    bilan.ecartDb = niveauVersDb(pic) - niveauVersDb(bruit);
    bilan.satureSource = pic >= 0.99;
    const bruitTexte = verdictBruit(bilan.ecartDb).texte;

    if (bilan.satureSource) {
      micro.reglerGain(0.5);
      bilan.gain = 0.5;
      return 'Ton micro sature déjà avant KARTER : le son est abîmé à la source. Baisse le bouton GAIN de ta carte son (ou le volume du micro dans les réglages son de Windows), puis clique sur « Recommencer ».';
    }
    // Objectif : que ton passage le plus fort atteigne la moitié du maximum (-6 dB, marge de sécurité)
    const gain = Math.max(0.25, Math.min(8, 0.5 / pic));
    micro.reglerGain(gain);
    bilan.gain = gain;
    if (gain >= 8) return `Ton micro est très faible. J'ai monté le niveau au maximum : monte le GAIN de ta carte son (ou le volume du micro dans Windows) ou rapproche-toi, puis recommence.\n${bruitTexte}`;
    if (gain >= 4) return `Niveau réglé (gain × ${gain.toFixed(1)}), mais ton micro est faible : si ta carte son a un bouton GAIN, monte-le et recommence, le son sera plus propre.\n${bruitTexte}`;
    return `Niveau réglé ! (gain × ${gain.toFixed(1)}). Ta voix sera forte sans saturer.\n${bruitTexte}`;
  }

  /** Enregistre 5 s d'essai puis les rejoue. */
  async function enregistrerEssai(info) {
    arreterLecture();
    micro.demarrerCapture();
    await chrono(5, (reste) => { info.textContent = `Ça enregistre… rappe quelques mots (${reste} s)`; });
    const { echantillons, saturations } = await micro.arreterCapture();
    if (!echantillons.length) { info.textContent = 'Rien n\'a été enregistré. Vérifie le micro à l\'étape 2.'; return; }
    const ctx = obtenirContexte();
    const buffer = ctx.createBuffer(1, echantillons.length, ctx.sampleRate);
    buffer.copyToChannel(echantillons, 0);
    dernierEssai = buffer;
    bilan.saturationsEssai = saturations;
    await rejouer(info);
  }

  /** Rejoue le dernier essai (le retour casque est coupé pendant l'écoute). */
  function rejouer(info) {
    if (!dernierEssai) return Promise.resolve();
    arreterLecture();
    const ctx = obtenirContexte();
    micro.reglerRetour(false, null);
    const source = ctx.createBufferSource();
    source.buffer = dernierEssai;
    source.connect(obtenirSortie());
    lecture = source;
    info.textContent = 'Écoute : c\'est ta voix brute, sans aucun effet…';
    return new Promise((resoudre) => {
      source.onended = () => {
        if (lecture === source) lecture = null;
        if (etape === 4 && fond.isConnected) {
          micro.reglerRetour(true, pisteRetour());
          info.textContent = bilan.saturationsEssai > 0
            ? 'Ta voix a saturé (elle grésille). Recule un peu du micro, ou reviens à l\'étape précédente pour refaire le niveau.'
            : 'C\'était ta voix brute, sans effets. Elle grésille ? Recule ou baisse le gain. Elle sonne lointaine ou « dans une salle de bain » ? Rapproche-toi du micro. Sinon, c\'est bon !';
        }
        resoudre();
      };
      source.start();
    });
  }

  afficher();
}
