// App macOS (Apple Silicon) construite depuis Windows ou Linux, non signée : release/Arielo-<version>-mac-arm64.zip
//   node scripts/build.mjs && node scripts/fetch-natives.mjs darwin arm64 && node scripts/pack-mac.mjs
//
// electron-builder refuse de construire pour macOS hors d'un Mac. On assemble donc l'app à la main, sans
// jamais extraire Electron sur le disque (ses liens symboliques internes ne survivraient pas sous Windows) :
// l'archive officielle d'Electron pour macOS est modifiée entrée par entrée, attributs Unix compris.
//  - Electron.app -> Arielo.app (nom, identifiant), sans l'application par défaut d'Electron ; exécutable et
//    apps auxiliaires renommés « Arielo » / « Arielo Helper… » (comme electron-packager) : sinon macOS nomme
//    « Electron » l'app qui demande l'accès au micro ou au réseau local ;
//  - Contents/Resources/app : dist/ + package.json + modules natifs nécessaires à l'exécution, en version macOS ;
// L'app sort non signée : scripts/release-mac.sh la signe, la notarise et fait le .dmg.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');
const { downloadArtifact } = require('@electron/get');
const { AUDIFY, MODULES, NATIVES, checkAppContent } = require('./app-content.cjs');

const arch = 'arm64';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const electronVersion = JSON.parse(fs.readFileSync(require.resolve('electron/package.json'), 'utf8')).version;
const out = path.resolve('release', `Arielo-${pkg.version}-mac-${arch}.zip`);

console.log(`Electron ${electronVersion} macOS ${arch}…`);
const electronZip = await downloadArtifact({ version: electronVersion, platform: 'darwin', arch, artifactName: 'electron' });
const zip = new AdmZip(electronZip);

const APP = 'Arielo.app/';
const RES = `${APP}Contents/Resources/`;
// droits Unix (adm-zip ajoute lui-même le type « fichier ») ; les entrées ajoutées sont marquées « créées
// sous Unix », sinon l'utilitaire d'archive de macOS ignore leurs droits
const FILE = 0o644;

// licences d'Electron et de Chromium : à côté de l'app dans l'archive d'Electron, rangées ici dans l'app
for (const [from, to] of [['LICENSE', 'LICENSE.electron.txt'], ['LICENSES.chromium.html', 'LICENSES.chromium.html']]) {
  const e = zip.getEntries().find((x) => x.entryName === from);
  if (!e) throw new Error(`${from} absent de l'archive d'Electron`);
  e.entryName = RES + to;
}
// numéro de version d'Electron, à côté de l'app : il apparaîtrait dans la fenêtre du .dmg
zip.deleteEntry('version');

// renommage de l'app, sans l'application par défaut d'Electron
for (const e of zip.getEntries()) {
  if (!e.entryName.startsWith('Electron.app/')) continue;
  if (e.entryName === 'Electron.app/Contents/Resources/default_app.asar') {
    zip.deleteEntry(e);
    continue;
  }
  e.entryName = APP + e.entryName.slice('Electron.app/'.length);
}
// exécutable et apps auxiliaires : « Arielo », « Arielo Helper (GPU) »… Electron cherche ses auxiliaires sous
// le nom de l'app (CFBundleName) ; leurs Info.plist sont mis à jour plus bas
const HELPERS = ['', ' (GPU)', ' (Plugin)', ' (Renderer)'];
for (const e of zip.getEntries()) {
  let n = e.entryName;
  if (n === `${APP}Contents/MacOS/Electron`) n = `${APP}Contents/MacOS/Arielo`;
  for (const h of HELPERS) {
    const from = `${APP}Contents/Frameworks/Electron Helper${h}.app/`;
    if (!n.startsWith(from)) continue;
    n = `${APP}Contents/Frameworks/Arielo Helper${h}.app/` + n.slice(from.length).replace(`Contents/MacOS/Electron Helper${h}`, `Contents/MacOS/Arielo Helper${h}`);
  }
  e.entryName = n;
}
for (const h of HELPERS) {
  const entry = zip.getEntries().find((e) => e.entryName === `${APP}Contents/Frameworks/Arielo Helper${h}.app/Contents/Info.plist`);
  if (!entry) throw new Error(`Info.plist de Arielo Helper${h} introuvable`);
  let p = entry.getData().toString('utf8');
  const set = (key, value) => {
    const re = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`);
    if (re.test(p)) p = p.replace(re, `$1${value}$2`);
  };
  // Electron ne déclare pas l'exécutable de ses apps auxiliaires : on l'ajoute, pour une signature complète
  if (!p.includes('<key>CFBundleExecutable</key>')) p = p.replace('<dict>', '<dict>\n\t<key>CFBundleExecutable</key>\n\t<string></string>');
  set('CFBundleExecutable', `Arielo Helper${h}`);
  set('CFBundleName', `Arielo Helper${h}`);
  set('CFBundleDisplayName', `Arielo Helper${h}`);
  set('CFBundleIdentifier', `fr.arielo.app.helper${h ? '.' + h.slice(2, -1).toLowerCase() : ''}`);
  entry.setData(Buffer.from(p, 'utf8'));
}

// identifiant propre à Arielo pour l'autorisation « Réseau local » de macOS (voir scripts/after-pack.cjs)
{
  const { patchMachO, uuidFor } = require('./after-pack.cjs');
  const exe = zip.getEntries().find((e) => e.entryName === `${APP}Contents/MacOS/Arielo`);
  const buf = exe.getData();
  if (!patchMachO(buf, uuidFor(pkg.build.appId))) throw new Error('LC_UUID introuvable');
  exe.setData(buf);
}

// Info.plist : nom, identifiant et exécutable
// (recherche dans la liste : l'index interne de l'archive garde les anciens noms)
const plistEntry = zip.getEntries().find((e) => e.entryName === `${APP}Contents/Info.plist`);
let plist = plistEntry.getData().toString('utf8');
const setKey = (key, value) => {
  const re = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`);
  plist = re.test(plist) ? plist.replace(re, `$1${value}$2`) : plist.replace('<dict>', `<dict>\n\t<key>${key}</key>\n\t<string>${value}</string>`);
};
setKey('CFBundleName', 'Arielo');
setKey('CFBundleDisplayName', 'Arielo');
setKey('CFBundleIdentifier', 'fr.arielo.app');
setKey('CFBundleExecutable', 'Arielo');
setKey('CFBundleShortVersionString', pkg.version);
setKey('CFBundleVersion', pkg.version);
// macOS 15+ : sans cette phrase, pas de demande d'accès au réseau local (et accès refusé en silence)
setKey('NSLocalNetworkUsageDescription', pkg.build.mac.extendInfo.NSLocalNetworkUsageDescription);
// Electron déclare « This app needs access to the microphone » : Arielo n'écoute aucune entrée audio, mais
// la clé doit rester (sans elle, macOS tue l'app si un accès est tenté, par exemple en listant les cartes son)
setKey('NSMicrophoneUsageDescription', pkg.build.mac.extendInfo.NSMicrophoneUsageDescription);
// ces phrases en français, quand macOS est en français (InfoPlist.strings) ; en anglais sinon (ci-dessus)
const PLIST_FR = {
  NSLocalNetworkUsageDescription: 'Arielo écoute les platines (Pro DJ Link, TCNet), envoie le timecode Art-Net et sert sa page web sur le réseau local.',
  NSMicrophoneUsageDescription: "Arielo n'enregistre aucun son. macOS peut poser la question quand Arielo liste les cartes son pour sa sortie LTC.",
};
zip.addFile(`${RES}fr.lproj/InfoPlist.strings`, Buffer.from(Object.entries(PLIST_FR).map(([k, v]) => `${k} = "${v}";\n`).join(''), 'utf8'), '', FILE);
plistEntry.setData(Buffer.from(plist, 'utf8'));

// icône d'Arielo (scripts/make-icon.mjs) à la place de celle d'Electron (fichier désigné par CFBundleIconFile)
{
  const iconFile = (plist.match(/<key>CFBundleIconFile<\/key>\s*<string>([^<]*)/) || [])[1] || 'electron.icns';
  const name = iconFile.endsWith('.icns') ? iconFile : iconFile + '.icns';
  const iconEntry = zip.getEntries().find((e) => e.entryName === `${APP}Contents/Resources/${name}`);
  const icns = path.resolve('build', 'icon.icns');
  if (iconEntry && fs.existsSync(icns)) iconEntry.setData(fs.readFileSync(icns));
  else console.warn('icône : build/icon.icns absent (node scripts/make-icon.mjs) ou entrée introuvable ; icône d\'Electron conservée');
}

let count = 0, bytes = 0;
const added = [];
const add = (entry, file, attr = FILE) => {
  const data = fs.readFileSync(file);
  zip.addFile(entry, data, '', attr);
  added.push(entry);
  count++;
  bytes += data.length;
};
const addDir = (srcDir, destDir, skip = () => false) => {
  for (const f of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, f.name), rel = destDir + f.name;
    if (skip(src, f)) continue;
    if (f.isDirectory()) addDir(src, rel + '/', skip);
    else add(rel, src);
  }
};

// application : bundles (sans banc d'essai, outils, moteur sans fenêtre, sources maps)
addDir('dist', `${RES}app/dist/`, (src, f) => /^dist[\\/](bench|tools|main[\\/]headless\.js)$/.test(src) || (f.isFile() && f.name.endsWith('.map')));
const appPkg = { name: pkg.name, productName: pkg.productName, version: pkg.version, main: pkg.main, description: pkg.description };
zip.addFile(`${RES}app/package.json`, Buffer.from(JSON.stringify(appPkg, null, 2)), '', FILE);
added.push(`${RES}app/package.json`);
for (const f of ['LICENSE', 'THIRD_PARTY_LICENSES.md']) add(`${RES}app/${f}`, f);
addDir('licenses', `${RES}app/licenses/`);

// modules nécessaires à l'exécution (le reste est dans les bundles)
// (dossiers de node_modules : certains paquets n'exposent pas leur package.json via "exports")
const nm = (m) => {
  const d = path.resolve('node_modules', m);
  if (!fs.existsSync(path.join(d, 'package.json'))) throw new Error(`module manquant : ${m}`);
  return d;
};
for (const [m, files] of Object.entries(MODULES)) for (const f of files) add(`${RES}app/node_modules/${m}/${f}`, path.join(nm(m), f));
const cjs = path.join(nm('onnxruntime-common'), 'dist', 'cjs');
for (const f of fs.readdirSync(cjs)) if (f.endsWith('.js') && f !== 'index.js') add(`${RES}app/node_modules/onnxruntime-common/dist/cjs/${f}`, path.join(cjs, f));
// binaires : audify précompilé pour macOS (à la place de celui de la machine de build), ONNX Runtime tel que livré par npm
const audify = path.resolve('build', 'natives', `audify-darwin-${arch}`, 'build', 'Release');
if (!fs.existsSync(audify)) throw new Error('audify : binaire macOS absent (node scripts/fetch-natives.mjs darwin arm64)');
for (const f of NATIVES.darwin) add(`${RES}app/${f}`, f.startsWith(AUDIFY) ? path.join(audify, f.slice(AUDIFY.length)) : path.resolve(f));

// rien d'autre que l'app, et rien ne manque : sinon on n'écrit pas l'archive
{
  const beside = zip.getEntries().map((e) => e.entryName).filter((n) => !n.startsWith(APP));
  if (beside.length) throw new Error(`fichiers inattendus à côté de Arielo.app : ${beside.join(', ')}`);
}
checkAppContent(zip.getEntries().filter((e) => !e.isDirectory && e.entryName.startsWith(`${RES}app/`)).map((e) => e.entryName.slice(`${RES}app/`.length)), 'darwin');

{
  const set = new Set(added);
  for (const e of zip.getEntries()) if (set.has(e.entryName)) e.header.made = (3 << 8) | 20;
}

fs.mkdirSync(path.dirname(out), { recursive: true });
zip.writeZip(out);
console.log(`${count} fichiers ajoutés (${Math.round(bytes / 1e6)} Mo) -> ${out} (${Math.round(fs.statSync(out).size / 1e6)} Mo)`);
