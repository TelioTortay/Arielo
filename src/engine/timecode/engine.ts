// Calcul et diffusion du timecode de chaque output (decks 1..6 + master) en Art-Net et/ou LTC.

import type { AxisConfig, DeckState, FrameRate, NetInterface, OutputId, TcOutputStatus } from '../../shared/types';
import { formatTc, framesToTc, msToFrames, parseTc, positionToTc, realFps, tcToFrames, type Timecode } from '../../shared/timecode';
import { now, positionAt } from '../util/clock';
import { ArtnetSender } from './artnet';
import { AudioOutput, audioAvailable, LINUX, linuxOutput, refreshAudioDevices } from './audio';
import { steadyFrame } from './linux';
import { isTransient, LinuxOutput } from './linuxOutput';
import { LtcGenerator } from './ltc';
import { msg, msgOf, type Msg } from '../../shared/i18n/messages';

export const OUTPUT_IDS: OutputId[] = ['1', '2', '3', '4', '5', '6', 'master'];

interface Resolved {
  deck: DeckState | null;
  tc: Timecode | null;
  frame: number;
  /** Same, with its fraction. */
  exact: number;
  running: boolean;
  send: boolean;
}

export class TimecodeEngine {
  private artnet: ArtnetSender | null = null;
  private audio: AudioOutput | LinuxOutput | null = null;
  /** Linux: watches the stream, and opens it again when it was lost. */
  private watch: NodeJS.Timeout | null = null;
  /** Changes at every stop: an opening still waiting for the list of interfaces is then dropped. */
  private run = 0;
  private loop: NodeJS.Timeout | null = null;
  private lastFrame = new Map<OutputId, number>();
  artnetMessage: Msg = msg('off');
  ltcMessage: Msg = msg('off');
  ltcRunning = false;

  constructor(
    private getConfig: () => AxisConfig,
    private getDecks: () => DeckState[],
    /** State of an output changed by itself (Linux: interface lost or back). */
    private onChange: () => void = () => {},
  ) {}

  /** (Re)démarre les sorties selon la config. */
  async apply(artnetIface: NetInterface | null): Promise<void> {
    this.stop();
    const run = this.run;
    const cfg = this.getConfig().timecode;

    if (cfg.artnet.enabled) {
      if (!artnetIface) this.artnetMessage = msg('artnet.noIface');
      else {
        const target = cfg.artnet.target === 'broadcast' ? artnetIface.broadcast : cfg.artnet.target;
        try {
          this.artnet = new ArtnetSender(artnetIface.address, target, cfg.artnet.port);
          await this.artnet.start();
          this.artnetMessage = msg('artnet.sending', { target: `${target}:${cfg.artnet.port}`, iface: artnetIface.name });
        } catch (e) {
          this.artnet = null;
          this.artnetMessage = msg('error', { cause: msgOf(e) });
        }
      }
    } else this.artnetMessage = msg('off');

    this.ltcRunning = false;
    if (cfg.ltc.enabled) {
      const avail = audioAvailable();
      const ltcOutputs = OUTPUT_IDS.filter((id) => cfg.outputs[id]?.enabled && cfg.outputs[id].ltcChannel !== null);
      if (!avail.ok) this.ltcMessage = avail.message;
      else if ((LINUX ? cfg.ltc.linuxDevice : cfg.ltc.deviceId) === null) this.ltcMessage = msg('ltc.noDevice');
      else if (!ltcOutputs.length) this.ltcMessage = msg('ltc.noOutput');
      else {
        if (LINUX) {
          await refreshAudioDevices(cfg.ltc);
          if (run !== this.run) return; // settings changed in the meantime: the next call takes care of it
          this.watch = setInterval(() => void this.watchLtc(ltcOutputs), 1000);
        }
        try {
          this.startLtc(ltcOutputs);
          this.ltcRunning = true;
          this.ltcMessage = msg('ltc.running', { n: ltcOutputs.length });
        } catch (e) {
          this.audio = null;
          this.ltcMessage = msg('error', { cause: msgOf(e) });
        }
      }
    } else this.ltcMessage = msg('off');

    if (this.artnet) this.loop = setInterval(() => this.artnetTick(), 4);
  }

  stop(): void {
    this.run++;
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
    this.artnet?.stop();
    this.artnet = null;
    this.audio?.stop();
    this.audio = null;
    this.lastFrame.clear();
  }

  /** Linux: an unplugged interface is closed and reported, then opened again as soon as it is back. */
  private async watchLtc(ids: OutputId[]): Promise<void> {
    const before = this.ltcMessage;
    if (this.audio instanceof LinuxOutput) {
      if (this.audio.checkAlive()) return;
      this.audio.stop();
      this.audio = null;
      this.ltcRunning = false;
      this.ltcMessage = msg('error', { cause: msg('audio.lost') });
    } else {
      const cause = before.k === 'error' ? (before.a as { cause: Msg }).cause : null;
      if (!cause || !isTransient(cause) || this.retrying) return;
      const run = this.run;
      this.retrying = true;
      await refreshAudioDevices(this.getConfig().timecode.ltc).finally(() => (this.retrying = false));
      if (run !== this.run) return;
      try {
        this.startLtc(ids);
        this.ltcRunning = true;
        this.ltcMessage = msg('ltc.running', { n: ids.length });
      } catch (e) {
        this.audio = null;
        this.ltcMessage = msg('error', { cause: msgOf(e) });
      }
    }
    if (JSON.stringify(before) !== JSON.stringify(this.ltcMessage)) this.onChange();
  }
  private retrying = false;

  private deckFor(id: OutputId, decks: DeckState[]): DeckState | null {
    if (id === 'master') return decks.find((d) => d.online && d.master) ?? null;
    return decks.find((d) => d.deck === Number(id)) ?? null;
  }

  private offsetFor(id: OutputId, deck: DeckState | null): string {
    const cfg = this.getConfig().timecode;
    // offset du morceau, sinon celui de son jumeau de la bibliothèque Local (même morceau préparé en Local)
    const tr = deck?.track;
    const trackOffset = tr && cfg.useTrackOffsets ? (cfg.trackOffsets[tr.key] ?? (tr.localTwin ? cfg.trackOffsets[tr.localTwin] : undefined)) : undefined;
    return trackOffset ?? cfg.outputs[id]?.offset ?? '00:00:00:00';
  }

  resolve(id: OutputId, at: number, decks = this.getDecks()): Resolved {
    const cfg = this.getConfig().timecode;
    const deck = this.deckFor(id, decks);
    if (!deck || !deck.online || !deck.track) return { deck, tc: null, frame: -1, exact: -1, running: false, send: false };
    const pos = positionAt(deck, at);
    const off = parseTc(this.offsetFor(id, deck), cfg.fps) ?? { h: 0, m: 0, s: 0, f: 0 };
    const exact = tcToFrames(off, cfg.fps) + (Math.max(0, pos) * realFps(cfg.fps)) / 1000;
    const frame = tcToFrames(off, cfg.fps) + msToFrames(Math.max(0, pos), cfg.fps);
    const running = deck.rate > 0;
    return { deck, tc: framesToTc(frame, cfg.fps), frame, exact, running, send: running || cfg.whenPaused === 'freeze' };
  }

  private artnetTick(): void {
    const cfg = this.getConfig().timecode;
    const decks = this.getDecks();
    const t = now();
    for (const id of OUTPUT_IDS) {
      const out = cfg.outputs[id];
      if (!out?.enabled) continue;
      const r = this.resolve(id, t, decks);
      if (!r.send || !r.tc) {
        this.lastFrame.delete(id);
        continue;
      }
      // envoi à chaque changement d'image (et en continu à la cadence quand c'est figé)
      const last = this.lastFrame.get(id);
      const periodFrame = msToFrames(t, cfg.fps);
      const key = r.running ? r.frame : periodFrame;
      if (key === last) continue;
      this.lastFrame.set(id, key);
      this.artnet?.send(r.tc, cfg.fps, out.artnetStream);
    }
  }

  private startLtc(ids: OutputId[]): void {
    const cfg = this.getConfig().timecode;
    const sr = cfg.ltc.sampleRate;
    const amp = Math.pow(10, cfg.ltc.levelDb / 20);
    const channels = Math.max(...ids.map((id) => cfg.outputs[id].ltcChannel ?? 0)) + 1;
    let bufferTime = 0;
    const gens = ids.map((id) => ({
      channel: cfg.outputs[id].ltcChannel ?? 0,
      gen: new LtcGenerator(sr, cfg.fps, amp, this.ltcSource(cfg.fps, (i) => this.resolve(id, bufferTime + (i / sr) * 1000))),
    }));
    const render = (buf: Float32Array, ch: number, frames: number, playout: number) => {
      bufferTime = playout;
      for (const g of gens) g.gen.fill(buf, g.channel, ch, frames);
    };
    this.audio = LINUX ? linuxOutput(cfg.ltc, channels, render, now) : new AudioOutput(cfg.ltc.api, cfg.ltc.deviceId!, channels, sr, render, now);
    this.audio.start();
  }

  /** Timecode of each LTC frame. On Linux the playout time wavers by a few ms (PulseAudio above all): see steadyFrame. */
  private ltcSource(fps: FrameRate, at: (sampleIndex: number) => Resolved): (sampleIndex: number) => Timecode | null {
    let last: number | null = null;
    return (i) => {
      const r = at(i);
      if (!LINUX || !r.send || !r.running) {
        last = null;
        return r.send ? r.tc : null;
      }
      last = steadyFrame(last, r.exact, r.frame);
      return framesToTc(last, fps);
    };
  }

  status(): TcOutputStatus[] {
    const cfg = this.getConfig();
    const decks = this.getDecks();
    const t = now();
    return OUTPUT_IDS.filter((id) => cfg.timecode.outputs[id]?.enabled).map((id) => {
      const r = this.resolve(id, t, decks);
      const tc = r.tc ?? positionToTc(0, this.offsetFor(id, r.deck), cfg.timecode.fps);
      return {
        id,
        deck: r.deck?.deck ?? null,
        tc: formatTc(tc, cfg.timecode.fps),
        running: r.running,
        artnet: !!this.artnet && r.send,
        ltc: this.ltcRunning && cfg.timecode.outputs[id].ltcChannel !== null && r.send,
      };
    });
  }
}
