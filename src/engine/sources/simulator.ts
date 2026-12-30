// Simulateur : 4 decks virtuels avec des morceaux synthétiques à structure connue.
// Sert à développer l'UI / le timecode sans platines, et à tester l'analyseur.

import type { LoopRegion, SectionKind } from '../../shared/types';
import { now, positionAt } from '../util/clock';
import { trackKey } from '../media/library';
import type { Beat, TrackAssets } from '../media/types';
import { DeckSource } from './source';
import { msg } from '../../shared/i18n/messages';

export type PlanItem = [SectionKind, number]; // [nature, nombre de mesures]

export const DEMO_TRACKS: { title: string; artist: string; bpm: number; plan: PlanItem[] }[] = [
  {
    title: 'Solar Flare (Extended Mix)',
    artist: 'Arielo Demo',
    bpm: 128,
    plan: [['intro', 16], ['breakdown', 16], ['buildup', 8], ['drop', 16], ['bridge', 8], ['breakdown', 16], ['buildup', 8], ['fakedrop', 2], ['buildup', 6], ['drop', 16], ['outro', 16]],
  },
  {
    title: 'Night Shift',
    artist: 'Lumen & Co',
    bpm: 124,
    plan: [['intro', 32], ['drop', 16], ['breakdown', 16], ['buildup', 8], ['drop', 32], ['outro', 16]],
  },
  {
    title: 'Hyperdrive',
    artist: 'Kinetic',
    bpm: 140,
    plan: [['intro', 16], ['buildup', 8], ['drop', 16], ['breakdown', 8], ['buildup', 8], ['drop', 16], ['bridge', 8], ['drop', 8], ['outro', 8]],
  },
  {
    title: 'Deep Water',
    artist: 'Mareva',
    bpm: 122,
    plan: [['intro', 16], ['breakdown', 8], ['buildup', 8], ['fakedrop', 4], ['breakdown', 8], ['buildup', 8], ['drop', 32], ['outro', 16]],
  },
];

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
}

/** Génère beatgrid + waveform 3 bandes pour un plan de sections. */
export function synthTrack(spec: (typeof DEMO_TRACKS)[number], seed = 1): TrackAssets {
  const rand = rng(seed);
  const beatMs = 60000 / spec.bpm;
  const totalBars = spec.plan.reduce((s, [, n]) => s + n, 0);
  const durationMs = Math.round(totalBars * 4 * beatMs + 2000);
  const pps = 150;
  const n = Math.ceil((durationMs / 1000) * pps);
  const low = new Uint8Array(n), mid = new Uint8Array(n), high = new Uint8Array(n);
  const beats: Beat[] = [];
  for (let b = 0; b < totalBars * 4; b++) beats.push({ beat: (b % 4) + 1, bpm: spec.bpm, timeMs: Math.round(b * beatMs) });

  let bar = 0;
  for (const [kind, len] of spec.plan) {
    for (let i = 0; i < len; i++, bar++) {
      const prog = len > 1 ? i / (len - 1) : 1;
      const lastBar = i === len - 1;
      for (let beat = 0; beat < 4; beat++) {
        const t0 = (bar * 4 + beat) * beatMs;
        const i0 = Math.floor((t0 / 1000) * pps), i1 = Math.floor(((t0 + beatMs) / 1000) * pps);
        for (let k = i0; k < i1 && k < n; k++) {
          const ph = (k - i0) / Math.max(1, i1 - i0); // phase dans le temps
          const kick = Math.exp(-ph * 7);
          const noise = 0.85 + rand() * 0.3;
          let l = 0, m = 0, h = 0;
          switch (kind) {
            case 'intro': l = 150 + 90 * kick; m = 50; h = 45 + 30 * (beat % 2); break;
            case 'drop': l = 170 + 80 * kick; m = 190; h = 170; break;
            case 'fakedrop': l = i < 2 ? 170 + 80 * kick : 20; m = i < 2 ? 170 : 90; h = i < 2 ? 150 : 80; break;
            case 'bridge': l = 140 + 90 * kick; m = 80; h = 70; break;
            case 'breakdown': l = 18; m = 110 + 20 * Math.sin(k / 40); h = 55; break;
            case 'buildup': l = 25 + 30 * prog; m = 80 + 140 * prog; h = 60 + 170 * prog; break;
            case 'outro': l = 150 + 90 * kick; m = 45 * (1 - prog * 0.5); h = 40; break;
            default: l = 100; m = 100; h = 100;
          }
          // trou de pre-drop sur les 2 derniers temps d'un build
          if (kind === 'buildup' && lastBar && beat >= 2) { l = 4; m = 8; h = 6; }
          low[k] = Math.min(255, l * noise);
          mid[k] = Math.min(255, m * noise);
          high[k] = Math.min(255, h * noise);
        }
      }
    }
  }
  const info = {
    key: trackKey(spec.title, spec.artist, durationMs / 1000),
    title: spec.title,
    artist: spec.artist,
    durationMs,
    bpm: spec.bpm,
    hasWaveform: true,
    genre: 'Demo',
    musicalKey: ['8A', '5A', '11B', '2A'][seed % 4],
  };
  return { info, beats, waveform: { pps, low, mid, high }, phrases: null };
}

interface SimDeck {
  n: number;
  trackIdx: number;
  assets: TrackAssets;
  positionMs: number;
  positionAt: number;
  rate: number;
  pitch: number;
  looping: boolean;
  loop: LoopRegion | null;
  loopToggleAt: number;
}

export class SimulatorSource extends DeckSource {
  readonly kind = 'sim' as const;
  private decks: SimDeck[] = [];
  private timer: NodeJS.Timeout | null = null;
  private master = 1;

  async start(): Promise<void> {
    const t = now();
    const setup = [
      { pos: 45_000, rate: 1.0, pitch: 0 },
      { pos: 120_000, rate: 1.02, pitch: 2 },
      { pos: 30_000, rate: 0, pitch: 0 },
      { pos: 0, rate: 0, pitch: -1.5 },
    ];
    this.decks = setup.map((s, i) => ({
      n: i + 1,
      trackIdx: i,
      assets: synthTrack(DEMO_TRACKS[i], i + 1),
      positionMs: s.pos,
      positionAt: t,
      rate: s.rate,
      pitch: s.pitch,
      looping: false,
      loop: null,
      loopToggleAt: t + 8000,
    }));
    this.devices(this.decks.map((d) => ({ number: d.n, name: 'SIM-3000', address: '127.0.0.1', kind: 'player', source: 'sim' })));
    for (const d of this.decks) this.track(d.n, d.assets);
    this.timer = setInterval(() => this.tick(), 200);
    this.tick();
    this.status(true, msg('sim.ready'));
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const d of this.decks) this.deck(d.n, { online: false, playing: false, rate: 0 });
    this.decks = [];
    this.status(false, msg('stopped'));
  }

  private tick(): void {
    const t = now();
    for (const d of this.decks) {
      const pos = positionAt(d, t);
      if (pos >= d.assets.info.durationMs) {
        // morceau suivant, le deck devient master
        d.trackIdx = (d.trackIdx + 1) % DEMO_TRACKS.length;
        d.assets = synthTrack(DEMO_TRACKS[d.trackIdx], d.trackIdx + 1);
        d.positionMs = 0;
        d.positionAt = t;
        this.unload(d.n);
        this.track(d.n, d.assets);
        this.master = d.n;
      } else {
        d.positionMs = pos;
        d.positionAt = t;
      }
      // deck 2 : une boucle de 4 mesures toutes les ~25 s, jouée 2 fois
      if (d.n === 2 && d.rate > 0 && t >= d.loopToggleAt) {
        const barMs = (4 * 60000) / d.assets.info.bpm;
        if (!d.looping) {
          const start = Math.floor(d.positionMs / barMs) * barMs;
          d.loop = { startMs: start, endMs: start + 4 * barMs, beats: 16 };
          d.looping = true;
          d.loopToggleAt = t + (2 * 4 * barMs) / d.rate;
        } else {
          d.looping = false;
          d.loop = null;
          d.loopToggleAt = t + 25000;
        }
      }
      const bpm = d.assets.info.bpm * (1 + d.pitch / 100);
      const beatIdx = Math.floor(d.positionMs / (60000 / d.assets.info.bpm));
      this.deck(d.n, {
        online: true,
        model: 'SIM-3000',
        name: `Deck ${d.n}`,
        playing: d.rate > 0,
        master: d.n === this.master,
        synced: d.n === 2,
        onAir: d.rate > 0,
        positionMs: d.positionMs,
        positionAt: d.positionAt,
        rate: d.rate,
        bpm,
        pitch: d.pitch,
        beatInBar: (beatIdx % 4) + 1,
        precise: true,
        looping: d.looping,
        loop: d.loop,
      });
    }
  }
}
