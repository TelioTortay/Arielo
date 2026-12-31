// Images de l'installeur Windows (build/nsis/*.bmp), dans l'esprit de la fenêtre du .dmg : fond sombre, barres,
// tête de lecture et sections de couleur de l'icône.
//   npx electron scripts/make-installer-images.cjs
// Tailles imposées par NSIS (pixels) : 164 × 314 pour les pages d'accueil et de fin, 150 × 57 pour le bandeau. Rendu en
// 4x puis réduit par moyenne ; le résultat est versionné.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'build/nsis');
const BG = '#0b0b0d'; // le même que MUI_BGCOLOR (build/installer.nsh)
const SCALE = 4;

/** Hauteurs des barres (0..1), de la tête de lecture vers les bords : celles de l'icône (build/icon.svg). */
const PAST = [0.79, 0.52, 0.66, 0.39, 0.53, 0.33, 0.45, 0.26, 0.37, 0.22, 0.29, 0.18];
const NEXT = [1, 0.83, 0.91, 0.76, 0.95, 0.73, 0.87, 0.66, 0.79, 0.56, 0.66, 0.45];
const PARTS = [[0, 0.17, '#8a8f98'], [0.19, 0.42, '#22c55e'], [0.44, 0.51, '#2dd4bf'], [0.53, 1, '#f97316']];

/** Motif de l'icône sur toute la largeur : barres grises avant la tête, violettes après, sections de couleur dessous. */
const strip = (w, y, amp, step, bar, low) => {
  const head = w / 2;
  const rect = (x, h, fill) => `<rect x="${x}" y="${y - h}" width="${bar}" height="${2 * h}" rx="${bar / 2}" fill="url(#${fill})"/>`;
  const n = Math.ceil(head / step);
  let out = '';
  for (let i = 0; i < n; i++) {
    out += rect(head - step - bar / 2 - i * step, amp * PAST[i % 12], 'past') + rect(head + step - bar / 2 + i * step, amp * NEXT[i % 12], 'live');
  }
  const t = Math.max(2, bar * 0.75);
  return `<linearGradient id="live" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset=".35" stop-color="#b4a2ff"/><stop offset="1" stop-color="#6d4aff"/></linearGradient>
  <linearGradient id="past" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8a8a94"/><stop offset="1" stop-color="#3a3a46"/></linearGradient>
  ${out}<rect x="${head - 1}" y="${y - amp * 1.25}" width="2" height="${amp * 2.5}" rx="1" fill="#fff"/>
  ${PARTS.map(([a, b, c]) => `<rect x="${a * w}" y="${low}" width="${(b - a) * w}" height="${t}" rx="${t / 2}" fill="${c}"/>`).join('')}`;
};

/** Bandeau : un deck en miniature, avec des marges. Waveform du .dmg (calme, montée, drop), temps, sections dessous. */
const deck = (x0, x1, y, amp, low) => {
  const at = (t) => x0 + t * (x1 - x0);
  const head = Math.round(at(0.36)), drop = 0.44;
  const level = (t) => {
    const i = t * 108;
    const calm = (0.1 + 0.3 * (t / drop) ** 2) * (0.78 + 0.22 * Math.sin(i * 0.75)) * Math.min(1, t * 12 + 0.2);
    const full = (0.72 + 0.17 * Math.sin(i * 0.42 + 1.2) + 0.11 * Math.sin(i * 0.93)) * Math.min(1, (1 - t) * 9 + 0.08);
    const k = Math.max(0, Math.min(1, (t - drop) * 14 + 0.5));
    return calm * (1 - k) + full * k;
  };
  const wave = (h) => {
    const p = Array.from({ length: 4 * (x1 - x0) + 1 }, (_, i) => [x0 + i / 4, Math.max(0.5, h * level(i / 4 / (x1 - x0)))]);
    return [...p.map(([x, v]) => `${x},${y - v}`), ...p.reverse().map(([x, v]) => `${x},${y + v}`)].join(' ');
  };
  const layers = (a, b, c) => [[1, a], [0.62, b], [0.3, c]].map(([k, fill]) => `<polygon points="${wave(amp * k)}" fill="${fill}"/>`).join('');
  const beats = Array.from({ length: 9 }, (_, i) => `<rect x="${Math.round(at(i / 8)) - (i === 8 ? 1 : 0)}" y="${Math.round(y - amp - 5)}" width="1" height="${i % 4 ? 2 : 3}" fill="${i % 4 ? '#3a3a44' : '#6b6b78'}"/>`).join('');
  const parts = [[0, 0.15, '#8a8f98'], [0.175, 0.415, '#22c55e'], [0.44, 0.79, '#f97316'], [0.815, 1, '#2dd4bf']];
  return `<clipPath id="l"><rect width="${head}" height="99"/></clipPath><clipPath id="r"><rect x="${head}" width="999" height="99"/></clipPath>
  ${beats}<g clip-path="url(#l)">${layers('#33333c', '#50505c', '#777784')}</g><g clip-path="url(#r)">${layers('#46339f', '#7f62ff', '#c3b5ff')}</g>
  <rect x="${head}" y="${Math.round(y - amp - 3)}" width="1" height="${2 * amp + 6}" fill="#fff"/><path d="M${head - 3} ${y - amp - 6}h7l-3.5 5z" fill="#fff"/>
  ${parts.map(([a, b, c]) => `<rect x="${at(a)}" y="${low}" width="${(b - a) * (x1 - x0)}" height="2" rx="1" fill="${c}"/>`).join('')}`;
};

const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${BG}"/>${body}</svg>`;
const IMAGES = {
  sidebar: [164, 314, `<text x="20" y="46" font-family="Archivo" font-weight="800" font-size="25" letter-spacing="-.6" style="font-stretch:112%" fill="#fff">Arielo</text>${strip(164, 190, 56, 8, 4, 282)}`],
  header: [150, 57, deck(22, 134, 26, 11.5, 43)],
};

/** BMP 24 bits, sans compression (le seul format que NSIS lit à coup sûr). `px` : BGRA de Chromium, en SCALE. */
function bmp(px, w, h) {
  const row = Math.ceil((w * 3) / 4) * 4;
  const b = Buffer.alloc(54 + row * h);
  b.write('BM');
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18);
  b.writeInt32LE(h, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(row * h, 34);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) {
        let v = 0;
        for (let j = 0; j < SCALE; j++) for (let i = 0; i < SCALE; i++) v += px[((y * SCALE + j) * w * SCALE + x * SCALE + i) * 4 + c];
        b[54 + (h - 1 - y) * row + x * 3 + c] = Math.round(v / SCALE ** 2);
      }
  return b;
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'arielo-images-')));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('force-color-profile', 'srgb');
app.whenReady().then(async () => {
  const font = fs.readFileSync(path.join(ROOT, 'src/web/fonts/archivo-latin.woff2')).toString('base64');
  const b = new BrowserWindow({ show: false });
  await b.loadURL('data:text/html,');
  for (const [name, [w, h, body]] of Object.entries(IMAGES)) {
    const html = `<style>@font-face{font-family:Archivo;font-weight:100 900;font-stretch:62% 125%;src:url(data:font/woff2;base64,${font})}</style>${svg(w, h, body)}`;
    const px = await b.webContents.executeJavaScript(`(async () => {
      const html = ${JSON.stringify(html)};
      const style = html.slice(0, html.indexOf('</style>') + 8), svg = html.slice(style.length);
      const im = new Image();
      im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace('>', '>' + style));
      await im.decode();
      const c = new OffscreenCanvas(${w * SCALE}, ${h * SCALE}), g = c.getContext('2d');
      g.drawImage(im, 0, 0, c.width, c.height);
      await new Promise((r) => setTimeout(r, 300));
      g.drawImage(im, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) [d[i], d[i + 2]] = [d[i + 2], d[i]];
      return new Uint8Array(d.buffer);
    })()`);
    fs.writeFileSync(path.join(OUT, `${name}.bmp`), bmp(px, w, h));
  }
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
