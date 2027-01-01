// Essai des modules natifs d'une app construite, tels qu'ils sont livrés (à lancer sur le système visé) :
//   npx electron scripts/check-app.cjs release/win-unpacked/resources/app
//   npx electron scripts/check-app.cjs release/mac-arm64/Arielo.app/Contents/Resources/app
//   npx electron scripts/check-app.cjs release/linux-unpacked/resources/app
//   npx electron scripts/check-app.cjs .          (modules de node_modules)
// Dans Electron, comme l'app, et pas dans Node : sous Windows sans carte son, RtAudio y plante en fermant WASAPI (il
// éteint COM avant de libérer un objet qui en dépend). Electron, lui, garde COM ouvert.
// audify doit se charger et lister les interfaces audio (il peut n'y en avoir aucune) ; ONNX Runtime doit faire un
// calcul, sur un modèle minuscule écrit ici : une seule opération, y = x + x.
const path = require('node:path');
const { app: electron } = require('electron');

const app = path.resolve(process.argv[2] ?? '.');
const load = (m) => require(path.join(app, 'node_modules', m));

// protobuf à la main : champ « longueur + contenu » (type 2) ou entier (type 0)
const len = (n, body) => Buffer.concat([Buffer.from([(n << 3) | 2, body.length]), body]);
const int = (n, v) => Buffer.from([n << 3, v]);
const str = (n, s) => len(n, Buffer.from(s));
const FLOAT = 1;
const value = (name) => Buffer.concat([str(1, name), len(2, len(1, Buffer.concat([int(1, FLOAT), len(2, len(1, int(1, 2)))])))]);
const node = Buffer.concat([str(1, 'x'), str(1, 'x'), str(2, 'y'), str(4, 'Add')]);
const graph = Buffer.concat([len(1, node), str(2, 'essai'), len(11, value('x')), len(12, value('y'))]);
const model = Buffer.concat([int(1, 8), len(7, graph), len(8, int(2, 13))]);

electron.whenReady().then(async () => {
  const { RtAudio } = load('audify');
  console.log(`audify : ${new RtAudio().getDevices().length} interface(s) audio`);
  // Windows : les trois pilotes proposés dans les réglages (codes RtAudioApi, voir src/engine/timecode/audio.ts)
  if (process.platform === 'win32')
    for (const code of [6, 7, 8]) {
      const rt = new RtAudio(code);
      console.log(`  ${rt.getApi()} : ${rt.getDevices().length}`);
    }
  const ort = load('onnxruntime-node');
  const session = await ort.InferenceSession.create(model, { executionProviders: ['cpu'] });
  const { y } = await session.run({ x: new ort.Tensor('float32', Float32Array.of(1.5, -4), [2]) });
  if (y.data[0] !== 3 || y.data[1] !== -8) throw new Error(`résultat inattendu : ${y.data}`);
  console.log('ONNX Runtime : calcul juste');
  electron.exit(0);
}).catch((e) => {
  console.error(e);
  electron.exit(1);
});
