// Client minimal du "dbserver" des players Pioneer (TCP) : métadonnées d'un morceau que le player
// connaît mais qui n'est pas dans la base rekordbox du média (fichier chargé par la navigation "dossiers").
//
// Protocole (documenté par le projet open source dysentery / beat-link) :
//  - port 12523 : on demande "RemoteDBServer", le player répond le port TCP du service ;
//  - poignée de main (champ nombre 1), message de "setup" avec le n° de player qu'on emprunte ;
//  - requête -> "menu disponible" (nombre d'éléments) -> requête de rendu -> en-tête, éléments, pied.
// Chaque message = suite de champs typés : 0x0f (u8), 0x10 (u16), 0x11 (u32), 0x14 (blob), 0x26 (chaîne UTF-16BE).

import net from 'node:net';
import { parseAnlz } from './anlz';
import type { Beat, Waveform } from './types';
import { msg, MsgError } from '../../shared/i18n/messages';

const MAGIC = 0x872349ae;
const T_SETUP = 0x0000;
const T_UNANALYZED_META = 0x2202;
const T_RENDER = 0x3000;
const T_MENU_AVAILABLE = 0x4000;
const T_MENU_ITEM = 0x4101;
const T_MENU_FOOTER = 0x4201;

type Field = { kind: 'n'; v: number } | { kind: 's'; v: string } | { kind: 'b'; v: Buffer };
interface Msg {
  txid: number;
  type: number;
  args: Field[];
}

const num = (v: number): Field => ({ kind: 'n', v });

function encode(txid: number, type: number, args: Field[]): Buffer {
  const parts: Buffer[] = [];
  const u32 = (tag: number, v: number) => {
    const b = Buffer.alloc(5);
    b[0] = tag;
    b.writeUInt32BE(v >>> 0, 1);
    parts.push(b);
  };
  u32(0x11, MAGIC);
  u32(0x11, txid);
  parts.push(Buffer.from([0x10, (type >> 8) & 255, type & 255]));
  parts.push(Buffer.from([0x0f, args.length]));
  const tags = Buffer.alloc(12);
  args.forEach((a, i) => (tags[i] = a.kind === 'n' ? 0x06 : a.kind === 's' ? 0x02 : 0x03));
  const tb = Buffer.alloc(5);
  tb[0] = 0x14;
  tb.writeUInt32BE(12, 1);
  parts.push(tb, tags);
  for (const a of args) {
    if (a.kind === 'n') u32(0x11, a.v);
    else if (a.kind === 's') {
      const s = Buffer.from(a.v + '\0', 'utf16le').swap16();
      const h = Buffer.alloc(5);
      h[0] = 0x26;
      h.writeUInt32BE(s.length / 2, 1);
      parts.push(h, s);
    } else {
      const h = Buffer.alloc(5);
      h[0] = 0x14;
      h.writeUInt32BE(a.v.length, 1);
      parts.push(h, a.v);
    }
  }
  return Buffer.concat(parts);
}

/** Lit un champ à partir de off ; null s'il manque des octets. */
function readField(b: Buffer, off: number): { f: Field; end: number } | null {
  if (off >= b.length) return null;
  const t = b[off];
  const need = (n: number) => (off + 1 + n <= b.length ? off + 1 + n : -1);
  switch (t) {
    case 0x0f: {
      const e = need(1);
      return e < 0 ? null : { f: num(b[off + 1]), end: e };
    }
    case 0x10: {
      const e = need(2);
      return e < 0 ? null : { f: num(b.readUInt16BE(off + 1)), end: e };
    }
    case 0x11: {
      const e = need(4);
      return e < 0 ? null : { f: num(b.readUInt32BE(off + 1)), end: e };
    }
    case 0x14: {
      if (need(4) < 0) return null;
      const len = b.readUInt32BE(off + 1);
      const e = off + 5 + len;
      return e > b.length ? null : { f: { kind: 'b', v: b.subarray(off + 5, e) }, end: e };
    }
    case 0x26: {
      if (need(4) < 0) return null;
      const chars = b.readUInt32BE(off + 1);
      const e = off + 5 + chars * 2;
      if (e > b.length) return null;
      const s = Buffer.from(b.subarray(off + 5, e)).swap16().toString('utf16le').replace(/\0+$/, '');
      return { f: { kind: 's', v: s }, end: e };
    }
    default:
      throw new MsgError(msg('db.field', { type: `0x${t.toString(16)}` }));
  }
}

/** Décode un message complet en tête de buffer ; null s'il n'est pas encore entièrement reçu. */
function decode(b: Buffer): { msg: Msg; end: number } | null {
  const vals: number[] = [];
  let off = 0;
  for (let i = 0; i < 4; i++) {
    const r = readField(b, off);
    if (!r) return null;
    if (r.f.kind !== 'n') throw new MsgError(msg('db.header'));
    vals.push(r.f.v);
    off = r.end;
  }
  if (vals[0] !== MAGIC) throw new MsgError(msg('db.message'));
  const tags = readField(b, off);
  if (!tags) return null;
  off = tags.end;
  const args: Field[] = [];
  for (let i = 0; i < vals[3]; i++) {
    const r = readField(b, off);
    if (!r) return null;
    args.push(r.f);
    off = r.end;
  }
  return { msg: { txid: vals[1], type: vals[2], args }, end: off };
}

/** Connexion TCP avec lecture "à la demande". */
class DbTimeout extends MsgError {}

class Conn {
  private buf = Buffer.alloc(0);
  private waiter: (() => void) | null = null;
  private err: Error | null = null;
  private constructor(private sock: net.Socket) {
    sock.on('data', (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.waiter?.();
    });
    const fail = (e: Error) => {
      this.err = e;
      this.waiter?.();
    };
    sock.on('error', fail);
    sock.on('close', () => fail(new MsgError(msg('db.closed'))));
  }

  static open(host: string, port: number, localAddress: string | undefined, timeoutMs: number): Promise<Conn> {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host, port, localAddress });
      const t = setTimeout(() => {
        sock.destroy();
        reject(new MsgError(msg('db.noReply', { host: `${host}:${port}` })));
      }, timeoutMs);
      sock.once('connect', () => {
        clearTimeout(t);
        sock.setNoDelay(true);
        resolve(new Conn(sock));
      });
      sock.once('error', (e) => {
        clearTimeout(t);
        reject(e);
      });
    });
  }

  get dead(): boolean {
    return this.err !== null;
  }

  write(b: Buffer): void {
    this.sock.write(b);
  }

  /** Attend que parse() trouve quelque chose dans le tampon. */
  async read<T>(parse: (b: Buffer) => { v: T; end: number } | null, timeoutMs = 4000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const r = parse(this.buf);
      if (r) {
        this.buf = this.buf.subarray(r.end);
        return r.v;
      }
      if (this.err) throw this.err;
      const left = deadline - Date.now();
      if (left <= 0) throw new DbTimeout(msg('db.timeout'));
      await new Promise<void>((res) => {
        const t = setTimeout(res, left);
        this.waiter = () => {
          clearTimeout(t);
          this.waiter = null;
          res();
        };
      });
    }
  }

  close(): void {
    this.sock.destroy();
  }
}

export interface DbTrackMeta {
  title: string;
  artist: string;
  album: string;
  genre: string;
  durationSec: number;
  bpm: number;
  musicalKey: string;
}

/** Types d'éléments de menu (octet de poids faible de l'argument 6). */
const ITEM = { album: 0x02, title: 0x04, genre: 0x06, artist: 0x07, duration: 0x0b, tempo: 0x0d, key: 0x0f };

/**
 * Options d'une requête : délai d'attente de la réponse, et « toujours utile ? » vérifié quand vient son tour
 * dans la file (un morceau déjà remplacé sur la platine : la requête est abandonnée sans rien envoyer).
 */
export interface DbRequestOptions {
  timeoutMs?: number;
  alive?: () => boolean;
}

export class DbRequestAbandoned extends Error {}

/** Journal des requêtes (attente dans la file, durée) : ARIELO_DEBUG_DB=1. */
const DB_DEBUG = !!process.env.ARIELO_DEBUG_DB;

/** Fermeture de la connexion au dbserver après ce délai sans requête. */
export const DB_IDLE_MS = 5000;

/**
 * N° sous lesquels interroger le dbserver d'une platine, dans l'ordre d'essai. D'abord le n° d'Arielo :
 * les CDJ-3000 répondent à n'importe quel n° (vérifié avec 5, 7, 33 et 196).
 * Les players plus anciens n'acceptent que 1 à 4 : on se rabat alors sur un n° libre, jamais celui d'une
 * platine présente (même règle que beat-link), sinon elle ne récupère plus ce qu'elle demande aux autres.
 */
export function dbPlayerNumbers(virtualPlayer: number, present: Iterable<number>): number[] {
  const used = new Set(present);
  return [virtualPlayer, ...[4, 3, 2, 1].filter((n) => n !== virtualPlayer && !used.has(n))];
}

/** Le player a refusé le n° présenté au setup. */
class SetupRefused extends Error {}

export class DbServerClient {
  private conn: Conn | null = null;
  private txid = 1;
  private busy: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | undefined;
  /** N° présenté sur la connexion en cours. */
  private posingAs = 0;
  /** N° que ce player a refusés (players d'avant les CDJ-3000 : seulement 1 à 4). */
  private refused = new Set<number>();
  /** Requêtes en file ou en cours (diagnostic). */
  private pending = 0;

  /**
   * @param host    IP du player qui porte le média
   * @param numbers n° à présenter, dans l'ordre d'essai (voir dbPlayerNumbers), relus à chaque connexion
   */
  constructor(private host: string, private numbers: () => number[], private localAddress?: string) {}

  /** Connexion ouverte, sous le premier n° accepté. Une connexion dont le n° n'est plus utilisable est refaite. */
  private async connect(): Promise<Conn> {
    const nums = this.numbers().filter((n) => !this.refused.has(n));
    if (this.conn && !this.conn.dead && nums.includes(this.posingAs)) return this.conn;
    this.close();
    for (const n of nums) {
      try {
        this.conn = await this.open(n);
        this.posingAs = n;
        return this.conn;
      } catch (e) {
        if (!(e instanceof SetupRefused)) throw e;
        this.refused.add(n);
      }
    }
    throw new MsgError(msg('db.noNumber'));
  }

  private async open(posingAs: number): Promise<Conn> {
    // port du service
    const q = await Conn.open(this.host, 12523, this.localAddress, 3000);
    let port: number;
    try {
      q.write(Buffer.concat([Buffer.from([0, 0, 0, 0x0f]), Buffer.from('RemoteDBServer\0', 'ascii')]));
      port = await q.read((b) => (b.length >= 2 ? { v: b.readUInt16BE(0), end: 2 } : null));
    } finally {
      q.close();
    }
    if (!port) throw new MsgError(msg('db.unavailable'));
    const c = await Conn.open(this.host, port, this.localAddress, 3000);
    try {
      c.write(Buffer.from([0x11, 0, 0, 0, 1]));
      await c.read((b) => (b.length >= 5 ? { v: true, end: 5 } : null));
      c.write(encode(0xfffffffe, T_SETUP, [num(posingAs)]));
      const r = await c.read((b) => {
        const d = decode(b);
        return d ? { v: d.msg, end: d.end } : null;
      });
      if (r.type !== T_MENU_AVAILABLE) throw new SetupRefused(`dbserver : n° ${posingAs} refusé (0x${r.type.toString(16)})`);
    } catch (e) {
      c.close();
      throw e;
    }
    return c;
  }

  private async request(type: number, args: Field[]): Promise<Msg[]> {
    const c = await this.connect();
    const txid = this.txid++;
    c.write(encode(txid, type, args));
    const first = await c.read((b) => {
      const d = decode(b);
      return d ? { v: d.msg, end: d.end } : null;
    });
    if (first.type !== T_MENU_AVAILABLE) throw new MsgError(msg('db.unexpected', { type: `0x${first.type.toString(16)}` }));
    const count = first.args[1]?.kind === 'n' ? first.args[1].v : 0;
    if (!count || count === 0xffffffff) return [];
    const dmst = args[0];
    c.write(encode(this.txid++, T_RENDER, [dmst, num(0), num(count), num(0), num(count), num(0)]));
    const items: Msg[] = [];
    for (;;) {
      const m = await c.read((b) => {
        const d = decode(b);
        return d ? { v: d.msg, end: d.end } : null;
      });
      if (m.type === T_MENU_FOOTER) break;
      if (m.type === T_MENU_ITEM) items.push(m);
    }
    return items;
  }

  /** Requête brute (diagnostic). */
  raw(type: number, args: Field[]): Promise<Msg[]> {
    return this.serial(() => this.request(type, args), `brute 0x${type.toString(16)}`);
  }

  /**
   * Requête à réponse unique (grille, waveform, tag ANLZ). Délai long : un player qui analyse lui-même un
   * fichier (.mp3 / .wav chargé par les dossiers) répond lentement, et une waveform pèse des dizaines de ko.
   * Les réponses d'une autre transaction (arrivées en retard) sont ignorées, pour ne pas décaler les suivantes.
   */
  simple(type: number, args: () => Field[], o: DbRequestOptions = {}): Promise<Msg> {
    const timeoutMs = o.timeoutMs ?? 12000;
    return this.serial(async () => {
      try {
        const c = await this.connect();
        const txid = this.txid++;
        // arguments construits après la connexion : ils contiennent le n° qu'elle a fait accepter
        c.write(encode(txid, type, args()));
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          // attente par tranches : si le morceau change pendant l'attente, on abandonne aussitôt (la connexion
          // est fermée plus bas), au lieu de faire attendre la demande du nouveau morceau
          let m: Msg;
          try {
            m = await c.read((b) => {
              const d = decode(b);
              return d ? { v: d.msg, end: d.end } : null;
            }, Math.max(1, Math.min(150, deadline - Date.now())));
          } catch (e) {
            if (!(e instanceof DbTimeout) || Date.now() >= deadline) throw e;
            if (o.alive && !o.alive()) throw new DbRequestAbandoned('requête abandonnée : le morceau a changé');
            continue;
          }
          if (m.txid === txid) return m;
        }
      } catch (e) {
        this.close();
        throw e;
      }
    }, `0x${type.toString(16)}`, o.alive);
  }

  /**
   * Les requêtes passent une par une sur la connexion, fermée après DB_IDLE_MS sans requête : on n'occupe pas
   * le dbserver du player plus que nécessaire (les platines s'en servent entre elles, ex. waveform du master).
   */
  private serial<T>(f: () => Promise<T>, label = '?', alive?: () => boolean): Promise<T> {
    const queued = Date.now();
    this.pending++;
    const run = async () => {
      clearTimeout(this.idle);
      const started = Date.now();
      let ok = false;
      try {
        if (alive && !alive()) throw new DbRequestAbandoned('requête abandonnée : le morceau a changé');
        const v = await f();
        ok = true;
        return v;
      } finally {
        this.pending--;
        if (DB_DEBUG) console.log(`[dbserver ${this.host}] ${label} : attente ${started - queued} ms, durée ${Date.now() - started} ms, ${ok ? 'ok' : 'échec'}, encore ${this.pending} en file`);
        this.idle = setTimeout(() => this.close(), DB_IDLE_MS);
        this.idle.unref?.();
      }
    };
    const p = this.busy.then(run, run);
    this.busy = p.catch(() => {});
    return p;
  }

  /**
   * Métadonnées d'un fichier non analysé par rekordbox (navigation "dossiers").
   * slot : 2 = SD, 3 = USB ; trackType : 2 = non analysé.
   */
  unanalyzedMetadata(trackId: number, slot: number, trackType: number, o: DbRequestOptions = {}): Promise<DbTrackMeta> {
    return this.serial(async () => {
      try {
        await this.connect();
        const dmst = this.dmst(slot, trackType);
        const items = await this.request(T_UNANALYZED_META, [dmst, num(trackId)]);
        const meta: DbTrackMeta = { title: '', artist: '', album: '', genre: '', durationSec: 0, bpm: 0, musicalKey: '' };
        for (const it of items) {
          const kind = it.args[6]?.kind === 'n' ? it.args[6].v & 0xff : -1;
          const main = it.args[1]?.kind === 'n' ? it.args[1].v : 0;
          const label = it.args[3]?.kind === 's' ? it.args[3].v : '';
          if (kind === ITEM.title) meta.title = label;
          else if (kind === ITEM.artist) meta.artist = label;
          else if (kind === ITEM.album) meta.album = label;
          else if (kind === ITEM.genre) meta.genre = label;
          else if (kind === ITEM.duration) meta.durationSec = main;
          else if (kind === ITEM.tempo) meta.bpm = main / 100;
          else if (kind === ITEM.key) meta.musicalKey = label;
        }
        if (!meta.title) throw new MsgError(msg('db.noTitle'));
        return meta;
      } catch (e) {
        this.close(); // connexion dans un état inconnu : on repartira de zéro
        throw e;
      }
    }, `métadonnées ${trackId}`, o.alive);
  }

  /**
   * Premier argument des requêtes : player demandeur, menu, slot, type de morceau. Sous un n° hors 1-4
   * (CDJ-3000), le player demandeur doit valoir 0 : avec le n° d'Arielo, la CDJ-3000 donne grille et waveform
   * mais ne répond jamais aux demandes de métadonnées (fichiers des dossiers). Vérifié sur CDJ-3000.
   */
  private dmst(slot: number, trackType: number): Field {
    const player = this.posingAs >= 1 && this.posingAs <= 4 ? this.posingAs : 0;
    return num(((player & 255) << 24) | (1 << 16) | ((slot & 255) << 8) | (trackType & 255));
  }

  /** Beatgrid du morceau (pour un fichier non analysé : celle calculée par le CDJ-3000 lui-même). */
  async beatGrid(trackId: number, slot: number, trackType: number, o: DbRequestOptions = {}): Promise<Beat[]> {
    const m = await this.simple(0x2204, () => [this.dmst(slot, trackType), num(trackId)], o);
    const blob = m.args[3];
    if (m.type !== 0x4602 || blob?.kind !== 'b') return [];
    // en-tête de 20 octets puis 16 octets par temps (petit-boutiste) : n° dans la mesure, tempo ×100, temps (ms)
    const b = blob.v;
    const beats: Beat[] = [];
    for (let o = 20; o + 16 <= b.length; o += 16) {
      const beat = b.readUInt16LE(o);
      if (beat < 1 || beat > 4) break;
      beats.push({ beat, bpm: b.readUInt16LE(o + 2) / 100, timeMs: b.readUInt32LE(o + 4) });
    }
    return beats;
  }

  /** Une section (tag) d'un fichier d'analyse, ex. PWV7 du .2EX, renvoyée comme un fichier ANLZ d'une section. */
  async anlzTag(trackId: number, slot: number, trackType: number, tag: string, ext: string, o: DbRequestOptions = {}): Promise<ReturnType<typeof parseAnlz> | null> {
    const fourcc = (s: string) => Buffer.from(s.padEnd(4, '\0'), 'ascii').readUInt32LE(0);
    const m = await this.simple(0x2c04, () => [this.dmst(slot, trackType), num(trackId), num(fourcc(tag)), num(fourcc(ext))], o);
    const blob = m.args[3];
    if (m.type !== 0x4f02 || blob?.kind !== 'b' || blob.v.length < 16) return null;
    // 4 octets de longueur (petit-boutiste) puis la section telle qu'elle est dans le fichier
    const section = blob.v.subarray(4);
    if (section.toString('ascii', 0, 4) !== tag) return null;
    const head = Buffer.alloc(12);
    head.write('PMAI', 0, 'ascii');
    head.writeUInt32BE(12, 4);
    head.writeUInt32BE(12 + section.length, 8);
    return parseAnlz(Buffer.concat([head, section]));
  }

  /**
   * Waveform 3 bandes (CDJ-3000), sinon couleur. null si le player n'en a pas ; une erreur (délai dépassé,
   * connexion perdue) est remontée : ce n'est pas une absence de waveform, il faudra redemander.
   */
  async waveform(trackId: number, slot: number, trackType: number, o: DbRequestOptions = {}): Promise<Waveform | null> {
    for (const [tag, ext] of [['PWV7', '2EX'], ['PWV5', 'EXT']]) {
      const a = await this.anlzTag(trackId, slot, trackType, tag, ext, o);
      if (a?.waveform && a.waveform.low.length > 10) return a.waveform;
    }
    return null;
  }

  close(): void {
    clearTimeout(this.idle);
    this.conn?.close();
    this.conn = null;
  }
}
