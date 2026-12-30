// Grille qui suit le tempo (voir src/tools/bench/gridfollow.ts).
//   node scripts/grid-follow.mjs <sortie du banc> [--only texte] [--detail]
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';

await build({ entryPoints: ['src/tools/bench/gridfollow.ts'], bundle: true, outfile: 'dist/bench/gridfollow.cjs', platform: 'node', format: 'cjs', logLevel: 'warning' });
const r = spawnSync(process.execPath, ['dist/bench/gridfollow.cjs', ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);