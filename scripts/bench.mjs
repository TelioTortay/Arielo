// Banc d'essai de l'analyse sur un dossier de fichiers audio.
//   node scripts/bench.mjs <dossier audio> [dossier de sortie] [--only <texte>]
// Pour chaque fichier : waveform 3 bandes (mise en cache), beatgrid, structure, image de diagnostic.
// Si <sortie>/truth.json existe ({ "<nom de fichier>": [{ "kind": "drop", "at": "1:02.5" }, …] }),
// la vérité terrain est affichée sous les sections détectées et un score est calculé.

import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : '';
const [src, out = 'bench-out'] = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--only');
if (!src) {
  console.error('usage : node scripts/bench.mjs <dossier audio> [dossier de sortie] [--only <texte>]');
  process.exit(1);
}

mkdirSync('dist/bench', { recursive: true });
await build({
  entryPoints: ['src/tools/bench/page.ts'],
  bundle: true,
  outfile: 'dist/bench/page.js',
  platform: 'browser',
  format: 'iife',
  logLevel: 'warning',
});
await build({
  entryPoints: ['src/tools/bench/node.ts'],
  bundle: true,
  outfile: 'dist/bench/node.cjs',
  platform: 'node',
  format: 'cjs',
  external: ['onnxruntime-node'],
  logLevel: 'warning',
});
writeFileSync('dist/bench/index.html', '<!doctype html><meta charset="utf-8"><script src="page.js"></script>');

const electron = createRequire(import.meta.url)('electron');
const r = spawnSync(electron, ['scripts/bench-main.cjs', path.resolve(src), path.resolve(out), only], { stdio: 'inherit' });
process.exit(r.status ?? 1);
