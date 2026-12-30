// Analyse de structure au temps près (v7).
//
// Entrée : UNIQUEMENT ce qu'une CDJ fournit (grille de temps rekordbox + waveform 3 bandes), pour que
// l'analyse soit la même en production (Pro DJ Link) et sur le banc d'essai. Aucun décodage audio ici.
//
// Par temps : grave (kick + basse), médium, aigu, normalisés sur le morceau. Puis :
//  1. Drops : mesures au grave plein ET brillantes, regroupées en régions ; un trou franc de grave coupe
//     la région (breakdown puis relance = nouveau drop). Région moins brillante que les drops = bridge.
//  2. Début exact au temps près : premier temps où le grave revient pour de bon. Motif "coup sur le 1,
//     trou sur le 2, drop sur le 3" = fake drop de deux temps.
//  3. Relances dans un drop, sur la phrase (8 mesures) : fake drop coup/trou, ou breakdown sur le trou.
//  4. Avant chaque drop : pre-drop (trou de grave, d'un temps à une mesure), fake drop (retour bref et
//     partiel du grave juste avant), build (changement de texture le plus net, calé sur 4 mesures avant
//     le drop, avec un éventuel deuxième palier), le reste en breakdown / bridge / intro.
//  5. Après le dernier drop : outro quand le grave disparaît pour de bon.

import type { Section, SectionKind } from '../../shared/types';
import type { Beat, Waveform } from '../media/types';

interface Seg {
  kind: SectionKind;
  a: number; // premier temps (inclus)
  b: number; // dernier temps (exclu)
}

const mean = (a: number[], i0: number, i1: number) => {
  let s = 0, n = 0;
  for (let i = Math.max(0, i0); i < Math.min(a.length, i1); i++) (s += a[i]), n++;
  return n ? s / n : 0;
};

function percentile(values: number[], p: number): number {
  const v = values.filter((x) => x > 0).sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : 1;
}

export interface BeatFeatures {
  /** début de chaque temps (ms), plus la fin du morceau */
  t: number[];
  B: number[];
  M: number[];
  H: number[];
  /** indice du premier temps de chaque mesure (la mesure k couvre [bars[k], bars[k+1])) */
  bars: number[];
}

/** Grave / médium / aigu par temps, normalisés (95e centile = 1). */
export function beatFeatures(beats: Beat[], durationMs: number, w: Waveform): BeatFeatures {
  const t = beats.map((b) => b.timeMs);
  const period = t.length > 1 ? (t[t.length - 1] - t[0]) / (t.length - 1) : 500;
  t.push(Math.min(durationMs, t[t.length - 1] + period));
  const band = (arr: Uint8Array) =>
    t.slice(0, -1).map((s, i) => {
      const i0 = Math.floor((s / 1000) * w.pps), i1 = Math.max(i0 + 1, Math.floor((t[i + 1] / 1000) * w.pps));
      let x = 0, n = 0;
      for (let k = i0; k < i1 && k < arr.length; k++) (x += arr[k]), n++;
      return n ? x / n : 0;
    });
  const norm = (v: number[]) => {
    const r = percentile(v, 0.95) || 1;
    return v.map((x) => Math.min(1.2, x / r));
  };
  // mesures : chaque premier temps ; les temps avant le premier downbeat forment une mesure partielle
  const bars: number[] = [];
  beats.forEach((b, i) => {
    if (b.beat === 1 || i === 0) bars.push(i);
  });
  return { t, B: norm(band(w.low)), M: norm(band(w.mid)), H: norm(band(w.high)), bars };
}

export function analyzeBeats(beats: Beat[], durationMs: number, w: Waveform): Section[] {
  if (beats.length < 64) return [];
  const f = beatFeatures(beats, durationMs, w);
  const { B, M, H, t } = f;
  const n = B.length;
  const bars = f.bars;
  const nb = bars.length;
  const bs = (k: number) => bars[Math.max(0, Math.min(nb, k))] ?? n; // premier temps de la mesure k
  const be = (k: number) => (k + 1 < nb ? bars[k + 1] : n); // fin (exclue) de la mesure k
  const barOf = (i: number) => {
    let k = 0;
    while (k + 1 < nb && bars[k + 1] <= i) k++;
    return k;
  };
  const bB = bars.map((_, k) => mean(B, bs(k), be(k)));
  const bH = bars.map((_, k) => mean(H, bs(k), be(k)));
  const bM = bars.map((_, k) => mean(M, bs(k), be(k)));
  // coup de grave le plus fort de la mesure : un drop frappe au maximum, un build reste en dessous
  const bMaxB = bars.map((_, k) => Math.max(...B.slice(bs(k), be(k))));
  // grave régulier : au moins 3 temps sur 4 avec du grave
  const bSteady = bars.map((_, k) => B.slice(bs(k), be(k)).filter((x) => x >= 0.35).length >= Math.min(3, be(k) - bs(k)));

  // ---- 1. régions de drop (en mesures) ----
  const dip = (k: number) => bB[k] < 0.35;
  // grave haché (une mesure pleine, une plus creuse) : seuil sur la moyenne de 3 mesures centrée
  const sB = bars.map((_, k) => mean(bB, k - 1, k + 2)), sH = bars.map((_, k) => mean(bH, k - 1, k + 2));
  // seuils relatifs au morceau : en EDM le drop domine tout (seuils fixes), en pop / funk le refrain
  // ne se détache que de peu du couplet : les seuils descendent avec le niveau des mesures les plus fortes
  const lvB = bars.map((_, k) => Math.max(bB[k], sB[k]));
  const lvS = bars.map((_, k) => 0.6 * lvB[k] + 0.4 * Math.max(bH[k], sH[k]));
  const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))] ?? 0;
  const thB = Math.min(0.6, 0.85 * q(lvB, 0.8)), thS = Math.min(0.66, 0.92 * q(lvS, 0.8));
  const dropBar = bars.map((_, k) => !dip(k) && bMaxB[k] >= 0.75 && lvB[k] >= thB && lvS[k] >= thS);
  // morceau à faible contraste (pop, funk) : basse syncopée, pas de fake drop façon EDM
  const lowContrast = thB < 0.6 || thS < 0.66;
  let regions: { a: number; b: number }[] = [];
  for (let k = 0; k < nb; k++) {
    if (!dropBar[k]) continue;
    const last = regions[regions.length - 1];
    // jusqu'à 2 mesures sous le seuil mais sans trou de grave (grave haché, fill) restent dans le drop
    const gap = last ? k - last.b : Infinity;
    let franc = false;
    for (let q = last?.b ?? k; q < k; q++) if (dip(q)) franc = true;
    if (last && gap <= 2 && !franc) last.b = k + 1;
    else regions.push({ a: k, b: k + 1 });
  }
  regions = regions.filter((r) => r.b - r.a >= 4);
  // saut net de brillance dans une région (intro DJ qui s'enchaîne sur le drop sans couper le grave,
  // drop qui s'enchaîne sur une outro batterie + basse) : deux régions
  regions = regions.flatMap((r) => {
    if (r.b - r.a < 16) return [r];
    let best = -1, bestRatio = 1.3;
    for (let c = r.a + 8; c <= r.b - 8; c += 4) {
      const lo = Math.min(mean(bH, c - 8, c), mean(bH, c, c + 8)), hi = Math.max(mean(bH, c - 8, c), mean(bH, c, c + 8));
      if (lo > 0 && hi / lo > bestRatio) {
        bestRatio = hi / lo;
        best = c;
      }
    }
    return best < 0 ? [r] : [{ a: r.a, b: best }, { a: best, b: r.b }];
  });
  // intro / outro "pour DJ" (kick + basse sans lead, house) : grave plein en tout début ou toute fin de
  // morceau, nettement moins brillant que le drop voisin
  let djOutro: number | null = null;
  {
    const h = (r: { a: number; b: number }) => mean(bH, r.a, r.b);
    if (regions.length > 1 && regions[0].a <= 2 && h(regions[0]) < 0.85 * h(regions[1])) regions.shift();
    const L = regions.length;
    if (L > 1 && regions[L - 1].b >= nb - 4 && h(regions[L - 1]) < 0.85 * h(regions[L - 2])) djOutro = bs(regions.pop()!.a);
  }
  if (!regions.length) return [];

  // région moins brillante que les vrais drops = bridge (batterie + basse sans lead)
  const regH = regions.map((r) => mean(bH, r.a, r.b));
  // bridge : juste après un drop et nettement moins brillant que lui, ou entre deux drops plus brillants
  // que lui (passage batterie + basse sans lead entre deux breakdowns / builds)
  const isBridge = regions.map(
    (r, i) =>
      i > 0 &&
      ((r.a - regions[i - 1].b <= 4 && regH[i] < 0.85 * regH[i - 1]) ||
        (i + 1 < regions.length && regH[i] < 0.85 * Math.min(regH[i - 1], regH[i + 1]))),
  );

  const segs: Seg[] = [];
  const push = (kind: SectionKind, a: number, b: number) => {
    if (b > a) segs.push({ kind, a, b });
  };

  /** Coup sur le temps i, trou sur i+1, grave plein à i+2. */
  const stabGap = (i: number) => !lowContrast && i + 2 < n && beats[i].beat === 1 && B[i] >= 0.3 && B[i + 1] < 0.2 && B[i + 2] >= 0.6;

  /** Premier temps du drop qui commence vers la mesure k (de la mesure k-1 à k+1). */
  const dropStart = (k: number): { fake: number | null; drop: number } => {
    for (let i = bs(k - 1); i < be(k + 1) && i < n; i++) {
      if (stabGap(i)) return { fake: i, drop: i + 2 };
      if (i >= bs(k) && B[i] >= 0.55 && mean(B, i, i + 4) >= 0.6) return { fake: null, drop: i };
    }
    return { fake: null, drop: bs(k) };
  };

  // fin exacte d'une région : premier temps sans grave de la mesure qui suit
  const regionEnd = (r: { b: number }) => {
    // mesure de fill (aigus au maximum) juste après : elle fait partie du drop, le breakdown commence après
    if (r.b < nb && bH[r.b] >= 0.8) return bs(r.b + 1);
    // premier temps où le grave retombe durablement (pas un simple trou d'un temps)
    for (let i = bs(r.b); i < be(r.b + 1) && i < n; i++) if (B[i] < 0.35 && mean(B, i, i + 4) < 0.5) return i;
    return bs(r.b);
  };

  /** La mesure k finit sur un fill (médium ou aigu au maximum sur les temps 3-4, en montée). */
  const fillEnd = (k: number) => {
    if (k < 0 || k >= nb || be(k) - bs(k) < 4) return false;
    const i = bs(k);
    const end = Math.max(mean(H, i + 2, i + 4), mean(M, i + 2, i + 4));
    const head = Math.max(mean(H, i, i + 2), mean(M, i, i + 2));
    return end >= 0.85 && end >= head + 0.05;
  };

  // ---- 2-3. drops (et bridges "groove") avec leurs relances ----
  interface DropSeg { a: number; fake: number | null; pre: number | null; b: number; bridge: boolean }
  const drops: DropSeg[] = regions.map((r, i) => {
    const s = isBridge[i] ? { fake: null, drop: bs(r.a) } : dropStart(r.a);
    const pre: number | null = null;
    return { a: s.drop, fake: s.fake, pre, b: Math.min(n, regionEnd(r)), bridge: isBridge[i] };
  });

  // ---- 4. zones entre les drops ----
  /** Pre-drop juste avant d : trou de grave (et souvent de tout) d'un temps à une mesure. */
  const predropStart = (d: number, lo: number): number => {
    let g = d;
    while (g - 1 >= lo && B[g - 1] < 0.3) g--;
    const len = d - g;
    // pas de trou de grave : la mesure d'avant peut finir sur un fill (pre-drop pop)
    if (len === 0) return bs(barOf(d)) === d && fillEnd(barOf(d) - 1) && bs(barOf(d) - 1) >= lo ? bs(barOf(d) - 1) : d;
    if (len <= 8) return g;
    // long creux : le pre-drop est la fin, là où médium et aigu se coupent aussi
    let q = d;
    while (q - 1 >= g && (M[q - 1] + H[q - 1]) / 2 < 0.35) q--;
    return q < d ? q : Math.max(g, d - 4);
  };

  /** Fake drop : retour bref et partiel du grave qui se termine juste avant g. */
  const fakeStart = (g: number, d: number, lo: number): number => {
    if (lowContrast) return g;
    if (g - 1 < lo || B[g - 1] < 0.3) return g;
    const from = Math.max(lo, g - 16);
    // fin du dernier creux d'au moins 3 temps (ou début de la zone)
    let start = from;
    let run = 0;
    for (let i = from; i < g; i++) {
      run = B[i] < 0.3 ? run + 1 : 0;
      if (run >= 3) start = i + 1;
    }
    // le sursaut doit suivre un creux (pas la simple continuité d'une zone qui a du grave)
    if (start === from && B[from] >= 0.3) return g;
    let s = start;
    while (s < g && B[s] < 0.45) s++;
    const burst = B.slice(s, g);
    if (burst.length < 2 || burst.filter((x) => x >= 0.45).length < 2 || Math.max(...burst) < 0.6) return g;
    // ... et retomber avant le drop (dans le pre-drop ou ses derniers temps)
    if (mean(B, d - 4, d) >= 0.45) return g;
    return s;
  };

  /** Build qui se termine en e avant un drop à la mesure D : début (et palier) sur un multiple de 4 mesures. */
  const build = (lo: number, e: number, D: number, first: boolean): number[] => {
    const loBar = barOf(lo) + (first ? 4 : 1);
    const eBar = barOf(Math.max(lo, e - 1));
    const v = (k0: number, k1: number) => [mean(bB, k0, k1), mean(bM, k0, k1), mean(bH, k0, k1)];
    const cands: { c: number; s: number }[] = [];
    for (let c = D - 4; c >= loBar; c -= 4) {
      if (c > eBar) continue;
      const before = v(Math.max(loBar - (first ? 4 : 1), c - 4), c), after = v(c, Math.min(c + 4, eBar + 1));
      const rise = after[1] - before[1] + (after[2] - before[2]);
      if (rise <= 0.05) continue;
      // l'arrivée (ou le départ) du grave compte autant que la montée du médium et de l'aigu
      cands.push({ c, s: rise + 1.5 * Math.abs(after[0] - before[0]) });
    }
    if (!cands.length) return [];
    const far = cands.filter((x) => x.c <= D - 8);
    const pool = (far.length ? far : cands).slice().sort((x, y) => y.s - x.s);
    const top = pool[0];
    if (top.s < 0.25) return [];
    // début : le premier changement net (un build peut monter par étapes, le plus fort n'est pas le premier)
    const start = pool.filter((x) => x.s >= 0.55 * top.s).sort((x, y) => x.c - y.c)[0];
    const out = [start.c];
    // palier : le plus fort changement après le début (dont 8 ou 4 mesures avant le drop)
    const stage = cands.filter((x) => x.c > start.c && x.s >= 0.15 && (x.c === top.c || x.c === D - 8 || x.c === D - 4)).sort((x, y) => y.s - x.s)[0];
    if (stage) out.push(stage.c);
    return out.sort((x, y) => x - y).map((c) => bs(c));
  };

  /** Zone calme : breakdown ou bridge (grave moyen et régulier), par plages de mesures. */
  const calm = (a: number, b: number, other: SectionKind) => {
    if (b <= a) return;
    const runs: { kind: SectionKind; a: number; b: number }[] = [];
    for (let k = barOf(a); k < nb && bs(k) < b; k++) {
      const steady = bB[k] >= 0.45 && bSteady[k];
      const kind: SectionKind = steady ? 'bridge' : other;
      const s = Math.max(a, bs(k)), e = Math.min(b, be(k));
      const last = runs[runs.length - 1];
      if (last && last.kind === kind) last.b = e;
      else runs.push({ kind, a: s, b: e });
    }
    // plages de moins de 2 mesures fondues dans la voisine
    for (let i = 0; i < runs.length; i++) {
      if (runs.length > 1 && runs[i].b - runs[i].a < 8) {
        const j = i > 0 ? i - 1 : i + 1;
        runs[j].a = Math.min(runs[j].a, runs[i].a);
        runs[j].b = Math.max(runs[j].b, runs[i].b);
        runs.splice(i, 1);
        i = -1;
      }
    }
    // pop / funk : la zone entre deux refrains est un seul bloc (couplet), avec le label majoritaire
    if (lowContrast && runs.length > 1) {
      const len = (k: SectionKind) => runs.filter((r) => r.kind === k).reduce((s, r) => s + r.b - r.a, 0);
      return push(len('bridge') >= len(other) ? 'bridge' : other, a, b);
    }
    for (const r of runs) push(r.kind, r.a, r.b);
  };

  /** Zone [lo, d) avant le drop commençant en d (ou son fake drop). */
  const before = (lo: number, d: number, first: boolean, toBridge = false) => {
    if (d <= lo) return;
    if (toBridge) return calm(lo, d, 'breakdown');
    if (!first && d - lo <= 4) return push('breakdown', lo, d);
    if (!first && d - lo <= 12) {
      // coupure brève dans un drop : breakdown, avec éventuellement un fake drop puis un pre-drop
      let g = predropStart(d, lo);
      if (!B.slice(lo, g).some((x) => x >= 0.45)) g = d;
      const fs = fakeStart(g, d, lo);
      push('breakdown', lo, fs);
      push('fakedrop', fs, g);
      push('predrop', g, d);
      return;
    }
    const g = predropStart(d, lo);
    const fs = fakeStart(g, d, lo);
    const D = barOf(d);
    const stages = build(lo, fs, D, first);
    const restEnd = stages.length ? stages[0] : fs;
    if (first) {
      // intro DJ (batterie + basse pendant au moins 8 mesures) puis plus de grave : breakdown avant le build
      let k = barOf(lo);
      while (k < nb && bs(k) < restEnd && bB[k] >= 0.45) k++;
      const cut = bs(k);
      if (k - barOf(lo) >= 8 && restEnd - cut >= 32) {
        push('intro', lo, cut);
        push('breakdown', cut, restEnd);
      } else push('intro', lo, restEnd);
    }
    else calm(lo, restEnd, 'breakdown');
    stages.forEach((s, i) => push('buildup', s, stages[i + 1] ?? fs));
    push('fakedrop', fs, g);
    push('predrop', g, d);
  };

  let cursor = 0;
  drops.forEach((dr, i) => {
    const start = dr.pre ?? dr.fake ?? dr.a;
    before(cursor, start, i === 0, dr.bridge);
    if (dr.pre !== null) push('predrop', dr.pre, dr.a);
    if (dr.fake !== null) push('fakedrop', dr.fake, dr.a);
    if (dr.bridge) {
      push('bridge', dr.a, dr.b);
      cursor = dr.b;
      return;
    }
    // relances sur la phrase : coup/trou sur le premier temps d'une phrase de 8 mesures
    const D = barOf(dr.a);
    let segStart = dr.a;
    for (let k = D + 8; bs(k) < dr.b - 4; k += 8) {
      const i = bs(k);
      if (stabGap(i) && Math.min(...B.slice(bs(k - 1) + 2, i)) < 0.3) {
        push('drop', segStart, i);
        push('fakedrop', i, i + 2);
        segStart = i + 2;
      }
    }
    push('drop', segStart, dr.b);
    cursor = dr.b;
  });

  // ---- 5. après le dernier drop ----
  if (cursor < n) {
    let o = nb;
    for (let k = barOf(cursor); k < nb; k++) {
      if (bs(k) < cursor) continue;
      if (bB[k] < 0.3 && mean(bB, k, k + 4) < 0.3 && t[bs(k)] > 0.6 * durationMs) {
        o = k;
        break;
      }
    }
    const os = Math.max(cursor, djOutro !== null && djOutro < bs(o) ? djOutro : bs(o));
    calm(cursor, Math.min(os, n), 'breakdown');
    push('outro', os, n);
    // pas de disparition du grave : une fin batterie + basse qui va jusqu'au bout est l'outro (DJ)
    const last = segs[segs.length - 1];
    if (os >= n && last && last.kind === 'bridge' && last.b >= n - 8 && t[last.a] > 0.6 * durationMs) last.kind = 'outro';
  }

  // ---- sections ----
  segs.sort((x, y) => x.a - y.a);
  const out: Section[] = [];
  for (const s of segs) {
    const a = Math.max(s.a, out.length ? beatIndexOf(out[out.length - 1].endMs) : 0);
    if (s.b <= a) continue;
    out.push({
      kind: s.kind,
      n: 0,
      startMs: Math.round(t[a]),
      endMs: Math.round(t[s.b] ?? durationMs),
      bars: Math.round((s.b - a) / 4),
      energy: Math.round(mean(B, a, s.b) * 100) / 100,
      confidence: 0.7,
    });
  }
  if (out.length) {
    out[0].startMs = Math.min(out[0].startMs, Math.round(t[0]));
    out[out.length - 1].endMs = Math.round(durationMs);
  }
  return out;

  function beatIndexOf(ms: number): number {
    let i = 0;
    while (i < n && t[i] < ms - 1) i++;
    return i;
  }
}
