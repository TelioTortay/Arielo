// Évaluation de la grille interne, avec Beat This! comme référence (voir src/tools/bench/grideval.ts).
//   node scripts/grid-eval.mjs <dossier de sortie du banc> [--detail]
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';

await build({
  entryPoints: ['src/tools/bench/grideval.ts'],
  bundle: true,
  outfile: 'dist/bench/grideval.cjs',
  platform: 'node',
  format: 'cjs',
  logLevel: 'warning',
});
const r = spawnSync(process.execPath, ['dist/bench/grideval.cjs', ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
