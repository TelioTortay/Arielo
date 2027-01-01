// LTC output on Linux (see linux.ts for the two drivers). Kept apart from audio.ts: interfaces are known by name here
// (RtAudio's numbers mean nothing from one launch to the next), every channel of the interface is opened, and the
// latency and the loss of the stream have to be worked out.

import { msg, MsgError, type Msg } from '../../shared/i18n/messages';
import type { AudioDevice, LinuxAudioApi } from '../../shared/types';
import { alsaChannelMap, alsaNames, alsaPcms, pipewire, PlayoutClock, pwNodes, pwStreamProps, refreshPwNodes, StreamWatch, withEnv } from './linux';

type Audify = typeof import('audify');
type RtAudio = InstanceType<Audify['RtAudio']>;
type RawDevice = ReturnType<RtAudio['getDevices']>[number];

/** RtAudioFormat.RTAUDIO_FLOAT32, RtAudioApi and RtAudioErrorType (audify's enums are ambient "const enum"). */
const RTAUDIO_FLOAT32 = 0x10;
const ALSA = 2;
const PULSE = 4;
const DEBUG_WARNING = 1;

/** PipeWire converts the sample rate itself. */
const PW_RATES = [44100, 48000, 88200, 96000, 176400, 192000];
/** ALSA's "default" device, in RtAudio's list. */
const ALSA_DEFAULT = 'Default ALSA Device';
/** Blocks queued in ALSA's buffer (RtAudio's value). */
const ALSA_PERIODS = 4;
/** PulseAudio: channels at most. Beyond that, the server mixes them. */
const PULSE_CHANNELS = 2;
/** Blocks queued ahead, as on the other systems. */
const PREFILL = 4;
/** Interface latency beyond which the driver's value is taken for wrong (s). */
const MAX_LATENCY_S = 1;

/** ALSA cards already seen: RtAudio no longer lists the open ones, starting with ours. */
const alsaSeen = new Map<string, AudioDevice>();

const newRtAudio = (a: Audify, api: LinuxAudioApi): RtAudio => new a.RtAudio((api === 'alsa' || pipewire() ? ALSA : PULSE) as never);

const toDevice = (d: RawDevice, name = d.name, max = Infinity): AudioDevice => ({
  id: d.id,
  name,
  outputChannels: Math.min(max, d.outputChannels),
  isDefault: !!d.isDefaultOutput,
  sampleRates: d.sampleRates,
});

/** Free ALSA cards, under their unique name. */
function alsaDevices(rt: RtAudio): AudioDevice[] {
  const pcms = alsaPcms();
  const raw = rt.getDevices();
  const names = alsaNames(pcms, raw.map((d) => d.name));
  const out = raw.flatMap((d, i) => (names[i] ? [{ ...toDevice(d, names[i]!), isDefault: false }] : []));
  for (const d of out) alsaSeen.set(d.name, d);
  return out;
}

/** Updates what is known of the system's interfaces, to be awaited before listing or opening one. */
export const refreshLinuxDevices = (api: LinuxAudioApi): Promise<void> => (api === 'system' ? refreshPwNodes() : Promise.resolve());

/** Outputs of the system. `id` is only a position in the list: the name is what gets saved. */
export function listLinuxDevices(audify: Audify, api: LinuxAudioApi): AudioDevice[] {
  let list: AudioDevice[];
  if (api === 'alsa') {
    const pcms = alsaPcms();
    // going through the cards blocks the engine for a few dozen ms: only if there is something new
    if (pcms.some((p) => !p.busy && !alsaSeen.has(p.name))) alsaDevices(newRtAudio(audify, api));
    list = pcms.flatMap((p) => alsaSeen.get(p.name) ?? []);
  } else if (pipewire()) {
    list = pwNodes()
      .filter((n) => n.output)
      .map((n) => ({ id: 0, name: n.name, outputChannels: n.positions.length, isDefault: n.isDefault, sampleRates: PW_RATES }));
  } else list = newRtAudio(audify, api).getDevices().map((d) => toDevice(d, d.name, PULSE_CHANNELS));
  return list.filter((d) => d.outputChannels > 0).map((d, id) => ({ ...d, id }));
}

interface Target {
  id: number;
  channels: number;
  sampleRates: number[];
  /** Place of each channel of the interface in the stream (null: same order). */
  map: number[] | null;
  /** Opens the stream with the settings the system needs. */
  open: <R>(f: () => R) => R;
}

/** Missing and busy interfaces are seen without RtAudio, whose look at the cards would block the engine at every retry. */
function findTarget(rt: RtAudio, api: LinuxAudioApi, name: string, blockMs: number): Target {
  const gone = () => new MsgError(msg('audio.gone', { name }));
  if (api === 'alsa') {
    const pcm = alsaPcms().find((p) => p.name === name);
    if (!pcm) throw gone();
    if (pcm.busy) throw new MsgError(msg('audio.busy', { name }));
    const d = alsaDevices(rt).find((x) => x.outputChannels > 0 && x.name === name);
    if (!d) throw gone();
    return { id: d.id, channels: d.outputChannels, sampleRates: d.sampleRates, map: null, open: (f) => f() };
  }
  if (!pipewire()) {
    const d = rt.getDevices().find((x) => x.outputChannels > 0 && x.name === name);
    if (!d) throw gone();
    // left to itself, PulseAudio queues up to two seconds of sound
    return { id: d.id, channels: Math.min(PULSE_CHANNELS, d.outputChannels), sampleRates: d.sampleRates, map: null, open: (f) => withEnv('PULSE_LATENCY_MSEC', String(Math.ceil(ALSA_PERIODS * blockMs)), f) };
  }
  const node = pwNodes().find((n) => n.output && n.name === name);
  const d = node && rt.getDevices().find((x) => x.name === ALSA_DEFAULT);
  if (!node || !d) throw gone();
  return { id: d.id, channels: node.positions.length, sampleRates: PW_RATES, map: alsaChannelMap(node.positions), open: (f) => withEnv('PIPEWIRE_ALSA', pwStreamProps(node.node, 'Arielo LTC'), f) };
}

/** Streams given up, kept from the garbage collector (which would close them). */
const abandoned: RtAudio[] = [];
/** Beyond that many, the sound server is stuck for good: no point in opening more. */
const MAX_ABANDONED = 5;

/** Some streams never gave control back: the process can't end normally, it would wait for them. */
export const audioStuck = (): boolean => abandoned.length > 0;

/** Errors that can go away by themselves: interface plugged back in, or released by the other app. */
export const isTransient = (m: Msg): boolean => m.k === 'audio.gone' || m.k === 'audio.busy' || (m.k === 'audio.lost' && abandoned.length < MAX_ABANDONED);

/**
 * Output stream of an interface. `render(buf, channels, frames, playoutTime)` fills an interleaved float32 buffer;
 * `playoutTime` is when its first sample is expected to come out, latency of the interface included.
 */
export class LinuxOutput {
  private rt: RtAudio | null = null;
  private frameSize = 512;
  private channels = 0;
  private map: number[] | null = null;
  private queued = 0;
  private watch: StreamWatch | null = null;
  private latencyMs = 0;
  private measured = false;
  private pulse = false;
  private playout = new PlayoutClock();
  /** The stream is lost (interface unplugged): to be stopped, then opened again. */
  failed = false;

  constructor(
    private audify: Audify,
    private api: LinuxAudioApi,
    private device: string,
    /** Channels needed by the LTC (the stream always has all those of the interface). */
    private needed: number,
    private sampleRate: number,
    private render: (buf: Float32Array, channels: number, frames: number, playoutTime: number) => void,
    private clock: () => number,
  ) {}

  start(): void {
    const rt = newRtAudio(this.audify, this.api);
    this.pulse = this.api === 'system' && !pipewire();
    const dev = findTarget(rt, this.api, this.device, (this.frameSize * 1000) / this.sampleRate);
    if (this.needed > dev.channels) throw new MsgError(msg('audio.tooFew', { name: this.device, n: dev.channels }));
    if (dev.sampleRates.length && !dev.sampleRates.includes(this.sampleRate)) throw new MsgError(msg('audio.badRate', { name: this.device, rate: this.sampleRate }));
    this.channels = dev.channels;
    this.map = dev.map;
    this.frameSize =
      dev.open(() =>
        rt.openStream(
          { deviceId: dev.id, nChannels: this.channels, firstChannel: 0 },
          null,
          RTAUDIO_FLOAT32 as never,
          this.sampleRate,
          this.frameSize,
          'Arielo LTC',
          null,
          () => this.onBlock(),
          0 as never, // not undefined: see AudioOutput in audio.ts
          (type, text) => {
            if ((type as number) <= DEBUG_WARNING) return; // mere warnings, some of them for other instances
            console.error('[audio]', text);
            this.failed = true;
          },
        ),
      ) || this.frameSize;
    this.rt = rt;
    this.watch = new StreamWatch((this.frameSize * 1000) / this.sampleRate);
    this.watch.block(this.clock()); // a stream that never starts is a lost one too
    // until it is measured: the requested buffer
    this.latencyMs = (ALSA_PERIODS * this.frameSize * 1000) / this.sampleRate;
    for (let i = 0; i < PREFILL; i++) this.push();
    rt.start();
  }

  private onBlock(): void {
    this.queued = Math.max(0, this.queued - 1);
    if (!this.watch?.block(this.clock())) this.failed = true;
    // nothing more to write to a lost stream: the native module stops calling back at once
    if (!this.failed) this.push();
  }

  /** Stream lost without the driver saying so. */
  checkAlive(): boolean {
    if (this.watch?.stalled(this.clock())) this.failed = true;
    // PulseAudio moves the stream of an unplugged interface to another output, where nobody wants to hear LTC
    if (this.rt && this.pulse && !this.rt.getDevices().some((d) => d.name === this.device)) this.failed = true;
    return !this.failed;
  }

  /** Only known once the stream runs: read at every block, and smoothed. */
  private measureLatency(): void {
    const frames = this.rt!.getStreamLatency();
    if (!(frames > 0) || frames > this.sampleRate * MAX_LATENCY_S) return; // PulseAudio: not given
    const ms = (frames / this.sampleRate) * 1000;
    this.latencyMs = this.measured ? this.latencyMs + (ms - this.latencyMs) * 0.05 : ms;
    this.measured = true;
  }

  /** When the next block comes out. */
  private nextPlayout(): number {
    const blockMs = (this.frameSize * 1000) / this.sampleRate;
    return this.playout.next(this.clock() + this.queued * blockMs + this.latencyMs, blockMs);
  }

  private push(): void {
    if (!this.rt) return;
    this.measureLatency();
    const buf = new Float32Array(this.frameSize * this.channels);
    this.render(buf, this.channels, this.frameSize, this.nextPlayout());
    this.rt.write(Buffer.from((this.map ? reorder(buf, this.map) : buf).buffer));
    this.queued++;
  }

  stop(): void {
    const rt = this.rt;
    this.rt = null;
    if (!rt) return;
    // a stream that no longer moves may never give control back: better left behind than freezing the engine
    if (this.watch?.stalled(this.clock(), 1000)) return void abandoned.push(rt);
    try {
      // without stop(), which would first wait for the sound still queued (70 ms)
      rt.closeStream();
    } catch {
      /* already closed */
    }
  }
}

/** Channels of an interleaved buffer, put in their place in the stream. */
function reorder(buf: Float32Array, map: number[]): Float32Array<ArrayBuffer> {
  const n = map.length;
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i += n) for (let c = 0; c < n; c++) out[i + map[c]] = buf[i + c];
  return out;
}
