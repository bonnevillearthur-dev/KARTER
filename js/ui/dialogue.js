/* =====================================================================
   dialogue.js — petites fenêtres pour poser une question
   ---------------------------------------------------------------------
   Les fenêtres du navigateur (prompt, confirm) sont moches et bloquent
   tout. On fabrique les nôtres, dans le style de KARTER.
   Elles renvoient une "Promise" : on écrit
       const nom = await demanderTexte('Nom de la piste', 'Couplet 1');
   et le code attend tranquillement la réponse de l'utilisateur.
   ===================================================================== */

/** Crée la fenêtre et renvoie ses éléments. */
export function creerFenetre(titre, texte) {
  const fond = document.createElement('div');
  fond.className = 'fond-modal';
  const fenetre = document.createElement('div');
  fenetre.className = 'modal';
  fenetre.setAttribute('role', 'dialog');
  fenetre.setAttribute('aria-modal', 'true');
  const h2 = document.createElement('h2');
  h2.textContent = titre;
  fenetre.appendChild(h2);
  if (texte) {
    const p = document.createElement('p');
    p.textContent = texte;
    fenetre.appendChild(p);
  }
  fond.appendChild(fenetre);
  document.body.appendChild(fond);
  return { fond, fenetre };
}

function ajouterBoutons(fenetre, boutons) {
  const zone = document.createElement('div');
  zone.className = 'modal-boutons';
  const elements = boutons.map(({ texte, classe }) => {
    const b = document.createElement('button');
    b.className = classe;
    b.textContent = texte;
    zone.appendChild(b);
    return b;
  });
  fenetre.appendChild(zone);
  return elements;
}

/**
 * Demande un texte. Renvoie le texte, ou null si l'utilisateur annule.
 */
export function demanderTexte(titre, valeur = '', { texte = '', bouton = 'Valider' } = {}) {
  return new Promise((resoudre) => {
    const { fond, fenetre } = creerFenetre(titre, texte);
    const champ = document.createElement('input');
    champ.type = 'text';
    champ.value = valeur;
    champ.maxLength = 60;
    champ.setAttribute('aria-label', titre);
    fenetre.appendChild(champ);
    const [annuler, valider] = ajouterBoutons(fenetre, [
      { texte: 'Annuler', classe: 'btn-secondaire' },
      { texte: bouton, classe: 'btn-principal' },
    ]);
    const fermer = (resultat) => { fond.remove(); resoudre(resultat); };
    valider.onclick = () => fermer(champ.value.trim() || null);
    annuler.onclick = () => fermer(null);
    fond.addEventListener('click', (e) => { if (e.target === fond) fermer(null); });
    champ.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') valider.click();
      if (e.key === 'Escape') fermer(null);
      e.stopPropagation(); // les raccourcis clavier de l'appli ne doivent pas réagir pendant qu'on tape
    });
    champ.focus();
    champ.select();
  });
}

/**
 * Demande une confirmation (Oui / Non). Renvoie true ou false.
 */
export function confirmer(titre, texte, { bouton = 'Confirmer', danger = false } = {}) {
  return new Promise((resoudre) => {
    const { fond, fenetre } = creerFenetre(titre, texte);
    const [annuler, ok] = ajouterBoutons(fenetre, [
      { texte: 'Annuler', classe: 'btn-secondaire' },
      { texte: bouton, classe: danger ? 'btn-principal btn-danger' : 'btn-principal' },
    ]);
    const fermer = (resultat) => { fond.remove(); resoudre(resultat); };
    ok.onclick = () => fermer(true);
    annuler.onclick = () => fermer(false);
    fond.addEventListener('click', (e) => { if (e.target === fond) fermer(false); });
    fenetre.addEventListener('keydown', (e) => { if (e.key === 'Escape') fermer(false); e.stopPropagation(); });
    ok.focus();
  });
}
