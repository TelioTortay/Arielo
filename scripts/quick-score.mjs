// Score rapide de l'analyse sur les morceaux annotés (voir src/tools/bench/quick.ts).
//   node scripts/quick-score.mjs <dossier de sortie du banc> [--detail]
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';

await build({
  entryPoints: ['src/tools/bench/quick.ts'],
  bundle: true,
  outfile: 'dist/bench/quick.cjs',
  platform: 'node',
  format: 'cjs',
  logLevel: 'warning',
});
const r = spawnSync(process.execPath, ['dist/bench/quick.cjs', ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
