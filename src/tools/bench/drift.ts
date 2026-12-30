// Dérive de tempo : écart local (médiane sur 16 temps) entre les temps Beat This! et la grille constante
// ajustée par fitGrid. Sert à régler le critère "tempo constant / variable".
//   npx esbuild src/tools/bench/drift.ts --bundle --platform=node --outfile=dist/bench/drift.cjs && node dist/bench/drift.cjs <sortie du banc>...

import fs from 'node:fs';
import path from 'node:path';
import { fitGrid } from '../../engine/analysis/grid';

export function maxDriftMs(beatsS: number[], grid: number[]): number {
  if (grid.length < 2 || beatsS.length < 32) return 0;
  const res: number[] = [];
  let j = 0;
  for (const t of beatsS.map((x) => x * 1000)) {
    while (j + 1 < grid.length && Math.abs(grid[j + 1] - t) <= Math.abs(grid[j] - t)) j++;
    res.push(t - grid[j]);
  }
  let worst = 0;
  for (let i = 0; i + 16 <= res.length; i += 4) {
    const w = res.slice(i, i + 16).sort((a, b) => a - b);
    worst = Math.max(worst, Math.abs((w[7] + w[8]) / 2));
  }
  return worst;
}

/**
 * Écart de tempo local : tempo moyen par fenêtre de 32 temps (durée moyenne entre temps successifs, hors
 * temps manqués ou doublés : insensible à un calage sur les contretemps), écart max-min en BPM.
 */
export function tempoRangeBpm(beatsS: number[]): number {
  const gaps = beatsS.slice(1).map((t, i) => t - beatsS[i]);
  const med = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  const loc: number[] = [];
  for (let i = 0; i + 32 <= gaps.length; i += 16) {
    const g = gaps.slice(i, i + 32).filter((x) => x > med * 0.8 && x < med * 1.25);
    if (g.length < 24) continue;
    loc.push(60 / (g.reduce((a, b) => a + b, 0) / g.length));
  }
  if (loc.length < 3) return 0;
  loc.sort((a, b) => a - b);
  // on écarte la fenêtre extrême de chaque côté (un accident isolé ne fait pas un tempo variable)
  return loc[loc.length - 2] - loc[1];
}

const rows: [string, number, boolean][] = [];
for (const out of process.argv.slice(2)) {
  const cache = path.join(out, 'cache');
  for (const f of fs.readdirSync(cache).filter((x) => x.endsWith('.beats.json'))) {
    const name = f.slice(0, -'.beats.json'.length);
    const wf = path.join(cache, name + '.wave.json');
    if (!fs.existsSync(wf)) continue;
    const wave = JSON.parse(fs.readFileSync(wf, 'utf8'));
    const bt = JSON.parse(fs.readFileSync(path.join(cache, f), 'utf8'));
    const g = fitGrid(bt.beats, bt.downbeats, wave.durationMs);
    if (!g || !g.constant) continue;
    rows.push([`${path.basename(out)}/${name}`, tempoRangeBpm(bt.beats), g.constant]);
  }
}
rows.sort((a, b) => b[1] - a[1]);
for (const [n, d] of rows.slice(0, 45)) console.log(`${d.toFixed(2).padStart(6)} BPM  ${n}`);
const named = ['September', 'Tchami', 'Chris Lake', 'Celeste', 'XENA', 'Boogie'];
for (const [n, d] of rows.filter(([n]) => named.some((x) => n.includes(x)))) console.log(`  repère : ${d.toFixed(2).padStart(6)} BPM  ${n}`);
const hist = [0.5, 1, 1.5, 2, 3, 4].map((th) => `> ${th} BPM : ${rows.filter((r) => r[1] > th).length}`);
console.log(`\n${rows.length} morceaux jugés "constants" par fitGrid ; écart de tempo local ${hist.join(', ')}`);
