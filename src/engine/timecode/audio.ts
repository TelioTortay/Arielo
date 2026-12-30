// Sortie audio multicanal (RtAudio via le module natif "audify", optionnel).

import { AUDIO_APIS, type AudioApi, type AudioDevice } from '../../shared/types';
import { deviceName } from './audioNames';
import { msg, MsgError, type Msg } from '../../shared/i18n/messages';

type Audify = typeof import('audify');

/** RtAudioFormat.RTAUDIO_FLOAT32 (les enums d'audify sont des "const enum" ambiants). */
const RTAUDIO_FLOAT32 = 0x10;
/** RtAudioApi : UNSPECIFIED (la première qui voit une carte, dans l'ordre ASIO, WASAPI, DirectSound), WINDOWS_ASIO… */
const API_CODES: Record<AudioApi, number> = { auto: 0, asio: 6, wasapi: 7, ds: 8 };

let audify: Audify | null = null;
let loadError = '';
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  audify = require('audify') as Audify;
} catch (e) {
  loadError = (e as Error).message;
}

/** Sortie audio utilisable ? Sinon, la raison. */
export function audioAvailable(): { ok: true } | { ok: false; message: Msg } {
  return audify ? { ok: true } : { ok: false, message: msg('audio.missing', { detail: loadError }) };
}

/** Pilotes proposés dans les réglages : sous Windows seulement (macOS n'a que CoreAudio). */
export function audioApis(platform: string = process.platform): AudioApi[] {
  return platform === 'win32' ? [...AUDIO_APIS] : [];
}

/** Code RtAudio du pilote ; hors de Windows, toujours celui du système (réglages venus d'un autre poste). */
export function apiCode(api: AudioApi, platform: string = process.platform): number {
  return platform === 'win32' ? API_CODES[api] : API_CODES.auto;
}

const open = (api: AudioApi) => new audify!.RtAudio(apiCode(api) as never);
type Rt = ReturnType<typeof open>;

const outputs = (rt: Rt): AudioDevice[] =>
  rt
    .getDevices()
    .filter((d) => d.outputChannels > 0)
    .map((d) => ({ id: d.id, name: deviceName(d.name), outputChannels: d.outputChannels, isDefault: !!d.isDefaultOutput, sampleRates: d.sampleRates }));

/**
 * Sortie ASIO en cours : un seul flux ASIO à la fois, et RtAudio ne sait plus lister les cartes ASIO tant qu'il est
 * ouvert (en « auto », il listerait celles de WASAPI à la place). On garde la liste lue juste avant l'ouverture.
 */
let asioOpen: { api: AudioApi; devices: AudioDevice[] } | null = null;

export function listAudioDevices(api: AudioApi): AudioDevice[] {
  if (!audify) return [];
  if (asioOpen && (api === asioOpen.api || api === 'asio')) return asioOpen.devices;
  try {
    return outputs(open(api));
  } catch {
    return [];
  }
}

/**
 * Flux de sortie : `render(buf, channels, frames, playoutTime)` remplit un buffer float32 entrelacé.
 * Le délai de file d'attente est compensé : `playoutTime` est l'heure estimée de sortie du 1er échantillon.
 */
export class AudioOutput {
  private rt: InstanceType<Audify['RtAudio']> | null = null;
  private frameSize = 512;
  private queued = 0;
  private readonly prefill = 4;

  constructor(
    private api: AudioApi,
    private deviceId: number,
    private channels: number,
    private sampleRate: number,
    private render: (buf: Float32Array, channels: number, frames: number, playoutTime: number) => void,
    private clock: () => number,
  ) {}

  start(): void {
    if (!audify) throw new MsgError(msg('audio.missing', { detail: loadError }));
    const rt = open(this.api);
    const devices = outputs(rt);
    const dev = devices.find((d) => d.id === this.deviceId);
    if (!dev) throw new MsgError(msg('audio.notFound', { id: this.deviceId }));
    if (this.channels > dev.outputChannels) throw new MsgError(msg('audio.tooFew', { name: dev.name, n: dev.outputChannels }));
    this.frameSize = rt.openStream(
      { deviceId: this.deviceId, nChannels: this.channels, firstChannel: 0 },
      null,
      RTAUDIO_FLOAT32 as never,
      this.sampleRate,
      this.frameSize,
      'Arielo LTC',
      null,
      () => {
        this.queued = Math.max(0, this.queued - 1);
        this.push();
      },
      // options du flux : 0 et pas undefined (le module natif lit cet argument comme un nombre dès qu'il est
      // présent, et il l'est puisqu'on passe ensuite la fonction d'erreur : "A number was expected")
      0 as never,
      (_type, text) => console.error('[audio]', text),
    ) || this.frameSize;
    this.rt = rt;
    if (/asio/i.test(rt.getApi())) asioOpen = { api: this.api, devices };
    for (let i = 0; i < this.prefill; i++) this.push();
    rt.start();
  }

  private push(): void {
    if (!this.rt) return;
    const latencyMs = ((this.queued * this.frameSize) / this.sampleRate) * 1000;
    const buf = new Float32Array(this.frameSize * this.channels);
    this.render(buf, this.channels, this.frameSize, this.clock() + latencyMs);
    this.rt.write(Buffer.from(buf.buffer));
    this.queued++;
  }

  stop(): void {
    if (!this.rt) return;
    try {
      this.rt.stop();
      this.rt.closeStream();
    } catch {
      /* déjà fermé */
    }
    this.rt = null;
    asioOpen = null;
  }
}
