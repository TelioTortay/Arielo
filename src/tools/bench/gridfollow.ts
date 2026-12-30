// Grille qui suit le tempo : pour chaque morceau du cache, grille fixe ou variable, et écart des temps
// détectés (Beat This!) à la grille finale par fenêtres de 15 s.
//   node scripts/grid-follow.mjs <sortie du banc> [--only texte] [--detail]

import fs from 'node:fs';
import path from 'node:path';
import { fitGrid, tempoVariation } from '../../engine/analysis/grid';

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--only')!;
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].toLowerCase() : '';
const detail = args.includes('--detail');
const cache = path.join(out, 'cache');

/** Écart médian (ms) des temps détectés au temps de grille le plus proche, par fenêtre de 15 s. */
function windows(raw: number[], grid: number[], durationMs: number): number[] {
  const res: { t: number; d: number }[] = [];
  let j = 0;
  for (const t of raw) {
    while (j + 1 < grid.length && Math.abs(grid[j + 1] - t) <= Math.abs(grid[j] - t)) j++;
    res.push({ t, d: t - grid[j] });
  }
  const outW: number[] = [];
  for (let s = 0; s < durationMs; s += 15000) {
    const w = res.filter((r) => r.t >= s && r.t < s + 15000).map((r) => Math.abs(r.d)).sort((a, b) => a - b);
    if (w.length >= 6) outW.push(w[Math.floor(w.length / 2)]);
  }
  return outW;
}

let nConst = 0, nVar = 0;
const worst: [string, number, boolean, number][] = [];
for (const f of fs.readdirSync(cache).filter((x) => x.endsWith('.beats.json'))) {
  const name = f.slice(0, -'.beats.json'.length);
  if (only && !name.toLowerCase().includes(only)) continue;
  const wf = path.join(cache, name + '.wave.json');
  if (!fs.existsSync(wf)) continue;
  const wave = JSON.parse(fs.readFileSync(wf, 'utf8'));
  const bt = JSON.parse(fs.readFileSync(path.join(cache, f), 'utf8'));
  const g = fitGrid(bt.beats, bt.downbeats, wave.durationMs);
  if (!g) continue;
  g.constant ? nConst++ : nVar++;
  const raw = (bt.beats as number[]).map((x) => x * 1000);
  const w = windows(raw, g.beats.map((b) => b.timeMs), wave.durationMs);
  const max = Math.max(...w);
  worst.push([name, max, g.constant, tempoVariation(bt.beats)]);
  if (detail || only) {
    const bpms = g.beats.map((b) => b.bpm);
    console.log(`${name} : ${g.constant ? 'grille fixe' : 'grille qui suit le tempo'} ${g.bpm} BPM (local ${Math.min(...bpms).toFixed(1)}–${Math.max(...bpms).toFixed(1)}), variation ${(tempoVariation(bt.beats) * 100).toFixed(1)} %`);
    console.log(`   écart médian des temps détectés à la grille, par 15 s : ${w.map((x) => x.toFixed(0)).join(' ')} ms`);
  }
}
if (!only) {
  worst.sort((a, b) => b[1] - a[1]);
  console.log('Plus gros écarts restants (médiane sur 15 s) :');
  for (const [n, m, c, v] of worst.slice(0, 25)) console.log(`  ${m.toFixed(0).padStart(4)} ms  ${c ? 'fixe    ' : 'variable'}  var ${(v * 100).toFixed(1).padStart(5)} %  ${n}`);
  if (args.includes('--variables')) for (const [n, m, c, v] of worst.filter((x) => !x[2]).sort((a, b) => a[3] - b[3])) console.log(`  var ${(v * 100).toFixed(1).padStart(5)} %  pire ${m.toFixed(0).padStart(3)} ms  ${n}`);
  console.log(`\n${nConst} grilles fixes, ${nVar} grilles qui suivent le tempo`);
}
