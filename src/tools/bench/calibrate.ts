// Table de conversion des bandes rekordbox (PWV7 / PWV5) vers l'échelle des bandes calculées par Arielo depuis
// l'audio (sur lesquelles l'analyse de structure est réglée) : correspondance des quantiles, sur tous les
// morceaux présents à la fois sur une clé exportée et dans le cache du banc.
//   npx esbuild src/tools/bench/calibrate.ts --bundle --platform=node --outfile=dist/bench/calibrate.cjs
//   node dist/bench/calibrate.cjs <cache du banc> <dossier USBANLZ>   -> écrit src/engine/media/calibration.ts

import fs from 'node:fs';
import path from 'node:path';
import { parseAnlz } from '../../engine/media/anlz';
import type { Waveform } from '../../engine/media/types';

const [cacheDir, anlzDir] = process.argv.slice(2);
const dec = (b: string) => new Uint8Array(Buffer.from(b, 'base64'));
const BANDS = ['low', 'mid', 'high'] as const;

// analyses rekordbox par nom de fichier, waveform brute (sans conversion) de chaque type
const byName = new Map<string, Partial<Record<'PWV7' | 'PWV5', Waveform>>>();
const walk = (d: string) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.DAT$/i.test(e.name)) {
      let name = '';
      const w: Partial<Record<'PWV7' | 'PWV5', Waveform>> = {};
      for (const ext of ['.DAT', '.EXT', '.2EX']) {
        const f = p.replace(/\.DAT$/i, ext);
        if (!fs.existsSync(f)) continue;
        try {
          const a = parseAnlz(fs.readFileSync(f), { raw: true });
          if (a.path) name = path.basename(a.path.replace(/\\/g, '/')).toLowerCase();
          if (a.waveform && a.waveform.low.length > 100 && (a.waveformKind === 'PWV7' || a.waveformKind === 'PWV5')) w[a.waveformKind] = a.waveform;
          // .EXT contient PWV5 ; on le relit à part si le .2EX a déjà fourni PWV7
        } catch {}
      }
      if (name) byName.set(name, w);
    }
  }
};
walk(anlzDir);

const out: string[] = [];
for (const kind of ['PWV7', 'PWV5'] as const) {
  const rbVals = BANDS.map(() => [] as number[]);
  const axVals = BANDS.map(() => [] as number[]);
  let tracks = 0;
  for (const f of fs.readdirSync(cacheDir).filter((x) => x.endsWith('.wave.json'))) {
    const name = f.slice(0, -'.wave.json'.length).toLowerCase();
    const rw = byName.get(name)?.[kind];
    if (!rw) continue;
    const ax = JSON.parse(fs.readFileSync(path.join(cacheDir, f), 'utf8'));
    tracks++;
    BANDS.forEach((b, i) => {
      // même cadence (10 points/s, maximum de la fenêtre) pour ne pas biaiser les répartitions
      const down = (arr: ArrayLike<number>, pps: number) => {
        const n = Math.floor((arr.length / pps) * 10);
        for (let k = 0; k < n; k++) {
          let m = 0;
          for (let j = Math.floor((k / 10) * pps); j < Math.floor(((k + 1) / 10) * pps); j++) m = Math.max(m, arr[j]);
          (arr === rw[b] ? rbVals : axVals)[i].push(m);
        }
      };
      down(rw[b], rw.pps);
      down(dec(ax[b]), ax.pps);
    });
  }
  if (!tracks) continue;
  // table : valeur rekordbox v -> quantile correspondant chez Arielo
  const tables = BANDS.map((_, i) => {
    const r = rbVals[i].sort((a, b) => a - b), a = axVals[i].sort((x, y) => x - y);
    const lut: number[] = [];
    for (let v = 0; v < 256; v++) {
      // rang moyen de v dans la répartition rekordbox
      let lo = 0, hi = r.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (r[m] < v) lo = m + 1; else hi = m; }
      let lo2 = lo, hi2 = r.length;
      while (lo2 < hi2) { const m = (lo2 + hi2) >> 1; if (r[m] <= v) lo2 = m + 1; else hi2 = m; }
      const q = (lo + lo2) / 2 / r.length;
      lut.push(a[Math.min(a.length - 1, Math.floor(q * a.length))]);
    }
    // croissante (ex aequo) et bornée
    for (let v = 1; v < 256; v++) lut[v] = Math.max(lut[v], lut[v - 1]);
    return lut;
  });
  console.log(`${kind} : ${tracks} morceaux ; exemples rb 0/32/64/128/200 -> ` + tables.map((t, i) => `${BANDS[i]} ${[0, 32, 64, 128, 200].map((v) => t[v]).join('/')}`).join(' ; '));
  out.push(`  ${kind}: {\n${tables.map((t, i) => `    ${BANDS[i]}: [${t.join(',')}],`).join('\n')}\n  },`);
}
const file = path.join('src', 'engine', 'media', 'calibration.ts');
fs.writeFileSync(
  file,
  `// Généré par src/tools/bench/calibrate.ts : conversion des bandes rekordbox (valeur 0-255 -> échelle des
// bandes calculées par Arielo depuis l'audio, sur lesquelles l'analyse de structure est réglée).
// Correspondance des quantiles sur les morceaux d'une vraie clé exportée (CDJ-3000).

export const RB_CALIBRATION: Partial<Record<'PWV7' | 'PWV5', { low: number[]; mid: number[]; high: number[] }>> = {\n${out.join('\n')}\n};\n`,
);
console.log(`écrit ${file}`);
