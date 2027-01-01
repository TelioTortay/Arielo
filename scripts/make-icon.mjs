// Icône d'Arielo : SVG généré ici (source unique), puis PNG / .icns (macOS) / .ico (Windows) / PNG de 16 à 512 px (Linux) rendus par Electron.
//   node scripts/make-icon.mjs   ->  build/icon.svg, build/icon.png (1024), build/icon.icns, build/icon.ico, build/linux/icons/
//
// Dessin : carré arrondi sombre (gabarit des icônes macOS : 824 px dans 1024), waveform violette de l'app
// (partie jouée assombrie), tête de lecture blanche au centre (l'« axe »), et la bande des sections
// (intro, build, pre-drop, drop) comme dans Key Points.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const out = path.resolve('build');
fs.mkdirSync(out, { recursive: true });

// ---- SVG ----
// nombre pair de barres : la tête de lecture (x = 512) passe entre deux barres
const heights = [70, 110, 84, 140, 100, 170, 126, 200, 150, 250, 196, 300, 380, 316, 344, 290, 360, 276, 330, 250, 300, 214, 250, 170];
// deux moitiés, avec un dégagement autour de la tête de lecture (x = 512)
const n = heights.length, half = n / 2, mid = 500;
const xAt = (i) => (i < half ? 232 + (i * (486 - 232)) / (half - 1) : 538 + ((i - half) * (792 - 538)) / (half - 1));
const bars = heights
  .map((h, i) => {
    const x = xAt(i);
    const past = x < 512 - 1;
    return `<rect x="${(x - 8).toFixed(1)}" y="${mid - h / 2}" width="16" height="${h}" rx="8" fill="url(#${past ? 'past' : 'live'})"/>`;
  })
  .join('\n    ');
// bande des sections (couleurs de l'app)
const strip = [
  ['#8a8f98', 232, 330],
  ['#22c55e', 340, 470],
  ['#2dd4bf', 480, 520],
  ['#f97316', 530, 792],
]
  .map(([c, a, b]) => `<rect x="${a}" y="770" width="${b - a}" height="14" rx="7" fill="${c}"/>`)
  .join('\n    ');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1d1836"/>
      <stop offset="1" stop-color="#07060c"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#a48bff" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#a48bff" stop-opacity="0.08"/>
    </linearGradient>
    <linearGradient id="live" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="0.35" stop-color="#b4a2ff"/>
      <stop offset="1" stop-color="#6d4aff"/>
    </linearGradient>
    <linearGradient id="past" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#8a8a94"/>
      <stop offset="1" stop-color="#3a3a46"/>
    </linearGradient>
    <radialGradient id="halo" cx="0.5" cy="0.45" r="0.55">
      <stop offset="0" stop-color="#7c5cff" stop-opacity="0.35"/>
      <stop offset="1" stop-color="#7c5cff" stop-opacity="0"/>
    </radialGradient>
    <filter id="glow" x="-200%" y="-10%" width="500%" height="120%">
      <feGaussianBlur stdDeviation="10"/>
    </filter>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="14" stdDeviation="18" flood-color="#000" flood-opacity="0.45"/>
    </filter>
  </defs>
  <g filter="url(#shadow)">
    <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#bg)"/>
  </g>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#halo)"/>
  <rect x="101.5" y="101.5" width="821" height="821" rx="183.5" fill="none" stroke="url(#rim)" stroke-width="3"/>
  <g>
    ${bars}
  </g>
  <rect x="507" y="262" width="10" height="476" rx="5" fill="#ffffff" filter="url(#glow)" opacity="0.8"/>
  <rect x="508" y="262" width="8" height="476" rx="4" fill="#ffffff"/>
  <g>
    ${strip}
  </g>
</svg>
`;
fs.writeFileSync(path.join(out, 'icon.svg'), svg);

// ---- rendu PNG par Electron (canvas avec transparence) ----
const electron = require('electron');
const r = spawnSync(electron, [path.resolve('scripts', 'render-icon.cjs'), path.join(out, 'icon.svg'), out], { stdio: 'inherit' });
if (r.status) process.exit(r.status);

// ---- .icns (macOS) : entrées PNG ----
// Pas d'icp4 / icp5 / icp6 (16, 32, 64 px) : macOS lit mal du PNG sous ces types et affiche les petites
// icônes (Dock réduit, Finder en liste, menus) comme du bruit coloré. Il les calcule très bien à partir des
// tailles « Retina » ic11 (16@2x) et ic12 (32@2x), et des grandes.
const png = (s) => fs.readFileSync(path.join(out, `icon-${s}.png`));
const ICNS = [
  ['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024],
];
const parts = ICNS.map(([type, s]) => {
  const data = png(s);
  const head = Buffer.alloc(8);
  head.write(type, 0, 'ascii');
  head.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([head, data]);
});
const icnsHead = Buffer.alloc(8);
icnsHead.write('icns', 0, 'ascii');
icnsHead.writeUInt32BE(8 + parts.reduce((s, p) => s + p.length, 0), 4);
fs.writeFileSync(path.join(out, 'icon.icns'), Buffer.concat([icnsHead, ...parts]));

// ---- .ico (Windows) : entrées PNG ----
const ICO = [16, 24, 32, 48, 64, 128, 256];
const images = ICO.map((s) => png(s));
const dir = Buffer.alloc(6 + 16 * ICO.length);
dir.writeUInt16LE(0, 0);
dir.writeUInt16LE(1, 2);
dir.writeUInt16LE(ICO.length, 4);
let offset = dir.length;
ICO.forEach((s, i) => {
  const o = 6 + i * 16;
  dir.writeUInt8(s >= 256 ? 0 : s, o);
  dir.writeUInt8(s >= 256 ? 0 : s, o + 1);
  dir.writeUInt16LE(1, o + 4);
  dir.writeUInt16LE(32, o + 6);
  dir.writeUInt32LE(images[i].length, o + 8);
  dir.writeUInt32LE(offset, o + 12);
  offset += images[i].length;
});
fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([dir, ...images]));
// ---- Linux: one PNG per size (no 1024 px, which Flatpak refuses) ----
fs.mkdirSync(path.join(out, 'linux', 'icons'), { recursive: true });
for (const s of [16, 32, 48, 64, 128, 256, 512]) fs.copyFileSync(path.join(out, `icon-${s}.png`), path.join(out, 'linux', 'icons', `${s}x${s}.png`));
fs.copyFileSync(path.join(out, 'icon-1024.png'), path.join(out, 'icon.png'));
for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) fs.rmSync(path.join(out, `icon-${s}.png`), { force: true });
console.log('build/icon.svg, icon.png, icon.icns, icon.ico, linux/icons');
