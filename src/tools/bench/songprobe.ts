// Faisabilité : avec 3 bandes, les mesures d'une même section (refrain/refrain, couplet/couplet) se
// ressemblent-elles plus que des mesures de sections différentes ? AUC sur les paires de mesures
// (sections annotées par l'utilisateur, paires prises dans des sections différentes).
//   node dist/bench/songprobe.cjs <cache du banc> <morceau>...

import fs from 'node:fs';
import path from 'node:path';
import { fitGrid } from '../../engine/analysis/grid';

const [cacheDir, ...names] = process.argv.slice(2);
const dec = (b: string) => new Uint8Array(Buffer.from(b, 'base64'));
const axis = ['Arielo', 'Axis'].map((n) => path.join(process.env.APPDATA!, n)).find((d) => fs.existsSync(d))!;
const lib = JSON.parse(fs.readFileSync(path.join(axis, 'library', 'library.json'), 'utf8'));

type Feat = (w: { pps: number; low: Uint8Array; mid: Uint8Array; high: Uint8Array }, t0: number, t1: number) => number[];
/** Descripteurs d'une mesure : 4 temps × (3 bandes + attaques) ou version fine (16 pas). */
const FEATS: Record<string, Feat> = {
  'énergie 3 bandes x 4 temps': (w, t0, t1) => {
    const v: number[] = [];
    for (let k = 0; k < 4; k++) {
      const a = Math.floor(((t0 + ((t1 - t0) * k) / 4) / 1000) * w.pps), b = Math.floor(((t0 + ((t1 - t0) * (k + 1)) / 4) / 1000) * w.pps);
      for (const band of [w.low, w.mid, w.high]) {
        let s = 0;
        for (let i = a; i < b; i++) s += band[i] ?? 0;
        v.push(s / Math.max(1, b - a));
      }
    }
    return v;
  },
  'motif 16 pas (attaques)': (w, t0, t1) => {
    const v: number[] = [];
    for (let k = 0; k < 16; k++) {
      const a = Math.floor(((t0 + ((t1 - t0) * k) / 16) / 1000) * w.pps), b = Math.floor(((t0 + ((t1 - t0) * (k + 1)) / 16) / 1000) * w.pps);
      for (const band of [w.low, w.mid, w.high]) {
        let s = 0;
        for (let i = Math.max(1, a); i < b; i++) s += Math.max(0, (band[i] ?? 0) - (band[i - 1] ?? 0));
        v.push(s);
      }
    }
    return v;
  },
  'niveau moyen 3 bandes': (w, t0, t1) => {
    const a = Math.floor((t0 / 1000) * w.pps), b = Math.floor((t1 / 1000) * w.pps);
    return [w.low, w.mid, w.high].map((band) => {
      let s = 0;
      for (let i = a; i < b; i++) s += band[i] ?? 0;
      return s / Math.max(1, b - a);
    });
  },
};

const LABEL: Record<string, string> = { drop: 'refrain', buildup: 'couplet', predrop: 'pré', bridge: 'pont', breakdown: 'break', intro: 'intro', outro: 'outro', fakedrop: 'fake' };

for (const [fname, feat] of Object.entries(FEATS)) {
  let tot = { pos: 0, n: 0 };
  const lines: string[] = [];
  for (const name of names) {
    const t = lib.tracks.find((x: { fileName: string }) => x.fileName === name);
    if (!t) continue;
    const ann = JSON.parse(fs.readFileSync(path.join(axis, 'tracks', `${t.id}.annotation.json`), 'utf8'));
    const wave = JSON.parse(fs.readFileSync(path.join(cacheDir, name + '.wave.json'), 'utf8'));
    const bt = JSON.parse(fs.readFileSync(path.join(cacheDir, name + '.beats.json'), 'utf8'));
    const g = fitGrid(bt.beats, bt.downbeats, wave.durationMs)!;
    const w = { pps: wave.pps, low: dec(wave.low), mid: dec(wave.mid), high: dec(wave.high) };
    const downs = g.beats.filter((b) => b.beat === 1).map((b) => b.timeMs);
    const marks = ann.marks as { kind: string; startMs: number }[];
    const bars = downs.slice(0, -1).map((t0, i) => {
      const t1 = downs[i + 1];
      const mid = (t0 + t1) / 2;
      let sec = -1;
      for (let k = 0; k < marks.length; k++) if (marks[k].startMs <= mid) sec = k;
      return { v: feat(w, t0, t1), sec, kind: sec >= 0 ? marks[sec].kind : 'intro' };
    });
    // z-score par dimension
    const d = bars[0].v.length;
    for (let j = 0; j < d; j++) {
      const xs = bars.map((b) => b.v[j]);
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length) || 1;
      bars.forEach((b) => (b.v[j] = (b.v[j] - m) / sd));
    }
    const sim = (a: number[], b: number[]) => {
      let s = 0, na = 0, nb = 0;
      for (let j = 0; j < a.length; j++) (s += a[j] * b[j]), (na += a[j] * a[j]), (nb += b[j] * b[j]);
      return s / Math.sqrt(na * nb || 1);
    };
    // AUC : P(sim(même étiquette, sections différentes) > sim(étiquettes différentes))
    const same: number[] = [], diff: number[] = [];
    for (let i = 0; i < bars.length; i++)
      for (let j = i + 1; j < bars.length; j++) {
        if (bars[i].sec === bars[j].sec) continue;
        const s = sim(bars[i].v, bars[j].v);
        (bars[i].kind === bars[j].kind ? same : diff).push(s);
      }
    diff.sort((a, b) => a - b);
    let pos = 0;
    for (const s of same) {
      let lo = 0, hi = diff.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (diff[m] < s) lo = m + 1; else hi = m; }
      pos += lo / diff.length;
    }
    lines.push(`   ${name.slice(0, 40).padEnd(40)} AUC ${(pos / Math.max(1, same.length)).toFixed(2)}`);
    tot.pos += pos;
    tot.n += same.length;
  }
  console.log(`${fname} : AUC globale ${(tot.pos / tot.n).toFixed(2)} (0,5 = aucun signal)`);
  for (const l of lines) console.log(l);
}
void LABEL;
