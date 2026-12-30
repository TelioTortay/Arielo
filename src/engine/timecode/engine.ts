// Calcul et diffusion du timecode de chaque output (decks 1..6 + master) en Art-Net et/ou LTC.

import type { AxisConfig, DeckState, NetInterface, OutputId, TcOutputStatus } from '../../shared/types';
import { formatTc, framesToTc, msToFrames, parseTc, positionToTc, tcToFrames, type Timecode } from '../../shared/timecode';
import { now, positionAt } from '../util/clock';
import { ArtnetSender } from './artnet';
import { AudioOutput, audioAvailable } from './audio';
import { LtcGenerator } from './ltc';
import { msg, msgOf, type Msg } from '../../shared/i18n/messages';

export const OUTPUT_IDS: OutputId[] = ['1', '2', '3', '4', '5', '6', 'master'];

interface Resolved {
  deck: DeckState | null;
  tc: Timecode | null;
  frame: number;
  running: boolean;
  send: boolean;
}

export class TimecodeEngine {
  private artnet: ArtnetSender | null = null;
  private audio: AudioOutput | null = null;
  private loop: NodeJS.Timeout | null = null;
  private lastFrame = new Map<OutputId, number>();
  artnetMessage: Msg = msg('off');
  ltcMessage: Msg = msg('off');
  ltcRunning = false;

  constructor(private getConfig: () => AxisConfig, private getDecks: () => DeckState[]) {}

  /** (Re)démarre les sorties selon la config. */
  async apply(artnetIface: NetInterface | null): Promise<void> {
    this.stop();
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
      else if (cfg.ltc.deviceId === null) this.ltcMessage = msg('ltc.noDevice');
      else if (!ltcOutputs.length) this.ltcMessage = msg('ltc.noOutput');
      else {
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
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
    this.artnet?.stop();
    this.artnet = null;
    this.audio?.stop();
    this.audio = null;
    this.lastFrame.clear();
  }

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
    if (!deck || !deck.online || !deck.track) return { deck, tc: null, frame: -1, running: false, send: false };
    const pos = positionAt(deck, at);
    const off = parseTc(this.offsetFor(id, deck), cfg.fps) ?? { h: 0, m: 0, s: 0, f: 0 };
    const frame = tcToFrames(off, cfg.fps) + msToFrames(Math.max(0, pos), cfg.fps);
    const running = deck.rate > 0;
    return { deck, tc: framesToTc(frame, cfg.fps), frame, running, send: running || cfg.whenPaused === 'freeze' };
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
      gen: new LtcGenerator(sr, cfg.fps, amp, (i) => {
        const r = this.resolve(id, bufferTime + (i / sr) * 1000);
        return r.send ? r.tc : null;
      }),
    }));
    this.audio = new AudioOutput(
      cfg.ltc.api,
      cfg.ltc.deviceId!,
      channels,
      sr,
      (buf, ch, frames, playout) => {
        bufferTime = playout;
        for (const g of gens) g.gen.fill(buf, g.channel, ch, frames);
      },
      now,
    );
    this.audio.start();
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
