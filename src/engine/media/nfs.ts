// Client ONC-RPC / NFSv2 minimal (UDP) pour lire les médias (USB/SD) exposés par les CDJ.
// Les CDJ encodent les chemins en UTF-16LE (cf. crate-digger FileFetcher).

import dgram from 'node:dgram';
import { msg, MsgError } from '../../shared/i18n/messages';

const PROG_PORTMAP = 100000;
const PROG_MOUNT = 100005;
const PROG_NFS = 100003;

class Xdr {
  private parts: Buffer[] = [];
  u32(v: number): this {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(v >>> 0);
    this.parts.push(b);
    return this;
  }
  opaque(data: Buffer): this {
    this.u32(data.length);
    this.parts.push(data);
    const pad = (4 - (data.length % 4)) % 4;
    if (pad) this.parts.push(Buffer.alloc(pad));
    return this;
  }
  fixed(data: Buffer): this {
    this.parts.push(data);
    return this;
  }
  build(): Buffer {
    return Buffer.concat(this.parts);
  }
}

interface Pending {
  resolve: (b: Buffer) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  packet: Buffer;
  port: number;
  tries: number;
}

/** Client RPC UDP sur un socket unique, avec retransmission. */
class RpcClient {
  private sock = dgram.createSocket('udp4');
  private pending = new Map<number, Pending>();
  private xid = Math.floor(Math.random() * 0x7fffffff);
  private ready: Promise<void>;

  constructor(private host: string, bindAddress?: string) {
    this.sock.on('message', (m) => this.onMessage(m));
    this.sock.on('error', () => {});
    this.ready = new Promise((res) => this.sock.bind({ port: 0, address: bindAddress }, () => res()));
  }

  async call(port: number, prog: number, vers: number, proc: number, args: Buffer, timeoutMs = 800, tries = 4): Promise<Buffer> {
    await this.ready;
    const xid = (this.xid = (this.xid + 1) >>> 0);
    const cred = new Xdr().u32(0).opaque(Buffer.from('axis')).u32(0).u32(0).u32(0).build(); // AUTH_UNIX
    const packet = new Xdr()
      .u32(xid).u32(0).u32(2).u32(prog).u32(vers).u32(proc)
      .u32(1).opaque(cred) // credentials AUTH_UNIX
      .u32(0).opaque(Buffer.alloc(0)) // verifier AUTH_NULL
      .fixed(args)
      .build();
    return new Promise((resolve, reject) => {
      const p: Pending = { resolve, reject, packet, port, tries, timer: undefined as unknown as NodeJS.Timeout };
      const send = () => {
        p.tries--;
        this.sock.send(packet, port, this.host);
        p.timer = setTimeout(() => {
          if (p.tries > 0) send();
          else {
            this.pending.delete(xid);
            reject(new MsgError(msg('rpc.timeout', { detail: `${this.host}:${port} prog ${prog} proc ${proc}` })));
          }
        }, timeoutMs);
      };
      this.pending.set(xid, p);
      send();
    });
  }

  private onMessage(buf: Buffer): void {
    if (buf.length < 24) return;
    const xid = buf.readUInt32BE(0);
    const p = this.pending.get(xid);
    if (!p) return;
    this.pending.delete(xid);
    clearTimeout(p.timer);
    // xid, msg_type(1), reply_stat
    if (buf.readUInt32BE(4) !== 1 || buf.readUInt32BE(8) !== 0) return p.reject(new MsgError(msg('rpc.refused')));
    const verfLen = buf.readUInt32BE(16);
    const o = 20 + verfLen + ((4 - (verfLen % 4)) % 4);
    const acceptStat = buf.readUInt32BE(o);
    if (acceptStat !== 0) return p.reject(new MsgError(msg('rpc.status', { n: acceptStat })));
    p.resolve(buf.subarray(o + 4));
  }

  close(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new MsgError(msg('rpc.closed')));
    }
    this.pending.clear();
    try {
      this.sock.close();
    } catch {
      /* déjà fermé */
    }
  }
}

function utf16(s: string): Buffer {
  return Buffer.from(s, 'utf16le');
}

/** Accès NFS en lecture seule au média d'un player. */
export class NfsClient {
  private rpc: RpcClient;
  private nfsPort = 0;
  private mountPort = 0;
  private roots = new Map<string, Buffer>();

  constructor(private host: string, bindAddress?: string) {
    this.rpc = new RpcClient(host, bindAddress);
  }

  private async getPort(prog: number, vers: number): Promise<number> {
    const args = new Xdr().u32(prog).u32(vers).u32(17).u32(0).build();
    const r = await this.rpc.call(111, PROG_PORTMAP, 2, 3, args);
    const port = r.readUInt32BE(0);
    if (!port) throw new MsgError(msg('rpc.noProgram', { prog, host: this.host }));
    return port;
  }

  /** Racine du slot : '/C/' = USB, '/B/' = SD. */
  private async root(slot: 'usb' | 'sd'): Promise<Buffer> {
    const cached = this.roots.get(slot);
    if (cached) return cached;
    if (!this.mountPort) this.mountPort = await this.getPort(PROG_MOUNT, 1);
    if (!this.nfsPort) this.nfsPort = await this.getPort(PROG_NFS, 2);
    const r = await this.rpc.call(this.mountPort, PROG_MOUNT, 1, 1, new Xdr().opaque(utf16(slot === 'usb' ? '/C/' : '/B/')).build());
    const status = r.readUInt32BE(0);
    if (status !== 0) throw new MsgError(msg('nfs.mount', { status }));
    const fh = Buffer.from(r.subarray(4, 36));
    this.roots.set(slot, fh);
    return fh;
  }

  private async lookup(dir: Buffer, name: string): Promise<{ fh: Buffer; size: number }> {
    const r = await this.rpc.call(this.nfsPort, PROG_NFS, 2, 4, new Xdr().fixed(dir).opaque(utf16(name)).build());
    const status = r.readUInt32BE(0);
    if (status !== 0) throw new MsgError(msg('nfs.lookup', { name, status }));
    const fh = Buffer.from(r.subarray(4, 36));
    const size = r.readUInt32BE(36 + 20); // fattr.size
    return { fh, size };
  }

  async stat(slot: 'usb' | 'sd', path: string): Promise<{ fh: Buffer; size: number }> {
    let cur = { fh: await this.root(slot), size: 0 };
    for (const part of path.split('/').filter(Boolean)) cur = await this.lookup(cur.fh, part);
    return cur;
  }

  /** Lit un fichier complet (lectures de 4 Ko, 8 en parallèle). */
  async readFile(slot: 'usb' | 'sd', path: string, onProgress?: (done: number, total: number) => void): Promise<Buffer> {
    const { fh, size } = await this.stat(slot, path);
    const chunk = 4096;
    const out = Buffer.alloc(size);
    const offsets: number[] = [];
    for (let o = 0; o < size; o += chunk) offsets.push(o);
    let done = 0;
    const worker = async () => {
      for (;;) {
        const offset = offsets.shift();
        if (offset === undefined) return;
        const count = Math.min(chunk, size - offset);
        const r = await this.rpc.call(this.nfsPort, PROG_NFS, 2, 6, new Xdr().fixed(fh).u32(offset).u32(count).u32(0).build());
        const status = r.readUInt32BE(0);
        if (status !== 0) throw new MsgError(msg('nfs.read', { status }));
        const len = r.readUInt32BE(4 + 68);
        r.copy(out, offset, 4 + 68 + 4, 4 + 68 + 4 + len);
        done += len;
        onProgress?.(done, size);
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return out;
  }

  /** Oublie ports et montages (média remis, player redémarré) : tout sera redemandé. */
  reset(): void {
    this.roots.clear();
    this.mountPort = 0;
    this.nfsPort = 0;
  }

  close(): void {
    this.rpc.close();
  }
}
