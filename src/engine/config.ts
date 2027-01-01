import fs from 'node:fs';
import path from 'node:path';
import { parseTc } from '../shared/timecode';
import { AUDIO_APIS, LINUX_AUDIO_APIS, type AxisConfig, type TcOutputConfig } from '../shared/types';

function defaultOutput(i: number): TcOutputConfig {
  return {
    enabled: i <= 4,
    artnetStream: i,
    ltcChannel: i <= 6 ? i - 1 : null,
    // Par défaut : deck 1 -> 01:00:00:00, deck 2 -> 02:00:00:00…
    offset: `${String(i).padStart(2, '0')}:00:00:00`,
  };
}

export function defaultConfig(): AxisConfig {
  const outputs: AxisConfig['timecode']['outputs'] = {};
  for (let i = 1; i <= 6; i++) outputs[String(i)] = defaultOutput(i);
  outputs.master = { enabled: false, artnetStream: 0, ltcChannel: null, offset: '00:00:00:00' };
  return {
    network: { prolinkIface: null, tcnetIface: null, artnetIface: null, webIface: null, webPort: 4280 },
    sources: { mode: 'prolink', virtualPlayer: 7 },
    timecode: {
      fps: 25,
      whenPaused: 'stop',
      useTrackOffsets: true,
      artnet: { enabled: false, target: 'broadcast', port: 6454 },
      ltc: { enabled: false, api: 'auto', deviceId: null, linuxApi: 'system', linuxDevice: null, sampleRate: 48000, levelDb: -12 },
      outputs,
      trackOffsets: {},
    },
    web: { allowRemoteControl: false },
    analysis: { beatThis: true, editor: false },
  };
}

/** Fusion profonde : les clés absentes du fichier gardent leur valeur par défaut. */
function merge<T>(base: T, over: unknown): T {
  if (over === null || typeof over !== 'object' || Array.isArray(over)) return (over === undefined ? base : over) as T;
  if (base === null || typeof base !== 'object') return over as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    out[k] = k in out ? merge(out[k], v) : v;
  }
  return out as T;
}

/**
 * Garde-fou : une valeur du mauvais type (null, texte à la place d'un nombre, NaN…) reprend la valeur par
 * défaut, au lieu d'être enregistrée et de casser le timecode ou le réseau au démarrage suivant.
 */
function clean<T>(base: T, v: unknown): T {
  if (base === null) return (v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? v : null) as T;
  if (typeof base === 'number') return (typeof v === 'number' && Number.isFinite(v) ? v : base) as T;
  if (typeof base === 'string' || typeof base === 'boolean') return (typeof v === typeof base ? v : base) as T;
  if (typeof base !== 'object' || v === null || typeof v !== 'object' || Array.isArray(v)) return base;
  const out: Record<string, unknown> = { ...(v as Record<string, unknown>) };
  for (const [k, b] of Object.entries(base as Record<string, unknown>)) out[k] = clean(b, (v as Record<string, unknown>)[k]);
  return out as T;
}

const int = (v: number, min: number, max: number, fallback: number) => (Number.isInteger(v) && v >= min && v <= max ? v : fallback);

export function sanitizeConfig(c: AxisConfig): AxisConfig {
  const d = defaultConfig();
  const out = clean(d, c);
  out.network.webPort = int(out.network.webPort, 1, 65535, d.network.webPort);
  if (!['prolink', 'tcnet', 'local', 'sim'].includes(out.sources.mode)) out.sources.mode = d.sources.mode;
  // 7 à 15 : jamais le numéro d'une vraie platine (les CDJ-3000 utilisent 1 à 6)
  out.sources.virtualPlayer = int(out.sources.virtualPlayer, 7, 15, d.sources.virtualPlayer);
  const tc = out.timecode;
  if (![24, 25, 29.97, 30].includes(tc.fps)) tc.fps = d.timecode.fps;
  if (tc.whenPaused !== 'stop' && tc.whenPaused !== 'freeze') tc.whenPaused = d.timecode.whenPaused;
  tc.artnet.port = int(tc.artnet.port, 1, 65535, d.timecode.artnet.port);
  if (!AUDIO_APIS.includes(tc.ltc.api)) tc.ltc.api = d.timecode.ltc.api;
  if (!LINUX_AUDIO_APIS.includes(tc.ltc.linuxApi)) tc.ltc.linuxApi = d.timecode.ltc.linuxApi;
  if (typeof tc.ltc.linuxDevice !== 'string') tc.ltc.linuxDevice = null;
  tc.ltc.sampleRate = int(tc.ltc.sampleRate, 8000, 384000, d.timecode.ltc.sampleRate);
  tc.ltc.levelDb = Math.min(0, Math.max(-60, tc.ltc.levelDb));
  if (tc.ltc.deviceId !== null && typeof tc.ltc.deviceId !== 'number') tc.ltc.deviceId = null;
  for (const k of ['prolinkIface', 'tcnetIface', 'artnetIface', 'webIface'] as const) if (typeof out.network[k] === 'number') out.network[k] = null;
  // sorties : seulement 1-6 et master, chacune complète
  const outputs: AxisConfig['timecode']['outputs'] = {};
  for (const [id, def] of Object.entries(d.timecode.outputs)) {
    const o = clean(def, tc.outputs[id]);
    o.artnetStream = int(o.artnetStream, 0, 32767, def.artnetStream);
    // forme valide quelle que soit la cadence (30 : la plus permissive) : changer d'im/s n'efface aucun offset
    if (!parseTc(String(o.offset), 30)) o.offset = def.offset;
    if (o.ltcChannel !== null && !(Number.isInteger(o.ltcChannel) && o.ltcChannel >= 0 && o.ltcChannel < 64)) o.ltcChannel = def.ltcChannel;
    outputs[id] = o;
  }
  tc.outputs = outputs;
  tc.trackOffsets = Object.fromEntries(Object.entries(tc.trackOffsets).filter(([, v]) => typeof v === 'string' && !!parseTc(v, 30)));
  return out;
}

export class ConfigStore {
  private file: string;
  config: AxisConfig;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'config.json');
    this.config = defaultConfig();
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const s = raw.sources;
      if (s && !s.mode) s.mode = s.simulator ? 'sim' : s.tcnet && !s.prolink ? 'tcnet' : 'prolink';
      this.config = sanitizeConfig(merge(defaultConfig(), raw));
    } catch {
      /* premier lancement */
    }
  }

  set(next: AxisConfig): void {
    if (next === null || typeof next !== 'object' || Array.isArray(next)) return;
    const before = this.config.timecode.ltc;
    this.config = sanitizeConfig(merge(defaultConfig(), next));
    // autre pilote audio : les numéros de cartes ne désignent plus les mêmes
    const ltc = this.config.timecode.ltc;
    if (ltc.api !== before.api && ltc.deviceId === before.deviceId) ltc.deviceId = null;
    if (ltc.linuxApi !== before.linuxApi && ltc.linuxDevice === before.linuxDevice) ltc.linuxDevice = null;
    // anciennes clés (v0.1 : une case par source)
    const s = this.config.sources as AxisConfig['sources'] & Record<string, unknown>;
    for (const k of ['prolink', 'tcnet', 'simulator']) delete s[k];
    this.save();
  }

  save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2));
    fs.renameSync(tmp, this.file);
  }
}
