// Banc d'endurance d'Arielo : cherche plantages, valeurs absurdes, fuites et blocages.
//   npm run stress                 (~4 min)
//   npm run stress -- --minutes 10 (épreuves de durée plus longues)
//
// Aucun paquet ne sort de la machine :
//  - les CDJ et la table sont simulées dans ce processus : leurs paquets Pro DJ Link sont remis directement
//    au décodeur d'Arielo (aucun socket UDP ouvert, aucune annonce envoyée) ;
//  - les adresses des platines simulées sont en 127.0.0.x : si Arielo tente d'y lire des métadonnées
//    (dbserver, NFS), la connexion reste sur la boucle locale et échoue ;
//  - Art-Net et LTC restent coupés, l'interface web n'écoute que sur 127.0.0.1, Beat This! est désactivé.

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { AxisEngine } from '../engine/engine';
import { ProlinkSource } from '../engine/sources/prolink/source';
import { DeckSource } from '../engine/sources/source';
import {
  MAGIC,
  isProlink,
  parseAnnounce,
  parseBeat,
  parseCdjStatus,
  parsePrecisePosition,
} from '../engine/sources/prolink/packets';
import { VelocityTracker } from '../engine/sources/prolink/velocity';
import { parseAnlz } from '../engine/media/anlz';
import { parsePdb } from '../engine/media/pdb';
import { extrapolate } from '../shared/position';
import { formatTc, framesToTc, normalizeTc, parseTc, tcToFrames } from '../shared/timecode';
import { LtcGenerator } from '../engine/timecode/ltc';
import { buildArtTimecode } from '../engine/timecode/artnet';
import type { AxisConfig, DeckState, FrameRate } from '../shared/types';

// ---------------------------------------------------------------- outillage

const args = process.argv.slice(2);
const minutesIdx = args.indexOf('--minutes');
const MINUTES = minutesIdx >= 0 ? Number(args[minutesIdx + 1]) || 4 : 4;
const only = args.find((a) => a.startsWith('--only='))?.slice(7);

interface Finding {
  section: string;
  severity: 'bug' | 'warn' | 'info';
  message: string;
  count: number;
  sample?: string;
}
const findings = new Map<string, Finding>();
function report(section: string, severity: Finding['severity'], message: string, sample?: unknown): void {
  const key = `${section}|${severity}|${message}`;
  const f = findings.get(key);
  if (f) f.count++;
  else findings.set(key, { section, severity, message, count: 1, sample: sample === undefined ? undefined : String(typeof sample === 'string' ? sample : JSON.stringify(sample)).slice(0, 300) });
}
const stats: Record<string, Record<string, string | number>> = {};
const stat = (section: string, k: string, v: string | number) => ((stats[section] ??= {})[k] = v);

let rngState = 0x2f6e2b1;
/** Aléatoire reproductible (même suite à chaque lancement). */
function rnd(): number {
  rngState ^= rngState << 13;
  rngState ^= rngState >>> 17;
  rngState ^= rngState << 5;
  return ((rngState >>> 0) % 1_000_000) / 1_000_000;
}
const ri = (a: number, b: number) => Math.floor(a + rnd() * (b - a + 1));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const finite = (x: unknown) => typeof x === 'number' && Number.isFinite(x);

function randomBuffer(maxLen: number): Buffer {
  const b = Buffer.alloc(ri(0, maxLen));
  for (let i = 0; i < b.length; i++) b[i] = ri(0, 255);
  return b;
}
function mutate(src: Buffer, n: number): Buffer {
  const b = Buffer.from(src);
  for (let i = 0; i < n; i++) {
    const op = ri(0, 3);
    if (op === 0 && b.length) b[ri(0, b.length - 1)] = ri(0, 255);
    else if (op === 1) return b.subarray(0, ri(0, b.length));
    else if (op === 2 && b.length) b.writeUInt32BE(pick([0, 0xffffffff, 0x7fffffff, 0x80000000, ri(0, 0xffffffff)]), ri(0, Math.max(0, b.length - 4)));
    else return Buffer.concat([b, randomBuffer(64)]);
  }
  return b;
}

/** Erreurs écrites par le moteur pendant les épreuves (console.error), comptées comme anomalies. */
const realError = console.error.bind(console);
const realWarn = console.warn.bind(console);
const realLog = console.log.bind(console);
let currentSection = 'init';
const logCounts = new Map<string, number>();
function quietConsole(): void {
  console.error = (...a: unknown[]) => {
    const msg = a.map((x) => (x instanceof Error ? `${x.name}: ${x.message}` : String(x))).join(' ');
    report(currentSection, 'bug', 'console.error du moteur', msg);
  };
  const count = (...a: unknown[]) => {
    const msg = a.map(String).join(' ').replace(/\d+/g, '#').slice(0, 120);
    logCounts.set(msg, (logCounts.get(msg) ?? 0) + 1);
  };
  console.warn = count;
  console.log = count;
}
process.on('uncaughtException', (e) => report(currentSection, 'bug', `exception non rattrapée : ${e.message}`, e.stack));
process.on('unhandledRejection', (e) => report(currentSection, 'bug', `promesse rejetée non gérée : ${(e as Error)?.message ?? e}`, (e as Error)?.stack));

const T0 = performance.now();
/** Avancement (avec --verbose). */
function progress(s: string): void {
  if (args.includes('--verbose')) realLog(`${s} (${Math.round(performance.now() - T0)} ms)`);
}

/** Retard de la boucle d'événements (blocages), mesuré toutes les 10 ms. */
function lagProbe(): { stop: () => { max: number; p99: number; over50: number } } {
  const lags: number[] = [];
  let last = performance.now();
  const t = setInterval(() => {
    const n = performance.now();
    lags.push(n - last - 10);
    last = n;
  }, 10);
  return {
    stop: () => {
      clearInterval(t);
      lags.sort((a, b) => a - b);
      return { max: Math.round(lags[lags.length - 1] ?? 0), p99: Math.round(lags[Math.floor(lags.length * 0.99)] ?? 0), over50: lags.filter((x) => x > 50).length };
    },
  };
}

// ---------------------------------------------------------------- 1. décodeurs et calculs

function fuzzParsers(): void {
  currentSection = 'décodeurs';
  const N = 60_000;
  const header = (type: number, len: number) => {
    const b = Buffer.alloc(len);
    MAGIC.copy(b, 0);
    b[0x0a] = type;
    return b;
  };
  const templates = [header(0x06, 0x36), header(0x0a, 0x480), header(0x0a, 0xd4), header(0x28, 0x60), header(0x0b, 0x3c)];
  let parsed = 0;
  for (let i = 0; i < N; i++) {
    const b = i % 3 === 0 ? randomBuffer(1300) : mutate(pick(templates), ri(1, 6));
    if (i % 3 !== 0) for (let k = 0x0b; k < Math.min(b.length, 0x400); k += ri(1, 40)) b[k] = ri(0, 255);
    for (const [name, f] of [
      ['isProlink', isProlink],
      ['annonce', parseAnnounce],
      ['statut', parseCdjStatus],
      ['beat', parseBeat],
      ['position', parsePrecisePosition],
    ] as const) {
      try {
        const r = (f as (b: Buffer) => unknown)(b);
        if (r && typeof r === 'object') parsed++;
        if (name === 'statut' && r) {
          const s = r as ReturnType<typeof parseCdjStatus> & {};
          if (!finite(s.pitch) || s.pitch < 0) report('décodeurs', 'bug', 'statut : pitch non fini ou négatif', s.pitch);
          if (s.bpm !== null && !finite(s.bpm)) report('décodeurs', 'bug', 'statut : BPM non fini', s.bpm);
          if (s.loop && !(finite(s.loop.startMs) && finite(s.loop.endMs) && s.loop.endMs > s.loop.startMs && finite(s.loop.beats)))
            report('décodeurs', 'bug', 'statut : boucle incohérente', s.loop);
        }
        if (name === 'position' && r) {
          const p = r as ReturnType<typeof parsePrecisePosition> & {};
          if (![p.positionMs, p.pitchPct, p.bpm].every(finite)) report('décodeurs', 'bug', 'position : valeur non finie', p);
        }
      } catch (e) {
        report('décodeurs', 'bug', `${name} lève une exception sur un paquet malformé`, (e as Error).message);
      }
    }
  }
  stat('décodeurs', 'paquets Pro DJ Link aléatoires', N);
  stat('décodeurs', 'décodés (non rejetés)', parsed);

  progress('  paquets Pro DJ Link');
  // ANLZ et export.pdb : appelés derrière un try/catch (lecture NFS) ; une exception est acceptée, pas un blocage
  let anlzThrows = 0, pdbThrows = 0;
  const t0 = performance.now();
  for (let i = 0; i < 4000; i++) {
    const b = randomBuffer(4096);
    if (i % 2 === 0 && b.length >= 28) {
      b.write('PMAI', 0, 'ascii');
      b.writeUInt32BE(28, 4);
      b.writeUInt32BE(b.length, 8);
      for (let off = 28; off + 12 <= b.length; off += ri(12, 400)) {
        b.write(pick(['PQTZ', 'PWV5', 'PWV7', 'PSSI', 'PPTH', 'PWV3', 'PCOB']), off, 'ascii');
        b.writeUInt32BE(pick([12, 24, 0, 0xffffffff, ri(0, 5000)]), off + 4);
        b.writeUInt32BE(pick([12, 24, 0, 0xffffffff, ri(0, 5000)]), off + 8);
      }
    }
    const s = performance.now();
    try {
      parseAnlz(b);
    } catch {
      anlzThrows++;
    }
    if (performance.now() - s > 200) report('décodeurs', 'bug', 'ANLZ : décodage de plus de 200 ms sur 4 Ko', b.subarray(0, 64).toString('hex'));
    const s2 = performance.now();
    try {
      parsePdb(b);
    } catch {
      pdbThrows++;
    }
    if (performance.now() - s2 > 200) report('décodeurs', 'bug', 'export.pdb : décodage de plus de 200 ms sur 4 Ko', b.subarray(0, 64).toString('hex'));
  }
  stat('décodeurs', 'ANLZ / pdb aléatoires', `4000 chacun, ${anlzThrows} / ${pdbThrows} rejetés par exception, ${Math.round(performance.now() - t0)} ms`);

  progress('  ANLZ / pdb');
  // timecode : aller-retour images <-> TC sur toute la journée, saisie libre, LTC, Art-Net
  currentSection = 'timecode';
  for (const fps of [24, 25, 29.97, 30] as FrameRate[]) {
    const day = fps === 29.97 ? 24 * 6 * 17982 : 24 * 3600 * fps;
    let bad = 0;
    for (let i = 0; i < 200_000; i++) {
      const f = i < 100_000 ? i * Math.floor(day / 100_000) + ri(0, 50) : ri(0, day - 1);
      const tc = framesToTc(f, fps);
      if (tcToFrames(tc, fps) !== f) bad++;
      const p = parseTc(formatTc(tc, fps), fps);
      if (!p || tcToFrames(p, fps) !== f) bad++;
    }
    if (bad) report('timecode', 'bug', `aller-retour images/TC faux en ${fps} i/s`, bad);
    let prev = framesToTc(0, fps);
    for (let f = 1; f < day; f += fps === 29.97 ? 1 : 7) {
      const tc = framesToTc(f, fps);
      if (fps === 29.97 && tc.m % 10 !== 0 && tc.s === 0 && tc.f < 2) {
        report('timecode', 'bug', 'drop-frame : image 00 ou 01 présente hors des minutes multiples de 10', formatTc(tc, fps));
        break;
      }
      const a = tcToFrames(prev, fps), b = tcToFrames(tc, fps);
      if (b <= a) {
        report('timecode', 'bug', `TC non croissant en ${fps} i/s`, `${formatTc(prev, fps)} -> ${formatTc(tc, fps)}`);
        break;
      }
      prev = tc;
      if (fps !== 29.97) break;
    }
  }
  progress('  aller-retours TC');
  const junk = ['', ' ', ':::', '1:2:3:4:5', '99', '-1', '1e3', '٣', 'NaN', '01:00:00:25', '23:59:59:24', '1;2;3;4', '\u0000', 'a'.repeat(10000), '1.5', '0x10'];
  for (let i = 0; i < 20_000; i++) {
    const s = i < junk.length ? junk[i] : Array.from({ length: ri(0, 14) }, () => pick([...'0123456789:;., -xé'])).join('');
    for (const fps of [24, 25, 29.97, 30] as FrameRate[]) {
      try {
        const n = normalizeTc(s, fps);
        if (n !== null) {
          const tc = parseTc(n, fps)!;
          if (!tc || tc.h > 23 || tc.m > 59 || tc.s > 59 || tc.f >= Math.round(fps)) report('timecode', 'bug', 'saisie TC acceptée hors limites', `${s} -> ${n}`);
        }
      } catch (e) {
        report('timecode', 'bug', 'saisie TC : exception', `${JSON.stringify(s).slice(0, 40)} ${(e as Error).message}`);
      }
    }
  }
  progress('  saisie TC');
  for (const fps of [24, 25, 29.97, 30] as FrameRate[]) {
    let n = 0;
    const gen = new LtcGenerator(48000, fps, 0.5, () => (rnd() < 0.05 ? null : framesToTc(ri(0, 2_000_000), fps)));
    const out = new Float32Array(4096 * 2);
    for (let k = 0; k < 200; k++) {
      gen.fill(out, 0, 2, 4096);
      for (let i = 0; i < out.length; i += 2) if (!Number.isFinite(out[i]) || Math.abs(out[i]) > 1) n++;
    }
    if (n) report('timecode', 'bug', `LTC : échantillons hors [-1, 1] en ${fps} i/s`, n);
    for (let k = 0; k < 2000; k++) {
      const b = buildArtTimecode(framesToTc(ri(0, 2_000_000), fps), fps, ri(0, 255));
      if (b.length !== 19 || b.toString('ascii', 0, 7) !== 'Art-Net') {
        report('timecode', 'bug', 'Art-Net : paquet timecode malformé', b.toString('hex'));
        break;
      }
    }
  }
  stat('timecode', 'aller-retours images/TC', '800 000 par cadence (24, 25, 29.97 DF, 30)');

  progress('  LTC / Art-Net');
  // position extrapolée et vitesse estimée : jamais de NaN, boucle respectée
  currentSection = 'position';
  for (let i = 0; i < 200_000; i++) {
    const start = rnd() * 600_000, len = pick([0, 1, 7.8, 31.25, 500, 4000, rnd() * 60_000]);
    const d = {
      positionMs: pick([start + rnd() * len, rnd() * 1e7, -5, 0, 1e12]),
      positionAt: 1e12 + rnd() * 1e6,
      rate: pick([0, 1, -1, 0.5, 8, -8, rnd() * 2]),
      looping: rnd() < 0.5,
      loop: rnd() < 0.8 ? { startMs: start, endMs: start + len } : null,
    };
    const p = extrapolate(d, d.positionAt + rnd() * 1e6);
    if (!Number.isFinite(p)) report('position', 'bug', 'position extrapolée non finie', d);
    else if (d.looping && d.loop && len > 0 && d.rate > 0 && d.positionMs >= start && d.positionMs < start + len && (p < start - 1e-6 || p > start + len + 1e-6))
      report('position', 'bug', 'position extrapolée hors de la boucle', { d, p });
  }
  for (let k = 0; k < 2000; k++) {
    const v = new VelocityTracker();
    let pos = rnd() * 1e6, at = 0;
    for (let i = 0; i < 300; i++) {
      at += pick([30, 34, 0, 1, 15, 250, 300, ri(0, 100)]);
      pos += pick([30, 60, 0, -5000, 33, ri(-100, 100)]);
      const r = v.update(pos, at, pick([0, 1, 1.06, -1, 0.5]), rnd() < 0.3);
      if (!Number.isFinite(r) || Math.abs(r) > 8) {
        report('position', 'bug', 'vitesse estimée non finie ou hors [-8, 8]', r);
        break;
      }
    }
  }
  stat('position', 'positions extrapolées aléatoires', 200_000);
}

// ---------------------------------------------------------------- 2. réseau Pro DJ Link simulé

interface FakeTrack {
  id: number;
  bpm: number;
  lengthMs: number;
}
const FAKE_TRACKS: FakeTrack[] = [
  { id: 101, bpm: 128, lengthMs: 360_000 },
  { id: 102, bpm: 120.02, lengthMs: 240_000 },
  { id: 103, bpm: 174, lengthMs: 300_000 },
  { id: 104, bpm: 92.5, lengthMs: 200_000 },
  { id: 105, bpm: 140, lengthMs: 420_000 },
];

/** Platine simulée : son état « vrai », et les paquets qu'une CDJ-3000 enverrait. */
class FakeCdj {
  ip: string;
  name = 'CDJ-3000';
  track: FakeTrack | null = null;
  slot = 4; // collection rekordbox (Link) : pas de lecture NFS
  ttype = 1;
  playing = false;
  pitch = 0; // %
  posMs = 0;
  at = performance.now();
  loop: { start: number; end: number; beats: number } | null = null;
  master = false;
  onAir = true;
  online = true;
  /** Dernier événement qui a fait sauter la position (le suivi a ~300 ms pour se recaler). */
  lastJump = 0;
  constructor(public number: number) {
    this.ip = `127.0.0.${10 + number}`;
  }
  rate(): number {
    return this.playing ? 1 + this.pitch / 100 : 0;
  }
  /** Position vraie maintenant (boucle comprise). */
  truePos(t = performance.now()): number {
    let p = this.posMs + (t - this.at) * this.rate();
    if (this.loop && p >= this.loop.end) p = this.loop.start + ((p - this.loop.start) % (this.loop.end - this.loop.start));
    if (this.track) p = Math.min(p, this.track.lengthMs);
    return Math.max(0, p);
  }
  anchor(): void {
    this.posMs = this.truePos();
    this.at = performance.now();
  }
  beatMs(): number {
    return 60000 / ((this.track?.bpm ?? 120) * (1 + this.pitch / 100) || 1e-9);
  }
  playState(): number {
    if (!this.track) return 0x00;
    if (!this.playing) return this.truePos() >= this.track.lengthMs ? 0x11 : 0x05;
    return this.loop ? 0x04 : 0x03;
  }
  announce(type = 1): Buffer {
    const b = Buffer.alloc(0x36);
    MAGIC.copy(b, 0);
    b[0x0a] = 0x06;
    b.write(this.name, 0x0c, 'ascii');
    b[0x24] = this.number;
    Buffer.from([2, 0, 0, 0, 0, this.number]).copy(b, 0x26);
    Buffer.from(this.ip.split('.').map(Number)).copy(b, 0x2c);
    b[0x34] = type;
    return b;
  }
  status(): Buffer {
    const b = Buffer.alloc(0x480);
    MAGIC.copy(b, 0);
    b[0x0a] = 0x0a;
    b.write(this.name, 0x0b, 'ascii');
    b[0x21] = this.number;
    if (this.track) {
      b[0x28] = this.number;
      b[0x29] = this.slot;
      b[0x2a] = this.ttype;
      b.writeUInt32BE(this.track.id, 0x2c);
    }
    b[0x7b] = this.playState();
    b[0x89] = (this.playing ? 0x40 : 0) | (this.master ? 0x20 : 0) | (this.onAir ? 0x08 : 0);
    b.writeUIntBE(Math.round(0x100000 * (1 + this.pitch / 100)), 0x8d, 3);
    b.writeUInt16BE(this.track ? Math.round(this.track.bpm * 100) : 0xffff, 0x92);
    const beat = this.track ? Math.floor(this.truePos() / (60000 / this.track.bpm)) + 1 : 0;
    b.writeUInt32BE(beat, 0xa0);
    b[0xa6] = ((beat - 1) % 4) + 1;
    if (this.loop) {
      b.writeUIntBE(Math.round(this.loop.start * 1000), 0x1b6, 6);
      b.writeUIntBE(Math.round(this.loop.end * 1000), 0x1be, 6);
      b.writeUInt16BE(Math.max(1, Math.round(this.loop.beats)), 0x1c8);
    }
    return b;
  }
  precise(): Buffer {
    const b = Buffer.alloc(0x3c);
    MAGIC.copy(b, 0);
    b[0x0a] = 0x0b;
    b[0x21] = this.number;
    b.writeUInt32BE(Math.round((this.track?.lengthMs ?? 0) / 1000), 0x24);
    // comme la platine : position par pas de 30 ms environ, pitch et BPM tronqués
    b.writeUInt32BE(Math.floor(this.truePos() / 30) * 30, 0x28);
    b.writeInt32BE(Math.trunc(this.pitch * 100), 0x2c);
    b.writeUInt32BE(Math.trunc((this.track?.bpm ?? 0) * (1 + this.pitch / 100) * 10), 0x38);
    return b;
  }
  beat(): Buffer {
    const b = Buffer.alloc(0x60);
    MAGIC.copy(b, 0);
    b[0x0a] = 0x28;
    b[0x21] = this.number;
    b.writeUIntBE(Math.round(0x100000 * (1 + this.pitch / 100)), 0x55, 3);
    b.writeUInt16BE(Math.round((this.track?.bpm ?? 0) * 100), 0x5a);
    b[0x5c] = ri(1, 4);
    return b;
  }
}

async function prolinkScenario(engine: AxisEngine, seconds: number): Promise<void> {
  currentSection = 'Pro DJ Link simulé';
  const S = currentSection;
  const iface = { name: 'stress', address: '127.0.0.1', netmask: '255.255.255.0', broadcast: '127.0.0.255', mac: '02:00:00:00:00:07' };
  const src = new ProlinkSource(iface, 7);
  // branchement à la place de la source du moteur, sans démarrer ses sockets (rien n'est envoyé ni écouté)
  type Wired = { source: DeckSource | null; wire(s: DeckSource): void; decks: Map<number, DeckState> };
  const eng = engine as unknown as Wired;
  await eng.source?.stop();
  eng.source?.removeAllListeners();
  eng.decks.clear();
  eng.wire(src);
  eng.source = src;
  type Inject = { onAnnounce(m: Buffer, ip: string): void; onStatus(m: Buffer, ip: string): void; onBeat(m: Buffer): void; expire(): void };
  const inj = src as unknown as Inject;
  const deliver = (port: number, m: Buffer, ip: string) => {
    // même garde que les sockets d'Arielo : paquet Pro DJ Link, erreurs du décodage journalisées
    if (!isProlink(m)) return;
    try {
      if (port === 50000) inj.onAnnounce(m, ip);
      else if (port === 50001) inj.onBeat(m);
      else inj.onStatus(m, ip);
    } catch (e) {
      report(S, 'bug', `exception dans le traitement d'un paquet (port ${port})`, (e as Error).stack);
    }
  };

  const cdjs = [1, 2, 3, 4].map((n) => new FakeCdj(n));
  cdjs[0].master = true;
  const mixer = { number: 33, ip: '127.0.0.50' };
  const mixerAnnounce = (() => {
    const f = new FakeCdj(33);
    f.name = 'DJM-900NXS2';
    f.ip = mixer.ip;
    return f.announce(3);
  })();

  let delivered = 0, dropped = 0, garbage = 0, events = 0, checks = 0;
  const posErr: number[] = [];
  const tcStuck = new Map<string, { tc: string; since: number }>();
  const lag = lagProbe();
  const t0 = performance.now();
  const end = t0 + seconds * 1000;
  const pendingReorder: Array<() => void> = [];

  const event = (c: FakeCdj) => {
    events++;
    c.anchor();
    const r = rnd();
    const T = pick(FAKE_TRACKS);
    if (!c.track || r < 0.08) {
      // nouveau morceau : parfois depuis une clé USB (lecture des métadonnées tentée, elle échoue : boucle locale)
      c.track = T;
      c.slot = rnd() < 0.15 ? 3 : 4;
      c.ttype = c.slot === 3 ? pick([1, 2]) : 1;
      c.posMs = 0;
      c.loop = null;
      c.playing = rnd() < 0.5;
    } else if (r < 0.2) c.playing = !c.playing;
    else if (r < 0.32) c.posMs = rnd() * c.track.lengthMs; // recherche, hot cue
    else if (r < 0.5) {
      // boucle : de 1/32 à 32 temps (taille changée en cours, comme sur la platine)
      const beats = pick([1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32]);
      const start = c.loop?.start ?? c.posMs;
      c.loop = { start, end: start + beats * (60000 / c.track.bpm), beats };
      if (c.posMs >= c.loop.end) c.posMs = c.loop.start;
    } else if (r < 0.6) c.loop = null;
    else if (r < 0.75) c.pitch = pick([0, 0.45, -0.45, 0.9, 6, -6, 16, -16, 100, -100, ri(-1600, 1600) / 100]);
    else if (r < 0.8) c.track = null; // éjection
    else if (r < 0.85) c.online = false; // platine débranchée (reviendra)
    else if (r < 0.9) {
      for (const o of cdjs) o.master = o === c;
    } else c.onAir = !c.onAir;
    c.lastJump = performance.now();
  };

  const timers: NodeJS.Timeout[] = [];
  // annonces (1,5 s), statuts (200 ms), positions (30 ms ± gigue, pertes, doublons, désordre), beats
  timers.push(
    setInterval(() => {
      for (const c of cdjs) if (c.online) deliver(50000, c.announce(), c.ip);
      deliver(50000, mixerAnnounce, mixer.ip);
    }, 1500),
  );
  timers.push(
    setInterval(() => {
      for (const c of cdjs) if (c.online) deliver(50002, c.status(), c.ip);
    }, 200),
  );
  timers.push(
    setInterval(() => {
      for (const c of cdjs) {
        if (!c.online || !c.track) continue;
        const pkt = c.precise();
        const r = rnd();
        if (r < 0.03) dropped++;
        else if (r < 0.05) {
          delivered += 2;
          deliver(50001, pkt, c.ip);
          deliver(50001, pkt, c.ip);
        } else if (r < 0.07) pendingReorder.push(() => deliver(50001, pkt, c.ip));
        else {
          delivered++;
          deliver(50001, pkt, c.ip);
        }
      }
      while (pendingReorder.length && rnd() < 0.5) pendingReorder.shift()!();
    }, 30),
  );
  timers.push(
    setInterval(() => {
      for (const c of cdjs) if (c.online && c.playing && c.track && rnd() < 0.3) deliver(50001, c.beat(), c.ip);
    }, 120),
  );
  // paquets malformés, n° hors limites, autre appareil qui prend un n° déjà pris
  timers.push(
    setInterval(() => {
      garbage++;
      const c = pick(cdjs);
      const r = rnd();
      if (r < 0.3) deliver(pick([50000, 50001, 50002]), mutate(pick([c.status(), c.precise(), c.beat(), c.announce()]), ri(1, 8)), c.ip);
      else if (r < 0.5) {
        const f = new FakeCdj(pick([0, 5, 6, 7, 8, 15, 33, 255]));
        deliver(pick([50000, 50002, 50001]), pick([f.announce(), f.status(), f.precise()]), `127.0.0.${ri(60, 90)}`);
      } else if (r < 0.6) deliver(50002, c.status().subarray(0, ri(0xd0, 0x1c0)), c.ip);
      else if (r < 0.7) deliver(50002, c.status(), `127.0.0.${ri(60, 90)}`); // même n°, autre adresse
      else deliver(pick([50000, 50001, 50002]), randomBuffer(600), c.ip);
    }, 25),
  );
  timers.push(setInterval(() => inj.expire(), 1000));
  // retour des platines débranchées après ~6 s (au-delà des 5 s d'expiration d'Arielo)
  timers.push(
    setInterval(() => {
      for (const c of cdjs)
        if (!c.online && performance.now() - c.lastJump > 6500) {
          c.online = true;
          c.lastJump = performance.now();
        }
    }, 500),
  );
  timers.push(
    setInterval(() => {
      for (const c of cdjs) if (c.online && rnd() < 0.12) event(c);
      // fin du morceau : la platine s'arrête (état « Ended »)
      for (const c of cdjs)
        if (c.track && c.playing && !c.loop && c.truePos() >= c.track.lengthMs) {
          c.anchor();
          c.playing = false;
          c.lastJump = performance.now();
        }
    }, 100),
  );

  // invariants, toutes les 50 ms
  timers.push(
    setInterval(() => {
      checks++;
      const now = performance.now();
      const decks = engine.deckList();
      for (const d of decks) {
        if (![d.positionMs, d.positionAt, d.rate, d.bpm, d.pitch].every(finite)) report(S, 'bug', 'deck : valeur non finie', { deck: d.deck, pos: d.positionMs, rate: d.rate, bpm: d.bpm, pitch: d.pitch });
        if (Math.abs(d.rate) > 8.001) report(S, 'bug', 'deck : vitesse hors [-8, 8]', d.rate);
        if (d.loop && !(d.loop.endMs > d.loop.startMs)) report(S, 'bug', 'deck : boucle de longueur nulle ou négative', d.loop);
        if (d.bpm < 0) report(S, 'bug', 'deck : BPM négatif', d.bpm);
        if (d.deck < 1 || d.deck > 6) report(S, 'bug', 'deck hors 1-6 publié', d.deck);
        const c = cdjs.find((x) => x.number === d.deck);
        if (!c || !c.online || !c.track || !d.online) continue;
        // pitch affiché : celui de la platine, au centième
        if (now - c.lastJump > 600 && Math.abs(d.pitch - Math.round(c.pitch * 100) / 100) > 0.0051) report(S, 'bug', 'pitch affiché différent de celui de la platine', { cdj: c.pitch, arielo: d.pitch });
        // position suivie : écart à la position vraie, hors des 400 ms qui suivent un événement
        if (now - c.lastJump > 400 && d.precise) {
          // horloge du moteur : performance.timeOrigin + performance.now() (util/clock)
          const est = extrapolate(d, performance.timeOrigin + now);
          let err = est - c.truePos(now);
          if (c.loop) {
            const len = c.loop.end - c.loop.start;
            err = ((((err + len / 2) % len) + len) % len) - len / 2;
          }
          posErr.push(Math.abs(err));
          if (Math.abs(err) > 250) report(S, 'bug', 'position suivie à plus de 250 ms de la platine', { deck: d.deck, err: Math.round(err), loop: c.loop && Math.round(c.loop.end - c.loop.start), playing: c.playing, pitch: c.pitch });
        }
      }
      // timecode : chaque sortie active donne un TC valide ; un deck qui joue fait avancer son TC
      const fps = engine.cfg.timecode.fps;
      for (const o of engine.tc.status()) {
        if (!parseTc(o.tc, fps)) report(S, 'bug', 'TC illisible', o);
        if (o.deck === null) continue;
        const c = cdjs.find((x) => x.number === o.deck);
        const st = tcStuck.get(o.id);
        // sans morceau identifié (pas de métadonnées), Arielo garde volontairement le TC à l'offset
        const known = !!decks.find((x) => x.deck === o.deck)?.track;
        if (!st || st.tc !== o.tc) tcStuck.set(o.id, { tc: o.tc, since: now });
        else if (known && c?.online && c.playing && c.track && c.pitch > -99 && !c.loop && c.truePos() < c.track.lengthMs - 1000 && now - c.lastJump > 1000 && now - st.since > 500)
          report(S, 'bug', 'TC figé alors que la platine joue', { output: o.id, tc: o.tc });
      }
    }, 50),
  );

  while (performance.now() < end) await sleep(250);
  timers.forEach(clearInterval);
  const l = lag.stop();
  posErr.sort((a, b) => a - b);
  stat(S, 'durée', `${seconds} s, 4 CDJ-3000 + 1 table`);
  stat(S, 'positions remises / perdues', `${delivered} / ${dropped} (+ doublons, désordre)`);
  stat(S, 'paquets malformés ou étrangers', garbage);
  stat(S, 'événements platine', `${events} (lecture, recherche, boucles 1/32 à 32, pitch ±100 %, éjection, débranchement…)`);
  stat(S, 'contrôles', checks);
  if (posErr.length)
    stat(S, 'écart position suivie / vraie', `médiane ${posErr[posErr.length >> 1].toFixed(1)} ms, p99 ${posErr[Math.floor(posErr.length * 0.99)].toFixed(1)} ms, max ${posErr[posErr.length - 1].toFixed(1)} ms`);
  stat(S, 'retard boucle d\'événements', `max ${l.max} ms, p99 ${l.p99} ms, ${l.over50} blocages > 50 ms`);
  if (l.max > 250) report(S, 'warn', 'boucle d\'événements bloquée plus de 250 ms', l.max);
  await src.stop();
  eng.source = null;
}

// ---------------------------------------------------------------- 3. serveur web et WebSocket

function rawHttp(port: number, request: string | Buffer, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    let data = '';
    const done = () => {
      s.destroy();
      resolve(data);
    };
    s.setTimeout(timeoutMs, done);
    s.on('data', (d) => {
      data += d.toString('latin1');
      if (data.length > 2_000_000) done();
    });
    s.on('end', done);
    s.on('error', done);
    s.write(request);
  });
}

async function alive(port: number): Promise<boolean> {
  const r = await rawHttp(port, 'GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
  return r.startsWith('HTTP/1.1 200');
}

async function serverFuzz(engine: AxisEngine, port: number, audioTrackId: string | null): Promise<void> {
  currentSection = 'serveur web';
  const S = currentSection;
  const lag = lagProbe();
  // durée de traitement de chaque type de message WebSocket (ce qui bloque le moteur)
  const srv = (engine as unknown as { server: { onMessage: (...a: unknown[]) => void } }).server;
  const orig = srv.onMessage;
  const slow = new Map<string, number>();
  srv.onMessage = function (this: unknown, ...a: unknown[]) {
    const t0 = performance.now();
    try {
      return orig.apply(this, a);
    } finally {
      const t = (a[2] as { t?: string })?.t ?? '?';
      slow.set(t, Math.max(slow.get(t) ?? 0, performance.now() - t0));
    }
  };
  const reqs: Array<[string, string | Buffer]> = [
    ['remontée de dossier', 'GET /../../../../../../etc/passwd HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['remontée encodée', 'GET /%2e%2e/%2e%2e/%2e%2e/%2e%2e/etc/passwd HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['remontée encodée 2', 'GET /..%2f..%2f..%2f..%2fetc%2fpasswd HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['dossier voisin', 'GET /../web-x/index.html HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['URL absolue cassée', 'GET http://[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['URL // ', 'GET //etc/passwd HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['octet nul', 'GET /index.html%00.png HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['URL géante', `GET /${'a'.repeat(200_000)} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`],
    ['en-tête géant', `GET / HTTP/1.1\r\nHost: x\r\nX: ${'b'.repeat(200_000)}\r\nConnection: close\r\n\r\n`],
    ['requête binaire', randomBuffer(3000)],
    ['dossier', 'GET /api/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['waveform inconnue', 'GET /api/waveform/zzzz HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['audio inconnu', 'GET /api/library/0123456789abcdef/audio HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['link JSON cassé', 'POST /api/library/link HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\nConnection: close\r\n\r\n{"pa'],
    ['link fichier absent', 'POST /api/library/link HTTP/1.1\r\nHost: x\r\nContent-Length: 30\r\nConnection: close\r\n\r\n{"path":"/nope/nope/nope.mp3"}'],
    ['link dossier', 'POST /api/library/link HTTP/1.1\r\nHost: x\r\nContent-Length: 15\r\nConnection: close\r\n\r\n{"path":"/tmp"}'],
    ['link sans chemin', 'POST /api/library/link HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}'],
    ['link JSON null', 'POST /api/library/link HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\nConnection: close\r\n\r\nnull'],
    ['waveform JSON cassé', 'POST /api/library/0123456789abcdef/waveform HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nConnection: close\r\n\r\n{{{'],
    ['beats JSON cassé', 'POST /api/library/0123456789abcdef/beats HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nConnection: close\r\n\r\n]]]'],
    ['méthode inconnue', 'BREW / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['DELETE', 'DELETE /index.html HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'],
    ['requête coupée', 'GET / HTTP/1.1\r\nHo'],
  ];
  if (audioTrackId) {
    for (const range of ['bytes=500-100', 'bytes=-100', 'bytes=999999999-', 'bytes=abc', 'bytes=0-0', 'bytes=-', 'bytes=1-2,5-9', 'bytes=99999999999999999999-'])
      reqs.push([`audio Range ${range}`, `GET /api/library/${audioTrackId}/audio HTTP/1.1\r\nHost: x\r\nRange: ${range}\r\nConnection: close\r\n\r\n`]);
    reqs.push(['waveform invalide sur vrai morceau', `POST /api/library/${audioTrackId}/waveform HTTP/1.1\r\nHost: x\r\nContent-Length: 40\r\nConnection: close\r\n\r\n{"pps":-1,"durationMs":"x","low":12345}  `]);
  }
  for (const [name, r] of reqs) {
    const resp = await rawHttp(port, r);
    if (/root:.*:0:0:/.test(resp)) report(S, 'bug', `${name} : fichier système servi`, resp.slice(0, 120));
    if (!(await alive(port))) {
      report(S, 'bug', `serveur web mort après « ${name} »`);
      return;
    }
    const code = /^HTTP\/1\.1 (\d+)/.exec(resp)?.[1] ?? '(pas de réponse)';
    stat(S, name, code);
  }

  // WebSocket : clients nombreux, messages invalides, commandes aux paramètres absurdes
  currentSection = 'WebSocket';
  const W = currentSection;
  const bad: unknown[] = [null, 1, 'x', [], {}, { t: null }, { t: 42 }, { t: 'inconnu' }, { t: '__proto__' }, { t: 'constructor' }, { t: 'toString' }];
  const weird = () => pick<unknown>([null, undefined, -1, 0, 1e308, -1e308, NaN, 'x', '', [], {}, [1, 2], { a: 1 }, true, 'a'.repeat(5000), '../../etc', ri(-5, 300)]);
  const safeConfig = (): unknown => {
    // jamais de source réseau, d'Art-Net, de LTC ni de téléchargement : rien ne doit sortir de la machine
    const c = JSON.parse(JSON.stringify(engine.cfg)) as AxisConfig & Record<string, unknown>;
    const r = rnd();
    if (r < 0.2) c.timecode.fps = weird() as FrameRate;
    else if (r < 0.35) c.timecode.whenPaused = weird() as AxisConfig['timecode']['whenPaused'];
    else if (r < 0.5) (c.timecode.outputs as Record<string, unknown>)[pick(['1', '3', 'master', '9', '__proto__'])] = pick([weird(), { enabled: weird(), offset: weird(), artnetStream: weird(), ltcChannel: weird() }]);
    else if (r < 0.6) c.timecode.trackOffsets = weird() as Record<string, string>;
    else if (r < 0.7) c.timecode.useTrackOffsets = weird() as boolean;
    else if (r < 0.8) (c as Record<string, unknown>).web = weird();
    else if (r < 0.9) c.sources.virtualPlayer = weird() as number;
    else (c as Record<string, unknown>).nouveau = weird();
    c.sources.mode = pick(['sim', 'local']);
    c.timecode.artnet = { ...engine.cfg.timecode.artnet, enabled: false };
    c.timecode.ltc = { ...engine.cfg.timecode.ltc, enabled: false };
    c.network = { ...engine.cfg.network };
    c.analysis = { ...engine.cfg.analysis, beatThis: false };
    return c;
  };
  const types = ['getAnalysis', 'reanalyze', 'clearAnnotations', 'adjustGrid', 'annotate', 'setConfig', 'setTrackOffset', 'setTrackOffsets', 'refreshInterfaces', 'local', 'playlistCreate', 'playlistRename', 'playlistDelete', 'playlistAdd', 'playlistRemove', 'playlistMove', 'trackDelete'];
  const message = (): string | Buffer => {
    const r = rnd();
    if (r < 0.1) return randomBuffer(200);
    if (r < 0.15) return '{"t":' + '['.repeat(ri(1, 5000));
    if (r < 0.25) return JSON.stringify(pick(bad));
    const t = pick(types);
    const m: Record<string, unknown> = { t };
    // un objet arbitraire remettrait le réseau par défaut (serveur relancé sur toutes les interfaces) : seulement des non-objets
    if (t === 'setConfig') m.config = rnd() < 0.85 ? safeConfig() : pick([null, 0, -1, 'x', [], true, [1, 2]]);
    else if (t === 'local') Object.assign(m, { deck: weird(), action: pick(['load', 'play', 'pause', 'seek', 'cue', 'eject', 'master', 'loop', 'x']), trackId: pick([audioTrackId, weird()]), positionMs: weird(), beats: weird() });
    else for (const k of ['key', 'keys', 'shift', 'offsetMs', 'reset', 'marks', 'offset', 'name', 'id', 'trackIds', 'trackId', 'index', 'to', 'from']) if (rnd() < 0.4) m[k] = rnd() < 0.3 && audioTrackId ? audioTrackId : weird();
    return JSON.stringify(m);
  };
  const clients: WebSocket[] = [];
  let sent = 0, received = 0;
  for (let i = 0; i < 30; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on('message', () => received++);
    ws.on('error', () => {});
    clients.push(ws);
  }
  await sleep(500);
  for (let round = 0; round < 60; round++) {
    for (const ws of clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      for (let k = 0; k < 5; k++) {
        ws.send(message());
        sent++;
      }
    }
    // clients qui partent et reviennent, un gros message de temps en temps
    if (round % 10 === 5) {
      const i = ri(0, clients.length - 1);
      clients[i].terminate();
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.on('message', () => received++);
      ws.on('error', () => {});
      clients[i] = ws;
    }
    if (round === 30) clients.find((w) => w.readyState === WebSocket.OPEN)?.send('{"t":"playlistCreate","name":"' + 'z'.repeat(8_000_000) + '"}');
    await sleep(50);
    if (!(await alive(port))) {
      report(W, 'bug', 'serveur mort pendant le bombardement WebSocket', { round, port: engine.cfg.network.webPort, iface: engine.cfg.network.webIface });
      break;
    }
  }
  await sleep(1000);
  for (const ws of clients) ws.terminate();
  stat(W, 'clients', 30);
  stat(W, 'messages envoyés / reçus', `${sent} / ${received}`);
  // la configuration enregistrée doit rester relisible et cohérente
  const cfg = engine.cfg;
  if (![24, 25, 29.97, 30].includes(cfg.timecode.fps)) report(W, 'bug', 'cadence TC invalide acceptée et enregistrée', cfg.timecode.fps);
  if (typeof cfg.timecode.outputs !== 'object' || !cfg.timecode.outputs) report(W, 'bug', 'sorties TC remplacées par une valeur invalide', cfg.timecode.outputs);
  for (const [id, o] of Object.entries(cfg.timecode.outputs ?? {})) {
    if (!o || typeof o !== 'object') report(W, 'bug', `sortie TC « ${id} » invalide enregistrée`, o);
    else if (typeof o.offset !== 'string' || !parseTc(o.offset, 25)) report(W, 'warn', `offset de la sortie « ${id} » invalide enregistré`, o.offset);
  }
  if (typeof cfg.web !== 'object' || cfg.web === null) report(W, 'bug', 'réglages web remplacés par une valeur invalide', cfg.web);
  if (!Number.isInteger(cfg.sources.virtualPlayer) || cfg.sources.virtualPlayer < 7 || cfg.sources.virtualPlayer > 15) report(W, 'bug', 'n° de player virtuel invalide enregistré (envoyé tel quel aux CDJ)', cfg.sources.virtualPlayer);
  try {
    engine.tc.status();
  } catch (e) {
    report(W, 'bug', 'timecode cassé par une configuration invalide', (e as Error).message);
  }
  srv.onMessage = orig;
  const l = lag.stop();
  stat(S, 'retard boucle d\'événements', `max ${l.max} ms, p99 ${l.p99} ms`);
  const worst = [...slow].sort((a, b) => b[1] - a[1]).slice(0, 4);
  stat(W, 'messages les plus longs à traiter', worst.map(([t, ms]) => `${t} ${ms.toFixed(0)} ms`).join(', '));
  for (const [t, ms] of worst) if (ms > 250) report(W, 'warn', `message « ${t} » : moteur bloqué ${ms.toFixed(0)} ms`, ms);
}

// ---------------------------------------------------------------- 4. mode Local

function writeWav(file: string, seconds: number, freq: number): void {
  const sr = 22050, n = sr * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / sr) * (i % 11025 < 800 ? 20000 : 4000)), 44 + i * 2);
  fs.writeFileSync(file, b);
}

async function localScenario(engine: AxisEngine, dir: string, seconds: number): Promise<string[]> {
  currentSection = 'mode Local';
  const S = currentSection;
  const ids: string[] = [];
  for (const [i, sec] of [8, 30, 3].entries()) {
    const f = path.join(dir, `Stress ${i} - Piste ${i}.wav`);
    writeWav(f, sec, 220 * (i + 1));
    const t = await engine.library.link(f);
    // analyse comme l'interface l'enverrait (waveform 150 points/s)
    const pps = 150, n = sec * pps;
    const band = () => Buffer.from(Array.from({ length: n }, (_, k) => (k % 75 < 8 ? 200 : 40))).toString('base64');
    await engine.importWaveform(t.id, { pps, durationMs: sec * 1000, low: band(), mid: band(), high: band() });
    ids.push(t.id);
  }
  await engine.applyConfig({ ...engine.cfg, sources: { ...engine.cfg.sources, mode: 'local' } });
  const lag = lagProbe();
  const end = performance.now() + seconds * 1000;
  let cmds = 0;
  const actions = () => {
    const r = rnd();
    const id = rnd() < 0.85 ? pick(ids) : pick(['inconnu', '', '0123456789abcdef']);
    if (r < 0.15) return { action: 'load', trackId: id };
    if (r < 0.35) return { action: pick(['play', 'pause', 'cue', 'master']) };
    if (r < 0.75) return { action: 'seek', positionMs: pick([rnd() * 40_000, -1000, 0, 1e15, NaN, Infinity, -Infinity, 7999.9, 8000, 8001]) };
    if (r < 0.8) return { action: 'eject' };
    if (r < 0.85) return { action: 'loop', beats: pick([1, 4, null]) }; // action retirée en 1.0.8 : doit être ignorée
    return { action: pick(['x', '', 'constructor']) };
  };
  while (performance.now() < end) {
    for (let k = 0; k < 20; k++) {
      cmds++;
      try {
        engine.localCommand(pick([1, 2, 3, 4, 0, 7, -1, 1.5, NaN]), actions() as never);
      } catch (e) {
        report(S, 'bug', 'commande Local : exception', (e as Error).message);
      }
    }
    for (const d of engine.deckList()) {
      if (![d.positionMs, d.positionAt, d.rate, d.bpm].every(finite)) report(S, 'bug', 'deck Local : valeur non finie', { deck: d.deck, pos: d.positionMs, rate: d.rate });
      if (d.track && (d.positionMs < 0 || d.positionMs > d.track.durationMs + 1)) report(S, 'bug', 'deck Local : position hors du morceau', { pos: d.positionMs, dur: d.track.durationMs });
      if (d.deck < 1 || d.deck > 6) report(S, 'bug', 'deck Local hors 1-6', d.deck);
    }
    for (const o of engine.tc.status()) if (!parseTc(o.tc, engine.cfg.timecode.fps)) report(S, 'bug', 'TC illisible en mode Local', o);
    await sleep(20);
  }
  // un deck lancé jusqu'au bout s'arrête proprement à la fin du morceau
  engine.localCommand(1, { action: 'load', trackId: ids[2] });
  engine.localCommand(1, { action: 'seek', positionMs: 2500 });
  engine.localCommand(1, { action: 'play' });
  await sleep(1200);
  const d1 = engine.deckList().find((d) => d.deck === 1);
  if (!d1 || d1.rate !== 0 || Math.abs(d1.positionMs - 3000) > 5) report(S, 'bug', 'deck Local pas arrêté à la fin du morceau', d1 && { rate: d1.rate, pos: d1.positionMs });
  const l = lag.stop();
  stat(S, 'commandes', `${cmds} (dont deck, position et morceau invalides)`);
  stat(S, 'retard boucle d\'événements', `max ${l.max} ms, p99 ${l.p99} ms`);
  return ids;
}

// ---------------------------------------------------------------- 5. endurance (mémoire)

async function soak(engine: AxisEngine, port: number, seconds: number): Promise<void> {
  currentSection = 'endurance';
  const S = currentSection;
  await engine.applyConfig({ ...engine.cfg, sources: { ...engine.cfg.sources, mode: 'sim' } });
  const clients: WebSocket[] = [];
  let received = 0;
  for (let i = 0; i < 20; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on('message', () => received++);
    ws.on('error', () => {});
    clients.push(ws);
  }
  const samples: number[] = [];
  const lag = lagProbe();
  const end = performance.now() + seconds * 1000;
  let reconnects = 0;
  while (performance.now() < end) {
    await sleep(1000);
    // un client sur 20 se reconnecte chaque seconde (onglets ouverts et fermés)
    const i = ri(0, clients.length - 1);
    clients[i].terminate();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on('message', () => received++);
    ws.on('error', () => {});
    clients[i] = ws;
    reconnects++;
    if (global.gc) global.gc();
    samples.push(process.memoryUsage().heapUsed / 1e6);
  }
  for (const ws of clients) ws.terminate();
  const l = lag.stop();
  const q = Math.max(1, Math.floor(samples.length / 4));
  const first = samples.slice(0, q).reduce((a, b) => a + b, 0) / q;
  const last = samples.slice(-q).reduce((a, b) => a + b, 0) / q;
  stat(S, 'durée', `${seconds} s, simulateur 4 decks, 20 clients, ${reconnects} reconnexions`);
  stat(S, 'messages reçus par les clients', received);
  stat(S, 'mémoire (tas) début → fin', `${first.toFixed(1)} → ${last.toFixed(1)} Mo${global.gc ? '' : ' (sans --expose-gc : indicatif)'}`);
  stat(S, 'retard boucle d\'événements', `max ${l.max} ms, p99 ${l.p99} ms`);
  if (global.gc && last - first > 20) report(S, 'warn', 'mémoire en hausse de plus de 20 Mo pendant l\'endurance', `${first.toFixed(1)} → ${last.toFixed(1)} Mo`);
}

// ---------------------------------------------------------------- lancement

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arielo-stress-'));
  // la graine est fixe, donc ce port aussi : --port=N pour lancer plusieurs passages en même temps
  const drawn = 4390 + ri(0, 50);
  const port = Number(args.find((a) => a.startsWith('--port='))?.slice(7)) || drawn;
  const cfg = {
    network: { prolinkIface: null, tcnetIface: null, artnetIface: null, webIface: 'aucune-interface', webPort: port },
    sources: { mode: 'sim', virtualPlayer: 7 },
    timecode: { artnet: { enabled: false }, ltc: { enabled: false } },
    analysis: { beatThis: false, editor: false },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
  realLog(`Banc d'endurance Arielo — données de test dans ${dir}, interface sur 127.0.0.1:${port} seulement`);
  quietConsole();
  const engine = new AxisEngine(dir, path.join(__dirname, '..', 'web'));
  await engine.start();
  const run = (name: string) => !only || only.split(',').includes(name);
  const t0 = performance.now();
  const step = (s: string) => realLog(`  ${s}… (${Math.round((performance.now() - t0) / 1000)} s)`);
  try {
    if (run('decodeurs')) {
      step('décodeurs, timecode, positions');
      fuzzParsers();
    }
    if (run('prolink')) {
      step('réseau Pro DJ Link simulé');
      await prolinkScenario(engine, Math.round(60 * Math.max(1, MINUTES / 4)));
    }
    let ids: string[] = [];
    if (run('local')) {
      step('mode Local');
      ids = await localScenario(engine, dir, 20);
    }
    if (run('serveur')) {
      step('serveur web et WebSocket');
      await serverFuzz(engine, port, ids[0] ?? null);
    }
    if (run('endurance')) {
      step('endurance');
      await soak(engine, port, Math.round(60 * Math.max(1, MINUTES / 4)));
    }
  } catch (e) {
    report(currentSection, 'bug', `le banc lui-même a planté : ${(e as Error).message}`, (e as Error).stack);
  }
  await engine.stop().catch(() => {});

  console.log = realLog;
  console.warn = realWarn;
  console.error = realError;
  realLog(`\nTerminé en ${Math.round((performance.now() - t0) / 1000)} s\n`);
  for (const [section, kv] of Object.entries(stats)) {
    realLog(`■ ${section}`);
    for (const [k, v] of Object.entries(kv)) realLog(`    ${k} : ${v}`);
  }
  const list = [...findings.values()].sort((a, b) => ['bug', 'warn', 'info'].indexOf(a.severity) - ['bug', 'warn', 'info'].indexOf(b.severity));
  realLog(`\n${list.filter((f) => f.severity === 'bug').length} problème(s), ${list.filter((f) => f.severity === 'warn').length} alerte(s)`);
  for (const f of list) realLog(`  [${f.severity}] ${f.section} : ${f.message} (×${f.count})${f.sample ? `\n        ex. ${f.sample}` : ''}`);
  const noisy = [...logCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (noisy.length) {
    realLog('\nMessages du moteur les plus fréquents :');
    for (const [m, n] of noisy) realLog(`  ×${n}  ${m}`);
  }
  const resultFile = path.join(dir, 'resultat.json');
  fs.writeFileSync(resultFile, JSON.stringify({ stats, findings: list, logs: Object.fromEntries(logCounts) }, null, 2));
  realLog(`\nDétail : ${resultFile}`);
  process.exit(list.some((f) => f.severity === 'bug') ? 1 : 0);
}

void main();
