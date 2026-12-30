// Banc d'essai de l'analyse (exécuté dans une page Electron) : décodage, waveform 3 bandes, beatgrid,
// structure, puis image de diagnostic (waveform + grille + sections + courbes par mesure).

import { buildBeatGrid } from '../../engine/analysis/beats';
import { analyzeStructure, barTimes, barFeatures } from '../../engine/analysis/structure';
import type { Waveform } from '../../engine/media/types';
import type { Section } from '../../shared/types';
import { fmt, score } from './score';
import type { Beat, PhraseData } from '../../engine/media/types';

const medianBpm = (beats: Beat[]) => {
  const v = beats.map((b) => b.bpm).sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)] ?? 0;
};
import { fitGrid } from '../../engine/analysis/grid';
import { BT, logMelSpectrogram } from '../../shared/beatthis';
import { computeBands, decodeAudio, monoAt, PPS } from '../../web/bands';

const COLORS: Record<string, string> = {
  intro: '#8a8f98', breakdown: '#8b5cf6', buildup: '#22c55e', predrop: '#2dd4bf',
  drop: '#f97316', fakedrop: '#eab308', bridge: '#38bdf8', outro: '#64748b',
  rhythmicbuild: '#4ade80', dropbreak: '#fbbf24', groove: '#f472b6',
};

const enc = (a: Uint8Array) => {
  let s = '';
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Waveform + spectrogramme log-mel Beat This! d'un fichier. */
export async function extract(b64: string) {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  const audio = await decodeAudio(u.buffer);
  const bands = await computeBands(audio);
  const mel = logMelSpectrogram(await monoAt(audio, BT.sampleRate));
  return {
    pps: PPS,
    durationMs: audio.duration * 1000,
    low: enc(bands.low),
    mid: enc(bands.mid),
    high: enc(bands.high),
    melFrames: mel.frames,
    mel: enc(new Uint8Array(mel.data.buffer)),
  };
}

/** Analyse + image de diagnostic. `detected` : temps Beat This! ; `truth` : sections de référence. */
export function analyze(
  data: { pps: number; durationMs: number; low: string; mid: string; high: string },
  title: string,
  truth?: { kind: string; startMs: number }[],
  detected?: { beats: number[]; downbeats: number[] },
  anlz?: { beats: Beat[]; phrases: PhraseData | null; waveform: { pps: number; low: string; mid: string; high: string } | null; kind?: string },
) {
  const dec = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  const local: Waveform = { pps: data.pps, low: dec(data.low), mid: dec(data.mid), high: dec(data.high) };
  // données rekordbox (ANLZ) = données de production : prioritaires sur ce que l'audio local permet
  const w: Waveform = anlz?.waveform ? { pps: anlz.waveform.pps, low: dec(anlz.waveform.low), mid: dec(anlz.waveform.mid), high: dec(anlz.waveform.high) } : local;
  const fitted = !anlz?.beats.length && detected ? fitGrid(detected.beats, detected.downbeats, data.durationMs) : null;
  const grid = anlz?.beats.length
    ? { beats: anlz.beats, bpm: medianBpm(anlz.beats) }
    : fitted ?? buildBeatGrid(local, data.durationMs);
  const gridInfo = anlz
    ? `rekordbox : grille ${anlz.beats.length ? 'PQTZ' : '—'}, waveform ${anlz.waveform ? anlz.kind : 'audio local (!)'}, phrases ${anlz.phrases ? 'PSSI ' + anlz.phrases.mood : 'aucune'}`
    : fitted ? `Beat This!${fitted.constant ? '' : ' (tempo variable)'} écart ${fitted.rmsMs} ms` : 'ancien algorithme';
  const beats = grid?.beats ?? [];
  const bpm = grid?.bpm ?? 0;
  const phrases = anlz?.phrases ?? null;
  const sections: Section[] = analyzeStructure({ durationMs: data.durationMs, bpm, beats, waveform: w, phrases });
  // baseline à battre : phrases rekordbox brutes, sans la waveform
  const pssi: Section[] | null = phrases ? analyzeStructure({ durationMs: data.durationMs, bpm, beats, waveform: null, phrases }) : null;
  const bars = barTimes(beats, data.durationMs, bpm);
  const feats = barFeatures(bars, w);

  const W = 2000, H = 620, D = data.durationMs;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = '#050507';
  g.fillRect(0, 0, W, H);
  const x = (t: number) => (t / D) * W;
  g.font = '14px sans-serif';
  g.fillStyle = '#fff';
  g.fillText(`${title} — ${bpm} BPM (${gridInfo}) — ${fmt(D)}`, 8, 18);

  // waveform 3 bandes
  const top = 30, wh = 200, mid = top + wh / 2;
  for (let px = 0; px < W; px++) {
    const i0 = Math.floor(((px / W) * D / 1000) * w.pps), i1 = Math.floor((((px + 1) / W) * D / 1000) * w.pps);
    let lo = 0, mi = 0, hi = 0;
    for (let i = i0; i < Math.max(i1, i0 + 1) && i < w.low.length; i++) {
      lo = Math.max(lo, w.low[i]); mi = Math.max(mi, w.mid[i]); hi = Math.max(hi, w.high[i]);
    }
    const s = (v: number) => (v / 255) * (wh / 2);
    g.fillStyle = '#2a5bff'; g.fillRect(px, mid - s(lo), 1, 2 * s(lo));
    g.fillStyle = '#f59e0b'; g.fillRect(px, mid - s(mi) * 0.8, 1, 2 * s(mi) * 0.8);
    g.fillStyle = '#ffffff'; g.fillRect(px, mid - s(hi) * 0.5, 1, 2 * s(hi) * 0.5);
  }
  // grille : toutes les 8 mesures (numéro de mesure)
  g.font = '11px sans-serif';
  for (let b = 0; b < bars.length - 1; b++) {
    const xx = x(bars[b]);
    g.fillStyle = b % 8 === 0 ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.07)';
    g.fillRect(Math.round(xx), top, 1, wh);
    if (b % 16 === 0) {
      g.fillStyle = '#aaa';
      g.fillText(`${b}`, xx + 2, top + wh + 12);
    }
  }
  // sections détectées
  const strip = (secs: { kind: string; startMs: number; endMs?: number }[], y: number, label: string) => {
    g.fillStyle = '#888';
    g.fillText(label, 4, y + 14);
    secs.forEach((s, i) => {
      const end = s.endMs ?? secs[i + 1]?.startMs ?? D;
      g.fillStyle = COLORS[s.kind] ?? '#555';
      g.fillRect(x(s.startMs), y, Math.max(1, x(end) - x(s.startMs) - 1), 22);
      g.fillStyle = '#000';
      if (x(end) - x(s.startMs) > 40) g.fillText(s.kind, x(s.startMs) + 3, y + 15);
    });
  };
  strip(sections, top + wh + 18, '');
  if (truth) strip(truth, top + wh + 44, '');

  // courbes par mesure
  const ct = top + wh + 76, ch = 230;
  g.fillStyle = '#0c0c10';
  g.fillRect(0, ct, W, ch);
  const curves: [keyof (typeof feats)[number], string][] = [
    ['bass', '#2a5bff'], ['bright', '#f59e0b'], ['energy', '#ffffff'], ['kick', '#ef4444'],
  ];
  for (const [k, col] of curves) {
    g.strokeStyle = col;
    g.lineWidth = 1.5;
    g.beginPath();
    feats.forEach((f, i) => {
      const xx = x((bars[i] + bars[i + 1]) / 2);
      const yy = ct + ch - 8 - (f[k] as number) * (ch - 16);
      if (i === 0) g.moveTo(xx, yy);
      else g.lineTo(xx, yy);
    });
    g.stroke();
  }
  g.fillStyle = '#aaa';
  g.fillText('bleu=grave  orange=brillance  blanc=énergie  rouge=kick', 8, ct + 14);
  // axe temps
  for (let t = 0; t < D; t += 15000) {
    g.fillStyle = 'rgba(255,255,255,0.25)';
    g.fillRect(x(t), ct, 1, ch);
    g.fillStyle = '#ccc';
    g.fillText(fmt(t), x(t) + 2, H - 4);
  }
  return {
    score: truth ? score(sections, truth, beats.length ? beats.map((b) => b.timeMs) : bars) : null,
    pssiScore: truth && pssi ? score(pssi, truth, beats.length ? beats.map((b) => b.timeMs) : bars) : null,
    pssiSections: pssi ? pssi.map((s) => `${s.kind}@${fmt(s.startMs)}`).join('  ') : null,
    png: c.toDataURL('image/png'),
    bpm,
    gridInfo,
    firstBeats: beats.slice(0, 8).map((b) => `${b.beat}@${b.timeMs}`).join(' '),
    sections: sections.map((s) => `${s.kind}@${fmt(s.startMs)}(${(s.startMs / 1000).toFixed(1)}s)`).join('  '),
  };
}

Object.assign(window, { benchExtract: extract, benchAnalyze: analyze });
