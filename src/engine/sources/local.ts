// Mode Local : decks virtuels pilotés depuis l'interface (glisser-déposer de morceaux, transport, boucles).
// Sert à tester l'analyse et l'envoi de timecode sans platines.

import type { LocalAction } from '../../shared/types';
import type { TrackAssets } from '../media/types';
import { now, positionAt } from '../util/clock';
import { DeckSource } from './source';
import { msg } from '../../shared/i18n/messages';

interface LocalDeck {
  n: number;
  assets: TrackAssets | null;
  positionMs: number;
  positionAt: number;
  rate: number;
}

/** Le mode Local est un player unique. */
export const LOCAL_DECKS = 1;

export class LocalSource extends DeckSource {
  readonly kind = 'local' as const;
  private decks = new Map<number, LocalDeck>();
  private master = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private getAssets: (trackId: string) => TrackAssets | null) {
    super();
  }

  async start(): Promise<void> {
    for (let n = 1; n <= LOCAL_DECKS; n++) {
      this.decks.set(n, { n, assets: null, positionMs: 0, positionAt: now(), rate: 0 });
      this.publish(n);
    }
    this.timer = setInterval(() => this.tick(), 100);
    this.status(true, msg('local.ready'));
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const n of this.decks.keys()) this.deck(n, { online: false, playing: false, rate: 0 });
    this.decks.clear();
    this.status(false, msg('stopped'));
  }

  private pos(d: LocalDeck, t = now()): number {
    return positionAt(d, t);
  }

  /** Fige la position courante comme nouvelle référence. */
  private anchor(d: LocalDeck, t = now()): void {
    // jamais au-delà de la fin (pause entre la fin du morceau et le tick qui arrête le deck)
    d.positionMs = Math.min(this.pos(d, t), d.assets?.info.durationMs ?? Infinity);
    d.positionAt = t;
  }

  private beatMs(d: LocalDeck): number {
    return 60000 / (d.assets?.info.bpm || 120);
  }

  command(n: number, a: LocalAction): void {
    const d = this.decks.get(n);
    if (!d) return;
    const t = now();
    switch (a.action) {
      case 'load': {
        const assets = this.getAssets(a.trackId);
        if (!assets) return;
        Object.assign(d, { assets, positionMs: assets.beats[0]?.timeMs ?? 0, positionAt: t, rate: 0 });
        this.unload(n);
        this.track(n, assets);
        this.master = n;
        break;
      }
      case 'eject':
        Object.assign(d, { assets: null, positionMs: 0, positionAt: t, rate: 0 });
        this.unload(n);
        if (this.master === n) this.master = 0;
        break;
      case 'play':
        if (!d.assets) return;
        this.anchor(d, t);
        if (d.positionMs >= d.assets.info.durationMs - 50) d.positionMs = 0;
        d.rate = 1;
        if (!this.master || !this.decks.get(this.master)?.rate) this.setMaster(n);
        break;
      case 'pause':
        this.anchor(d, t);
        d.rate = 0;
        break;
      case 'cue':
        d.rate = 0;
        d.positionMs = d.assets?.beats[0]?.timeMs ?? 0;
        d.positionAt = t;
        break;
      case 'seek':
        if (!d.assets || typeof a.positionMs !== 'number' || !Number.isFinite(a.positionMs)) return;
        d.positionMs = Math.max(0, Math.min(a.positionMs, d.assets.info.durationMs));
        d.positionAt = t;
        break;
      case 'master':
        this.setMaster(n);
        return;
    }
    this.publish(n);
  }

  /** Le morceau `trackId` a été réanalysé : les decks qui l'ont chargé reprennent les nouvelles données. */
  refresh(trackId: string): void {
    for (const d of this.decks.values()) {
      if (d.assets?.info.key !== trackId) continue;
      const assets = this.getAssets(trackId);
      if (!assets) continue;
      d.assets = assets;
      this.track(d.n, assets);
      this.publish(d.n);
    }
  }

  private setMaster(n: number): void {
    const prev = this.master;
    this.master = n;
    if (prev && prev !== n) this.publish(prev);
    this.publish(n);
  }

  private tick(): void {
    const t = now();
    for (const d of this.decks.values()) {
      if (!d.assets || !d.rate) continue;
      if (this.pos(d, t) >= d.assets.info.durationMs) {
        d.positionMs = d.assets.info.durationMs;
        d.positionAt = t;
        d.rate = 0;
        this.publish(d.n);
      }
    }
  }

  private publish(n: number): void {
    const d = this.decks.get(n);
    if (!d) return;
    const bpm = d.assets?.info.bpm ?? 0;
    const beat = d.assets ? Math.floor(this.pos(d) / this.beatMs(d)) : 0;
    this.deck(n, {
      online: true,
      model: 'Local',
      name: `Deck ${n}`,
      playing: d.rate > 0,
      master: this.master === n && !!d.assets,
      synced: false,
      onAir: d.rate > 0,
      positionMs: d.positionMs,
      positionAt: d.positionAt,
      rate: d.rate,
      bpm,
      pitch: 0,
      beatInBar: (beat % 4) + 1,
      precise: true,
      looping: false,
      loop: null,
    });
  }
}
