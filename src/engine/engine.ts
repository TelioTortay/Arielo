// Moteur Arielo : source de decks (selon le mode) -> état des decks -> analyses, timecode, interface web.

import { EventEmitter } from 'node:events';
import type {
  AxisConfig,
  DeckState,
  DeviceInfo,
  EngineStatus,
  LocalAction,
  SectionMark,
  SourceKind,
  TrackAnalysis,
  TrackInfo,
} from '../shared/types';
import { buildBeatGrid, INTERNAL_GRID_VERSION } from './analysis/beats';
import { BeatTracker, MODEL } from './analysis/beatthis';
import { fitGrid } from './analysis/grid';
import { BEAT_GRID_VERSION } from '../shared/beatthis';
import path from 'node:path';
import { adjustBeats, AnalysisStore, waveformFilledMs } from './analysis/store';
import { ConfigStore } from './config';
import { LibraryStore } from './library';
import { norm, sameTrack, trackKey } from './media/library';
import type { Beat, TrackAssets, Waveform } from './media/types';
import { LocalSource } from './sources/local';
import { ProlinkSource } from './sources/prolink/source';
import { SimulatorSource } from './sources/simulator';
import type { DeckPatch, DeckSource } from './sources/source';
import { TcnetSource } from './sources/tcnet';
import { audioApis, audioAvailable, audioDevices } from './timecode/audio';
import { TimecodeEngine } from './timecode/engine';
import { normalizeTc } from '../shared/timecode';
import { now } from './util/clock';
import { findInterface, ifaceChange, ifaceKey, listInterfaces } from './util/netifaces';
import { WebServer } from './server';
import { msg, msgOf, type Msg } from '../shared/i18n/messages';

function emptyDeck(deck: number, source: SourceKind): DeckState {
  return {
    deck, source, online: false, model: '', name: `Deck ${deck}`, track: null,
    playing: false, master: false, synced: false, onAir: false,
    positionMs: 0, positionAt: now(), rate: 0, bpm: 0, pitch: 0, beatInBar: 0,
    precise: false, analysis: 'none', looping: false, loop: null,
  };
}

export class AxisEngine extends EventEmitter {
  readonly config: ConfigStore;
  readonly store: AnalysisStore;
  readonly library: LibraryStore;
  readonly tc: TimecodeEngine;
  readonly server: WebServer;
  private decks = new Map<number, DeckState>();
  private source: DeckSource | null = null;
  private devices: DeviceInfo[] = [];
  private sourceStatus: EngineStatus['source'] = { running: false, message: null };
  private timers: NodeJS.Timeout[] = [];
  private decksDirty = true;
  /** Interface utilisée par la source réseau actuelle (ifaceKey). */
  private sourceIface = '';
  /** IP d'un appareil Pro DJ Link vu hors du réseau de l'interface (mode automatique). */
  private linkHint: string | null = null;
  private ifaceBusy = false;
  /** Moment où l'interface utilisée a perdu son adresse (0 : elle l'a). */
  private ifaceLostAt = 0;
  readonly beatTracker: BeatTracker;
  private beatTrackerMessage: Msg | null = null;

  constructor(dataDir: string, webRoot: string) {
    super();
    this.beatTracker = new BeatTracker(path.join(dataDir, 'models'), (m) => {
      this.beatTrackerMessage = m;
      this.publishStatus();
    });
    this.config = new ConfigStore(dataDir);
    this.store = new AnalysisStore(dataDir);
    this.library = new LibraryStore(dataDir, () => {
      this.server.broadcast({ t: 'library', library: this.library.data });
      this.relinkLocalTwins();
    });
    this.tc = new TimecodeEngine(() => this.config.config, () => this.deckList(), () => this.publishStatus());
    this.server = new WebServer(this, webRoot);
  }

  get cfg(): AxisConfig {
    return this.config.config;
  }

  deckList(): DeckState[] {
    return [...this.decks.values()].sort((a, b) => a.deck - b.deck);
  }

  async start(): Promise<void> {
    await this.applyConfig(this.cfg, true);
    // diffusion : decks ~30 Hz (si changement : jog, scratch…), timecode 10 Hz
    this.timers.push(
      setInterval(() => {
        if (!this.decksDirty) return;
        this.decksDirty = false;
        this.server.broadcast({ t: 'decks', serverTime: now(), decks: this.deckList() });
      }, 33),
      setInterval(() => this.server.broadcast({ t: 'tc', outputs: this.tc.status() }), 100),
      setInterval(() => (this.decksDirty = true), 1000),
      // fichiers liés déplacés / supprimés / revenus (disque rebranché…)
      setInterval(() => {
        if (this.library.refreshMissing()) this.server.broadcast({ t: 'library', library: this.library.data });
      }, 5000),
      setInterval(() => void this.checkIface(), 2000),
    );
  }

  async stop(): Promise<void> {
    this.timers.forEach(clearInterval);
    this.timers = [];
    await this.source?.stop().catch(() => {});
    this.source = null;
    this.tc.stop();
    this.beatTracker.stopWorker();
    await this.server.stop();
  }

  /** Applique une nouvelle configuration (redémarre ce qui a changé). */
  async applyConfig(next: AxisConfig, first = false): Promise<void> {
    const prev = JSON.parse(JSON.stringify(this.cfg)) as AxisConfig;
    this.config.set(next);
    const cfg = this.cfg;
    const changed = (f: (c: AxisConfig) => unknown) => first || JSON.stringify(f(prev)) !== JSON.stringify(f(cfg));

    if (changed((c) => [c.sources, c.sources.mode === 'tcnet' ? c.network.tcnetIface : c.network.prolinkIface])) await this.restartSource();
    if (changed((c) => [c.timecode.artnet, c.timecode.ltc, c.timecode.fps, c.network.artnetIface, Object.values(c.timecode.outputs).map((o) => [o.enabled, o.ltcChannel])])) {
      await this.tc.apply(findInterface(cfg.network.artnetIface));
    }
    if (changed((c) => [c.network.webIface, c.network.webPort])) await this.server.restart();
    // Beat This! activé sans modèle : téléchargement
    if (!first && cfg.analysis.beatThis && !prev.analysis?.beatThis && !this.beatTracker.installed()) this.downloadBeatThis();
    this.server.broadcast({ t: 'config', config: cfg });
    if (!first && changed((c) => [c.timecode.ltc.api, c.timecode.ltc.linuxApi])) this.server.refreshInterfaces();
    this.publishStatus();
  }

  /** Interface voulue pour la source réseau (réglage, ou automatique : là où des appareils ont été vus). */
  private wantedIface() {
    const cfg = this.cfg;
    const name = cfg.sources.mode === 'tcnet' ? cfg.network.tcnetIface : cfg.network.prolinkIface;
    return findInterface(name, name ? null : this.linkHint);
  }

  /**
   * Les interfaces bougent après le lancement (câble branché, adresse lien-local obtenue au bout de
   * quelques secondes, Wi-Fi coupé…) : on relance la source si l'interface voulue a changé.
   */
  private async checkIface(): Promise<void> {
    await this.checkWeb();
    const mode = this.cfg.sources.mode;
    if ((mode !== 'prolink' && mode !== 'tcnet') || this.ifaceBusy) return;
    const d = ifaceChange(this.sourceIface, this.wantedIface(), listInterfaces(), this.ifaceLostAt, Date.now());
    this.ifaceLostAt = d.lostAt;
    if (!d.restart) return;
    this.ifaceBusy = true;
    try {
      console.log('[engine] interface réseau changée, redémarrage de la source');
      await this.restartSource();
      this.publishStatus();
    } finally {
      this.ifaceBusy = false;
    }
  }

  /** Changement de réseau (Wi-Fi) : lien de l'interface web mis à jour, serveur relancé s'il écoutait l'ancienne adresse. */
  private async checkWeb(): Promise<void> {
    if (this.server.stale()) {
      console.log("[engine] adresse de l'interface web changée, redémarrage du serveur web");
      await this.server.restart();
    }
    const urls = this.server.urls().join(' ');
    if (urls !== this.lastWebUrls) {
      const first = this.lastWebUrls === null;
      this.lastWebUrls = urls;
      if (!first) this.publishStatus();
    }
  }
  private lastWebUrls: string | null = null;

  private async restartSource(): Promise<void> {
    await this.source?.stop().catch(() => {});
    this.source?.removeAllListeners();
    this.source = null;
    this.decks.clear();
    this.devices = [];
    const cfg = this.cfg;
    let src: DeckSource | null = null;
    switch (cfg.sources.mode) {
      case 'prolink':
      case 'tcnet': {
        const i = this.wantedIface();
        this.sourceIface = ifaceKey(i);
        if (i) src = cfg.sources.mode === 'prolink' ? new ProlinkSource(i, cfg.sources.virtualPlayer) : new TcnetSource(i);
        else {
          const name = cfg.sources.mode === 'prolink' ? cfg.network.prolinkIface : cfg.network.tcnetIface;
          this.sourceStatus = { running: false, message: name ? msg('iface.waiting', { name }) : msg('iface.none') };
        }
        break;
      }
      case 'sim':
        src = new SimulatorSource();
        break;
      case 'local':
        src = new LocalSource((id) => this.store.getAssets(id));
        break;
    }
    if (src) {
      this.wire(src);
      try {
        await src.start();
        this.source = src;
      } catch (e) {
        src.removeAllListeners();
        this.sourceStatus = { running: false, message: msgOf(e) };
      }
    }
    this.decksDirty = true;
  }

  private wire(src: DeckSource): void {
    const kind = src.kind;
    src.on('deck', (n: number, patch: DeckPatch) => this.onDeck(kind, n, patch));
    src.on('track', (n: number, assets: TrackAssets) => this.onTrack(kind, n, assets));
    src.on('unload', (n: number) => this.onUnload(kind, n));
    src.on('foreign', (ip: string) => {
      // appareils Pro DJ Link sur un autre réseau que l'interface utilisée : en automatique, on y bascule
      const name = this.cfg.sources.mode === 'tcnet' ? this.cfg.network.tcnetIface : this.cfg.network.prolinkIface;
      if (name || this.devices.some((d) => d.source === 'prolink')) return;
      this.linkHint = ip;
      void this.checkIface();
    });
    src.on('devices', (list: DeviceInfo[]) => {
      this.devices = list;
      this.publishStatus();
    });
    src.on('status', (running: boolean, message: Msg) => {
      this.sourceStatus = { running, message };
      this.publishStatus();
    });
    src.on('meta', (n: number, m: { title: string; artist: string; durationMs: number }) => this.onTcnetMeta(kind, n, m));
  }

  private deckFor(kind: SourceKind, n: number): DeckState {
    let d = this.decks.get(n);
    if (!d || d.source !== kind) {
      d = emptyDeck(n, kind);
      this.decks.set(n, d);
    }
    return d;
  }

  private onDeck(kind: SourceKind, n: number, patch: DeckPatch): void {
    const d = this.deckFor(kind, n);
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (d as unknown as Record<string, unknown>)[k] = v;
    this.decksDirty = true;
  }

  private onUnload(kind: SourceKind, n: number): void {
    const d = this.deckFor(kind, n);
    d.track = null;
    d.analysis = 'none';
    this.decksDirty = true;
  }

  private onTrack(kind: SourceKind, n: number, assets: TrackAssets): void {
    const d = this.deckFor(kind, n);
    if (kind !== 'local') {
      assets = this.keepBest(assets);
      this.linkLocalTwin(assets.info);
      this.store.putAssets(assets);
      // données neuves (ou complétées : analyse du player qui progresse) -> Key Points recalculés
      return this.setTrack(d, assets.info, true);
    }
    this.setTrack(d, assets.info);
  }

  /**
   * Morceau des platines déjà vu : la platine qui analyse un fichier (« dossiers ») l'envoie d'abord sans grille
   * ni waveform, puis par morceaux. On garde la grille et la waveform les plus complètes entre celles reçues et
   * celles en mémoire : un morceau rechargé s'affiche tout de suite en entier, au lieu d'écraser son analyse.
   */
  private keepBest(assets: TrackAssets): TrackAssets {
    const prev = this.store.getAssets(assets.info.key);
    if (!prev || prev.info.slot === 'Local') return assets;
    const out: TrackAssets = { ...assets, info: { ...assets.info } };
    if (waveformFilledMs(prev.waveform) > waveformFilledMs(assets.waveform)) {
      out.waveform = prev.waveform;
      out.info.hasWaveform = true;
    }
    if (prev.beats.length > assets.beats.length) {
      out.beats = prev.beats;
      if (!out.info.bpm) out.info.bpm = prev.info.bpm || prev.beats[0]?.bpm || 0;
    }
    return out;
  }

  /**
   * Morceau joué depuis les CDJ (identifié par titre, artiste, durée) : s'il existe aussi dans la bibliothèque
   * Local (identifiée par le fichier), sa correction des Key Points et son offset TC servent ici, faute des siens.
   */
  private linkLocalTwin(info: TrackInfo): void {
    if (!norm(info.title)) return;
    // plusieurs candidats (titre court partagé) : le plus proche en durée
    const twin = this.library.data.tracks
      .filter((t) => sameTrack(t, info))
      .sort((x, y) => Math.abs(x.durationMs - info.durationMs) - Math.abs(y.durationMs - info.durationMs))[0];
    info.localTwin = twin?.id;
    this.store.setTwin(info.key, twin?.id ?? null);
  }

  /** Bibliothèque Local modifiée (morceau ajouté, retiré…) : les morceaux déjà sur les CDJ retrouvent leur jumeau. */
  private relinkLocalTwins(): void {
    for (const d of this.decks.values()) {
      if (!d.track || d.track.slot === 'Local') continue;
      const before = d.track.localTwin;
      this.linkLocalTwin(d.track);
      if (d.track.localTwin !== before) this.setTrack(d, d.track); // Key Points du jumeau, affichage de l'offset
    }
  }

  /** TCNet : pas de waveform, mais on retrouve l'analyse si le morceau a déjà été vu / préparé. */
  private onTcnetMeta(kind: SourceKind, n: number, m: { title: string; artist: string; durationMs: number }): void {
    const d = this.deckFor(kind, n);
    const key = trackKey(m.title, m.artist, m.durationMs / 1000);
    const known = this.store.getAssets(key);
    const info: TrackInfo = { ...(known?.info ?? { key, title: m.title, artist: m.artist, durationMs: m.durationMs, bpm: 0, hasWaveform: false }) };
    this.linkLocalTwin(info);
    this.setTrack(d, info);
  }

  private setTrack(d: DeckState, info: TrackInfo, reanalyze = false): void {
    d.track = info;
    d.analysis = 'pending';
    this.decksDirty = true;
    setImmediate(() => {
      const a = this.analyze(info.key, reanalyze);
      if (d.track?.key !== info.key) return;
      d.analysis = a ? 'ready' : this.store.getAssets(info.key) ? 'error' : 'none';
      this.decksDirty = true;
    });
  }

  analyze(key: string, force: boolean): TrackAnalysis | null {
    try {
      const a = this.store.analyze(key, force);
      if (a) this.server.broadcast({ t: 'analysis', analysis: a });
      // mode Local : le beatgrid a pu être recalculé (nouvelle version) -> BPM de la bibliothèque à jour
      const lt = this.library.track(key);
      const assets = lt && this.store.getAssets(key);
      if (lt && assets && (Math.abs(lt.bpm - assets.info.bpm) > 0.005 || lt.gridVersion !== assets.gridVersion)) {
        this.library.setAnalyzed(key, assets.info.durationMs, assets.info.bpm, assets.gridVersion);
      }
      return a;
    } catch (e) {
      console.error('[analyse]', e);
      return null;
    }
  }

  /** Téléchargement du modèle Beat This! (progression publiée dans le statut). */
  downloadBeatThis(): void {
    this.beatTracker.ensureModel().then(
      () => this.publishStatus(),
      () => this.publishStatus(),
    );
    this.publishStatus();
  }

  removeBeatThis(): void {
    void this.beatTracker.removeModel().finally(() => this.publishStatus());
  }

  /** Sections posées à la main (null = retour à l'analyse automatique). */
  annotate(key: string, marks: SectionMark[] | null): void {
    this.store.setAnnotation(key, marks);
    this.analyze(key, false);
    this.publishStatus(); // nombre de corrections (Réglages > Analyse)
  }

  /**
   * Correction manuelle de la grille d'un morceau local (relative : shift en temps, offsetMs en ms ; reset
   * revient à la grille calculée). Enregistrée dans la bibliothèque et réappliquée à chaque nouvelle grille.
   */
  adjustGrid(key: string, shift: number, offsetMs: number, reset = false): void {
    const lt = this.library.track(key);
    const a = this.store.getAssets(key);
    if (!lt || !a?.beats.length) return;
    const cur = lt.gridAdjust ?? { shift: 0, offsetMs: 0 };
    // reset : on applique l'inverse de la correction cumulée
    const dShift = reset ? -cur.shift : Math.round(shift) || 0;
    const dOffset = reset ? -cur.offsetMs : Math.round(offsetMs) || 0;
    if (!dShift && !dOffset) return;
    this.store.putAssets({ ...a, beats: adjustBeats(a.beats, dShift, dOffset, a.info.durationMs) });
    this.library.setGridAdjust(key, { shift: cur.shift + dShift, offsetMs: cur.offsetMs + dOffset, gridVersion: a.gridVersion });
    // les marques posées à la main ne bougent pas : elles sont calées sur le son, pas sur la grille
    this.analyze(key, true);
    if (this.source instanceof LocalSource) this.source.refresh(key);
  }

  // ---- Mode Local ----

  localCommand(deck: number, action: LocalAction): void {
    if (this.source instanceof LocalSource) this.source.command(deck, action);
  }

  /**
   * Waveform (et spectrogramme log-mel) calculés par l'interface -> beatgrid -> analyse.
   * Beatgrid : Beat This! si le spectrogramme est fourni et le modèle disponible, sinon algorithme interne.
   */
  async importWaveform(
    id: string,
    p: { pps: number; durationMs: number; low: string; mid: string; high: string; mel?: string; melFrames?: number },
  ): Promise<TrackInfo | null> {
    const t = this.library.track(id);
    if (!t) return null;
    const dec = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
    const waveform: Waveform = { pps: p.pps, low: dec(p.low), mid: dec(p.mid), high: dec(p.high) };
    // grille provisoire tout de suite (le morceau est utilisable), Beat This! l'affine ensuite (importBeats)
    const grid = buildBeatGrid(waveform, p.durationMs);
    const info = this.storeTrack(id, t, p.durationMs, waveform, grid, INTERNAL_GRID_VERSION);
    if (p.mel && p.melFrames) {
      const buf = Buffer.from(p.mel, 'base64');
      return (await this.importBeats(id, new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4), p.melFrames)) ?? info;
    }
    return info;
  }

  /** Spectrogramme log-mel d'un morceau déjà importé -> Beat This! -> grille précise et nouvelle analyse. */
  async importBeats(id: string, mel: Float32Array, frames: number): Promise<TrackInfo | null> {
    const t = this.library.track(id);
    const assets = this.store.getAssets(id);
    if (!t || !assets?.waveform) return null;
    // désactivé dans les réglages, ou modèle pas téléchargé : la grille interne reste
    if (!this.cfg.analysis.beatThis || !this.beatTracker.installed()) return assets.info;
    try {
      const r = await this.beatTracker.track(mel, frames);
      const grid = fitGrid(r.beats, r.downbeats, assets.info.durationMs);
      if (!grid) return assets.info;
      return this.storeTrack(id, t, assets.info.durationMs, assets.waveform, grid, BEAT_GRID_VERSION);
    } catch (e) {
      this.beatTrackerMessage = msg('bt.unavailable', { cause: msgOf(e) });
      this.publishStatus();
      return assets.info;
    }
  }

  private storeTrack(
    id: string,
    t: { title: string; artist: string; fileName: string },
    durationMs: number,
    waveform: Waveform,
    grid: { bpm: number; beats: Beat[] } | null,
    gridVersion: number,
  ): TrackInfo {
    const info: TrackInfo = {
      key: id,
      title: t.title,
      artist: t.artist,
      durationMs: Math.round(durationMs),
      bpm: grid?.bpm ?? 0,
      filePath: t.fileName,
      hasWaveform: true,
      slot: 'Local',
    };
    // correction manuelle de la grille : réappliquée sur une grille recalculée de la même façon. Une grille
    // calculée autrement (Beat This! au lieu de l'algorithme interne…) l'annule : elle visait l'ancienne.
    const lt = this.library.track(id);
    let adj = lt?.gridAdjust;
    // (correction sans version : faite sur la grille que la bibliothèque connaissait jusqu'ici)
    if (adj && (adj.gridVersion ?? lt?.gridVersion) !== gridVersion) {
      this.library.setGridAdjust(id, null);
      adj = undefined;
    }
    const beats = grid?.beats && adj ? adjustBeats(grid.beats, adj.shift, adj.offsetMs, info.durationMs) : (grid?.beats ?? []);
    this.store.putAssets({ info, beats, waveform, phrases: null, gridVersion });
    this.analyze(id, true);
    this.library.setAnalyzed(id, info.durationMs, info.bpm, gridVersion);
    // le morceau est peut-être chargé dans le player : on recharge ses données d'analyse
    if (this.source instanceof LocalSource) this.source.refresh(id);
    return info;
  }

  deleteTrack(id: string): void {
    this.library.deleteTrack(id);
  }

  // ---- Statut ----

  status(): EngineStatus {
    const audio = audioAvailable();
    return {
      mode: this.cfg.sources.mode,
      source: this.sourceStatus,
      devices: this.devices,
      ltc: { available: audio.ok, running: this.tc.ltcRunning, message: this.tc.ltcMessage },
      artnet: { running: this.tc.artnetMessage.k === 'artnet.sending', message: this.tc.artnetMessage },
      beatTracker: {
        available: this.beatTracker.available(),
        enabled: this.cfg.analysis.beatThis,
        installed: this.beatTracker.installed(),
        progress: this.beatTracker.progress,
        sizeMb: Math.round(MODEL.size / 1e6),
        message: this.beatTrackerMessage,
      },
      annotations: this.store.annotationCount(),
      webUrls: this.server.urls(),
    };
  }

  publishStatus(): void {
    this.server.broadcast({ t: 'status', status: this.status() });
  }

  /** Retire (archive) toutes les corrections des Key Points : retour à l'analyse automatique partout. */
  clearAnnotations(): void {
    const keys = this.store.archiveAnnotations();
    // morceaux chargés (et jumeaux CDJ) : l'analyse affichée change tout de suite
    const loaded = new Set(this.deckList().flatMap((d) => (d.track ? [d.track.key] : [])));
    for (const k of new Set([...keys, ...loaded])) if (loaded.has(k) || this.store.getAssets(k)) this.analyze(k, false);
    this.publishStatus();
  }

  interfaces() {
    return { interfaces: listInterfaces(), audioDevices: audioDevices(this.cfg.timecode.ltc), audioApis: audioApis() };
  }

  setTrackOffset(key: string, offset: string | null): void {
    this.setTrackOffsets([key], offset);
  }

  /** Même offset (null = aucun) pour plusieurs morceaux : une seule mise à jour de la configuration. */
  setTrackOffsets(keys: string[], offset: string | null): void {
    const cfg: AxisConfig = JSON.parse(JSON.stringify(this.cfg));
    // forme complète « 01:00:00:00 » quelle que soit la saisie ; saisie invalide : rien ne change
    if (offset) {
      offset = normalizeTc(offset, cfg.timecode.fps);
      if (!offset) return;
    }
    for (const key of keys) {
      if (offset) cfg.timecode.trackOffsets[key] = offset;
      else delete cfg.timecode.trackOffsets[key];
    }
    void this.applyConfig(cfg);
  }
}
