// Build Arielo : moteur (Node/Electron) + interface web, via esbuild.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { AUDIFY, patchAudify } from './patch-audify.cjs';

// audio module: fix needed with Electron on Linux
if (process.platform === 'linux' && existsSync(AUDIFY) && patchAudify(AUDIFY)) console.log('audify: memory release patched');

const watch = process.argv.includes('--watch');

const common = { bundle: true, sourcemap: true, logLevel: 'info' };

await build({
  ...common,
  entryPoints: {
    'main/main': 'src/main/main.ts',
    'main/headless': 'src/main/headless.ts',
    'main/preload': 'src/main/preload.ts',
    // processus de calcul de Beat This! (hors du moteur, priorité basse)
    'main/beatthis-worker': 'src/engine/analysis/beatthisWorker.ts',
    'tools/selftest': 'src/tools/selftest.ts',
    'tools/stress': 'src/tools/stress.ts',
    'tools/linux-e2e': 'src/tools/linux-e2e.ts',
  },
  outdir: 'dist',
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron', 'audify', 'onnxruntime-node'],
});

await build({
  ...common,
  entryPoints: { app: 'src/web/main.tsx' },
  outdir: 'dist/web',
  platform: 'browser',
  target: ['chrome110', 'safari16'],
  format: 'esm',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  minify: !watch,
});

// worker d'import (calculs lourds hors du fil de l'interface)
await build({
  ...common,
  entryPoints: { importWorker: 'src/web/importWorker.ts' },
  outdir: 'dist/web',
  platform: 'browser',
  target: ['chrome110', 'safari16'],
  format: 'iife',
  minify: !watch,
});

mkdirSync('dist/web', { recursive: true });
cpSync('src/web/index.html', 'dist/web/index.html');
cpSync('src/web/styles.css', 'dist/web/styles.css');
cpSync('src/web/fonts', 'dist/web/fonts', { recursive: true });
// icône (scripts/make-icon.mjs) : onglet du navigateur et fenêtre Windows
for (const f of ['icon.svg', 'icon.png']) if (existsSync(`build/${f}`)) cpSync(`build/${f}`, `dist/web/${f}`);
