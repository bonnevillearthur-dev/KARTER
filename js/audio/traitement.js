/* =====================================================================
   traitement.js — le lien avec le "worker" de calcul
   ---------------------------------------------------------------------
   Certains calculs sont lourds (détecter le tempo, nettoyer une voix,
   l'autotune…). Si on les faisait directement, l'écran se figerait
   pendant plusieurs secondes.

   Solution : un "Web Worker", un deuxième programme qui tourne en
   parallèle. On lui envoie le son + la demande, il calcule dans son coin
   et nous renvoie le résultat. Pendant ce temps, l'interface reste fluide.

   Ici on gère l'envoi des demandes et la réception des réponses.
   ===================================================================== */

const worker = new Worker(new URL('./worker-traitement.js', import.meta.url), { type: 'module' });
const enAttente = new Map(); // numéro de demande → { resoudre, rejeter }
let numero = 0;

worker.onmessage = (evenement) => {
  const { id, resultat, erreur } = evenement.data;
  const demande = enAttente.get(id);
  if (!demande) return;
  enAttente.delete(id);
  if (erreur) demande.rejeter(new Error(erreur));
  else demande.resoudre(resultat);
};

worker.onerror = (evenement) => {
  console.error('Erreur dans le worker de calcul :', evenement.message);
};

/**
 * Envoie une demande au worker et attend la réponse.
 * @param {string} type  'analyser-instru', 'analyser-hauteur', 'traiter-prise'…
 * @param {object} donnees
 * @param {Transferable[]} transferts  tableaux à "donner" au worker sans copie (plus rapide)
 * @returns {Promise<any>}
 */
export function demanderCalcul(type, donnees, transferts = []) {
  numero++;
  const id = numero;
  return new Promise((resoudre, rejeter) => {
    enAttente.set(id, { resoudre, rejeter });
    worker.postMessage({ id, type, donnees }, transferts);
  });
}

/** Copie les canaux d'un AudioBuffer (le worker ne peut pas lire un AudioBuffer directement). */
export function copierCanaux(buffer) {
  const canaux = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) canaux.push(buffer.getChannelData(c).slice());
  return canaux;
}

/** Nombre de calculs en cours (pour afficher "Calcul en cours…"). */
export function calculsEnCours() {
  return enAttente.size;
}
