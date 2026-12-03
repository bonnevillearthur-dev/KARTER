/* =====================================================================
   formats.js — fabriquer les fichiers : WAV, MP3 (+ infos ID3), ZIP
   ---------------------------------------------------------------------
   Un fichier audio, c'est un petit EN-TÊTE (qui décrit le son : nombre
   de canaux, qualité…) suivi des échantillons. On écrit tout ça octet
   par octet avec un DataView (un "stylo" pour écrire des nombres dans
   un tableau d'octets).

   - WAV : son non compressé, qualité parfaite, gros fichier.
   - MP3 : compressé (10 fois plus petit), encodé par la bibliothèque
     libre "lamejs" (licence LGPL, fichier js/lib/lame.min.js).
     On y ajoute un bloc "ID3" : titre, artiste, année et pochette, que
     les lecteurs (téléphone, Spotify en local…) affichent.
   - ZIP : plusieurs fichiers dans un seul (pour les pistes séparées).
     On les range sans compression : c'est plus simple, et le son
     se compresse mal de toute façon.
   ===================================================================== */

/* ------------------------------- WAV ------------------------------- */

/**
 * @param {AudioBuffer} buffer
 * @param {16|24} bits
 * @returns {Blob}
 */
export function encoderWav(buffer, bits = 16) {
  const canaux = buffer.numberOfChannels;
  const n = buffer.length;
  const octetsParEch = bits / 8;
  const tailleDonnees = n * canaux * octetsParEch;
  const sortie = new ArrayBuffer(44 + tailleDonnees);
  const v = new DataView(sortie);
  const texte = (pos, s) => { for (let i = 0; i < s.length; i++) v.setUint8(pos + i, s.charCodeAt(i)); };
  texte(0, 'RIFF'); v.setUint32(4, 36 + tailleDonnees, true); texte(8, 'WAVE');
  texte(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);                                        // 1 = PCM (non compressé)
  v.setUint16(22, canaux, true);
  v.setUint32(24, buffer.sampleRate, true);
  v.setUint32(28, buffer.sampleRate * canaux * octetsParEch, true); // octets par seconde
  v.setUint16(32, canaux * octetsParEch, true);
  v.setUint16(34, bits, true);
  texte(36, 'data'); v.setUint32(40, tailleDonnees, true);

  const donnees = [];
  for (let c = 0; c < canaux; c++) donnees.push(buffer.getChannelData(c));
  let pos = 44;
  const max = bits === 24 ? 8388607 : 32767;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < canaux; c++) {
      const e = Math.round(Math.max(-1, Math.min(1, donnees[c][i])) * max);
      if (bits === 24) {
        v.setUint8(pos, e & 0xff); v.setUint8(pos + 1, (e >> 8) & 0xff); v.setUint8(pos + 2, (e >> 16) & 0xff);
      } else {
        v.setInt16(pos, e, true);
      }
      pos += octetsParEch;
    }
  }
  return new Blob([sortie], { type: 'audio/wav' });
}

/* ------------------------------- ID3 ------------------------------- */

/**
 * Le bloc ID3v2.3 placé au début du MP3.
 * @param {{ titre?: string, artiste?: string, annee?: string, pochette?: { octets: ArrayBuffer, type: string } }} infos
 */
export function blocID3(infos) {
  const cadres = [];
  const cadre = (id, contenu) => {
    const entete = new Uint8Array(10);
    for (let i = 0; i < 4; i++) entete[i] = id.charCodeAt(i);
    const t = contenu.length;
    entete[4] = (t >>> 24) & 0xff; entete[5] = (t >>> 16) & 0xff; entete[6] = (t >>> 8) & 0xff; entete[7] = t & 0xff;
    cadres.push(entete, contenu);
  };
  // Texte en UTF-16 (avec "BOM") : les accents passent partout
  const texteUtf16 = (s) => {
    const o = new Uint8Array(1 + 2 + s.length * 2);
    o[0] = 1; o[1] = 0xff; o[2] = 0xfe;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); o[3 + i * 2] = c & 0xff; o[4 + i * 2] = c >> 8; }
    return o;
  };
  if (infos.titre) cadre('TIT2', texteUtf16(infos.titre));
  if (infos.artiste) cadre('TPE1', texteUtf16(infos.artiste));
  if (infos.annee) cadre('TYER', texteUtf16(String(infos.annee)));
  cadre('TSSE', texteUtf16('KARTER'));
  if (infos.pochette) {
    const mime = infos.pochette.type || 'image/jpeg';
    const image = new Uint8Array(infos.pochette.octets);
    const c = new Uint8Array(1 + mime.length + 1 + 1 + 1 + image.length);
    let p = 0;
    c[p++] = 0;                                              // encodage du texte (aucune description)
    for (let i = 0; i < mime.length; i++) c[p++] = mime.charCodeAt(i);
    c[p++] = 0;
    c[p++] = 3;                                              // 3 = pochette avant
    c[p++] = 0;                                              // description vide
    c.set(image, p);
    cadre('APIC', c);
  }
  const taille = cadres.reduce((s, x) => s + x.length, 0);
  const entete = new Uint8Array(10);
  entete.set([0x49, 0x44, 0x33, 3, 0, 0]);                  // "ID3" version 2.3
  // La taille totale est écrite en "syncsafe" : 7 bits utiles par octet
  entete[6] = (taille >> 21) & 0x7f; entete[7] = (taille >> 14) & 0x7f; entete[8] = (taille >> 7) & 0x7f; entete[9] = taille & 0x7f;
  return new Blob([entete, ...cadres]);
}

/* ------------------------------- MP3 ------------------------------- */

let lameCharge = null;
/** Charge la bibliothèque lamejs (une seule fois, à la demande : elle pèse 150 Ko). */
function chargerLame() {
  if (window.lamejs?.Mp3Encoder) return Promise.resolve();
  if (!lameCharge) {
    lameCharge = new Promise((resoudre, rejeter) => {
      const s = document.createElement('script');
      s.src = new URL('../lib/lame.min.js', import.meta.url).href;
      s.onload = () => resoudre();
      s.onerror = () => { lameCharge = null; rejeter(new Error('Impossible de charger l\'encodeur MP3 (js/lib/lame.min.js).')); };
      document.head.appendChild(s);
    });
  }
  return lameCharge;
}

/**
 * Encode en MP3. Le travail est découpé en petits morceaux pour que l'écran reste fluide.
 * @param {AudioBuffer} buffer
 * @param {number} kbps   128, 192 ou 320
 * @param {object} infos  voir blocID3
 * @param {(f: number) => void} surProgression  de 0 à 1
 */
export async function encoderMp3(buffer, kbps, infos, surProgression = () => {}) {
  await chargerLame();
  const canaux = Math.min(2, buffer.numberOfChannels);
  const encodeur = new window.lamejs.Mp3Encoder(canaux, buffer.sampleRate, kbps);
  const versInt16 = (f) => {
    const o = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) o[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
    return o;
  };
  const gauche = versInt16(buffer.getChannelData(0));
  const droite = canaux > 1 ? versInt16(buffer.getChannelData(1)) : null;
  const morceaux = [blocID3(infos)];
  const TAILLE = 1152 * 20;
  for (let i = 0; i < gauche.length; i += TAILLE) {
    const g = gauche.subarray(i, i + TAILLE);
    const sortie = droite ? encodeur.encodeBuffer(g, droite.subarray(i, i + TAILLE)) : encodeur.encodeBuffer(g);
    if (sortie.length) morceaux.push(new Uint8Array(sortie));
    if ((i / TAILLE) % 20 === 0) {
      surProgression(i / gauche.length);
      await new Promise((r) => setTimeout(r, 0)); // on laisse respirer l'écran
    }
  }
  const fin = encodeur.flush();
  if (fin.length) morceaux.push(new Uint8Array(fin));
  surProgression(1);
  return new Blob(morceaux, { type: 'audio/mpeg' });
}

/* ------------------------------- ZIP ------------------------------- */

const TABLE_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
/** CRC32 : une "empreinte" que le format ZIP exige pour vérifier chaque fichier. */
function crc32(octets) {
  let c = 0xffffffff;
  for (let i = 0; i < octets.length; i++) c = TABLE_CRC[(c ^ octets[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Range plusieurs fichiers dans un ZIP (sans compression).
 * @param {{ nom: string, blob: Blob }[]} fichiers
 */
export async function creerZip(fichiers) {
  const encodeur = new TextEncoder();
  const parties = [];
  const central = [];
  let position = 0;
  for (const { nom, blob } of fichiers) {
    const donnees = new Uint8Array(await blob.arrayBuffer());
    const nomOctets = encodeur.encode(nom);
    const crc = crc32(donnees);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);   // signature "fichier"
    local.setUint16(4, 20, true);           // version
    local.setUint16(6, 0x0800, true);       // bit 11 : nom en UTF-8 (accents)
    local.setUint16(8, 0, true);            // 0 = stocké sans compression
    local.setUint32(14, crc, true);
    local.setUint32(18, donnees.length, true);
    local.setUint32(22, donnees.length, true);
    local.setUint16(26, nomOctets.length, true);
    parties.push(new Uint8Array(local.buffer), nomOctets, donnees);

    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);       // signature "répertoire central"
    c.setUint16(4, 20, true); c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, donnees.length, true);
    c.setUint32(24, donnees.length, true);
    c.setUint16(28, nomOctets.length, true);
    c.setUint32(42, position, true);
    central.push(new Uint8Array(c.buffer), nomOctets);
    position += 30 + nomOctets.length + donnees.length;
  }
  const tailleCentral = central.reduce((s, x) => s + x.length, 0);
  const fin = new DataView(new ArrayBuffer(22));
  fin.setUint32(0, 0x06054b50, true);
  fin.setUint16(8, fichiers.length, true);
  fin.setUint16(10, fichiers.length, true);
  fin.setUint32(12, tailleCentral, true);
  fin.setUint32(16, position, true);
  return new Blob([...parties, ...central, new Uint8Array(fin.buffer)], { type: 'application/zip' });
}

/** Propose le fichier au téléchargement. */
export function telecharger(blob, nom) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nom;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Un nom de fichier sans caractères interdits. */
export function nomDeFichier(texte, defaut = 'karter') {
  const propre = String(texte || '').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim();
  return propre || defaut;
}
