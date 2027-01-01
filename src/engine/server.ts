// Serveur HTTP + WebSocket : sert l'interface au Mac (fenêtre Electron) et aux autres postes (lien sondier).
// Les clients distants sont en lecture seule, sauf si "allowRemoteControl" est activé.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import pkg from '../../package.json';
import type { ClientMessage, ServerMessage } from '../shared/types';
import type { AxisEngine } from './engine';
import { now } from './util/clock';
import { findInterface, listInterfaces } from './util/netifaces';
import { LINUX, refreshAudioDevices } from './timecode/audio';
import { resolveDeviceNames } from './timecode/audioNames';
import { msg, MsgError, msgOf } from '../shared/i18n/messages';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.aif': 'audio/aiff',
  '.aiff': 'audio/aiff',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
};

/** Version d'Arielo : celle de package.json (une seule source, reprise par l'app Mac). */
export const VERSION: string = pkg.version;

function isLocal(addr: string | undefined): boolean {
  return !!addr && (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1');
}

export class WebServer {
  private servers: http.Server[] = [];
  private wss = new WebSocketServer({ noServer: true });
  private clients = new Map<WebSocket, { local: boolean }>();
  /** Adresse de l'interface choisie au lancement du serveur (null : toutes les interfaces). */
  private boundAddr: string | null = null;

  constructor(private engine: AxisEngine, private root: string) {
    this.wss.on('connection', (ws, req) => this.onConnection(ws, isLocal(req.socket.remoteAddress)));
  }

  /**
   * Adresses de l'interface web, recalculées à chaque fois : après un changement de Wi-Fi, le lien affiché
   * suit la nouvelle adresse. Les adresses lien-local (169.254, câble direct vers les platines) en dernier :
   * l'adresse à partager est celle du réseau habituel.
   */
  urls(): string[] {
    const { webIface, webPort } = this.engine.cfg.network;
    if (webIface) return this.boundAddr ? [`http://${this.boundAddr}:${webPort}/`] : [];
    const all = listInterfaces();
    const sorted = [...all.filter((i) => !i.address.startsWith('169.254.')), ...all.filter((i) => i.address.startsWith('169.254.'))];
    return sorted.map((i) => `http://${i.address}:${webPort}/`);
  }

  /** L'interface choisie a changé d'adresse depuis le lancement du serveur (il faut le relancer). */
  stale(): boolean {
    const { webIface } = this.engine.cfg.network;
    if (!webIface) return false;
    return (findInterface(webIface)?.address ?? null) !== this.boundAddr;
  }

  get port(): number {
    return this.engine.cfg.network.webPort;
  }

  async restart(): Promise<void> {
    await this.stop();
    const { webIface, webPort } = this.engine.cfg.network;
    const iface = webIface ? findInterface(webIface) : null;
    // toujours en local (fenêtre Electron) + sur l'interface choisie (ou toutes)
    const hosts = webIface ? ['127.0.0.1', ...(iface ? [iface.address] : [])] : ['0.0.0.0'];
    this.boundAddr = iface?.address ?? null;
    for (const host of hosts) {
      const srv = http.createServer((req, res) => this.handle(req, res));
      srv.on('upgrade', (req, socket, head) => {
        if (req.url !== '/ws') return socket.destroy();
        this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
      });
      // port encore pris par une instance d'Arielo qui se ferme : on réessaie quelques secondes (sinon la
      // fenêtre restait vide jusqu'au prochain lancement)
      for (let attempt = 0; ; attempt++) {
        const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
          // chaque essai retire ses deux écouteurs : sinon ils s'accumulent tant que le port est occupé
          const done = (e: NodeJS.ErrnoException | null) => {
            srv.off('error', onError);
            srv.off('listening', onListening);
            resolve(e);
          };
          const onError = (e: NodeJS.ErrnoException) => done(e);
          const onListening = () => done(null);
          srv.once('error', onError);
          srv.once('listening', onListening);
          srv.listen(webPort, host);
        });
        if (!err) {
          srv.on('error', (e) => console.error(`[web] ${host}:${webPort} : ${e.message}`));
          this.servers.push(srv);
          break;
        }
        if (err.code !== 'EADDRINUSE' || attempt >= 16) {
          console.error(`[web] ${host}:${webPort} : ${err.message}`);
          break;
        }
        if (attempt === 0) console.warn(`[web] port ${webPort} occupé, nouvel essai…`);
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }

  async stop(): Promise<void> {
    for (const ws of this.clients.keys()) ws.terminate();
    this.clients.clear();
    await Promise.all(
      this.servers.map(
        (s) =>
          new Promise((r) => {
            s.close(() => r(null));
            // connections opened ahead by a browser, with no request yet: close() waits for them, up to a minute, and
            // Arielo would stay open without a window
            s.closeAllConnections();
          }),
      ),
    );
    this.servers = [];
  }

  broadcast(msg: ServerMessage): void {
    if (!this.clients.size) return;
    const data = JSON.stringify(msg);
    for (const ws of this.clients.keys()) if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  /** Cartes réseau et son renvoyées à tous les postes qui peuvent régler Arielo. */
  refreshInterfaces(): void {
    for (const [ws, { local }] of this.clients) if (!this.readOnly(local)) this.sendInterfaces(ws);
  }

  private sendInterfaces(ws: WebSocket): void {
    // Linux: the sound outputs are read first, without blocking the engine
    if (LINUX) void refreshAudioDevices(this.engine.cfg.timecode.ltc).then(() => this.sendInterfaceList(ws));
    else this.sendInterfaceList(ws);
  }

  private sendInterfaceList(ws: WebSocket): void {
    const list = this.engine.interfaces();
    this.send(ws, { t: 'interfaces', ...list });
    // noms de cartes son abîmés (macOS) : la liste repart dès que les vrais noms sont connus
    void resolveDeviceNames(list.audioDevices.map((d) => d.name)).then((found) => {
      if (found) this.send(ws, { t: 'interfaces', ...this.engine.interfaces() });
    });
  }

  private readOnly(local: boolean): boolean {
    return !local && !this.engine.cfg.web.allowRemoteControl;
  }

  private onConnection(ws: WebSocket, local: boolean): void {
    this.clients.set(ws, { local });
    const e = this.engine;
    this.send(ws, { t: 'hello', serverTime: now(), readOnly: this.readOnly(local), version: VERSION });
    this.send(ws, { t: 'config', config: e.cfg });
    this.send(ws, { t: 'status', status: e.status() });
    if (!this.readOnly(local)) this.sendInterfaces(ws);
    this.send(ws, { t: 'decks', serverTime: now(), decks: e.deckList() });
    this.send(ws, { t: 'library', library: e.library.data });
    ws.on('close', () => this.clients.delete(ws));
    ws.on('message', (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
      // un message mal formé ne doit jamais faire tomber le moteur (ni la connexion des autres clients)
      try {
        this.onMessage(ws, local, msg);
      } catch (err) {
        console.warn('[web] message ignoré', msg.t, (err as Error).message);
      }
    });
  }

  private onMessage(ws: WebSocket, local: boolean, msg: ClientMessage): void {
    const e = this.engine;
    const str = (v: unknown): v is string => typeof v === 'string';
    if (msg.t === 'getAnalysis') {
      if (!str(msg.key)) return;
      const a = e.store.getAnalysis(msg.key) ?? e.analyze(msg.key, false);
      if (a) this.send(ws, { t: 'analysis', analysis: a });
      return;
    }
    if (this.readOnly(local)) return;
    switch (msg.t) {
      case 'reanalyze':
        if (str(msg.key)) e.analyze(msg.key, true);
        break;
      case 'clearAnnotations':
        e.clearAnnotations();
        break;
      case 'adjustGrid':
        if (typeof msg.key === 'string') e.adjustGrid(msg.key, Number(msg.shift) || 0, Number(msg.offsetMs) || 0, !!msg.reset);
        break;
      case 'annotate':
        // marks = null : retour à l'analyse automatique
        if (str(msg.key) && (msg.marks === null || Array.isArray(msg.marks))) e.annotate(msg.key, msg.marks);
        break;
      case 'setConfig':
        if (msg.config && typeof msg.config === 'object' && !Array.isArray(msg.config))
          e.applyConfig(msg.config).catch((err) => console.warn('[web] réglages refusés', (err as Error).message));
        break;
      case 'setTrackOffset':
        if (str(msg.key) && (msg.offset === null || str(msg.offset))) e.setTrackOffset(msg.key, msg.offset);
        break;
      case 'setTrackOffsets':
        if (Array.isArray(msg.keys) && (msg.offset === null || str(msg.offset))) e.setTrackOffsets(msg.keys.filter(str), msg.offset);
        break;
      case 'refreshInterfaces':
        this.sendInterfaces(ws);
        break;
      case 'local': {
        const { t: _t, deck, ...action } = msg;
        if (Number.isInteger(deck)) e.localCommand(deck, action);
        break;
      }
      case 'playlistCreate':
        if (str(msg.name)) e.library.createPlaylist(msg.name);
        break;
      case 'playlistRename':
        if (str(msg.id) && str(msg.name)) e.library.renamePlaylist(msg.id, msg.name);
        break;
      case 'playlistDelete':
        if (str(msg.id)) e.library.deletePlaylist(msg.id);
        break;
      case 'playlistAdd':
        if (str(msg.id) && Array.isArray(msg.trackIds)) e.library.addToPlaylist(msg.id, msg.trackIds.filter(str));
        break;
      case 'playlistRemove':
        if (str(msg.id) && str(msg.trackId)) e.library.removeFromPlaylist(msg.id, msg.trackId);
        break;
      case 'playlistMove':
        if (str(msg.id) && str(msg.trackId) && Number.isInteger(msg.toIndex)) e.library.moveInPlaylist(msg.id, msg.trackId, msg.toIndex);
        break;
      case 'trackDelete':
        if (str(msg.id)) e.deleteTrack(msg.id);
        break;
      case 'beatThisModel':
        if (msg.action === 'download') e.downloadBeatThis();
        else if (msg.action === 'remove') e.removeBeatThis();
        break;
    }
  }

  /** Routes de la bibliothèque locale. Renvoie true si la requête a été traitée. */
  private handleLibrary(req: http.IncomingMessage, res: http.ServerResponse, url: URL): boolean {
    const e = this.engine;
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const local = isLocal(req.socket.remoteAddress);
    const canWrite = !this.readOnly(local);
    const body = (): Promise<Record<string, string>> =>
      new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err);
          }
        });
      });

    // Lier / relocaliser un fichier : uniquement depuis ce poste (les chemins sont ceux du disque local).
    const rl = /^\/api\/library\/([a-f0-9]+)\/relink$/.exec(url.pathname);
    if (req.method === 'POST' && (url.pathname === '/api/library/link' || rl)) {
      if (!local) return void json(403, { error: msg('lib.localOnly') }), true;
      body()
        .then((b) => {
          if (!b || typeof b !== 'object' || typeof b.path !== 'string') throw new MsgError(msg('lib.badPath'));
          return rl ? e.library.relink(rl[1], b.path) : e.library.link(b.path, typeof b.playlist === 'string' ? b.playlist : undefined);
        })
        .then((t) => json(200, t))
        .catch((err) => json(400, { error: msgOf(err) }));
      return true;
    }

    const wf = /^\/api\/library\/([a-f0-9]+)\/waveform$/.exec(url.pathname);
    if (req.method === 'POST' && wf) {
      if (!canWrite) return void json(403, { error: msg('lib.readOnly') }), true;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        Promise.resolve()
          .then(() => e.importWaveform(wf[1], JSON.parse(Buffer.concat(chunks).toString('utf8'))))
          .then((info) => json(info ? 200 : 404, info ?? { error: msg('lib.unknown') }))
          .catch((err) => json(400, { error: msgOf(err) }));
      });
      return true;
    }

    // spectrogramme log-mel (Float32 brut) pour Beat This!
    const bt = /^\/api\/library\/([a-f0-9]+)\/beats$/.exec(url.pathname);
    if (req.method === 'POST' && bt) {
      if (!canWrite) return void json(403, { error: msg('lib.readOnly') }), true;
      const frames = Number(req.headers['x-mel-frames']);
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (!frames || buf.length % 4) return json(400, { error: msg('lib.badMel') });
        // copie alignée (un Buffer peut commencer à un décalage non multiple de 4)
        const mel = new Float32Array(buf.length / 4);
        new Uint8Array(mel.buffer).set(buf);
        e.importBeats(bt[1], mel, frames)
          .then((info) => json(info ? 200 : 404, info ?? { error: msg('lib.unknown') }))
          .catch((err) => json(400, { error: msgOf(err) }));
      });
      return true;
    }

    const au = /^\/api\/library\/([a-f0-9]+)\/audio$/.exec(url.pathname);
    if (req.method === 'GET' && au) {
      const file = e.library.audioPath(au[1]);
      if (!file || !fs.existsSync(file)) return void res.writeHead(404).end(), true;
      const size = fs.statSync(file).size;
      const type = AUDIO_MIME[path.extname(file)] ?? 'application/octet-stream';
      const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
      if (range && (range[1] || range[2])) {
        // « bytes=-N » : les N derniers octets
        let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
        let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (!range[1]) start = Math.min(start, size - 1);
        if (!(start <= end) || start >= size) {
          res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
          return true;
        }
        end = Math.max(end, start);
        res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
        fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
      } else {
        res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size });
        fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
      }
      return true;
    }
    return false;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    try {
      this.route(req, res);
    } catch (err) {
      console.warn('[web] requête refusée', (err as Error).message);
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  }

  private route(req: http.IncomingMessage, res: http.ServerResponse): void {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://x');
    } catch {
      return void res.writeHead(400).end();
    }
    if (url.pathname.startsWith('/api/library/') && this.handleLibrary(req, res, url)) return;
    const wf = /^\/api\/waveform\/([a-zA-Z0-9_-]+)$/.exec(url.pathname);
    if (wf) {
      const p = this.engine.store.waveformPayload(wf[1]);
      if (!p) return void res.writeHead(404).end();
      // pas de cache navigateur : la waveform d'un morceau change pendant que le player l'analyse, et l'adresse
      // (signature de l'analyse connue de l'interface) ne garantit pas le contenu servi. L'interface la garde
      // déjà en mémoire.
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return void res.end(JSON.stringify(p));
    }
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.resolve(this.root, rel);
    const root = path.resolve(this.root);
    if (file !== root && !file.startsWith(root + path.sep)) return void res.writeHead(403).end();
    fs.readFile(file, (err, data) => {
      if (err) return void res.writeHead(404).end('Not found');
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(data);
    });
  }
}
