// Score rapide de l'analyse de structure sur les morceaux annotés, à partir du cache du banc d'essai
// (waveform + temps Beat This! déjà calculés) : quelques secondes au lieu de relancer le banc complet.
//   node scripts/quick-score.mjs <dossier de sortie du banc> [--detail]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fitGrid } from '../../engine/analysis/grid';
import { buildBeatGrid } from '../../engine/analysis/beats';
import { analyzeStructure } from '../../engine/analysis/structure';
import { score } from './score';

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--'));
if (!out) {
  console.error('usage : node scripts/quick-score.mjs <dossier de sortie du banc> [--detail]');
  process.exit(1);
}
const detail = args.includes('--detail');
const appData = process.env.APPDATA || path.join(os.homedir(), 'Library', 'Application Support');
// données de l'app (Arielo, anciennement Axis)
const axisData = process.env.ARIELO_DATA || ['Arielo', 'Axis'].map((n) => path.join(appData, n)).find((d) => fs.existsSync(d)) || path.join(appData, 'Arielo');
const lib = JSON.parse(fs.readFileSync(path.join(axisData, 'library', 'library.json'), 'utf8'));
const dec = (b: string) => new Uint8Array(Buffer.from(b, 'base64'));
const total = { ref: 0, found: 0, labeled: 0, extra: 0, det: 0 };
const perKind: Record<string, { n: number; labeled: number }> = {};
for (const t of lib.tracks) {
  let ann;
  try {
    ann = JSON.parse(fs.readFileSync(path.join(axisData, 'tracks', `${t.id}.annotation.json`), 'utf8'));
  } catch {
    continue;
  }
  const base = path.join(out, 'cache', t.fileName);
  if (!fs.existsSync(base + '.wave.json') || !fs.existsSync(base + '.beats.json')) {
    console.log(`${t.fileName} : pas en cache (lancer le banc une fois)`);
    continue;
  }
  const wave = JSON.parse(fs.readFileSync(base + '.wave.json', 'utf8'));
  const bt = JSON.parse(fs.readFileSync(base + '.beats.json', 'utf8'));
  const w = { pps: wave.pps, low: dec(wave.low), mid: dec(wave.mid), high: dec(wave.high) };
  // ARIELO_GRID=interne : grille de l'algorithme interne au lieu de Beat This! (comparaison)
  const g = process.env.ARIELO_GRID === 'interne' ? buildBeatGrid(w, wave.durationMs) : fitGrid(bt.beats, bt.downbeats, wave.durationMs);
  if (!g) continue;
  const sections = analyzeStructure({ durationMs: wave.durationMs, bpm: g.bpm, beats: g.beats, waveform: w, phrases: null });
  const s = score(sections, ann.marks, g.beats.map((b) => b.timeMs));
  for (const k of ['ref', 'found', 'labeled', 'extra', 'det'] as const) total[k] += s[k];
  for (const [k, v] of Object.entries(s.perKind)) {
    const p = (perKind[k] ??= { n: 0, labeled: 0 });
    p.n += v.n;
    p.labeled += v.labeled;
  }
  console.log(`${t.fileName.padEnd(28)} ${g.bpm} BPM  ${s.labeled}/${s.ref} étiquetées, ${s.found}/${s.ref} frontières, ${s.extra} en trop`);
  if (detail) for (const m of s.misses) console.log(`    · ${m}`);
}
const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
console.log(`TOTAL ${total.labeled}/${total.ref} étiquetées (${pct(total.labeled, total.ref)} %), frontières ${pct(total.found, total.ref)} %, précision ${pct(total.found, total.det)} %`);
console.log(Object.entries(perKind).map(([k, v]) => `${k} ${v.labeled}/${v.n}`).join('  '));
