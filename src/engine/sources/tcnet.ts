// Source TCNet (Pro DJ Link Bridge). Spécification TCNet v3.x (little-endian).
//
//  - port 60000 : OptIn / OptOut / Status (broadcast). Arielo s'annonce en nœud "slave".
//  - port 60001 : paquets Time (broadcast) : position de chaque layer.
//  - port d'écoute unicast : réponses Data (métadonnées) aux requêtes envoyées au Bridge.
//
// Statut : expérimental, à valider sur un Bridge réel (layers 1..4).

import dgram from 'node:dgram';
import { sendSocket } from '../util/sendsocket';
import type { DeviceInfo, NetInterface } from '../../shared/types';
import { now } from '../util/clock';
import { sameSubnet } from '../util/netifaces';
import { DeckSource } from './source';
import { msg, MsgError } from '../../shared/i18n/messages';

const PORT_BROADCAST = 60000;
const PORT_TIME = 60001;
const LISTEN_PORT = 65023;

const MSG_OPTIN = 2;
const MSG_REQUEST = 20;
const MSG_DATA = 200;
const MSG_TIME = 254;
const DATA_METADATA = 4;

const LAYER_PLAYING = new Set([3, 4]); // PLAYING, LOOPING

interface Node {
  name: string;
  ip: string;
  type: number;
  listenPort: number;
  lastSeen: number;
}

interface Layer {
  timeMs: number;
  at: number;
  rate: number;
  state: number;
  totalMs: number;
  title: string;
  artist: string;
  trackId: number;
  lastRequest: number;
}

export class TcnetSource extends DeckSource {
  readonly kind = 'tcnet' as const;
  private sockets: dgram.Socket[] = [];
  private nodes = new Map<string, Node>();
  private layers = new Map<number, Layer>();
  private timers: NodeJS.Timeout[] = [];
  private seq = 0;
  private nodeId = Math.floor(Math.random() * 0xffff);
  private startedAt = Date.now();
  private unicast: dgram.Socket | null = null;

  constructor(private iface: NetInterface) {
    super();
  }

  async start(): Promise<void> {
    await this.bind(PORT_BROADCAST, (m, r) => this.onBroadcast(m, r.address));
    await this.bind(PORT_TIME, (m) => this.onTime(m));
    // réception des données en direct (et requêtes au Bridge) sur l'adresse de l'interface : l'envoi part par elle
    this.unicast = await this.bind(LISTEN_PORT, (m) => this.onData(m), this.iface.address);
    // inscription diffusée depuis un socket lié à l'interface choisie (voir util/sendsocket.ts)
    const bc = await sendSocket(this.iface.address, this.sockets, '[tcnet]');
    const optIn = () => bc.send(this.optIn(), PORT_BROADCAST, this.iface.broadcast);
    optIn();
    this.timers.push(setInterval(optIn, 1000));
    this.timers.push(setInterval(() => this.expire(), 1000));
    this.status(true, msg('tcnet.listening', { iface: this.iface.name, ip: this.iface.address }));
  }

  async stop(): Promise<void> {
    this.timers.forEach(clearInterval);
    this.timers = [];
    for (const s of this.sockets) s.close();
    this.sockets = [];
    for (const n of this.layers.keys()) this.deck(n, { online: false, playing: false, rate: 0 });
    this.layers.clear();
    this.status(false, msg('stopped'));
  }

  private bind(port: number, onMsg: (m: Buffer, r: dgram.RemoteInfo) => void, address?: string): Promise<dgram.Socket> {
    return new Promise((resolve, reject) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('message', (m, r) => {
        if (m.length < 24 || m.toString('ascii', 4, 7) !== 'TCN') return;
        if (!sameSubnet(r.address, this.iface.address, this.iface.netmask) || r.address === this.iface.address) return;
        try {
          onMsg(m, r);
        } catch (e) {
          console.error('[tcnet]', e);
        }
      });
      s.once('error', (e) => reject(new MsgError(msg('tcnet.port', { port, detail: e.message }))));
      s.bind({ port, address }, () => {
        s.removeAllListeners('error');
        s.on('error', (e) => console.warn(`[tcnet] port ${port} :`, e.message));
        this.sockets.push(s);
        resolve(s);
      });
    });
  }

  private header(type: number, length: number): Buffer {
    const b = Buffer.alloc(length);
    b.writeUInt16LE(this.nodeId, 0);
    b[2] = 3; // version 3.5
    b[3] = 5;
    b.write('TCN', 4, 'ascii');
    b[7] = type;
    b.write('AXIS'.padEnd(8, '\0'), 8, 'ascii');
    b[16] = this.seq = (this.seq + 1) & 0xff;
    b[17] = 4; // node type : slave
    b.writeUInt16LE(0, 18);
    b.writeUInt32LE((Date.now() * 1000) >>> 0, 20);
    return b;
  }

  private optIn(): Buffer {
    const b = this.header(MSG_OPTIN, 68);
    b.writeUInt16LE(Math.max(1, this.nodes.size), 24);
    b.writeUInt16LE(LISTEN_PORT, 26);
    b.writeUInt16LE(Math.floor((Date.now() - this.startedAt) / 1000) & 0xffff, 28);
    b.write('Arielo', 32, 'ascii');
    b.write('Arielo', 48, 'ascii');
    b[64] = 0;
    b[65] = 1;
    b[66] = 0;
    return b;
  }

  private onBroadcast(m: Buffer, ip: string): void {
    if (m[7] !== MSG_OPTIN || m.length < 28) return;
    const name = m.toString('ascii', 8, 16).replace(/\0.*$/, '');
    const isNew = !this.nodes.has(ip);
    this.nodes.set(ip, { name, ip, type: m[17], listenPort: m.readUInt16LE(26), lastSeen: now() });
    if (isNew) this.publishDevices();
  }

  private master(): Node | undefined {
    return [...this.nodes.values()].find((n) => n.type === 2) ?? [...this.nodes.values()][0];
  }

  private expire(): void {
    const t = now();
    let changed = false;
    for (const [ip, n] of this.nodes) {
      if (t - n.lastSeen > 5000) {
        this.nodes.delete(ip);
        changed = true;
      }
    }
    for (const [n, l] of this.layers) {
      if (t - l.at > 3000) {
        this.layers.delete(n);
        this.deck(n, { online: false, playing: false, rate: 0 });
      }
    }
    if (changed) this.publishDevices();
  }

  private publishDevices(): void {
    const list: DeviceInfo[] = [...this.nodes.values()].map((n, i) => ({
      number: i + 1,
      name: n.name,
      address: n.ip,
      kind: n.type === 2 ? 'bridge' : 'other',
      source: 'tcnet',
    }));
    this.devices(list);
  }

  private onTime(m: Buffer): void {
    if (m[7] !== MSG_TIME || m.length < 64) return;
    const t = now();
    for (let i = 0; i < 4; i++) {
      const n = i + 1;
      const timeMs = m.readUInt32LE(24 + i * 4);
      const totalMs = m.readUInt32LE(40 + i * 4);
      const state = m[60 + i];
      if (state === 0 && totalMs === 0) {
        if (this.layers.has(n)) {
          this.layers.delete(n);
          this.unload(n);
          this.deck(n, { online: false, playing: false, rate: 0 });
        }
        continue;
      }
      let l = this.layers.get(n);
      if (!l) {
        l = { timeMs, at: t, rate: 0, state, totalMs, title: '', artist: '', trackId: 0, lastRequest: 0 };
        this.layers.set(n, l);
      }
      const playing = LAYER_PLAYING.has(state);
      // vitesse estimée sur les deltas de temps (lissée), le pitch n'étant pas dans ce paquet
      const dt = t - l.at;
      if (playing && dt > 20) {
        const inst = (timeMs - l.timeMs) / dt;
        if (inst > 0.5 && inst < 1.6) l.rate = l.rate ? l.rate * 0.8 + inst * 0.2 : inst;
      }
      if (!playing) l.rate = 0;
      else if (!l.rate) l.rate = 1;
      l.timeMs = timeMs;
      l.at = t;
      l.state = state;
      if (totalMs !== l.totalMs) {
        l.totalMs = totalMs;
        l.lastRequest = 0;
      }
      this.deck(n, {
        online: true,
        model: 'TCNet',
        name: `Layer ${n}`,
        playing,
        looping: state === 4,
        positionMs: timeMs,
        positionAt: t,
        rate: l.rate,
        precise: true,
      });
      if (t - l.lastRequest > 5000) {
        l.lastRequest = t;
        this.requestMetadata(n);
      }
    }
  }

  private requestMetadata(layer: number): void {
    const bridge = this.master();
    if (!bridge || !bridge.listenPort || !this.unicast) return;
    const b = this.header(MSG_REQUEST, 26);
    b[24] = DATA_METADATA;
    b[25] = layer;
    this.unicast.send(b, bridge.listenPort, bridge.ip);
  }

  private onData(m: Buffer): void {
    if (m[7] !== MSG_DATA || m[24] !== DATA_METADATA || m.length < 541) return;
    const n = m[25];
    const l = this.layers.get(n);
    if (!l) return;
    const str = (o: number, len: number) => {
      const raw = m.subarray(o, o + len);
      // v3.5 : UTF-16LE ; versions antérieures : ASCII
      const utf16 = raw.length > 2 && raw[1] === 0 && raw[0] !== 0;
      return (utf16 ? raw.toString('utf16le') : raw.toString('latin1')).replace(/\0.*$/s, '').trim();
    };
    const artist = str(29, 256), title = str(285, 256);
    const trackId = m.length >= 547 ? m.readUInt32LE(543) : 0;
    if (title === l.title && artist === l.artist && trackId === l.trackId) return;
    l.title = title;
    l.artist = artist;
    l.trackId = trackId;
    this.emit('meta', n, { title, artist, durationMs: l.totalMs, trackId });
  }
}
