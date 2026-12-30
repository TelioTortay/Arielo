// Évaluation de la grille interne d'Arielo, avec la grille Beat This! comme référence, sur tout le cache du banc
// (aucune annotation nécessaire) : tempo, calage des temps, premier temps de mesure.
//   node scripts/grid-eval.mjs <dossier de sortie du banc> [--detail]

import fs from 'node:fs';
import path from 'node:path';
import { buildBeatGrid } from '../../engine/analysis/beats';
import { fitGrid } from '../../engine/analysis/grid';

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--'));
if (!out) {
  console.error('usage : node scripts/grid-eval.mjs <dossier de sortie du banc> [--detail]');
  process.exit(1);
}
const detail = args.includes('--detail');
const cache = path.join(out, 'cache');
const dec = (b: string) => new Uint8Array(Buffer.from(b, 'base64'));
let n = 0, tempoOk = 0, phaseOk = 0, downOk = 0;
const fails: string[] = [];
for (const f of fs.readdirSync(cache).filter((x) => x.endsWith('.wave.json'))) {
  const name = f.slice(0, -'.wave.json'.length);
  const bf = path.join(cache, name + '.beats.json');
  if (!fs.existsSync(bf)) continue;
  const wave = JSON.parse(fs.readFileSync(path.join(cache, f), 'utf8'));
  const bt = JSON.parse(fs.readFileSync(bf, 'utf8'));
  const ref = fitGrid(bt.beats, bt.downbeats, wave.durationMs);
  // référence fiable seulement si Beat This! a donné une grille constante
  if (!ref || !ref.constant) continue;
  const w = { pps: wave.pps, low: dec(wave.low), mid: dec(wave.mid), high: dec(wave.high) };
  const t0 = Date.now();
  const g = buildBeatGrid(w, wave.durationMs);
  const ms = Date.now() - t0;
  n++;
  if (!g) {
    fails.push(`${name} : pas de grille`);
    continue;
  }
  const tOk = Math.abs(g.bpm - ref.bpm) / ref.bpm < 0.005;
  const refBeat = 60000 / ref.bpm;
  // calage : écart médian entre chaque temps de référence et le temps interne le plus proche
  let j = 0;
  const offs: number[] = [];
  for (const b of ref.beats) {
    while (j + 1 < g.beats.length && Math.abs(g.beats[j + 1].timeMs - b.timeMs) <= Math.abs(g.beats[j].timeMs - b.timeMs)) j++;
    offs.push(Math.abs(g.beats[j].timeMs - b.timeMs));
  }
  offs.sort((a, b) => a - b);
  const medOff = offs[Math.floor(offs.length / 2)] ?? 999;
  const pOk = tOk && medOff < Math.min(40, refBeat * 0.1);
  // premier temps de mesure : les temps 1 internes tombent-ils sur des temps 1 de référence ?
  let hit = 0, tot = 0;
  const refDown = ref.beats.filter((b) => b.beat === 1).map((b) => b.timeMs);
  for (const b of g.beats) {
    if (b.beat !== 1) continue;
    tot++;
    if (refDown.some((x) => Math.abs(x - b.timeMs) < refBeat * 0.25)) hit++;
  }
  const dOk = pOk && tot > 0 && hit / tot > 0.8;
  if (tOk) tempoOk++;
  if (pOk) phaseOk++;
  if (dOk) downOk++;
  const line = `${name} : interne ${g.bpm} / réf. ${ref.bpm} BPM, calage ${Math.round(medOff)} ms, temps 1 ${tot ? Math.round((100 * hit) / tot) : 0} % (${ms} ms)`;
  if (!dOk) fails.push(line);
  else if (detail) console.log('  ok ' + line);
}
for (const l of fails) console.log('  ÉCHEC ' + l);
const pct = (a: number) => (n ? Math.round((100 * a) / n) : 0);
console.log(`\n${n} morceaux : tempo juste ${tempoOk} (${pct(tempoOk)} %), temps calés ${phaseOk} (${pct(phaseOk)} %), premier temps de mesure juste ${downOk} (${pct(downOk)} %)`);
