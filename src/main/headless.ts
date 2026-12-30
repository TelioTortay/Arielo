// Moteur sans fenêtre : l'interface s'ouvre dans un navigateur.
//   node dist/main/headless.js [--sim | --local] [--data <dossier>]

import path from 'node:path';
import { AxisEngine } from '../engine/engine';
import { fr } from '../shared/i18n/fr';
import { renderMsg } from '../shared/i18n/messages';

const args = process.argv.slice(2);
const dataIdx = args.indexOf('--data');
const dataDir = dataIdx >= 0 ? path.resolve(args[dataIdx + 1]) : path.resolve('data');

const engine = new AxisEngine(dataDir, path.join(__dirname, '..', 'web'));

async function main() {
  const mode = args.includes('--sim') ? 'sim' : args.includes('--local') ? 'local' : null;
  if (mode) {
    const cfg = JSON.parse(JSON.stringify(engine.cfg));
    cfg.sources.mode = mode;
    engine.config.set(cfg);
  }
  await engine.start();
  console.log(`Arielo ${dataDir}`);
  console.log(`Interface : http://127.0.0.1:${engine.cfg.network.webPort}/`);
  for (const u of engine.server.urls()) console.log(`            ${u}`);
  const st = engine.status();
  console.log(`Mode ${st.mode} : ${st.source.message ? renderMsg(st.source.message, fr.msg) : ''}`);
}

process.on('SIGINT', async () => {
  await engine.stop();
  process.exit(0);
});

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
