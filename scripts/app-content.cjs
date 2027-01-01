// Contenu de l'app livrée (dossier resources/app) : ce qui est permis, et ce qui est indispensable.
//
// Vérifié à la fin de chaque build, Windows et Linux (scripts/after-pack.cjs) comme Mac (scripts/pack-mac.mjs) : un fichier
// inattendu (sources, notes, données, clés, autotests…) ou un module manquant arrête la construction. Un réglage de
// electron-builder ou un filtre peut se tromper sans rien dire ; ici on regarde le résultat.
// Un nouveau module externe (voir `external` dans scripts/build.mjs) s'ajoute ici ET dans `build.*.files` de package.json.

const fs = require('node:fs');
const path = require('node:path');

/** Modules nécessaires à l'exécution (le reste est dans les bundles), et leurs seuls fichiers utiles. */
const MODULES = {
  audify: ['index.js', 'package.json', 'LICENSE'],
  bindings: ['bindings.js', 'package.json', 'LICENSE.md'],
  'file-uri-to-path': ['index.js', 'package.json', 'LICENSE'],
  'onnxruntime-node': ['package.json', ...['backend', 'binding', 'index', 'version'].map((f) => `dist/${f}.js`)],
  // + dist/cjs/*.js (voir COMMON)
  'onnxruntime-common': ['package.json', 'dist/cjs/index.js', 'dist/cjs/package.json'],
};
const COMMON = /^node_modules\/onnxruntime-common\/dist\/cjs\/[\w-]+\.js$/;

/**
 * Binaires natifs, par système : seulement ceux que les modules chargent (leurs copies sous d'autres noms sont
 * laissées de côté). Windows : DirectML.dll et dxcompiler.dll, livrés avec ONNX Runtime, servent au calcul sur carte
 * graphique ; Arielo calcule sur le processeur, et la licence de DirectML.dll ne va pas avec la GPL.
 */
const AUDIFY = 'node_modules/audify/build/Release/';
const ORT = 'node_modules/onnxruntime-node/bin/napi-v6/';
const NATIVES = {
  darwin: [`${AUDIFY}audify.node`, `${AUDIFY}libopus.0.dylib`, `${AUDIFY}librtaudio.8.dylib`, `${ORT}darwin/arm64/onnxruntime_binding.node`, `${ORT}darwin/arm64/libonnxruntime.1.dylib`],
  win32: [`${AUDIFY}audify.node`, `${AUDIFY}opus.dll`, `${AUDIFY}rtaudio.dll`, `${ORT}win32/x64/onnxruntime_binding.node`, `${ORT}win32/x64/onnxruntime.dll`],
  linux: [`${AUDIFY}audify.node`, `${AUDIFY}libopus.so.0`, `${AUDIFY}librtaudio.so.8`, `${ORT}linux/x64/onnxruntime_binding.node`, `${ORT}linux/x64/libonnxruntime.so.1`],
};

const REQUIRED = [
  'package.json',
  // licence d'Arielo et mentions des bibliothèques embarquées (exigées par leurs licences)
  'LICENSE',
  'THIRD_PARTY_LICENSES.md',
  'licenses/onnxruntime-ThirdPartyNotices.txt',
  'dist/main/main.js',
  'dist/main/preload.js',
  'dist/main/beatthis-worker.js',
  ...Object.entries(MODULES).flatMap(([m, files]) => files.map((f) => `node_modules/${m}/${f}`)),
  ...['index.html', 'app.js', 'importWorker.js', 'styles.css', 'icon.png'].map((f) => `dist/web/${f}`),
];
// interface : seulement ce qu'un navigateur charge, et la licence de la police
const WEB = /^dist\/web\/(?:[\w-]+\.(?:html|css|js|svg|png)|fonts\/(?:[\w-]+\.woff2|OFL\.txt))$/;

/** Vérifie une liste de fichiers (chemins relatifs à resources/app, séparés par des « / »). Lève une erreur sinon. */
function checkAppContent(files, platform) {
  const natives = NATIVES[platform];
  if (!natives) throw new Error(`Contenu de l'app : système inconnu (${platform})`);
  const required = [...REQUIRED, ...natives];
  const allowed = new Set(required), present = new Set(files);
  const extra = files.filter((f) => !allowed.has(f) && !WEB.test(f) && !COMMON.test(f));
  const missing = required.filter((f) => !present.has(f));
  if (extra.length || missing.length) {
    const list = (title, l) => (l.length ? `\n${title} (${l.length}) :\n${l.slice(0, 20).map((f) => `  - ${f}`).join('\n')}${l.length > 20 ? '\n  - …' : ''}` : '');
    throw new Error(`Contenu de l'app incorrect (voir scripts/app-content.cjs)${list('Fichiers inattendus', extra)}${list('Fichiers manquants', missing)}`);
  }
  console.log(`  • contenu de l'app vérifié : ${files.length} fichiers`);
}

/** Tous les fichiers d'un dossier, en chemins relatifs séparés par des « / ». */
function listFiles(dir, base = '') {
  return fs.readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((f) => {
    const rel = base ? `${base}/${f.name}` : f.name;
    return f.isDirectory() ? listFiles(dir, rel) : [rel];
  });
}

module.exports = { MODULES, NATIVES, AUDIFY, ORT, checkAppContent, listFiles };
