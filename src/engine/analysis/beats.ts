// Détection de tempo et de beatgrid (tempo constant, musique électronique) à partir de la waveform 3 bandes.
//
// 1. enveloppe d'attaques : hausses d'énergie du grave (kick) + médium ;
// 2. pour chaque BPM candidat, on replie l'enveloppe sur la période : plus l'histogramme de phase
//    est "pointu", plus le tempo est juste (recherche grossière puis fine, préférence BPM entier) ;
// 3. la phase du pic donne le premier temps ; le premier temps de mesure est la position où le kick est
//    le plus appuyé et où les changements de texture tombent (vérifié contre Beat This!, 35/37).

import type { Beat, Waveform } from '../media/types';

/** Version de cet algorithme interne (secours quand Beat This! n'est pas disponible). */
export const INTERNAL_GRID_VERSION = 2;

const BINS = 48;

function onsets(w: Waveform): Float32Array {
  const n = w.low.length;
  const o = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    o[i] = Math.max(0, w.low[i] - w.low[i - 1]) + 0.5 * Math.max(0, w.mid[i] - w.mid[i - 1]);
  }
  return o;
}

/**
 * Netteté de l'histogramme de phase pour une période (en points) : pic / moyenne.
 * Chaque case est une MOYENNE (somme / nombre de points tombés dedans) : sans ça, une période entière
 * (120, 150, 180 BPM à 150 pts/s) remplit les cases inégalement et paraît artificiellement nette.
 */
function phaseScore(o: Float32Array, period: number): { score: number; phase: number } {
  const sums = new Float64Array(BINS);
  const counts = new Uint32Array(BINS);
  for (let i = 0; i < o.length; i++) {
    const bin = Math.floor(((i / period) % 1) * BINS);
    sums[bin] += o[i];
    counts[bin]++;
  }
  const hist = new Float64Array(BINS);
  for (let b = 0; b < BINS; b++) hist[b] = counts[b] ? sums[b] / counts[b] : 0;
  let sum = 0, best = 0, bestBin = 0;
  for (let b = 0; b < BINS; b++) {
    sum += hist[b];
    // lissage sur 3 cases
    const v = hist[(b + BINS - 1) % BINS] * 0.5 + hist[b] + hist[(b + 1) % BINS] * 0.5;
    if (v > best) {
      best = v;
      bestBin = b;
    }
  }
  const filled = counts.reduce((n, c) => n + (c ? 1 : 0), 0) || 1;
  return { score: sum ? best / (sum / filled) : 0, phase: (bestBin + 0.5) / BINS };
}

export interface TempoResult {
  bpm: number;
  firstBeatMs: number;
  confidence: number;
}

/**
 * Plage 100–200 BPM : la drum and bass sort à 170–180 et pas à 85–90 (moitié), la house / techno
 * à 120–135. Un morceau réellement à 85 BPM sortira à 170, comme le ferait rekordbox avec cette plage.
 */
export function detectTempo(w: Waveform, minBpm = 100, maxBpm = 200): TempoResult | null {
  const o = onsets(w);
  if (o.length < w.pps * 10) return null;
  const periodOf = (bpm: number) => (60 * w.pps) / bpm;
  // recherche large (y compris la moitié de la plage), puis repli par octave dans la plage :
  // un morceau dont la pulsation la plus nette est 87 BPM est à 174, pas à 130,5 (= 174 × 3/4)
  let best = { bpm: 0, score: 0 };
  for (let bpm = minBpm / 2; bpm <= maxBpm; bpm += 0.5) {
    const s = phaseScore(o, periodOf(bpm)).score;
    if (s > best.score) best = { bpm, score: s };
  }
  if (!best.bpm) return null;
  while (best.bpm < minBpm) best = { bpm: best.bpm * 2, score: phaseScore(o, periodOf(best.bpm * 2)).score };
  for (let bpm = best.bpm - 0.6; bpm <= best.bpm + 0.6; bpm += 0.01) {
    const s = phaseScore(o, periodOf(bpm)).score;
    if (s > best.score) best = { bpm, score: s };
  }
  // la plupart des morceaux électroniques ont un BPM entier
  const round = Math.round(best.bpm);
  if (Math.abs(round - best.bpm) < 0.2) {
    const s = phaseScore(o, periodOf(round)).score;
    if (s >= best.score * 0.95) best = { bpm: round, score: s };
  }
  const bpm = Math.round(best.bpm * 100) / 100;
  const { phase } = phaseScore(o, periodOf(bpm));
  const beatMs = 60000 / bpm;
  // le pic d'attaque est légèrement après le début du kick : on recule d'un demi-point
  const firstBeatMs = ((phase * beatMs - 500 / w.pps) % beatMs + beatMs) % beatMs;
  return { bpm, firstBeatMs, confidence: Math.min(1, (best.score - 1) / 4) };
}

/** Attaque du grave dans le premier quart de chaque temps (le kick), et énergie 3 bandes par temps. */
function beatFeatures(w: Waveform, times: number[], beatMs: number) {
  return times.map((t) => {
    const i0 = Math.floor((t / 1000) * w.pps), i1 = Math.floor(((t + beatMs) / 1000) * w.pps);
    const head = Math.floor(((t + beatMs * 0.25) / 1000) * w.pps);
    let low = 0, mid = 0, high = 0, att = 0;
    for (let i = Math.max(1, i0); i < i1 && i < w.low.length; i++) {
      low += w.low[i];
      mid += w.mid[i];
      high += w.high[i];
      if (i < head) att += Math.max(0, w.low[i] - w.low[i - 1]);
    }
    const L = Math.max(1, i1 - i0);
    return { bands: [low / L, mid / L, high / L], att };
  });
}

/**
 * Premier temps de mesure (indice 0..3 du premier temps de la grille).
 * Deux indices, choisis et vérifiés contre la grille Beat This! sur tout le corpus du banc (35/37) :
 *  - le kick le plus appuyé de la mesure tombe le plus souvent sur le 1 (attaque du grave par position) ;
 *  - les changements de texture (sections, relances) se font sur un 1 (écart entre les 4 et 8 temps
 *    d'avant et d'après, au-delà de la médiane, au carré).
 */
function detectDownbeat(w: Waveform, times: number[], beatMs: number): number {
  const { kick, c4, c8 } = downbeatCues(w, times, beatMs);
  const score = kick.map((x, i) => x + 0.4 * (c4[i] + c8[i]));
  return score.indexOf(Math.max(...score));
}

/** Indices du premier temps par position 0..3 (normalisés à 1), exportés pour le banc. */
export function downbeatCues(w: Waveform, times: number[], beatMs: number): { kick: number[]; c4: number[]; c8: number[] } {
  const f = beatFeatures(w, times, beatMs);
  const n = f.length;
  const norm = (v: number[]) => {
    const s = v.reduce((a, b) => a + b, 0) || 1;
    return v.map((x) => x / s);
  };
  const kick = [0, 0, 0, 0];
  f.forEach((x, j) => (kick[j % 4] += x.att));
  const changes = (W: number) => {
    const d: number[] = [];
    for (let j = W; j + W <= n; j++) {
      let s = 0;
      for (let b = 0; b < 3; b++) {
        let before = 0, after = 0;
        for (let k = 1; k <= W; k++) before += f[j - k].bands[b];
        for (let k = 0; k < W; k++) after += f[j + k].bands[b];
        s += Math.abs(after - before) / W;
      }
      d.push(s);
    }
    const med = [...d].sort((a, b) => a - b)[Math.floor(d.length / 2)] ?? 0;
    const v = [0, 0, 0, 0];
    d.forEach((s, i) => (v[(i + W) % 4] += Math.max(0, s - med) ** 2));
    return norm(v);
  };
  return { kick: norm(kick), c4: changes(4), c8: changes(8) };
}
/** Beatgrid complet avec le premier temps de mesure le plus probable. */
export function buildBeatGrid(w: Waveform, durationMs: number): { bpm: number; beats: Beat[] } | null {
  const t = detectTempo(w);
  if (!t) return null;
  const beatMs = 60000 / t.bpm;
  const times: number[] = [];
  for (let x = t.firstBeatMs; x < durationMs; x += beatMs) times.push(x);
  if (times.length < 8) return null;


  const downbeatPhase = detectDownbeat(w, times, beatMs);
  const beats: Beat[] = times.map((x, i) => ({
    beat: ((((i - downbeatPhase) % 4) + 4) % 4) + 1,
    bpm: t.bpm,
    timeMs: Math.round(x),
  }));
  return { bpm: t.bpm, beats };
}
