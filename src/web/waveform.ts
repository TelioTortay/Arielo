// Dessin des waveforms 3 bandes (vue d'ensemble + vue détaillée défilante), boucles et sections.

import type { DeckState, TrackAnalysis } from '../shared/types';
import { SECTION_META, sectionLabel } from './sections';
import type { DecodedWaveform, WaveStyle } from './store';
import { T } from './i18n';

interface Palette {
  low: string;
  mid: string;
  high: string;
}

/** Couleurs des styles à bandes empilées ('cdjrgb' calcule les siennes : voir cdjRgb). */
const PALETTES: Partial<Record<WaveStyle, { live: Palette; past: Palette }>> & Record<'violet', { live: Palette; past: Palette }> = {
  violet: {
    live: { low: '#6d4aff', mid: '#b4a2ff', high: '#ffffff' },
    past: { low: '#34343f', mid: '#55555f', high: '#8a8a94' },
  },
  rgb: {
    live: { low: '#1f5cff', mid: '#f59e0b', high: '#ffffff' },
    past: { low: '#2b3347', mid: '#5a4a2f', high: '#8a8a94' },
  },
  mono: {
    live: { low: '#5c5c66', mid: '#a5a5ae', high: '#ffffff' },
    past: { low: '#2a2a30', mid: '#45454c', high: '#707078' },
  },
};

const LOOP = '#a48bff';
/** Fond des pistes et texte sur aplat de couleur (mêmes valeurs que --lane et --ink, styles.css). */
const LANE = '0,0,0';
const INK = '#08070b';
const FONT = 'Archivo, system-ui, sans-serif';

/**
 * Waveform RGB des CDJ-3000 / rekordbox : une seule forme, une couleur par instant. Grave (subs, kick, basse)
 * en rouge, aigu en bleu-cyan, médium mêlé aux deux. Mélange ajusté sur les couleurs que des CDJ-3000 donnent
 * elles-mêmes (section PWV5) pour 5 morceaux, à partir des bandes calibrées d'Arielo (PWV7) : écart moyen
 * de 0,85 sur 7 par canal, contre 1,41 pour un simple grave = rouge, médium = vert, aigu = bleu.
 * Couleur à pleine intensité, comme sur la platine : la hauteur dit le volume, la couleur dit le contenu.
 */
const RGB_GAMMA = Array.from({ length: 256 }, (_, v) => Math.pow(v / 255, 1.313));
function cdjRgb(lo: number, mi: number, hi: number, level: number): [number, number, number] {
  const l = RGB_GAMMA[lo], m = RGB_GAMMA[mi], h = RGB_GAMMA[hi];
  const r = 1.696 * l;
  const g = 0.75 * m + 0.358 * h;
  const b = 1.477 * h + 0.325 * m;
  const k = (255 * level) / (Math.max(r, g, b) || 1);
  return [Math.round(r * k), Math.round(g * k), Math.round(b * k)];
}

/**
 * Waveform dessinée comme une forme lissée (tracés anticrénelés passant par les points), et non colonne de
 * pixels par colonne : avec 150 points par seconde (CDJ), une colonne couvre souvent 1 à 2 points, et le
 * calcul par colonne donnait des marches d'escalier et un scintillement au défilement (le regroupement
 * changeait d'une image à l'autre). Ici les points sont regroupés par paquets fixes (multiples de `step`
 * comptés depuis le début du morceau) : la forme glisse avec le morceau sans changer.
 * `splitMs` : avant cet instant, palette « jouée » (`past`, ou couleurs RGB atténuées).
 */
function envelope(
  ctx: CanvasRenderingContext2D,
  wf: DecodedWaveform,
  width: number,
  height: number,
  t0: number,
  msPerPx: number,
  pal: { live: Palette; past: Palette },
  splitMs: number,
  rgb: boolean,
): void {
  const n = wf.n;
  if (n <= 0 || msPerPx <= 0) return;
  const mid = height / 2;
  const msPerPoint = 1000 / wf.pps;
  const step = Math.max(1, Math.floor(msPerPx / msPerPoint));
  const gFirst = Math.max(0, Math.floor(t0 / msPerPoint / step) - 1);
  const gLast = Math.min(Math.ceil(n / step) - 1, Math.ceil((t0 + width * msPerPx) / msPerPoint / step) + 1);
  const count = gLast - gFirst + 1;
  if (count < 1) return;
  const xs = new Float32Array(count), lo = new Float32Array(count), mi = new Float32Array(count), hi = new Float32Array(count);
  const d = wf.data;
  for (let k = 0; k < count; k++) {
    const i0 = (gFirst + k) * step, i1 = Math.min(n, i0 + step);
    let a = 0, b = 0, c = 0;
    for (let i = i0; i < i1; i++) {
      const o = i * 3;
      if (d[o] > a) a = d[o];
      if (d[o + 1] > b) b = d[o + 1];
      if (d[o + 2] > c) c = d[o + 2];
    }
    lo[k] = a;
    mi[k] = b;
    hi[k] = c;
    xs[k] = (((i0 + i1) / 2) * msPerPoint - t0) / msPerPx;
  }
  const xSplit = (splitMs - t0) / msPerPx;

  if (rgb) {
    // une couleur par instant : un trapèze par intervalle entre deux points (léger recouvrement, sinon
    // l'anticrénelage laisse des fils clairs entre trapèzes)
    for (let k = 0; k < count - 1; k++) {
      const xa = xs[k], xb = xs[k + 1];
      if (xb < 0 || xa > width) continue;
      const pa = Math.max(lo[k], mi[k], hi[k]), pb = Math.max(lo[k + 1], mi[k + 1], hi[k + 1]);
      if (!pa && !pb) continue;
      const [r, g, bl] = cdjRgb(
        Math.round((lo[k] + lo[k + 1]) / 2),
        Math.round((mi[k] + mi[k + 1]) / 2),
        Math.round((hi[k] + hi[k + 1]) / 2),
        (xa + xb) / 2 < xSplit ? 0.35 : 1,
      );
      const ha = (pa / 255) * mid * 0.95, hb = (pb / 255) * mid * 0.95;
      ctx.fillStyle = `rgb(${r},${g},${bl})`;
      ctx.beginPath();
      ctx.moveTo(xa, mid - ha);
      ctx.lineTo(xb + 0.6, mid - hb);
      ctx.lineTo(xb + 0.6, mid + hb);
      ctx.lineTo(xa, mid + ha);
      ctx.closePath();
      ctx.fill();
    }
    return;
  }

  // trois bandes empilées : une forme symétrique par bande, découpée en partie jouée / à venir
  const shape = (h: (k: number) => number) => {
    ctx.beginPath();
    ctx.moveTo(xs[0], mid - h(0));
    for (let k = 1; k < count; k++) ctx.lineTo(xs[k], mid - h(k));
    for (let k = count - 1; k >= 0; k--) ctx.lineTo(xs[k], mid + h(k));
    ctx.closePath();
    ctx.fill();
  };
  const hLow = (k: number) => (Math.max(lo[k], mi[k], hi[k]) / 255) * mid * 0.95;
  const hMid = (k: number) => (mi[k] / 255) * mid * 0.8;
  const hHigh = (k: number) => (hi[k] / 255) * mid * 0.5;
  for (const [c, x0, x1] of [
    [pal.past, -1, xSplit],
    [pal.live, xSplit, width + 1],
  ] as [Palette, number, number][]) {
    if (x1 <= 0 || x0 >= width) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(Math.max(-1, x0), 0, Math.min(width + 1, x1) - Math.max(-1, x0), height);
    ctx.clip();
    ctx.fillStyle = c.low;
    shape(hLow);
    ctx.fillStyle = c.mid;
    shape(hMid);
    ctx.fillStyle = c.high;
    shape(hHigh);
    ctx.restore();
  }
}

function loopTag(ctx: CanvasRenderingContext2D, x: number, y: number, dpr: number, text: string, active: boolean): void {
  ctx.font = `650 ${Math.round(10 * dpr)}px ${FONT}`;
  const w = ctx.measureText(text).width + 8 * dpr;
  const h = 14 * dpr;
  ctx.fillStyle = active ? LOOP : 'rgba(164,139,255,0.35)';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 2 * dpr);
  ctx.fill();
  ctx.fillStyle = active ? INK : '#d8ceff';
  ctx.fillText(text, x + 4 * dpr, y + 10.5 * dpr);
}

/**
 * Vue détaillée : la forme est dessinée une fois dans deux images tampons (couleurs « jouée » et « à venir »)
 * trois fois plus larges que la vue, puis seulement décalées à chaque image ; on ne la redessine que quand la
 * vue sort du tampon (environ une fenêtre de lecture) ou que la taille, le zoom, le style ou les données
 * changent. Retracer des milliers de points par deck à chaque image faisait tomber l'interface web vers 30 fps.
 */
interface EnvelopeCache {
  wf: DecodedWaveform;
  key: string;
  startMs: number;
  endMs: number;
  past: HTMLCanvasElement;
  live: HTMLCanvasElement;
}
const envelopeCache = new WeakMap<HTMLCanvasElement, EnvelopeCache>();

/** Diagnostic (tests) : tampons redessinés, et dessins directs (sauts). */
export const waveStats = { rebuilds: 0, direct: 0 };
/** Par canvas : position de la vue à l'image précédente, et dernier instant où elle a sauté (geste en cours). */
const motion = new WeakMap<HTMLCanvasElement, { t0: number; jumpAt: number }>();
(window as unknown as { axisWaveStats: typeof waveStats }).axisWaveStats = waveStats;

function drawEnvelopeCached(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  wf: DecodedWaveform,
  W: number,
  H: number,
  t0: number,
  msPerPx: number,
  pal: { live: Palette; past: Palette },
  splitMs: number,
  rgb: boolean,
): void {
  const windowMs = W * msPerPx;
  const key = `${W}:${H}:${msPerPx.toFixed(6)}:${rgb}:${pal.live.low}:${pal.past.low}`;
  let c = envelopeCache.get(canvas);
  const now = performance.now();
  let m = motion.get(canvas);
  if (!m) motion.set(canvas, (m = { t0, jumpAt: -Infinity }));
  if (Math.abs(t0 - m.t0) > windowMs / 10) m.jumpAt = now;
  m.t0 = t0;
  if (!c || c.wf !== wf || c.key !== key || t0 < c.startMs || t0 + windowMs > c.endMs) {
    // vue qui saute d'une image à l'autre (geste sur la vue d'ensemble, recherche) : on la dessine telle
    // quelle, sans refaire les tampons, qui seraient sans doute à refaire aussitôt ; ils le sont quand la
    // position se pose (200 ms sans saut). Les refaire à chaque image d'un geste faisait ramer l'interface,
    // surtout sous Windows.
    if (c && c.wf === wf && c.key === key && now - m.jumpAt < 200) {
      waveStats.direct++;
      envelope(ctx, wf, W, H, t0, msPerPx, pal, splitMs, rgb);
      return;
    }
    const BW = W * 3;
    // départ calé sur un nombre entier de pixels depuis le début du morceau : d'un tampon à l'autre, les
    // points tombent aux mêmes positions et rien ne saute
    const startMs = Math.floor((t0 - windowMs) / msPerPx) * msPerPx;
    // tampons réutilisés tels quels quand la taille ne change pas (les redimensionner les réalloue)
    const make = (prev: HTMLCanvasElement | undefined) => {
      if (prev && prev.width === BW && prev.height === H) {
        prev.getContext('2d')!.clearRect(0, 0, BW, H);
        return prev;
      }
      const img = document.createElement('canvas');
      img.width = BW;
      img.height = H;
      return img;
    };
    waveStats.rebuilds++;
    const past = make(c?.past), live = make(c?.live);
    envelope(past.getContext('2d')!, wf, BW, H, startMs, msPerPx, pal, Infinity, rgb);
    envelope(live.getContext('2d')!, wf, BW, H, startMs, msPerPx, pal, -Infinity, rgb);
    c = { wf, key, startMs, endMs: startMs + BW * msPerPx, past, live };
    envelopeCache.set(canvas, c);
  }
  const x = (c.startMs - t0) / msPerPx;
  const xSplit = Math.max(0, Math.min(W, (splitMs - t0) / msPerPx));
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, xSplit, H);
  ctx.clip();
  ctx.drawImage(c.past, x, 0);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.rect(xSplit, 0, W - xSplit, H);
  ctx.clip();
  ctx.drawImage(c.live, x, 0);
  ctx.restore();
}

/** Images des vues d'ensemble, par waveform (libérées avec elle) puis par style et taille. */
const overviewCache = new WeakMap<DecodedWaveform, Map<string, HTMLCanvasElement>>();

export interface DrawOptions {
  style: WaveStyle;
  dpr: number;
}

/** Vue d'ensemble : image du morceau en cache, voile sur la partie jouée, boucle, tête de lecture. Les sections
 *  restent une fine ligne en dessous : l'analyse peut se tromper, la waveform ne doit rien affirmer à sa place. */
export function drawOverview(
  canvas: HTMLCanvasElement,
  deck: DeckState,
  wf: DecodedWaveform | null,
  analysis: TrackAnalysis | null,
  posMs: number,
  o: DrawOptions,
): void {
  const ctx = canvas.getContext('2d')!;
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const durationMs = deck.track?.durationMs ?? 0;
  if (!durationMs) return;
  const xOf = (t: number) => (t / durationMs) * W;
  const sections = analysis?.sections ?? [];
  const strip = Math.round(3 * o.dpr);
  const waveH = Math.max(1, H - strip - Math.round(2 * o.dpr));
  const pal = PALETTES[o.style] ?? PALETTES.violet;
  if (wf) {
    // image rangée avec les données dont elle est tirée : une waveform rechargée (analyse du player qui se
    // complète, nouvelle grille) donne une nouvelle image, au lieu de garder l'ancienne à moitié remplie
    const key = `${o.style}:${W}:${waveH}`;
    let byWave = overviewCache.get(wf);
    if (!byWave) overviewCache.set(wf, (byWave = new Map()));
    let img = byWave.get(key);
    if (!img) {
      img = document.createElement('canvas');
      img.width = W;
      img.height = waveH;
      envelope(img.getContext('2d')!, wf, W, waveH, 0, durationMs / W, pal, -Infinity, o.style === 'cdjrgb');
      if (byWave.size > 4) byWave.clear();
      byWave.set(key, img);
    }
    ctx.drawImage(img, 0, 0);
  }
  const px = xOf(posMs);
  ctx.fillStyle = `rgba(${LANE},0.68)`;
  ctx.fillRect(0, 0, px, waveH);
  for (const s of sections) {
    const x0 = xOf(s.startMs), x1 = xOf(s.endMs);
    ctx.fillStyle = SECTION_META[s.kind].color;
    ctx.globalAlpha = s.endMs < posMs ? 0.35 : 1;
    ctx.fillRect(x0, H - strip, Math.max(1, x1 - x0 - o.dpr), strip);
  }
  ctx.globalAlpha = 1;
  if (deck.loop) {
    const x0 = xOf(deck.loop.startMs), x1 = xOf(deck.loop.endMs);
    ctx.fillStyle = deck.looping ? 'rgba(164,139,255,0.45)' : 'rgba(164,139,255,0.16)';
    ctx.fillRect(x0, 0, Math.max(2, x1 - x0), waveH);
  }
  ctx.fillStyle = '#fff';
  ctx.fillRect(Math.round(px), 0, Math.max(2, Math.round(1.5 * o.dpr)), H);
}

/** Hauteur (px CSS) de la réglette des sections, en haut de la vue détaillée. */
const RULER = 17;

/**
 * Vue détaillée : fenêtre de `windowMs`, tête de lecture à la fraction `head` de la largeur. Les noms des
 * sections sont sur une réglette au-dessus de la waveform, qu'ils ne recouvrent donc jamais.
 */
export function drawDetail(
  canvas: HTMLCanvasElement,
  deck: DeckState,
  wf: DecodedWaveform | null,
  analysis: TrackAnalysis | null,
  posMs: number,
  windowMs: number,
  showGrid: boolean,
  head: number,
  o: DrawOptions,
): void {
  const ctx = canvas.getContext('2d')!;
  const W = canvas.width, H = canvas.height;
  const dpr = o.dpr;
  ctx.clearRect(0, 0, W, H);
  const msPerPx = windowMs / W;
  const t0 = posMs - windowMs * head;
  const xOf = (t: number) => (t - t0) / msPerPx;
  const ruler = Math.min(Math.round(RULER * dpr), Math.floor(H / 3));
  const waveH = H - ruler;
  const pal = PALETTES[o.style] ?? PALETTES.violet;

  const loop = deck.loop && deck.loop.endMs > t0 && deck.loop.startMs < t0 + windowMs ? deck.loop : null;
  if (loop) {
    ctx.fillStyle = deck.looping ? 'rgba(164,139,255,0.18)' : 'rgba(164,139,255,0.07)';
    ctx.fillRect(xOf(loop.startMs), ruler, xOf(loop.endMs) - xOf(loop.startMs), waveH);
  }

  if (wf) {
    if (showGrid && wf.beats.length) {
      // les vrais temps de la grille, trait marqué sur les temps 1 (débuts de mesure). On ne redécoupe pas les
      // mesures en 4 : la mesure fabriquée avant le premier temps 1 est incomplète, ses traits seraient serrés.
      const bars = new Set(wf.bars.map((b) => Math.round(b)));
      const isBar = (t: number) => bars.has(Math.round(t)) || bars.has(Math.round(t) - 1) || bars.has(Math.round(t) + 1);
      for (const b of wf.beats) {
        if (b < t0 || b > t0 + windowMs) continue;
        ctx.fillStyle = isBar(b) ? 'rgba(255,255,255,0.24)' : 'rgba(255,255,255,0.07)';
        ctx.fillRect(Math.round(xOf(b)), ruler, 1, waveH);
      }
    } else if (showGrid) {
      for (let i = 0; i < wf.bars.length; i++) {
        const b0 = wf.bars[i];
        const b1 = wf.bars[i + 1] ?? b0 + (b0 - (wf.bars[i - 1] ?? b0 - 2000));
        if (b1 < t0 || b0 > t0 + windowMs) continue;
        for (let k = 0; k < 4; k++) {
          const x = xOf(b0 + ((b1 - b0) * k) / 4);
          ctx.fillStyle = k === 0 ? 'rgba(255,255,255,0.24)' : 'rgba(255,255,255,0.07)';
          ctx.fillRect(Math.round(x), ruler, 1, waveH);
        }
      }
    }
    ctx.save();
    ctx.translate(0, ruler);
    drawEnvelopeCached(canvas, ctx, wf, W, waveH, t0, msPerPx, pal, posMs, o.style === 'cdjrgb');
    ctx.restore();
  }

  // réglette : la section en cours plus claire, les autres en sombre ; le nom reste visible à gauche tant
  // que la section est à l'écran
  if (analysis) {
    ctx.font = `600 ${Math.round(11 * dpr)}px ${FONT}`;
    ctx.textBaseline = 'middle';
    for (const s of analysis.sections) {
      if (s.endMs < t0 || s.startMs > t0 + windowMs) continue;
      const color = SECTION_META[s.kind].color;
      const xs = xOf(s.startMs);
      const x0 = Math.max(0, xs), x1 = Math.min(W, xOf(s.endMs));
      const now = s.startMs <= posMs && s.endMs > posMs;
      const past = s.endMs <= posMs;
      ctx.fillStyle = color;
      ctx.globalAlpha = now ? (deck.playing ? 0.5 : 0.3) : past ? 0.1 : 0.17;
      ctx.fillRect(x0, 0, Math.max(1, x1 - x0 - (x1 < W ? dpr : 0)), ruler - Math.round(dpr));
      ctx.globalAlpha = past ? 0.5 : 1;
      const text = sectionLabel(s, analysis);
      if (ctx.measureText(text).width + 10 * dpr < x1 - x0) {
        if (now) ctx.fillStyle = '#fff';
        ctx.fillText(text, x0 + 5 * dpr, ruler / 2);
      }
      if (xs >= 0) {
        ctx.fillStyle = color;
        ctx.globalAlpha = past ? 0.35 : 0.85;
        ctx.fillRect(xs, ruler - Math.round(dpr), Math.max(1, dpr), waveH + dpr);
      }
      ctx.globalAlpha = 1;
    }
    ctx.textBaseline = 'alphabetic';
  }
  if (loop) {
    const x0 = xOf(loop.startMs), x1 = xOf(loop.endMs);
    ctx.fillStyle = deck.looping ? LOOP : 'rgba(164,139,255,0.5)';
    ctx.fillRect(x0, ruler, 2 * dpr, waveH);
    ctx.fillRect(x1 - 2 * dpr, ruler, 2 * dpr, waveH);
    const beats = loop.beats;
    const label = T.deck.loop(!beats ? null : beats >= 4 ? T.common.bars(beats / 4) : T.common.beats(beats < 1 ? `1/${Math.round(1 / beats)}` : beats));
    loopTag(ctx, Math.max(4 * dpr, x0 + 5 * dpr), H - 18 * dpr, dpr, label, deck.looping);
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(Math.round(W * head) - Math.round(dpr), 0, Math.max(2, Math.round(2 * dpr)), H);
}

/** Position de la tête de lecture dans la vue détaillée, en fraction de la largeur (réglage Affichage). */
export const headFraction = (p: 'third' | 'center'): number => (p === 'center' ? 1 / 2 : 1 / 3);
