// Source Pro DJ Link : écoute directe des CDJ / XDJ / DJM sur le réseau, sans rekordbox.
//
//  - port 50000 : annonces (keep-alive). Arielo s'annonce comme player virtuel pour recevoir les statuts.
//  - port 50001 : beats (tous players) + position absolue (CDJ-3000).
//  - port 50002 : statuts des players.
//  - métadonnées : lecture de export.pdb + ANLZ sur le média du player via NFS.

import dgram from 'node:dgram';
import type { DeviceInfo, NetInterface } from '../../../shared/types';
import { now, positionAt } from '../../util/clock';
import { ipToBytes, macToBytes, sameSubnet } from '../../util/netifaces';
import { DbServerClient, dbPlayerNumbers } from '../../media/dbserver';
import { MediaLibrary, NfsMediaReader, trackKey } from '../../media/library';
import { NfsClient } from '../../media/nfs';
import type { Beat, TrackAssets } from '../../media/types';
import type { TrackInfo } from '../../../shared/types';
import { DeckSource } from '../source';
import {
  type Announce,
  buildKeepAlive,
  type CdjStatus,
  isProlink,
  parseAnnounce,
  parseBeat,
  parseCdjStatus,
  parsePrecisePosition,
  PlayState,
  PORT_ANNOUNCE,
  PORT_BEAT,
  PORT_STATUS,
} from './packets';
import { VelocityTracker } from './velocity';
import { sendSocket } from '../../util/sendsocket';
import { waveformFilledMs } from '../../analysis/store';
import { msg, MsgError, msgOf } from '../../../shared/i18n/messages';

interface Player {
  number: number;
  name: string;
  ip: string;
  lastSeen: number;
  trackSig: string;
  beats: Beat[] | null;
  status: CdjStatus | null;
  positionMs: number;
  positionAt: number;
  rate: number;
  lastPrecise: number;
  /** Dernière position précise ignorée car au-delà de la fin du morceau (paquet abîmé). */
  skippedPrecise?: boolean;
  /** Vitesse réelle mesurée sur les positions précises (jog touché, scratch…). */
  velocity: VelocityTracker;
}

const MOVING = new Set([PlayState.Playing, PlayState.Looping, PlayState.CuePlaying]);

export class ProlinkSource extends DeckSource {
  readonly kind = 'prolink' as const;
  private sockets: dgram.Socket[] = [];
  private devicesSeen = new Map<number, Announce & { lastSeen: number }>();
  private players = new Map<number, Player>();
  private nfs = new Map<string, NfsClient>();
  private db = new Map<string, DbServerClient>();
  private libraries = new Map<string, MediaLibrary>();
  private timers: NodeJS.Timeout[] = [];
  private lastForeign = 0;
  /** Dernier échec d'envoi de l'annonce (null si elle part bien). */
  private sendError: { code: string; at: number } | null = null;
  private firstSeen = new Map<number, number>();
  /** Alerte affichée (platine visible mais muette), '' si aucune. */
  private warnedMute = '';
  private stopped = false;

  constructor(private iface: NetInterface, private virtualPlayer: number) {
    super();
  }

  async start(): Promise<void> {
    await this.bind(PORT_ANNOUNCE, (m, r) => this.onAnnounce(m, r.address));
    await this.bind(PORT_BEAT, (m) => this.onBeat(m));
    await this.bind(PORT_STATUS, (m, r) => this.onStatus(m, r.address));
    // Envoi de l'annonce depuis un socket lié à l'adresse de l'interface choisie. Lié à 0.0.0.0, le système
    // choisit lui-même l'interface de sortie : avec une CDJ en câble direct (169.254.x.x) et le Wi-Fi actif,
    // macOS envoyait l'annonce par le Wi-Fi (EHOSTDOWN), la CDJ ne recevait rien et n'envoyait aucun statut.
    // Lié à l'adresse, l'envoi part par cette interface (routage « scopé » de macOS ; idem sous Windows).
    const announce = await sendSocket(this.iface.address, this.sockets, '[prolink]');
    const mac = macToBytes(this.iface.mac);
    const ip = ipToBytes(this.iface.address);
    // l'annonce est ce qui fait envoyer leurs statuts aux platines : son échec (macOS qui refuse l'accès au
    // réseau local : EHOSTUNREACH / EPERM) est mémorisé et affiché, au lieu d'être avalé
    const sendKa = () =>
      announce.send(buildKeepAlive(this.virtualPlayer, mac, ip, this.devicesSeen.size + 1), PORT_ANNOUNCE, this.iface.broadcast, (err) => {
        if (err) {
          if (!this.sendError) console.warn('[prolink] annonce impossible :', err.message);
          this.sendError = { code: (err as NodeJS.ErrnoException).code ?? err.message, at: now() };
        } else this.sendError = null;
      });
    sendKa();
    this.timers.push(setInterval(sendKa, 1500));
    this.timers.push(setInterval(() => this.expire(), 1000));
    this.status(true, msg('prolink.listening', { iface: this.iface.name, ip: this.iface.address, n: this.virtualPlayer }));
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.timers.forEach(clearInterval);
    this.timers = [];
    for (const s of this.sockets) s.close();
    this.sockets = [];
    for (const l of this.libraries.values()) l.close();
    for (const n of this.nfs.values()) n.close();
    for (const d of this.db.values()) d.close();
    this.db.clear();
    this.libraries.clear();
    this.nfs.clear();
    for (const p of this.players.values()) this.deck(p.number, { online: false, playing: false, rate: 0 });
    this.players.clear();
    this.status(false, msg('stopped'));
  }

  private bind(port: number, onMsg: (m: Buffer, r: dgram.RemoteInfo) => void): Promise<dgram.Socket> {
    return new Promise((resolve, reject) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('message', (m, r) => {
        if (!isProlink(m)) return;
        // n'accepter que le réseau de l'interface choisie (le moteur est prévenu s'il y a du Pro DJ Link
        // ailleurs : en mode automatique, il bascule sur la bonne interface)
        if (!sameSubnet(r.address, this.iface.address, this.iface.netmask)) {
          if (port === PORT_ANNOUNCE && now() - this.lastForeign > 2000) {
            this.lastForeign = now();
            this.emit('foreign', r.address);
          }
          return;
        }
        if (r.address === this.iface.address) return;
        try {
          onMsg(m, r);
        } catch (e) {
          console.error('[prolink]', e);
        }
      });
      s.once('error', (e) => reject(new MsgError(msg('prolink.port', { port, detail: e.message }))));
      s.bind(port, () => {
        // erreurs après l'ouverture (envoi refusé…) : journalisées, jamais fatales
        s.removeAllListeners('error');
        s.on('error', (e) => console.warn(`[prolink] port ${port} :`, e.message));
        this.sockets.push(s);
        resolve(s);
      });
    });
  }

  private onAnnounce(m: Buffer, from: string): void {
    const a = parseAnnounce(m);
    if (!a || a.number === this.virtualPlayer) return;
    const isNew = !this.devicesSeen.has(a.number);
    this.devicesSeen.set(a.number, { ...a, ip: from, lastSeen: now() });
    if (isNew) this.firstSeen.set(a.number, now());
    if (isNew) this.publishDevices();
  }

  private expire(): void {
    const t = now();
    let changed = false;
    // Players annoncés (diffusion) mais aucun statut reçu (envoyé en direct au PC) : typiquement le pare-feu
    // (Windows classe un câble direct en réseau "Public", souvent non autorisé) ou l'accès réseau local refusé (macOS).
    const mute = [...this.devicesSeen.values()].filter(
      (d) => d.type === 1 && d.number <= 6 && !this.players.has(d.number) && t - (this.firstSeen.get(d.number) ?? t) > 6000,
    );
    if (mute.length) {
      const names = mute.map((d) => d.name).join(', ');
      const sendFailed = this.sendError && t - this.sendError.at < 5000;
      const mac = process.platform === 'darwin';
      const alert = sendFailed
        ? msg(mac ? 'prolink.sendRefusedMac' : 'prolink.sendBlocked', { names, code: this.sendError!.code })
        : msg(mac ? 'prolink.muteMac' : process.platform === 'linux' ? 'prolink.muteLinux' : 'prolink.muteWin', { names });
      const key = JSON.stringify(alert);
      if (key !== this.warnedMute) {
        this.warnedMute = key;
        this.status(true, alert);
      }
    } else if (this.warnedMute) {
      this.warnedMute = '';
      this.status(true, msg('prolink.listening', { iface: this.iface.name, ip: this.iface.address, n: this.virtualPlayer }));
    }
    for (const [n, d] of this.devicesSeen) {
      if (t - d.lastSeen > 5000) {
        this.devicesSeen.delete(n);
        this.firstSeen.delete(n);
        changed = true;
        if (this.players.has(n)) {
          this.players.delete(n);
          this.deck(n, { online: false, playing: false, rate: 0 });
        }
      }
    }
    if (changed) this.publishDevices();
  }

  private publishDevices(): void {
    const list: DeviceInfo[] = [...this.devicesSeen.values()]
      .sort((a, b) => a.number - b.number)
      .map((d) => ({
        number: d.number,
        name: d.name,
        address: d.ip,
        kind: d.type === 1 ? 'player' : d.type === 3 ? 'mixer' : d.type === 4 ? 'rekordbox' : 'other',
        source: 'prolink',
      }));
    this.devices(list);
  }

  private player(number: number, name: string, ip: string): Player {
    let p = this.players.get(number);
    if (!p) {
      p = { number, name, ip, lastSeen: now(), trackSig: '', beats: null, status: null, positionMs: 0, positionAt: now(), rate: 0, lastPrecise: 0, velocity: new VelocityTracker() };
      this.players.set(number, p);
    }
    p.lastSeen = now();
    return p;
  }

  private onStatus(m: Buffer, from: string): void {
    const s = parseCdjStatus(m);
    if (!s || s.number < 1 || s.number > 6) return;
    const dev = this.devicesSeen.get(s.number);
    const p = this.player(s.number, dev?.name ?? s.name, from);
    p.ip = from; // le statut vient du player lui-même : son IP est connue sans attendre son annonce
    if (dev?.name) p.name = dev.name; // le nom de l'annonce fait foi
    p.status = s;

    const sig = s.rekordboxId && s.trackSlot ? `${s.trackPlayer}:${s.trackSlot}:${s.trackType}:${s.rekordboxId}` : '';
    if (sig !== p.trackSig) {
      console.log(`[prolink] player ${s.number} : morceau ${sig || '(aucun)'} (paquet ${m.length} o, slot ${s.trackSlot})`);
      p.trackSig = sig;
      p.beats = null;
      p.positionMs = 0;
      p.positionAt = now();
      this.unload(p.number);
      if (sig) void this.loadTrack(p, s);
    }

    const t = now();
    const moving = MOVING.has(s.playState);
    const rate = moving ? s.pitch : 0;
    const precise = t - p.lastPrecise < 1000;
    if (!precise) this.updatePositionFromStatus(p, s, rate, t);
    // positions précises : la vitesse vient d'elles (mesurée), le statut ne l'écrase pas

    this.deck(p.number, {
      online: true,
      model: p.name,
      name: p.name,
      playing: moving,
      master: s.master,
      synced: s.synced,
      onAir: s.onAir,
      // pitch et BPM viennent du statut seul, arrondi au centième (0.05 % y vaut 0.0499 ou 0.0501). Les
      // positions précises tronquent le pitch (-0.45 % y vaut -44) et le BPM (au dixième) : les prendre
      // affichait -0.44 % ; prendre les deux en alternance faisait clignoter l'affichage.
      bpm: s.bpm ? s.bpm * s.pitch : 0,
      pitch: statusPitch(s),
      beatInBar: s.beatInBar,
      looping: s.playState === PlayState.Looping,
      loop: s.loop,
      positionMs: p.positionMs,
      positionAt: p.positionAt,
      rate: p.rate,
      precise,
    });
  }

  /** Players sans position absolue : on se cale sur le n° de beat et le beatgrid. */
  private updatePositionFromStatus(p: Player, s: CdjStatus, rate: number, t: number): void {
    const est = positionAt(p, t);
    let target: number | null = null;
    if (s.beat && p.beats?.length) target = p.beats[Math.min(p.beats.length, s.beat) - 1].timeMs;
    else if (s.beat && s.bpm) target = ((s.beat - 1) * 60000) / s.bpm;
    const beatLen = s.bpm ? 60000 / s.bpm : 500;
    if (target !== null && (rate === 0 || Math.abs(est - target) > beatLen * 1.5)) {
      p.positionMs = target;
    } else {
      p.positionMs = est;
    }
    p.positionAt = t;
    p.rate = rate;
  }

  private onBeat(m: Buffer): void {
    const pp = parsePrecisePosition(m);
    if (pp) return this.onPrecise(pp);
    const b = parseBeat(m);
    if (!b) return;
    const p = this.players.get(b.number);
    if (!p || !p.beats?.length || now() - p.lastPrecise < 1000) return;
    // un paquet beat arrive exactement sur un temps : on recale sur le beat le plus proche
    const t = now();
    const est = positionAt(p, t);
    let best = 0;
    for (let i = 1; i < p.beats.length; i++) {
      if (Math.abs(p.beats[i].timeMs - est) < Math.abs(p.beats[best].timeMs - est)) best = i;
      else if (p.beats[i].timeMs > est) break;
    }
    const beatLen = 60000 / (b.bpm || 120);
    if (Math.abs(p.beats[best].timeMs - est) < beatLen / 2) {
      p.positionMs = p.beats[best].timeMs;
      p.positionAt = t;
      p.rate = b.pitch;
      this.deck(p.number, { positionMs: p.positionMs, positionAt: t, rate: p.rate, beatInBar: b.beatInBar });
    }
  }

  private onPrecise(pp: ReturnType<typeof parsePrecisePosition> & {}): void {
    const p = this.players.get(pp.number);
    if (!p) return;
    // position au-delà de la fin du morceau : paquet abîmé, qui enverrait le timecode n'importe où. Ignoré s'il
    // est isolé ; s'il se répète, c'est la durée annoncée qui est fausse, et on suit la platine.
    const beyond = pp.trackLengthS > 0 && pp.positionMs > (pp.trackLengthS + 5) * 1000;
    if (beyond && !p.skippedPrecise) {
      p.skippedPrecise = true;
      return;
    }
    p.skippedPrecise = beyond;
    const t = now();
    p.lastPrecise = t;
    p.positionMs = pp.positionMs;
    p.positionAt = t;
    const moving = p.status ? MOVING.has(p.status.playState) : false;
    const looping = p.status?.playState === PlayState.Looping;
    // vitesse nominale : pitch du statut (exact) ; celui des positions est tronqué au centième
    const nominal = p.status ? p.status.pitch : 1 + pp.pitchPct / 100;
    p.rate = p.velocity.update(pp.positionMs, t, moving ? nominal : 0, looping);
    // pitch et BPM : du statut (voir onStatus) ; ceux des positions seulement tant qu'aucun statut n'est
    // arrivé. BPM pris tel quel, 0 compris (pitch à -100 %) : ignorer 0 gardait la dernière valeur (0.7)
    this.deck(p.number, { positionMs: p.positionMs, positionAt: t, rate: p.rate, precise: true, ...(p.status ? {} : { pitch: pp.pitchPct, bpm: pp.bpm }) });
  }

  private library(ip: string, slot: number): MediaLibrary | null {
    const slotName = slot === 3 ? 'usb' : slot === 2 ? 'sd' : null;
    if (!slotName || !ip) return null;
    const key = `${ip}:${slotName}`;
    let lib = this.libraries.get(key);
    if (!lib) {
      let nfs = this.nfs.get(ip);
      if (!nfs) this.nfs.set(ip, (nfs = new NfsClient(ip, this.iface.address)));
      lib = new MediaLibrary(new NfsMediaReader(nfs, slotName, key));
      this.libraries.set(key, lib);
    }
    return lib;
  }

  /** IP du player qui porte le média (annonce, ou à défaut ses paquets de statut). */
  private ipOf(player: number): string {
    return this.devicesSeen.get(player)?.ip || this.players.get(player)?.ip || '';
  }

  /**
   * Métadonnées du morceau chargé. Appelé dès que le morceau change, y compris pour celui qui est déjà
   * chargé au moment où Arielo se connecte : l'IP du player source peut alors ne pas être connue tout de
   * suite (le média est sur un autre player dont on n'a pas encore reçu l'annonce), et le premier accès NFS
   * peut échouer le temps que le réseau s'établisse. On attend et on réessaie tant que le morceau ne change pas.
   */
  private async loadTrack(p: Player, s: CdjStatus): Promise<void> {
    const sig = p.trackSig;
    const current = () => !this.stopped && p.trackSig === sig && this.players.get(p.number) === p;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const t0 = Date.now();
    // Type de morceau : 1 = analysé par rekordbox (base export.pdb), 2 = fichier chargé par la navigation
    // "dossiers" (non analysé ; le n° est alors celui du fichier, pas un id rekordbox), 5 = CD audio.
    if (s.trackType !== 1 && s.trackType !== 2) {
      this.status(true, msg('prolink.trackType', { n: p.number, type: s.trackType }));
      return;
    }
    if (s.trackSlot !== 2 && s.trackSlot !== 3) {
      // Collection rekordbox (slot 4) ou CD : pas d'accès NFS, infos minimales.
      this.status(true, msg('prolink.trackSlot', { n: p.number, link: s.trackSlot === 4 }));
      return;
    }
    // IP du player source : jusqu'à ~10 s (annonces toutes les 1,5 s)
    let srcIp = this.ipOf(s.trackPlayer);
    for (let i = 0; !srcIp && i < 20 && current(); i++) {
      await sleep(500);
      srcIp = this.ipOf(s.trackPlayer);
    }
    if (!current()) return;
    if (!srcIp) {
      this.status(true, msg('prolink.noSource', { n: p.number, src: s.trackPlayer }));
      return;
    }
    const delays = [1000, 3000, 6000, 10000];
    for (let attempt = 0; ; attempt++) {
      try {
        const lib = this.library(srcIp, s.trackSlot);
        if (!lib) return;
        const assets =
          s.trackType === 2
            ? await this.unanalyzedAssets(srcIp, s, current)
            : await lib.assets(s.rekordboxId, { sourcePlayer: s.trackPlayer, slot: s.trackSlot === 3 ? 'USB' : 'SD' });
        if (!current()) return;
        if (!assets) throw new MsgError(msg('prolink.notInBase', { id: s.rekordboxId }));
        // morceau exporté par rekordbox sans son analyse (grille et waveform vides sur la clé) : on demande
        // au player la sienne, s'il en a calculé une au chargement (CDJ-3000)
        const fromPlayer = s.trackType === 2 || !assets.beats.length || !assets.waveform;
        if (s.trackType === 1 && fromPlayer) await this.fillFromPlayer(srcIp, s, assets, current);
        if (!current()) return;
        p.beats = assets.beats.length ? assets.beats : null;
        this.track(p.number, assets);
        console.log(`[prolink] player ${p.number} : « ${assets.info.title} » affiché ${Date.now() - t0} ms après le chargement`);
        // analyse calculée par le player : il la construit progressivement après le chargement. On la suit
        // jusqu'au bout (sinon la waveform s'arrêtait au milieu, figée à l'état du premier envoi).
        if (fromPlayer) void this.followPlayerAnalysis(p, s, srcIp, assets, current);
        return;
      } catch (e) {
        if (!current()) return;
        if (attempt >= delays.length) {
          this.status(true, msg('prolink.metaFailed', { n: p.number, cause: msgOf(e) }));
          return;
        }
        console.warn(`[prolink] player ${p.number} : métadonnées, essai ${attempt + 1} raté (${(e as Error).message}), nouvel essai`);
        // client NFS / base repartent de zéro (connexion peut-être établie trop tôt)
        this.dropLibrary(srcIp, s.trackSlot);
        await sleep(delays[attempt]);
        if (!current()) return;
      }
    }
  }

  /** Client dbserver d'un player : n° d'Arielo d'abord, sinon un n° 1-4 libre (voir dbPlayerNumbers). */
  private dbserver(ip: string): DbServerClient {
    let c = this.db.get(ip);
    if (!c) {
      c = new DbServerClient(ip, () => dbPlayerNumbers(this.virtualPlayer, this.devicesSeen.keys()), this.iface.address);
      this.db.set(ip, c);
    }
    return c;
  }

  /**
   * Fichier chargé par la navigation "dossiers" : pas dans la base rekordbox. Le player donne lui-même titre,
   * artiste, durée, et (CDJ-3000) la grille et la waveform qu'il calcule au chargement. Seules les métadonnées
   * sont demandées ici, pour afficher le morceau tout de suite : la CDJ-3000 ne répond pas à la demande de
   * grille tant qu'elle analyse le fichier (12 s d'attente observées), et le titre attendait derrière.
   * Grille et waveform arrivent ensuite par followPlayerAnalysis.
   */
  private async unanalyzedAssets(ip: string, s: CdjStatus, current: () => boolean): Promise<TrackAssets> {
    const db = this.dbserver(ip);
    const m = await db.unanalyzedMetadata(s.rekordboxId, s.trackSlot, s.trackType, { alive: current });
    const beats: Beat[] = [];
    const waveform = null;
    const bpm = m.bpm || beats[0]?.bpm || 0;
    const info: TrackInfo = {
      key: trackKey(m.title, m.artist, m.durationSec),
      title: m.title,
      artist: m.artist,
      album: m.album || undefined,
      genre: m.genre || undefined,
      musicalKey: m.musicalKey || undefined,
      durationMs: m.durationSec * 1000,
      bpm,
      sourcePlayer: s.trackPlayer,
      slot: s.trackSlot === 3 ? 'USB' : 'SD',
      hasWaveform: false,
    };
    return { info, beats, waveform, phrases: null };
  }

  /**
   * Suit l'analyse que le player calcule lui-même (fichier « dossiers », ou morceau exporté sans analyse) :
   * waveform et grille redemandées toutes les 1,5 s tant qu'elles progressent, chaque progrès renvoyé à
   * l'interface. Arrêt quand elles couvrent tout le morceau, après 12 s sans progrès, ou au bout de 3 min.
   * Tant que la waveform ou la grille manque, l'absence de progrès n'arrête pas le suivi : l'une peut arriver
   * complète dès la première demande, et l'autre bien après (vu sur CDJ-3000 : une grille arrivée après la
   * waveform complète ; ailleurs une waveform arrivée après la grille).
   */
  private async followPlayerAnalysis(p: Player, s: CdjStatus, ip: string, first: TrackAssets, current: () => boolean): Promise<void> {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const lastBeat = (a: TrackAssets) => a.beats[a.beats.length - 1]?.timeMs ?? 0;
    const complete = (a: TrackAssets) =>
      a.info.durationMs > 0 && waveformFilledMs(a.waveform) >= a.info.durationMs - 2000 && lastBeat(a) >= a.info.durationMs - 3000;
    const sig = (a: TrackAssets) => `${Math.round(waveformFilledMs(a.waveform))}|${a.beats.length}`;
    let assets = first;
    let last = sig(assets);
    let unchanged = 0;
    const start = Date.now();
    // rien reçu encore pour l'une des deux : on attend (jusqu'à 3 min), même sans progrès
    const waiting = () => waveformFilledMs(assets.waveform) === 0 || !assets.beats.length;
    while (current() && !complete(assets) && (unchanged < 8 || waiting()) && Date.now() - start < 180000) {
      // au-delà de 12 s sans progrès (waveform attendue), on redemande moins souvent
      await sleep(unchanged < 8 ? 1500 : 4000);
      if (!current()) return;
      try {
        const db = this.dbserver(ip);
        // délai court : la demande est refaite toutes les 1,5 s, et la CDJ-3000 ne répond pas à la grille tant
        // qu'elle analyse ; avec 12 s, les demandes des morceaux suivants faisaient la queue derrière
        const o = { timeoutMs: 3000, alive: current };
        const beats = await db.beatGrid(s.rekordboxId, s.trackSlot, s.trackType, o).catch(() => [] as Beat[]);
        if (!current()) return;
        const waveform = await db.waveform(s.rekordboxId, s.trackSlot, s.trackType, o).catch((e: Error) => {
          if (current()) console.warn(`[prolink] player ${p.number} : waveform du player, demande ratée (${e.message})`);
          return null;
        });
        if (!current()) return;
        // on ne garde que ce qui a progressé
        const next: TrackAssets = {
          ...assets,
          beats: beats.length >= assets.beats.length ? beats : assets.beats,
          waveform: waveformFilledMs(waveform) >= waveformFilledMs(assets.waveform) ? waveform : assets.waveform,
        };
        const sg = sig(next);
        if (sg === last) {
          unchanged++;
          continue;
        }
        unchanged = 0;
        last = sg;
        console.log(`[prolink] player ${p.number} : analyse du player à ${((Date.now() - start) / 1000).toFixed(0)} s : ${next.beats.length} temps, ${(waveformFilledMs(next.waveform) / 1000).toFixed(0)} s de waveform`);
        assets = { ...next, info: { ...next.info, hasWaveform: !!next.waveform, bpm: next.info.bpm || next.beats[0]?.bpm || 0 } };
        p.beats = assets.beats.length ? assets.beats : null;
        this.track(p.number, assets);
      } catch {
        unchanged++;
      }
    }
    if (current()) console.log(`[prolink] player ${p.number} : analyse du player suivie, ${complete(assets) ? 'complète' : 'arrêtée (plus de progrès)'} (${(waveformFilledMs(assets.waveform) / 1000).toFixed(0)} s de waveform)`);
  }

  private async fillFromPlayer(ip: string, s: CdjStatus, assets: TrackAssets, current: () => boolean): Promise<void> {
    try {
      const db = this.dbserver(ip);
      // délai court et abandon si le morceau change : followPlayerAnalysis redemande ensuite ce qui manque
      const o = { timeoutMs: 3000, alive: current };
      if (!assets.beats.length) assets.beats = await db.beatGrid(s.rekordboxId, s.trackSlot, s.trackType, o).catch(() => []);
      if (!assets.waveform) assets.waveform = await db.waveform(s.rekordboxId, s.trackSlot, s.trackType, o).catch(() => null);
      assets.info.hasWaveform = !!assets.waveform;
      if (!assets.info.bpm && assets.beats[0]) assets.info.bpm = assets.beats[0].bpm;
    } catch (e) {
      console.warn(`[prolink] player ${s.number} : pas d'analyse côté player (${(e as Error).message})`);
    }
    if (!assets.beats.length || !assets.waveform) {
      this.status(true, msg('prolink.noAnalysis', { title: assets.info.title }));
    }
  }

  private dropLibrary(ip: string, slot: number): void {
    this.db.get(ip)?.close();
    const key = `${ip}:${slot === 3 ? 'usb' : 'sd'}`;
    this.libraries.get(key)?.close();
    this.libraries.delete(key);
    this.nfs.get(ip)?.reset();
  }
}

/** Pitch (%) du statut, arrondi au centième comme l'affiche la platine. */
function statusPitch(s: { pitch: number }): number {
  return Math.round((s.pitch - 1) * 10000) / 100;
}
