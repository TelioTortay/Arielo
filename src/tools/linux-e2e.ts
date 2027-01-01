// End-to-end test of the app on Linux, as shipped:
//   node dist/tools/linux-e2e.js [--only <layout>] /opt/Arielo/arielo      (or the AppImage, "flatpak run fr.arielo.app"…)
// For several layouts of audio interface, it creates a virtual (silent) output, runs the app with its simulator and the
// LTC on, records every channel and decodes it: each deck on its own channel, the others silent, no gap
// once started. One of the
// outputs is unplugged, then plugged back in. The self-tests go through neither Electron, nor the audio module, nor the
// sound server.
// Needs pactl and parec (PulseAudio, or PipeWire with pipewire-pulse) and a display (xvfb-run on a server).

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultConfig } from '../engine/config';
import { formatTc, tcToFrames } from '../shared/timecode';
import { decodeLtc } from './ltcDecode';

const argv = process.argv.slice(2);
const only = argv[0] === '--only' ? argv.splice(0, 2)[1] : null;
if (!argv.length) {
  console.error('usage: node dist/tools/linux-e2e.js [--only <layout>] <Arielo command>');
  process.exit(2);
}

const SR = 48000;
const FPS = 25;
const SETTLE_S = 3;
const pactl = (...args: string[]) => execFileSync('pactl', args, { encoding: 'utf8' }).trim();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Without PipeWire, Arielo only offers stereo: the server would mix the channels. */
const pipewire = /PipeWire/i.test(pactl('info'));

interface Layout {
  name: string;
  channels: string[];
  /** LTC channel (from 0) of each simulator deck; decks 3 and 4 are paused, and send nothing. */
  ltc: Record<string, number>;
  unplug?: boolean;
}
const aux = (n: number) => Array.from({ length: n }, (_, i) => `aux${i}`);
const stereo: Layout[] = [
  { name: 'stereo', channels: ['front-left', 'front-right'], ltc: { 1: 0, 2: 1 }, unplug: true },
];
const multichannel: Layout[] = [
  { name: 'aux4', channels: aux(4), ltc: { 1: 0, 2: 1, 3: 2, 4: 3 } },
  { name: 'aux6', channels: aux(6), ltc: { 1: 4, 2: 2, 3: 0 } },
  { name: '5.1', channels: ['front-left', 'front-right', 'front-center', 'lfe', 'rear-left', 'rear-right'], ltc: { 1: 2, 2: 5, 3: 0 } },
  { name: '7.1', channels: ['front-left', 'front-right', 'front-center', 'lfe', 'rear-left', 'rear-right', 'side-left', 'side-right'], ltc: { 1: 3, 2: 6, 3: 0 } },
  { name: 'aux8', channels: aux(8), ltc: { 1: 7, 2: 2, 3: 0 } },
  { name: 'aux18', channels: aux(18), ltc: { 1: 17, 2: 9, 3: 0 } },
];
const LAYOUTS = [...stereo, ...(pipewire ? multichannel : [])].filter((l) => !only || l.name === only);

let ok = true;
/** Results of one layout, printed together: several run at once. */
class Report {
  private lines: string[] = [];
  good = true;
  check(name: string, good: boolean, detail: string): void {
    this.good &&= good;
    this.lines.push(`  ${good ? '✓' : '✗'} ${name} — ${detail}`);
  }
  print(title: string, log: string): void {
    ok &&= this.good;
    console.log([title, ...this.lines, ...(this.good ? [] : [`--- app log\n${log}\n---`])].join('\n'));
  }
}

function plug(sink: string, l: Layout): string {
  return pactl('load-module', 'module-null-sink', `sink_name=${sink}`, `sink_properties=device.description=${sink}`, `channels=${l.channels.length}`, `channel_map=${l.channels.join(',')}`, `rate=${SR}`);
}

/** Records an output; `stop` returns the samples of each channel. */
function record(sink: string, l: Layout) {
  const n = l.channels.length;
  const sound: Buffer[] = [];
  const rec = spawn('parec', ['-d', `${sink}.monitor`, '--format=float32le', `--rate=${SR}`, `--channels=${n}`, `--channel-map=${l.channels.join(',')}`], { stdio: ['ignore', 'pipe', 'inherit'] });
  rec.stdout.on('data', (b: Buffer) => sound.push(b));
  return (): Float32Array[] => {
    rec.kill();
    const raw = Buffer.concat(sound);
    const frames = Math.floor(raw.length / 4 / n);
    return Array.from({ length: n }, (_, c) => Float32Array.from({ length: frames }, (_, i) => raw.readFloatLE((i * n + c) * 4)));
  };
}

function checkChannels(report: Report, title: string, l: Layout, sound: Float32Array[], minFrames: number): void {
  const deckOf = new Map(Object.entries(l.ltc).map(([deck, c]) => [c, Number(deck)]));
  const bad: string[] = [];
  const good: string[] = [];
  sound.forEach((sig, c) => {
    const deck = deckOf.get(c);
    if (deck !== 1 && deck !== 2) {
      if (sig.some((v) => v !== 0)) bad.push(`channel ${c + 1} should be silent`);
      return;
    }
    // the first seconds are left out: the window is loading, and the sound shares the main process with it
    const tcs = decodeLtc(sig, SR, FPS).slice(SETTLE_S * FPS);
    const at = tcs.map((tc) => tcToFrames(tc, FPS));
    // deck 2 runs 2% fast and loops: only deck 1 has to be continuous
    const steps = at.slice(1).map((f, i) => f - at[i]);
    const gaps = steps.filter((d) => d !== 1).length;
    // one frame repeated or skipped, once: the clock catching up after a delay of a busy machine
    const steady = gaps === 0 || (gaps === 1 && steps.every((d) => d >= 0 && d <= 2));
    if (tcs.length < minFrames || tcs.some((tc) => tc.h !== deck) || (deck === 1 && !steady)) bad.push(`channel ${c + 1}: ${tcs.length} frames, ${gaps} gaps (${steps.flatMap((d, i) => (d === 1 ? [] : [`${d} at ${i}`])).slice(0, 9).join(', ')}), hours ${[...new Set(tcs.map((tc) => tc.h))]} instead of deck ${deck}`);
    else good.push(`channel ${c + 1}: deck ${deck}, ${tcs.length} frames${deck === 1 && gaps ? ' (one corrected)' : ''} from ${formatTc(tcs[0], FPS)}`);
  });
  report.check(title, !bad.length && good.length === 2, (bad.length ? bad : good).join('; '));
}

/** Data folder of a run. The Flatpak can't see /tmp, and only writes to its own folder. */
function dataDir(): string {
  const base = argv.includes('fr.arielo.app') ? path.join(os.homedir(), '.var', 'app', 'fr.arielo.app') : os.homedir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, '.arielo-e2e-'));
}

/**
 * A first launch, not measured: on a machine that never ran the app, everything is read from the disk, and opening the
 * window holds up the sound for up to a second.
 */
async function warmUp(): Promise<void> {
  const dir = dataDir();
  const app = spawn(argv[0], argv.slice(1), { env: { ...process.env, ARIELO_APPDATA: dir, ARIELO_QUIT_AFTER: '2000' }, stdio: 'ignore' });
  const timer = setTimeout(() => app.kill('SIGKILL'), 30000);
  await new Promise((resolve) => app.on('exit', resolve).on('error', resolve));
  clearTimeout(timer);
  fs.rmSync(dir, { recursive: true, force: true });
}

async function play(l: Layout): Promise<void> {
  const report = new Report();
  const sink = `arielo_e2e_${process.pid}_${l.name.replace('.', '')}`;
  const dir = dataDir();
  const cfg = defaultConfig();
  cfg.sources.mode = 'sim';
  cfg.network.webPort = 4290 + LAYOUTS.indexOf(l); // several apps at once
  cfg.timecode.ltc = { ...cfg.timecode.ltc, enabled: true, linuxDevice: sink };
  for (const [id, o] of Object.entries(cfg.timecode.outputs)) Object.assign(o, { enabled: id in l.ltc, ltcChannel: l.ltc[id] ?? null });
  fs.mkdirSync(path.join(dir, 'Arielo'));
  fs.writeFileSync(path.join(dir, 'Arielo', 'config.json'), JSON.stringify(cfg));

  let module = plug(sink, l);
  let app: ChildProcess | null = null;
  let log = '';
  try {
    await wait(500);
    const stop = record(sink, l);
    const child = (app = spawn(argv[0], argv.slice(1), {
      env: { ...process.env, ARIELO_APPDATA: dir, ARIELO_QUIT_AFTER: l.unplug ? '24000' : '11000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
    for (const s of [child.stdout, child.stderr]) s.on('data', (b: Buffer) => (log += b));
    const timer = setTimeout(() => child.kill('SIGKILL'), 35000);
    const done = new Promise<number | string | null>((resolve) => {
      child.on('exit', (code, signal) => resolve(code ?? signal));
      child.on('error', (e) => ((log += e.message), resolve(null)));
    });
    if (l.unplug) {
      await Promise.race([wait(10000), done]);
      if (child.exitCode !== null || child.pid === undefined) throw new Error('the app did not stay open');
      checkChannels(report, 'each deck on its own channel, the others silent', l, stop(), 60);
      pactl('unload-module', module);
      await wait(4000);
      module = plug(sink, l);
      await wait(500);
      const again = record(sink, l);
      const code = await done;
      report.check('the app starts, runs and quits normally', code === 0, `code ${code}`);
      checkChannels(report, 'interface unplugged, then back: the LTC comes back', l, again(), 50);
    } else {
      const code = await done;
      report.check('the app starts, runs and quits normally', code === 0, `code ${code}`);
      checkChannels(report, 'each deck on its own channel, the others silent', l, stop(), 120);
    }
    clearTimeout(timer);
  } catch (e) {
    report.check('the test runs', false, (e as Error).message);
  } finally {
    app?.kill('SIGKILL');
    try {
      pactl('unload-module', module);
    } catch {
      /* already gone */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  report.print(l.name, log);
}

async function main(): Promise<void> {
  console.log(`Sound server: ${pipewire ? 'PipeWire' : 'PulseAudio'}`);
  await warmUp();
  // a few at a time: enough to be quick, not so many that the machine can't keep up with the sound
  const queue = [...LAYOUTS];
  const worker = async () => {
    for (let l = queue.shift(); l; l = queue.shift()) await play(l);
  };
  await Promise.all(Array.from({ length: Math.min(4, Math.max(1, os.availableParallelism() >> 2)) }, worker));
}

main()
  .catch((e) => (console.error(e), (ok = false)))
  .then(() => process.exit(ok ? 0 : 1));
