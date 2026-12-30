// Décodage des paquets Pro DJ Link (offsets : Deep Symmetry, "dysentery" / Beat Link).

export const MAGIC = Buffer.from('5173707431576d4a4f4c', 'hex'); // "Qspt1WmJOL"

export const PORT_ANNOUNCE = 50000;
export const PORT_BEAT = 50001;
export const PORT_STATUS = 50002;

export function isProlink(b: Buffer): boolean {
  return b.length > 0x20 && b.subarray(0, 10).equals(MAGIC);
}

/** Nom de l'appareil : à partir de 0x0c dans les annonces (port 50000), de 0x0b dans les statuts (port 50002). */
function name(b: Buffer, start = 0x0c): string {
  return b.toString('ascii', start, start + 20).replace(/\0.*$/, '').trim();
}

export interface Announce {
  number: number;
  name: string;
  mac: string;
  ip: string;
  type: number; // 1 = CDJ, 3 = mixer, 4 = rekordbox
}

/** Keep-alive (type 0x06, port 50000). */
export function parseAnnounce(b: Buffer): Announce | null {
  if (b[0x0a] !== 0x06 || b.length < 0x36) return null;
  return {
    name: name(b),
    number: b[0x24],
    mac: [...b.subarray(0x26, 0x2c)].map((x) => x.toString(16).padStart(2, '0')).join(':'),
    ip: [...b.subarray(0x2c, 0x30)].join('.'),
    type: b[0x34],
  };
}

export const enum PlayState {
  NoTrack = 0x00,
  Loading = 0x02,
  Playing = 0x03,
  Looping = 0x04,
  Paused = 0x05,
  Cued = 0x06,
  CuePlaying = 0x07,
  CueScratching = 0x08,
  Searching = 0x09,
  SpunDown = 0x0e,
  Ended = 0x11,
}

export interface CdjStatus {
  number: number;
  name: string;
  trackPlayer: number;
  trackSlot: number; // 0 vide, 1 CD, 2 SD, 3 USB, 4 rekordbox
  trackType: number; // 1 rekordbox, 2 non analysé, 5 CD
  rekordboxId: number;
  playState: PlayState;
  playing: boolean;
  master: boolean;
  synced: boolean;
  onAir: boolean;
  /** Multiplicateur de pitch (1 = 0 %). */
  pitch: number;
  /** BPM du morceau (sans pitch), null si pas de morceau. */
  bpm: number | null;
  /** Numéro de beat dans le morceau (1 = premier), null si inconnu. */
  beat: number | null;
  beatInBar: number;
  /** Bornes de la boucle active (CDJ-3000 uniquement, paquets de 0x200 octets). */
  loop: { startMs: number; endMs: number; beats: number } | null;
}

/**
 * Boucle active CDJ-3000 : début et fin sur 6 octets (0x1b6 et 0x1be), en microsecondes. Beat Link lit les
 * 4 premiers octets (× 65 536 / 1000) : à 65,5 ms près, une boucle de 1/16 de temps (~30 ms) avait souvent
 * sa fin égale à son début et disparaissait. Relevé sur CDJ-3000 : 39 449,333 → 39 480,572 ms, 1/16 à 120 BPM.
 * Nombre de temps (0x1c8) : la platine annonce 1 pour une boucle fractionnaire ; on le déduit alors de la
 * durée et du tempo du morceau (1/2, 1/4… 1/32).
 */
function parseLoop(b: Buffer, bpm: number | null): CdjStatus['loop'] {
  if (b.length < 0x1ca) return null;
  const start = b.readUIntBE(0x1b6, 6) / 1000;
  const end = b.readUIntBE(0x1be, 6) / 1000;
  if (!end || end <= start) return null;
  let beats = b.readUInt16BE(0x1c8);
  if (bpm && beats <= 1) {
    const ratio = (end - start) / (60000 / bpm);
    if (ratio < 0.75) beats = 1 / Math.min(32, 2 ** Math.round(Math.log2(1 / ratio)));
  }
  return { startMs: start, endMs: end, beats };
}

/** Statut CDJ (type 0x0a, port 50002). */
export function parseCdjStatus(b: Buffer): CdjStatus | null {
  if (b[0x0a] !== 0x0a || b.length < 0xd0) return null;
  const flags = b[0x89];
  const bpmRaw = b.readUInt16BE(0x92);
  const beatRaw = b.readUInt32BE(0xa0);
  return {
    number: b[0x21],
    name: name(b, 0x0b),
    trackPlayer: b[0x28],
    trackSlot: b[0x29],
    trackType: b[0x2a],
    rekordboxId: b.readUInt32BE(0x2c),
    playState: b[0x7b],
    playing: (flags & 0x40) !== 0,
    master: (flags & 0x20) !== 0,
    synced: (flags & 0x10) !== 0,
    onAir: (flags & 0x08) !== 0,
    pitch: b.readUIntBE(0x8d, 3) / 0x100000,
    bpm: bpmRaw === 0xffff ? null : bpmRaw / 100,
    beat: beatRaw === 0xffffffff || beatRaw === 0 ? null : beatRaw,
    beatInBar: b[0xa6],
    loop: parseLoop(b, bpmRaw === 0xffff ? null : bpmRaw / 100),
  };
}

export interface BeatPacket {
  number: number;
  pitch: number;
  bpm: number;
  beatInBar: number;
}

/** Beat (type 0x28, port 50001), envoyé à chaque temps. */
export function parseBeat(b: Buffer): BeatPacket | null {
  if (b[0x0a] !== 0x28 || b.length < 0x60) return null;
  return {
    number: b[0x21],
    pitch: b.readUIntBE(0x55, 3) / 0x100000,
    bpm: b.readUInt16BE(0x5a) / 100,
    beatInBar: b[0x5c],
  };
}

export interface PrecisePosition {
  number: number;
  trackLengthS: number;
  positionMs: number;
  /** Pitch en %. */
  pitchPct: number;
  /** BPM effectif. */
  bpm: number;
}

/** Position absolue (type 0x0b, port 50001), CDJ-3000 uniquement, ~toutes les 30 ms. */
export function parsePrecisePosition(b: Buffer): PrecisePosition | null {
  if (b[0x0a] !== 0x0b || b.length < 0x3c) return null;
  return {
    number: b[0x21],
    trackLengthS: b.readUInt32BE(0x24),
    positionMs: b.readUInt32BE(0x28),
    pitchPct: b.readInt32BE(0x2c) / 100,
    bpm: b.readUInt32BE(0x38) / 10,
  };
}

/**
 * Keep-alive annonçant Arielo sur le réseau : appareil d'un autre type que les
 * players (octet 0x34 = 5 au lieu de 1, octet 0x35 = 0x20), au format récent (0x21 = 3). Les platines lui
 * envoient toujours statuts, beats et positions (vérifié sur CDJ-3000). L'ancienne annonce (player, 0x21 = 2,
 * 0x35 = 0) faisait passer Arielo pour un player d'avant les CDJ-3000 : les CDJ-3000 se croyaient sur un
 * réseau mélangé et n'affichaient plus la waveform du master (waveform empilée, réservée aux CDJ-3000).
 * peers : nombre d'appareils vus sur le réseau, soi compris (octet 0x30, 1 pour une platine seule).
 */
export function buildKeepAlive(number: number, mac: Buffer, ip: Buffer, peers = 1, deviceName = 'Arielo'): Buffer {
  const b = Buffer.alloc(0x36);
  MAGIC.copy(b, 0);
  b[0x0a] = 0x06;
  b[0x0b] = 0x00;
  b.write(deviceName.slice(0, 20), 0x0c, 'ascii');
  b[0x20] = 0x01;
  b[0x21] = 0x03;
  b.writeUInt16BE(0x36, 0x22);
  b[0x24] = number;
  b[0x25] = 0x01;
  mac.copy(b, 0x26, 0, 6);
  ip.copy(b, 0x2c, 0, 4);
  b[0x30] = Math.max(1, Math.min(255, peers));
  b[0x34] = 0x05;
  b[0x35] = 0x20;
  return b;
}
