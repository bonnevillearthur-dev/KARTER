/* =====================================================================
   enregistreur-worklet.js — capte le son du micro, échantillon par échantillon
   ---------------------------------------------------------------------
   Un "AudioWorklet" est un mini-programme qui tourne DANS le moteur audio,
   sur un fil dédié et prioritaire. Il reçoit le son par paquets de 128
   échantillons (≈ 2,7 ms) : aucun échantillon n'est perdu, même si
   l'écran est occupé.

   On regroupe les paquets par 4096 avant de les envoyer à l'appli
   (envoyer un message tous les 128 échantillons serait trop lourd).
   ===================================================================== */

const TAILLE_ENVOI = 4096;

class Enregistreur extends AudioWorkletProcessor {
  constructor() {
    super();
    this.actif = false;
    this.tampon = new Float32Array(TAILLE_ENVOI);
    this.rempli = 0;
    this.port.onmessage = (e) => {
      if (e.data === 'demarrer') {
        this.actif = true;
        this.premierPaquet = true;
        this.rempli = 0;
      } else if (e.data === 'arreter') {
        this.envoyer();
        this.actif = false;
        this.port.postMessage({ type: 'fini' });
      }
    };
  }

  envoyer() {
    if (this.rempli === 0) return;
    this.port.postMessage({ type: 'donnees', donnees: this.tampon.slice(0, this.rempli) });
    this.rempli = 0;
  }

  process(entrees) {
    if (!this.actif) return true;
    const canal = entrees[0]?.[0];
    if (this.premierPaquet) {
      // "currentTime" = l'heure exacte du premier échantillon de ce paquet : indispensable pour caler la voix
      this.port.postMessage({ type: 'debut', temps: currentTime });
      this.premierPaquet = false;
    }
    for (let i = 0; i < 128; i++) {
      this.tampon[this.rempli++] = canal ? canal[i] : 0; // pas de son reçu = silence (on garde le bon timing)
      if (this.rempli === TAILLE_ENVOI) this.envoyer();
    }
    return true; // true = "continue de me faire tourner"
  }
}

registerProcessor('karter-enregistreur', Enregistreur);
