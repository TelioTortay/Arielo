// Diagnostic du premier temps de mesure de la grille interne : indices par position, contre Beat This!
//   npx esbuild src/tools/bench/downbeat.ts --bundle --platform=node --outfile=dist/bench/downbeat.cjs && node dist/bench/downbeat.cjs <sortie du banc>

import fs from 'node:fs';
import path from 'node:path';
import { detectTempo, downbeatCues } from '../../engine/analysis/beats';
import { fitGrid } from '../../engine/analysis/grid';

const out = process.argv[2];
const cache = path.join(out, 'cache');
const dec = (b: string) => new Uint8Array(Buffer.from(b, 'base64'));
const f2 = (v: number[]) => v.map((x) => x.toFixed(2)).join(' ');
type Cues = { kick: number[]; c4: number[]; c8: number[] };
const renorm = (v: number[]) => {
  const s = v.reduce((a, b) => a + b, 0) || 1;
  return v.map((x) => x / s);
};
const VARIANTS: Record<string, (c: Cues) => number[]> = {
  actuel: (c) => c.kick.map((x, i) => x + 0.4 * (c.c4[i] + c.c8[i])),
  'c4 plafonné 0.4': (c) => c.kick.map((x, i) => x + 0.4 * (Math.min(0.4, c.c4[i]) + c.c8[i])),
  'c4 plafonné 0.35': (c) => c.kick.map((x, i) => x + 0.4 * (Math.min(0.35, c.c4[i]) + c.c8[i])),
  'c4 racine': (c) => {
    const r = renorm(c.c4.map(Math.sqrt));
    return c.kick.map((x, i) => x + 0.4 * (r[i] + c.c8[i]));
  },
  'c4 0.25': (c) => c.kick.map((x, i) => x + 0.25 * c.c4[i] + 0.4 * c.c8[i]),
  'c4 0.2 c8 0.6': (c) => c.kick.map((x, i) => x + 0.2 * c.c4[i] + 0.6 * c.c8[i]),
  'kick x2': (c) => c.kick.map((x, i) => 2 * x + 0.4 * (c.c4[i] + c.c8[i])),
};
const wins: Record<string, number> = {};
const margins: Record<string, number[]> = {};
let total = 0;
const conf = [0, 0, 0, 0];
for (const f of fs.readdirSync(cache).filter((x) => x.endsWith('.wave.json'))) {
  const name = f.slice(0, -'.wave.json'.length);
  const bf = path.join(cache, name + '.beats.json');
  if (!fs.existsSync(bf)) continue;
  const wave = JSON.parse(fs.readFileSync(path.join(cache, f), 'utf8'));
  const bt = JSON.parse(fs.readFileSync(bf, 'utf8'));
  const ref = fitGrid(bt.beats, bt.downbeats, wave.durationMs);
  const w = { pps: wave.pps, low: dec(wave.low), mid: dec(wave.mid), high: dec(wave.high) };
  const t = detectTempo(w);
  if (!t || !ref) continue;
  const beatMs = 60000 / t.bpm;
  const times: number[] = [];
  for (let x = t.firstBeatMs; x < wave.durationMs; x += beatMs) times.push(x);
  const c = downbeatCues(w, times, beatMs);
  // position de référence : indice du temps interne le plus proche d'un temps 1 de Beat This!
  const d1 = ref.beats.find((b) => b.beat === 1 && b.timeMs > 5000)!.timeMs;
  let refPos = -1;
  for (let i = 0; i < times.length; i++) if (Math.abs(times[i] - d1) < beatMs * 0.3) refPos = ((i % 4) + 4) % 4;
  // seule la grille référence au tempo égal est comparable
  if (Math.abs(ref.bpm - t.bpm) / t.bpm > 0.005) continue;
  const score = c.kick.map((x, i) => x + 0.4 * (c.c4[i] + c.c8[i]));
  const pick = score.indexOf(Math.max(...score));
  if (refPos < 0) continue;
  total++;
  conf[(((pick - refPos) % 4) + 4) % 4]++;
  const fails: string[] = [];
  for (const [k, fn] of Object.entries(VARIANTS)) {
    const s = fn(c);
    const p = s.indexOf(Math.max(...s));
    const other = Math.max(...s.filter((_, i) => i !== refPos));
    (margins[k] ??= []).push((s[refPos] - other) / s[refPos]);
    if (p === refPos) wins[k] = (wins[k] ?? 0) + 1;
    else fails.push(k);
  }
  if (process.argv.includes('--detail'))
    console.log(`${pick === refPos ? 'ok ' : 'ÉCHEC'} ${name.slice(0, 40).padEnd(40)} réf ${refPos} choix ${pick} | kick ${f2(c.kick)} | c4 ${f2(c.c4)} | c8 ${f2(c.c8)}${fails.length ? ' | raté par : ' + fails.join(', ') : ''}`);
}
console.log(`écart choix - réf (0 juste / 1 un temps trop tard / 2 demi-mesure / 3 un temps trop tôt) : ${conf.join(' / ')}`);
console.log(`\n${total} morceaux (premier temps de référence Beat This!, même tempo)`);
for (const k of Object.keys(VARIANTS)) {
  const m = margins[k].sort((a, b) => a - b);
  console.log(`  ${k.padEnd(18)} ${wins[k] ?? 0}/${total}   marge : pire ${(m[0] * 100).toFixed(0)} %, 2e pire ${(m[1] * 100).toFixed(0)} %, médiane ${(m[Math.floor(m.length / 2)] * 100).toFixed(0)} %`);
}
