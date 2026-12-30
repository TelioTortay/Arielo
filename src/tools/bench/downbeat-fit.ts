// Exploration : premier temps de mesure par régression (softmax sur les 4 positions) à partir d'indices
// par position, référence Beat This!, validation croisée. Sert à choisir les indices et les poids à coder
// en dur dans beats.ts ; n'est pas utilisé par Arielo.
//   npx esbuild src/tools/bench/downbeat-fit.ts --bundle --platform=node --outfile=dist/bench/downbeat-fit.cjs && node dist/bench/downbeat-fit.cjs <sortie du banc>

import fs from 'node:fs';
import path from 'node:path';
import { detectTempo } from '../../engine/analysis/beats';
import { fitGrid } from '../../engine/analysis/grid';
import type { Waveform } from '../../engine/media/types';

const out = process.argv[2];
const cache = path.join(out, 'cache');
const dec = (b: string) => new Uint8Array(Buffer.from(b, 'base64'));

/** Indices bruts par position 0..3 (chaque indice normalisé sur les 4 positions). */
export function positionCues(w: Waveform, times: number[], beatMs: number): number[][] {
  const n = times.length;
  const per = times.map((t) => {
    const i0 = Math.floor((t / 1000) * w.pps), i1 = Math.floor(((t + beatMs) / 1000) * w.pps);
    const head = Math.floor(((t + beatMs * 0.25) / 1000) * w.pps);
    let low = 0, mid = 0, high = 0, aL = 0, aM = 0, aH = 0;
    for (let i = Math.max(1, i0); i < i1 && i < w.low.length; i++) {
      low += w.low[i];
      mid += w.mid[i];
      high += w.high[i];
      if (i < head) {
        aL += Math.max(0, w.low[i] - w.low[i - 1]);
        aM += Math.max(0, w.mid[i] - w.mid[i - 1]);
        aH += Math.max(0, w.high[i] - w.high[i - 1]);
      }
    }
    const L = Math.max(1, i1 - i0);
    return { bands: [low / L, mid / L, high / L], aL, aM, aH };
  });
  const changes = (W: number, band: number | null, pow: number) => {
    const d: number[] = [];
    for (let j = W; j + W <= n; j++) {
      let s = 0;
      for (const b of band === null ? [0, 1, 2] : [band]) {
        let before = 0, after = 0;
        for (let k = 1; k <= W; k++) before += per[j - k].bands[b];
        for (let k = 0; k < W; k++) after += per[j + k].bands[b];
        s += Math.abs(after - before) / W;
      }
      d.push(s);
    }
    const med = [...d].sort((a, b) => a - b)[Math.floor(d.length / 2)] ?? 0;
    const v = [0, 0, 0, 0];
    d.forEach((s, i) => (v[(i + W) % 4] += Math.max(0, s - med) ** pow));
    return v;
  };
  const sumPos = (f: (x: (typeof per)[0]) => number) => {
    const v = [0, 0, 0, 0];
    per.forEach((x, j) => (v[j % 4] += f(x)));
    return v;
  };
  const raw = [
    sumPos((x) => x.aL),
    sumPos((x) => x.aM),
    sumPos((x) => x.aH),
    sumPos((x) => x.bands[0]),
    sumPos((x) => x.bands[1]),
    sumPos((x) => x.bands[2]),
    changes(4, null, 2),
    changes(8, null, 2),
    changes(16, null, 2),
    changes(4, 0, 2),
    changes(8, 0, 2),
    changes(4, null, 1),
    changes(8, null, 1),
  ];
  // normalisation : part de chaque position, centrée
  return raw.map((v) => {
    const s = v.reduce((a, b) => a + b, 0) || 1;
    return v.map((x) => x / s - 0.25);
  });
}
const NAMES = ['attL', 'attM', 'attH', 'low', 'mid', 'high', 'c4', 'c8', 'c16', 'c4L', 'c8L', 'c4lin', 'c8lin'];

/** Vecteur d'un candidat d : indices aux positions d, d+1, d+2, d+3. */
function candVec(cues: number[][], d: number): number[] {
  const v: number[] = [];
  for (let o = 0; o < 4; o++) for (const c of cues) v.push(c[(d + o) % 4]);
  return v;
}

interface Sample {
  name: string;
  cues: number[][];
  ref: number;
}
const samples: Sample[] = [];
for (const f of fs.readdirSync(cache).filter((x) => x.endsWith('.wave.json'))) {
  const name = f.slice(0, -'.wave.json'.length);
  const bf = path.join(cache, name + '.beats.json');
  if (!fs.existsSync(bf)) continue;
  const wave = JSON.parse(fs.readFileSync(path.join(cache, f), 'utf8'));
  const bt = JSON.parse(fs.readFileSync(bf, 'utf8'));
  const ref = fitGrid(bt.beats, bt.downbeats, wave.durationMs);
  const w = { pps: wave.pps, low: dec(wave.low), mid: dec(wave.mid), high: dec(wave.high) };
  const t = detectTempo(w);
  if (!t || !ref || Math.abs(ref.bpm - t.bpm) / t.bpm > 0.005) continue;
  const beatMs = 60000 / t.bpm;
  const times: number[] = [];
  for (let x = t.firstBeatMs; x < wave.durationMs; x += beatMs) times.push(x);
  const d1 = ref.beats.find((b) => b.beat === 1 && b.timeMs > 5000)?.timeMs;
  if (d1 === undefined) continue;
  let refPos = -1;
  for (let i = 0; i < times.length; i++) if (Math.abs(times[i] - d1) < beatMs * 0.3) refPos = i % 4;
  if (refPos < 0) continue;
  samples.push({ name, cues: positionCues(w, times, beatMs), ref: refPos });
}

const dim = NAMES.length * 4;
function train(data: Sample[], l2: number, mask: boolean[]): number[] {
  const w = new Array(dim).fill(0);
  const lr = 2;
  for (let it = 0; it < 400; it++) {
    const g = new Array(dim).fill(0);
    for (const s of data) {
      const vs = [0, 1, 2, 3].map((d) => candVec(s.cues, d).map((x, i) => (mask[i % NAMES.length] ? x : 0)));
      const z = vs.map((v) => v.reduce((a, x, i) => a + x * w[i], 0));
      const m = Math.max(...z);
      const e = z.map((x) => Math.exp(x - m));
      const se = e.reduce((a, b) => a + b, 0);
      for (let d = 0; d < 4; d++) {
        const p = e[d] / se - (d === s.ref ? 1 : 0);
        for (let i = 0; i < dim; i++) g[i] += p * vs[d][i];
      }
    }
    for (let i = 0; i < dim; i++) w[i] -= lr * (g[i] / data.length + l2 * w[i]);
  }
  return w;
}
function predict(s: Sample, w: number[], mask: boolean[]): number {
  const z = [0, 1, 2, 3].map((d) => candVec(s.cues, d).reduce((a, x, i) => a + (mask[i % NAMES.length] ? x : 0) * w[i], 0));
  return z.indexOf(Math.max(...z));
}
function cv(mask: boolean[], l2: number, folds = 5): number {
  let ok = 0;
  for (let k = 0; k < folds; k++) {
    const tr = samples.filter((_, i) => i % folds !== k), te = samples.filter((_, i) => i % folds === k);
    const w = train(tr, l2, mask);
    for (const s of te) if (predict(s, w, mask) === s.ref) ok++;
  }
  return ok;
}

console.log(`${samples.length} morceaux`);
const all = NAMES.map(() => true);
for (const l2 of [0.001, 0.01]) console.log(`tous les indices, l2=${l2} : ${cv(all, l2)}/${samples.length}`);
const base = NAMES.map((n) => ['attL', 'c4', 'c8'].includes(n));
console.log(`indices actuels (attL, c4, c8) appris : ${cv(base, 0.001)}/${samples.length}`);
// apport de chaque indice ajouté aux actuels
for (let i = 0; i < NAMES.length; i++) {
  if (base[i]) continue;
  const m = base.slice();
  m[i] = true;
  console.log(`  + ${NAMES[i].padEnd(6)} : ${cv(m, 0.001)}/${samples.length}`);
}
// retrait de chaque indice du modèle complet
for (let i = 0; i < NAMES.length; i++) {
  const m = all.slice();
  m[i] = false;
  console.log(`  - ${NAMES[i].padEnd(6)} : ${cv(m, 0.001)}/${samples.length}`);
}
