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
import { regler as reglerMastering } from './mastering.js';
import { niveauVoix } from './niveau-prises.js';
import { rendreMix } from './export.js';
import { attendreTraitements } from './prises-traitees.js';
import { mesurerLufs } from '../dsp/lufs.js';

/**
 * De combien la voix principale doit être plus forte que l'instru (en LU, mesure
 * "LUFS" : le volume tel que l'oreille le perçoit). En rap la voix passe devant ;
 * en chant elle se fond un peu plus dans la musique.
 */
const VOIX_SUR_INSTRU = { rap: 1, chant: 0 };

/**
 * Le "calage à l'oreille" : on CALCULE la voix avec tous ses effets (compresseur,
 * réverb…) et l'instru, sur le passage où la voix chante, on mesure leur volume
 * perçu (LUFS) et on corrige le volume des pistes pour obtenir l'écart voulu.
 * (Avant, on devinait d'après la prise brute : les effets changeaient tout.)
 * Les pistes de `ids` bougent ensemble, pour garder l'équilibre entre elles.
 * Renvoie l'écart corrigé (en dB), ou null si on n'a pas pu mesurer.
 */
async function calerSurInstru(lead, ids, ecartVoulu) {
  const projet = etat.projet;
  if (!projet.instru) return null;
  await attendreTraitements();
  const clips = priseActive(lead)?.clips ?? [];
  if (!clips.length) return null;
  const debut = Math.min(...clips.map((c) => c.debut));
  const fin = Math.max(...clips.map((c) => c.debut + c.duree));
  if (fin - debut < 1) return null;
  const voix = mesurerLufs(await rendreMix({ debut, fin, queue: 0, pistesSeules: new Set([lead.id]), avecInstru: false, sansMaster: true }), { picVrai: false }).integre;
  const instru = mesurerLufs(await rendreMix({ debut, fin, queue: 0, pistesSeules: new Set(), avecInstru: true, sansMaster: true }), { picVrai: false }).integre;
  if (!Number.isFinite(voix) || !Number.isFinite(instru)) return null;
  const correction = borner(ecartVoulu - (voix - instru), -18, 12);
  if (Math.abs(correction) < 0.3) return 0;
  const facteur = dbVersGain(correction);
  modifier('Magie : voix calée sur l\'instru', (p) => {
    for (const id of ids) {
      const x = p.pistes.find((pp) => pp.id === id);
      if (x) x.volume = Math.round(borner(x.volume * facteur, 0.05, 1.5) * 100) / 100;
    }
  }, { historique: false }); // fait partie de la même action "Magie" pour Annuler
  return correction;
}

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

const N_FFT = 2048;

/**
 * Où commencent les tranches de voix bien présentes (au plus "max",
 * réparties sur toute la prise) : c'est là qu'on mesure le timbre.
 */
function tranchesFortes(niveaux, sr, longueur, seuilDb, max = 40) {
  const nTranche = Math.round(sr * TRANCHE);
  const candidates = [];
  niveaux.forEach((db, i) => { if (db >= seuilDb && (i * nTranche + N_FFT) <= longueur) candidates.push(i * nTranche); });
  const pas = Math.max(1, Math.floor(candidates.length / max));
  return candidates.filter((_, k) => k % pas === 0);
}

/**
 * Énergie (en dB) de chaque bande [f0, f1] du signal, moyennée sur les
 * tranches qui commencent aux positions "debuts" (en échantillons).
 */
function energieBandes(signal, sr, debuts, bandes) {
  const fenetre = fenetreHann(N_FFT);
  const indice = (f) => Math.round((f * N_FFT) / sr);
  const energie = new Float64Array(bandes.length);
  const re = new Float64Array(N_FFT);
  const im = new Float64Array(N_FFT);
  for (const debut of debuts) {
    for (let i = 0; i < N_FFT; i++) { re[i] = signal[debut + i] * fenetre[i]; im[i] = 0; }
    fft(re, im);
    bandes.forEach(([f0, f1], k) => {
      for (let b = indice(f0); b <= Math.min(indice(Math.min(f1, sr / 2 - 100)), N_FFT / 2); b++) energie[k] += re[b] * re[b] + im[b] * im[b];
    });
  }
  return Array.from(energie, (e) => 10 * Math.log10(Math.max(e / Math.max(1, debuts.length), 1e-12)));
}

/**
 * Le timbre de la voix : énergie (en dB) dans quelques bandes de fréquences,
 * mesurée sur des tranches choisies parmi les passages forts.
 * Les écarts sont donnés par rapport aux médiums (500 Hz - 3 kHz).
 * Repères pour une voix normale (spectre moyen de la parole) :
 *   graves ≈ 0 à +6 dB, corps ≈ +2 dB, présence ≈ -14 dB, aigus ≈ -20 dB.
 */
function mesurerTimbre(signal, sr, niveaux, seuilDb) {
  const debuts = tranchesFortes(niveaux, sr, signal.length, seuilDb);
  const [graves, corps, mediums, presence, aigus] = energieBandes(signal, sr, debuts, [
    [80, 300],     // le bas de la voix
    [300, 700],    // le "corps" : trop = voix dans une boîte
    [500, 3000],   // les médiums : la référence
    [2500, 5000],  // la présence : les consonnes, l'intelligibilité
    [5000, 10000], // l'air et les "s"
  ]);
  return {
    ecartGraves: graves - mediums,
    ecartCorps: corps - mediums,
    ecartPresence: presence - mediums,
    ecartAigus: aigus - mediums,
    mesure: debuts.length > 0,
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
    // Le niveau de la voix une fois passée par le "niveau d'entrée automatique" (que Magie allume)
    voixApresNiveau: voixDb + niveauVoix(brut).gainDb,
  };
}

/**
 * Transforme le rapport en réglages. Renvoie { effets, autotune, volume, explications }.
 * Les explications sont des phrases simples qu'on montre à l'utilisateur.
 */
export function reglagesMagie(r) {
  const effets = effetsParDefaut();
  for (const fx of Object.values(effets)) fx.actif = false;
  Object.assign(effets.eq, { coupeBas: 0, graves: 0, corps: 0, mediums: 0, presence: 0, aigus: 0 });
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

  // 3. Timbre : égaliseur (les 6 réglages, voir bandes-eq.js)
  const t = r.timbre;
  if (t.mesure) {
    const eq = effets.eq;
    const voixFine = t.ecartGraves < -6;
    // Coupe-bas : toujours (souffle du micro, "pops"), plus haut si le bas déborde
    eq.coupeBas = t.ecartGraves > 8 ? 120 : t.ecartGraves > 4 ? 100 : 80;
    eq.graves = t.ecartGraves > 8 ? -3 : voixFine ? 2 : 0;
    eq.corps = t.ecartCorps > 9 ? -4 : t.ecartCorps > 6 ? -2 : voixFine ? 1 : 0;
    eq.presence = t.ecartPresence < -20 ? 3 : t.ecartPresence < -16 ? 2 : t.ecartPresence > -8 ? -2 : 0;
    eq.aigus = t.ecartAigus < -28 ? 4 : t.ecartAigus < -22 ? 2 : t.ecartAigus > -12 ? -3 : 0;
    eq.actif = true;
    const details = [`coupe-bas ${eq.coupeBas} Hz`];
    if (eq.graves < 0) details.push('graves allégés');
    if (eq.graves > 0) details.push('voix étoffée');
    if (eq.corps < 0) details.push('effet « boîte » retiré');
    if (eq.presence > 0) details.push('plus de présence');
    if (eq.presence < 0 || eq.aigus < 0) details.push('aigus adoucis');
    if (eq.aigus > 0) details.push('plus de brillance');
    explications.push(`égaliseur : ${details.join(', ')}`);
    // 4. Sifflements
    const d = t.ecartAigus > -16 ? 55 : t.ecartAigus > -20 ? 40 : t.ecartAigus > -26 ? 28 : 18;
    effets.deesser = { actif: true, valeur: d };
    if (d >= 40) explications.push('« s » adoucis');
  }

  // 5. Régularité de la voix : plus elle varie, plus on compresse
  const c = r.dynamique > 14 ? 70 : r.dynamique > 10 ? 60 : r.dynamique > 7 ? 50 : 40;
  effets.compresseur = { ...effets.compresseur, actif: true, valeur: c, type: r.chant ? 'doux' : 'punchy' };
  explications.push('voix régularisée');

  // 6. Style : rap ou chant
  if (r.chant) {
    effets.reverb = { ...effets.reverb, actif: true, valeur: 35, type: 'plaque' };
    effets.echo = { ...effets.echo, actif: true, valeur: 15 };
    autotune.actif = true;
    autotune.vitesse = 35;    // correction douce, naturelle
    autotune.intensite = 80;
    autotune.flex = 40;       // laisse vivre les glissés et le presque juste
    explications.push('chant détecté : autotune doux, compresseur doux, réverb « plaque » et écho');
  } else {
    effets.reverb = { ...effets.reverb, actif: true, valeur: 12, type: 'piece' };
    explications.push('rap détecté : compresseur punchy, voix nette, petite réverb');
  }

  // 7. Volume de la piste : la voix un peu au-dessus de l'instru (sinon niveau standard)
  const cible = r.instruDb != null ? borner(r.instruDb + 2, -24, -10) : -16;
  const volume = Math.round(borner(dbVersGain(cible - (r.voixApresNiveau ?? r.voixDb)), 0.3, 1.5) * 100) / 100;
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
    x.niveauAuto = true; // la prise est ramenée au niveau standard avant les effets
    p.master.mastering = true; // mastering automatique du morceau
  });

  // Calage à l'oreille sur l'instru (si c'est la seule piste de voix : sinon Magie du morceau s'en charge)
  const voixDuProjet = etat.projet.pistes.filter((p) => !p.muet && priseActive(p)?.clips?.length);
  if (voixDuProjet.length === 1 && voixDuProjet[0].id === piste.id) {
    try {
      const c = await calerSurInstru(piste, [piste.id], rapport.chant ? VOIX_SUR_INSTRU.chant : VOIX_SUR_INSTRU.rap);
      const v = etat.projet.pistes.find((p) => p.id === piste.id)?.volume;
      if (c != null && v != null) explications[explications.length - 1] = `voix calée à l'oreille sur l'instru (volume ${Math.round(v * 100)} %)`;
    } catch (erreur) {
      console.warn('Calage de la voix impossible :', erreur);
    }
  }

  const avertissements = [];
  if (rapport.saturee) avertissements.push('⚠️ ta voix sature (trop forte à l\'enregistrement) : baisse le niveau du micro et refais une prise, ça se corrige mal après.');
  if (rapport.trop_faible) avertissements.push('⚠️ ta voix est très faible : rapproche-toi du micro ou monte son niveau.');
  // Le mastering écoute maintenant le mix avec ces réglages
  try {
    explications.push((await reglerMastering()).texte);
  } catch (erreur) {
    console.warn('Mastering automatique impossible :', erreur);
  }
  return { resume: explications, avertissements };
}

/* =====================================================================
   MAGIE DU MORCEAU — toutes les pistes d'un coup
   ---------------------------------------------------------------------
   Comme Magie, mais sur tout le morceau, en regardant les pistes ENSEMBLE :
   1. Le rôle de chaque piste :
        - le rôle choisi sur la piste (Principale / Back / Ad-lib), sinon
          le groupe (Backs / Ad-libs) ou le nom ("Back 1", "Adlib") s'il le dit ;
        - sinon : la piste avec le plus de voix = la voix principale ;
          une piste qui chante EN MÊME TEMPS qu'elle et presque aussi
          longtemps = un back (doublage) ; en même temps mais peu = un ad-lib ;
          À UN AUTRE MOMENT = une autre partie principale (un couplet…).
   2. Chaque piste : les réglages de Magie, puis adaptés à son rôle
      (backs plus bas et plus "derrière", ad-libs avec de l'écho).
   3. Les volumes : la voix principale au-dessus de l'instru, les backs et
      ad-libs calés SOUS la voix principale.
   4. Gauche / droite : voix principale au centre, backs écartés de chaque
      côté, ad-libs encore plus sur les côtés.
   5. La place dans l'instru : on compare les fréquences de la voix et de
      l'instru, on trouve où elles se marchent dessus (souvent 1 à 4 kHz)
      et l'instru se creuse LÀ, seulement quand la voix est présente.
   Tout tient en une seule action : Ctrl + Z annule tout d'un coup.
   ===================================================================== */

// Les zones où l'instru peut "cacher" la voix : bandes d'un tiers d'octave de 800 Hz à 5 kHz
const CENTRES_CREUX = [800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000];
const BANDES_CREUX = CENTRES_CREUX.map((f) => [f / 2 ** (1 / 6), f * 2 ** (1 / 6)]);

const ROLES = { lead: 'voix principale', back: 'back / doublage', adlib: 'ad-lib' };

const clipsDe = (piste) => (piste ? priseActive(piste)?.clips ?? [] : []);
const dureeVoix = (piste) => clipsDe(piste).reduce((s, c) => s + c.duree, 0);

/** Combien de secondes deux pistes chantent en même temps. */
function chevauchement(a, b) {
  let total = 0;
  for (const x of clipsDe(a)) {
    for (const y of clipsDe(b)) total += Math.max(0, Math.min(x.debut + x.duree, y.debut + y.duree) - Math.max(x.debut, y.debut));
  }
  return total;
}

function roleParNom(nom) {
  if (/ad.?lib|ambiance/i.test(nom)) return 'adlib';
  if (/back|ch(œ|oe)ur|doubl|dbl|harmo/i.test(nom)) return 'back';
  return null;
}

/** Le rôle de chaque piste. Renvoie { roles: Map(id → rôle), lead }. */
function repartirRoles(pistes) {
  const roles = new Map();
  for (const piste of pistes) {
    const choisi = ['lead', 'back', 'adlib'].includes(piste.role) ? piste.role : null;
    const r = choisi ?? (piste.groupe === 'backs' ? 'back' : piste.groupe === 'adlibs' ? 'adlib' : roleParNom(piste.nom));
    if (r) roles.set(piste.id, r);
  }
  // La voix principale de référence : celle choisie (la plus longue s'il y en a plusieurs), sinon la plus longue des pistes libres
  const plusLongue = (liste) => [...liste].sort((a, b) => dureeVoix(b) - dureeVoix(a))[0] ?? null;
  const libres = pistes.filter((p) => !roles.has(p.id));
  const lead = plusLongue(pistes.filter((p) => roles.get(p.id) === 'lead')) ?? plusLongue(libres);
  if (lead) roles.set(lead.id, 'lead');
  for (const p of libres) {
    if (roles.has(p.id)) continue;
    const d = Math.max(0.01, dureeVoix(p));
    const ensemble = chevauchement(p, lead) / d; // part de la piste chantée avec la voix principale
    if (ensemble < 0.3) roles.set(p.id, 'lead');   // un autre passage : couplet, refrain…
    else roles.set(p.id, d >= 0.5 * dureeVoix(lead) ? 'back' : 'adlib');
  }
  return { roles, lead };
}

/** Spectre de la voix principale (passages forts de sa prise brute). */
function spectreVoix(piste) {
  const brut = etat.buffers.get(priseActive(piste)?.bufferId);
  if (!brut) return null;
  const signal = brut.getChannelData(0);
  const niveaux = niveauxParTranche(signal, brut.sampleRate);
  const debuts = tranchesFortes(niveaux, brut.sampleRate, signal.length, percentile(niveaux, 0.9) - 10, 60);
  return debuts.length ? energieBandes(signal, brut.sampleRate, debuts, BANDES_CREUX) : null;
}

/** Spectre de l'instru, mesuré là où la voix principale chante. */
function spectreInstru(projet, lead) {
  const b = projet.instru ? etat.buffers.get(projet.instru.bufferId) : null;
  if (!b) return null;
  const mono = enMono(b);
  let zones = clipsDe(lead).map((c) => [c.debut, Math.min(c.debut + c.duree, b.duration)]).filter(([a, z]) => z > a);
  let total = zones.reduce((s, [a, z]) => s + z - a, 0);
  if (total < 1) { zones = [[0, b.duration]]; total = b.duration; }
  const debuts = [];
  for (let k = 0; k < 60; k++) {
    let t = ((k + 0.5) / 60) * total;
    for (const [a, z] of zones) {
      if (t <= z - a) { const i = Math.floor((a + t) * b.sampleRate); if (i + N_FFT <= mono.length) debuts.push(i); break; }
      t -= z - a;
    }
  }
  return debuts.length ? energieBandes(mono, b.sampleRate, debuts, BANDES_CREUX) : null;
}

/**
 * Où creuser l'instru : la bande où la voix ET l'instru sont toutes les deux
 * fortes (chacune comparée à sa propre moyenne). Plus l'instru y est chargée,
 * plus on creuse (de 2 à 6 dB).
 */
function choisirCreux(sv, si) {
  const relatif = (s) => { const m = s.reduce((a, b) => a + b, 0) / s.length; return s.map((x) => x - m); };
  const v = relatif(sv), i = relatif(si);
  let k = 0;
  for (let j = 1; j < v.length; j++) if (v[j] + i[j] > v[k] + i[k]) k = j;
  const gain = -Math.round(borner(3 + (i[k] - v[k]) * 0.5, 2, 6) * 2) / 2;
  // Instru très chargée vers 3-4 kHz : on donnera un peu plus de présence à la voix
  const instruBrillante = (i[6] + i[7]) / 2 > 1;
  return { frequence: CENTRES_CREUX[k], gain, instruBrillante };
}

const texteFrequence = (f) => (f < 1000 ? `${f} Hz` : `${(f / 1000).toLocaleString('fr-FR')} kHz`);
const textePan = (pan) => (Math.abs(pan) < 0.03 ? 'au centre' : `${pan < 0 ? 'gauche' : 'droite'} ${Math.round(Math.abs(pan) * 100)}`);

/** Gauche / droite : un d'un côté, un de l'autre, de plus en plus écartés. */
function placer(liste, premierCote, depart, pasEcart, max) {
  const pans = new Map();
  liste.forEach((piste, i) => {
    const cote = i % 2 === 0 ? premierCote : -premierCote;
    pans.set(piste.id, cote * Math.min(max, depart + pasEcart * Math.floor(i / 2)));
  });
  return pans;
}

/**
 * Le bouton « Magie du morceau ».
 * @param {(i: number, n: number, nom: string) => void} [surProgression]
 * @returns {Promise<{ lignes: string[], avertissements: string[] }>}
 */
export async function lancerMagieMorceau(surProgression = () => {}) {
  const projet = etat.projet;
  const pistes = projet.pistes.filter((p) => !p.muet && clipsDe(p).length && etat.buffers.get(priseActive(p).bufferId));
  if (!pistes.length) throw new Error('Enregistre au moins une prise : Magie du morceau a besoin d\'entendre tes voix.');

  // 1. Écouter chaque piste
  const avertissements = [];
  const rapports = new Map();
  for (const [i, piste] of pistes.entries()) {
    surProgression(i + 1, pistes.length, piste.nom);
    try {
      rapports.set(piste.id, await analyserPourMagie(priseActive(piste), projet));
    } catch (erreur) {
      avertissements.push(`« ${piste.nom} » laissée telle quelle : ${erreur.message}`);
    }
  }
  const analysees = pistes.filter((p) => rapports.has(p.id));
  if (!analysees.length) throw new Error(avertissements[0] ?? 'Aucune piste n\'a pu être analysée.');

  // 2. Les rôles, et la place de la voix dans l'instru
  const { roles, lead } = repartirRoles(analysees);
  let creux = null;
  if (lead && projet.instru) {
    const sv = spectreVoix(lead);
    const si = spectreInstru(projet, lead);
    if (sv && si) creux = choisirCreux(sv, si);
  }

  // 3. Les niveaux : la voix principale au-dessus de l'instru, le reste dessous
  const instruDb = [...rapports.values()][0].instruDb;
  const cibleLead = instruDb != null ? borner(instruDb + 2, -24, -10) : -16;
  const ECART = { lead: 0, back: -7, adlib: -5 };
  const volumeGroupe = (piste) => (piste.groupe ? projet.groupes[piste.groupe]?.volume ?? 1 : 1);
  const volumePour = (piste, cible, min) => Math.round(borner(dbVersGain(cible - (rapports.get(piste.id).voixApresNiveau ?? rapports.get(piste.id).voixDb)) / Math.max(0.05, volumeGroupe(piste)), min, 1.5) * 100) / 100;
  // Backs et ad-libs se calent sur le niveau RÉEL de la voix principale (même si son volume a atteint la limite)
  const niveauLead = lead ? (rapports.get(lead.id).voixApresNiveau ?? rapports.get(lead.id).voixDb) + versDb(volumePour(lead, cibleLead, 0.4) * volumeGroupe(lead)) : cibleLead;

  // 4. Gauche / droite. Un seul back reste au centre, sous la voix (comme un doublage).
  const parRole = (role) => analysees.filter((p) => roles.get(p.id) === role);
  const backs = parRole('back');
  const pans = new Map([
    ...(backs.length === 1 ? [[backs[0].id, 0]] : placer(backs, -1, 0.35, 0.15, 0.7)),
    ...placer(parRole('adlib'), 1, 0.55, 0.1, 0.8), // ad-libs : à droite d'abord
  ]);

  const reglages = new Map();
  const lignes = [];
  for (const piste of analysees) {
    const r = rapports.get(piste.id);
    const role = roles.get(piste.id);
    const { effets, autotune } = reglagesMagie(r);
    const eq = effets.eq;
    if (role === 'back') {
      eq.coupeBas = Math.max(eq.coupeBas, 150);
      eq.presence = Math.max(-6, eq.presence - 2); // moins de consonnes : le back reste derrière
      effets.reverb = { ...effets.reverb, actif: true, valeur: Math.max(effets.reverb.valeur, 30), type: 'salle' };
      effets.echo = { ...effets.echo, actif: false };
      effets.compresseur = { ...effets.compresseur, valeur: Math.min(85, effets.compresseur.valeur + 10) };
    } else if (role === 'adlib') {
      eq.coupeBas = Math.max(eq.coupeBas, 150);
      effets.reverb = { ...effets.reverb, actif: true, valeur: Math.max(effets.reverb.valeur, 25) };
      effets.echo = { ...effets.echo, actif: true, valeur: 30, type: 'pingpong' };
    } else if (creux?.instruBrillante) {
      eq.presence = Math.min(6, eq.presence + 1);
    }
    eq.actif = true;
    const volume = role === 'lead' ? volumePour(piste, cibleLead, 0.4) : volumePour(piste, niveauLead + ECART[role], 0.15);
    const pan = role === 'lead' ? 0 : pans.get(piste.id) ?? 0;
    reglages.set(piste.id, { effets, autotune, volume, pan });
    lignes.push(`${piste.nom} : ${ROLES[role]}${r.chant ? ' (chant)' : ''}, ${textePan(pan)}, volume ${Math.round(volume * 100)} %`);
    if (r.saturee) avertissements.push(`⚠️ « ${piste.nom} » sature (trop forte à l'enregistrement) : refais-la plus bas si tu peux.`);
    if (r.trop_faible) avertissements.push(`⚠️ « ${piste.nom} » est très faible : rapproche-toi du micro pour la prochaine prise.`);
  }
  if (creux) lignes.push(`instru creusée vers ${texteFrequence(creux.frequence)} (${creux.gain} dB) quand la voix est là`);

  modifier('Magie du morceau', (p) => {
    for (const [id, rg] of reglages) {
      const x = p.pistes.find((pp) => pp.id === id);
      if (!x) continue;
      x.effets = rg.effets;
      x.autotune = { ...rg.autotune, direct: x.autotune?.direct ?? true };
      x.volume = rg.volume;
      x.pan = rg.pan;
      x.niveauAuto = true;
    }
    if (creux && p.instru) p.instru.creux = { actif: true, frequence: creux.frequence, gain: creux.gain };
    p.master.mastering = true;
  });
  // Calage à l'oreille : la voix principale (et les autres avec elle) juste au-dessus de l'instru
  if (lead) {
    try {
      surProgression(lignes.length, lignes.length, 'Voix calée sur l\'instru…');
      const c = await calerSurInstru(lead, [...reglages.keys()], rapports.get(lead.id).chant ? VOIX_SUR_INSTRU.chant : VOIX_SUR_INSTRU.rap);
      if (c != null && Math.abs(c) >= 0.3) {
        lignes.push(`voix calée à l'oreille sur l'instru (${c > 0 ? '+' : ''}${c.toFixed(1)} dB sur toutes les voix)`);
        // Les lignes "volume …" donnent maintenant le volume final
        for (const [i, l] of lignes.entries()) {
          const piste = etat.projet.pistes.find((p) => l.startsWith(`${p.nom} : `));
          if (piste) lignes[i] = l.replace(/volume \d+ %/, `volume ${Math.round(piste.volume * 100)} %`);
        }
      }
    } catch (erreur) {
      console.warn('Calage des voix impossible :', erreur);
    }
  }
  // Le mastering écoute maintenant le mix avec ces réglages
  try {
    lignes.push((await reglerMastering((texte, f) => surProgression(lignes.length, lignes.length, texte))).texte);
  } catch (erreur) {
    console.warn('Mastering automatique impossible :', erreur);
  }

  return { lignes, avertissements };
}
