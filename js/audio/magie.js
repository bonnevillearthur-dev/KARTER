/* =====================================================================
   magie.js — le bouton « Magie » : tout régler automatiquement
   ---------------------------------------------------------------------
   Pas d'intelligence artificielle ici : on MESURE ta prise comme le ferait
   un ingénieur du son, puis on règle les effets de KARTER en conséquence.
   Tes paroles et tes intonations ne sont jamais remplacées : on nettoie,
   on équilibre, on place la voix devant l'instru.

   CE QU'ON MESURE (sur la voix brute, avant effets)
   1. Le souffle : le niveau des passages calmes (le "plancher de bruit").
   2. Le niveau de la voix : les passages forts.
      → écart entre les deux = "rapport signal / bruit" (SNR, en dB).
   3. La régularité : écart entre passages forts et moyens (dynamique).
   4. Le timbre : un peu de graves, de médiums et d'aigus ? (par FFT)
      → voix étouffée, trop boueuse, trop sifflante ?
   5. Rap ou chant : si les notes sont tenues longtemps, c'est du chant
      (on allume l'autotune et plus de réverb) ; sinon c'est du rap.
   6. Le niveau de l'instru, pour placer la voix un peu au-dessus.

   CE QU'ON RÈGLE
   Réduction de bruit, noise gate, dé-esseur, égaliseur, compresseur,
   réverb, écho, autotune (chant), volume de la piste, mastering.
   Tout est annulable d'un coup avec Ctrl + Z.
   ===================================================================== */

import { etat, modifier, pisteSelectionnee } from '../etat/etat.js';
import { effetsParDefaut, autotuneParDefaut, priseActive } from '../etat/projet.js';
import { demanderCalcul } from './traitement.js';
import { fft, fenetreHann } from '../dsp/fft.js';

const TRANCHE = 0.05; // on découpe le son en tranches de 50 ms

const versDb = (x) => 20 * Math.log10(Math.max(x, 1e-9));
const dbVersGain = (db) => Math.pow(10, db / 20);
const borner = (x, min, max) => Math.min(max, Math.max(min, x));

/** Le percentile p (0 à 1) d'une liste de nombres. */
function percentile(valeurs, p) {
  if (!valeurs.length) return -100;
  const tri = Float32Array.from(valeurs).sort();
  return tri[Math.min(tri.length - 1, Math.floor(p * tri.length))];
}

/** Niveau (en dB, RMS) de chaque tranche de 50 ms du signal. */
function niveauxParTranche(signal, sr) {
  const n = Math.round(sr * TRANCHE);
  const niveaux = [];
  for (let debut = 0; debut + n <= signal.length; debut += n) {
    let somme = 0;
    for (let i = debut; i < debut + n; i++) somme += signal[i] * signal[i];
    niveaux.push(versDb(Math.sqrt(somme / n)));
  }
  return niveaux;
}

/** Passe un buffer stéréo en mono (moyenne des canaux). */
function enMono(buffer) {
  const c0 = buffer.getChannelData(0);
  if (buffer.numberOfChannels < 2) return c0;
  const c1 = buffer.getChannelData(1);
  const mono = new Float32Array(c0.length);
  for (let i = 0; i < mono.length; i++) mono[i] = (c0[i] + c1[i]) / 2;
  return mono;
}

/**
 * Le timbre de la voix : énergie (en dB) dans quelques bandes de fréquences,
 * mesurée sur des tranches choisies parmi les passages forts.
 */
function mesurerTimbre(signal, sr, niveaux, seuilDb) {
  const N = 2048;
  const fenetre = fenetreHann(N);
  const bande = (f) => Math.round((f * N) / sr);
  // On prend au plus 40 tranches de voix bien présentes, réparties sur toute la prise
  const candidates = [];
  const nTranche = Math.round(sr * TRANCHE);
  niveaux.forEach((db, i) => { if (db >= seuilDb && (i * nTranche + N) <= signal.length) candidates.push(i); });
  const pas = Math.max(1, Math.floor(candidates.length / 40));
  const energie = { graves: 0, mediums: 0, aigus: 0 };
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let k = 0; k < candidates.length; k += pas) {
    const debut = candidates[k] * nTranche;
    for (let i = 0; i < N; i++) { re[i] = signal[debut + i] * fenetre[i]; im[i] = 0; }
    fft(re, im);
    const somme = (f0, f1) => {
      let s = 0;
      for (let b = bande(f0); b <= Math.min(bande(f1), N / 2); b++) s += re[b] * re[b] + im[b] * im[b];
      return s;
    };
    energie.graves += somme(80, 300);    // le corps de la voix
    energie.mediums += somme(500, 3000); // la présence, l'intelligibilité
    energie.aigus += somme(5000, Math.min(10000, sr / 2 - 100)); // l'air et les "s"
  }
  const db = (e) => 10 * Math.log10(Math.max(e, 1e-12));
  return {
    // écarts par rapport aux médiums (une voix normale : graves ≈ +0 à +6 dB, aigus ≈ -20 dB)
    ecartGraves: db(energie.graves) - db(energie.mediums),
    ecartAigus: db(energie.aigus) - db(energie.mediums),
    mesure: candidates.length > 0,
  };
}

/**
 * Rap ou chant ? On regarde la part de notes TENUES (plus de 0,3 s) :
 * en chant elle est grande, en rap les syllabes sont courtes.
 */
async function mesurerChant(brut, cleSon) {
  try {
    const echantillons = brut.getChannelData(0).slice();
    // cleSon : le worker garde la courbe de hauteur en mémoire (l'éditeur de notes la réutilise)
    const { notes } = await demanderCalcul('analyser-hauteur',
      { echantillons, sampleRate: brut.sampleRate, cleSon }, [echantillons.buffer]);
    if (!notes?.length) return { chant: false, partTenue: 0 };
    let total = 0, tenu = 0;
    for (const n of notes) {
      const d = n.fin - n.debut;
      total += d;
      if (d >= 0.3) tenu += d;
    }
    const partTenue = total > 0 ? tenu / total : 0;
    return { chant: partTenue > 0.4 && tenu > 2, partTenue };
  } catch {
    return { chant: false, partTenue: 0 }; // analyse impossible : on traite comme du rap
  }
}

/**
 * Analyse une prise (et l'instru) : renvoie un rapport de mesures.
 */
export async function analyserPourMagie(prise, projet) {
  const brut = etat.buffers.get(prise.bufferId);
  if (!brut) throw new Error('Le son de cette prise est introuvable.');
  const sr = brut.sampleRate;
  const signal = brut.getChannelData(0);
  const niveaux = niveauxParTranche(signal, sr);
  if (niveaux.length < 10) throw new Error('La prise est trop courte pour être analysée (moins d\'une demi-seconde).');

  const bruitDb = percentile(niveaux, 0.1);   // les passages les plus calmes
  const voixDb = percentile(niveaux, 0.9);    // les passages les plus forts
  const actives = niveaux.filter((db) => db > bruitDb + 10);
  const dynamique = actives.length > 5 ? percentile(actives, 0.95) - percentile(actives, 0.5) : 8;
  // Si les passages calmes sont presque aussi forts que la voix, on n'a pas de silence à mesurer
  const bruitMesurable = voixDb - bruitDb > 12;

  let pic = 0, saturations = 0;
  for (let i = 0; i < signal.length; i++) {
    const a = Math.abs(signal[i]);
    if (a > pic) pic = a;
    if (a >= 0.99) saturations++;
  }

  const timbre = mesurerTimbre(signal, sr, niveaux, voixDb - 10);
  const { chant, partTenue } = await mesurerChant(brut, prise.bufferId);

  // Niveau de l'instru (tel qu'on l'entend : avec son volume)
  let instruDb = null;
  if (projet.instru) {
    const b = etat.buffers.get(projet.instru.bufferId);
    if (b) {
      const n = niveauxParTranche(enMono(b), b.sampleRate);
      if (n.length) instruDb = percentile(n, 0.9) + versDb(projet.instru.volume ?? 1);
    }
  }

  return {
    bruitDb, voixDb, snr: voixDb - bruitDb, bruitMesurable, dynamique,
    saturee: saturations > 3, trop_faible: voixDb < -35, pic,
    timbre, chant, partTenue, instruDb,
  };
}

/**
 * Transforme le rapport en réglages. Renvoie { effets, autotune, volume, explications }.
 * Les explications sont des phrases simples qu'on montre à l'utilisateur.
 */
export function reglagesMagie(r) {
  const effets = effetsParDefaut();
  for (const fx of Object.values(effets)) fx.actif = false;
  effets.eq.graves = effets.eq.mediums = effets.eq.aigus = 0;
  const autotune = autotuneParDefaut();
  const explications = [];

  // 1. Souffle : plus la voix est proche du bruit, plus on nettoie
  if (r.bruitMesurable) {
    const v = r.snr > 40 ? 0 : r.snr > 30 ? 25 : r.snr > 22 ? 40 : r.snr > 15 ? 55 : 70;
    if (v > 0) {
      effets.bruit = { actif: true, valeur: v };
      explications.push(`souffle réduit (${v} %)`);
    }
    // 2. Porte anti-bruit : seuil juste au-dessus du bruit, jamais près de la voix
    const seuil = Math.min(r.bruitDb + 6, r.voixDb - 20);
    const g = borner(Math.round((seuil + 60) / 0.45), 15, 55);
    effets.gate = { actif: true, valeur: g };
    explications.push('bruits entre les phrases coupés');
  } else {
    // Pas de silence dans la prise : on ne peut pas mesurer le souffle, réglage prudent
    effets.bruit = { actif: true, valeur: 35 };
  }

  // 3. Timbre : égaliseur
  const t = r.timbre;
  if (t.mesure) {
    effets.eq.graves = t.ecartGraves > 8 ? -5 : t.ecartGraves > 4 ? -3 : t.ecartGraves < -6 ? 2 : 0;
    effets.eq.mediums = t.ecartGraves < -6 ? 3 : 0; // voix fine : on donne de la présence
    effets.eq.aigus = t.ecartAigus < -28 ? 4 : t.ecartAigus < -22 ? 2 : t.ecartAigus > -12 ? -3 : 0;
    if (effets.eq.graves || effets.eq.mediums || effets.eq.aigus) {
      effets.eq.actif = true;
      explications.push(effets.eq.graves < 0 ? 'graves allégés' : effets.eq.mediums > 0 ? 'voix étoffée' : 'timbre rééquilibré');
    }
    // 4. Sifflements
    const d = t.ecartAigus > -16 ? 55 : t.ecartAigus > -20 ? 40 : t.ecartAigus > -26 ? 28 : 18;
    effets.deesser = { actif: true, valeur: d };
    if (d >= 40) explications.push('« s » adoucis');
  }

  // 5. Régularité de la voix : plus elle varie, plus on compresse
  const c = r.dynamique > 14 ? 70 : r.dynamique > 10 ? 60 : r.dynamique > 7 ? 50 : 40;
  effets.compresseur = { actif: true, valeur: c };
  explications.push('voix régularisée');

  // 6. Style : rap ou chant
  if (r.chant) {
    effets.reverb = { actif: true, valeur: 35 };
    effets.echo = { actif: true, valeur: 15 };
    autotune.actif = true;
    autotune.vitesse = 35;    // correction douce, naturelle
    autotune.intensite = 80;
    explications.push('chant détecté : autotune doux, réverb et écho');
  } else {
    effets.reverb = { actif: true, valeur: 12 };
    explications.push('rap détecté : voix nette, peu de réverb');
  }

  // 7. Volume de la piste : la voix un peu au-dessus de l'instru (sinon niveau standard)
  const cible = r.instruDb != null ? borner(r.instruDb + 2, -24, -10) : -16;
  const volume = Math.round(borner(dbVersGain(cible - r.voixDb), 0.4, 1.5) * 100) / 100;
  explications.push(`voix calée sur l'instru (volume ${Math.round(volume * 100)} %)`);

  return { effets, autotune, volume, explications };
}

/**
 * Le bouton Magie : analyse la prise active de la piste sélectionnée,
 * applique les réglages et active le mastering. Renvoie un texte résumé,
 * ou lève une erreur avec un message clair.
 */
export async function lancerMagie() {
  const piste = pisteSelectionnee();
  const prise = piste ? priseActive(piste) : null;
  if (!piste || !prise) throw new Error('Enregistre d\'abord une prise sur la piste sélectionnée : Magie a besoin de ta voix pour l\'écouter.');

  const rapport = await analyserPourMagie(prise, etat.projet);
  const { effets, autotune, volume, explications } = reglagesMagie(rapport);

  modifier('Magie', (p) => {
    const x = p.pistes.find((pp) => pp.id === piste.id);
    if (!x) return;
    x.effets = effets;
    // On garde le réglage "direct" (autotune dans le casque) choisi par l'utilisateur
    x.autotune = { ...autotune, direct: x.autotune?.direct ?? true };
    x.volume = volume;
    p.master.mastering = true; // mastering automatique du morceau
  });

  const avertissements = [];
  if (rapport.saturee) avertissements.push('⚠️ ta voix sature (trop forte à l\'enregistrement) : baisse le niveau du micro et refais une prise, ça se corrige mal après.');
  if (rapport.trop_faible) avertissements.push('⚠️ ta voix est très faible : rapproche-toi du micro ou monte son niveau.');
  return { resume: explications, avertissements };
}
