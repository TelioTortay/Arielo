// Grille de temps à partir des temps détectés par Beat This! (code pur, utilisable partout).

import type { Beat } from '../media/types';

export interface FittedGrid {
  bpm: number;
  beats: Beat[];
  /** true = grille à tempo constant ; false = temps détectés tels quels (tempo variable). */
  constant: boolean;
  /** écart-type (ms) entre la grille constante et les temps détectés alignés. */
  rmsMs: number;
  /** part des temps détectés qui tombent sur la grille (à 35 ms près). */
  aligned: number;
}

/** Variation relative du tempo local au-delà de laquelle la grille suit le tempo (≈ 2 BPM à 125). */
export const VARIABLE_TEMPO = 0.015;
/** Même seuil quand la grille fixe tombe sur un tempo entier (production à tempo fixe probable). */
export const VARIABLE_TEMPO_INTEGER = 0.04;

/**
 * Variation relative du tempo local : tempo moyen par fenêtre de 32 temps (durée moyenne entre temps
 * successifs, temps manqués ou doublés écartés : insensible à un calage passager sur les contretemps),
 * écart entre les fenêtres hors extrêmes, rapporté au tempo médian. Électronique : < 0,8 % ; groupe sans
 * métronome : 3 à 15 %.
 */
export function tempoVariation(beatsS: number[]): number {
  const gaps = beatsS.slice(1).map((t, i) => t - beatsS[i]);
  if (gaps.length < 64) return 0;
  const med = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  const loc: number[] = [];
  for (let i = 0; i + 32 <= gaps.length; i += 16) {
    const g = gaps.slice(i, i + 32).filter((x) => x > med * 0.8 && x < med * 1.25);
    if (g.length < 24) continue;
    loc.push(60 / (g.reduce((a, b) => a + b, 0) / g.length));
  }
  if (loc.length < 4) return 0;
  loc.sort((a, b) => a - b);
  // la fenêtre extrême de chaque côté est écartée : un accident isolé ne fait pas un tempo variable
  return (loc[loc.length - 2] - loc[1]) / loc[Math.floor(loc.length / 2)];
}

/**
 * Écart d'une grille aux temps détectés (s) : écart médian au temps de grille le plus proche par fenêtre de
 * 15 s, puis 80e centile des fenêtres (les pires passages comptent, un accident isolé non).
 */
function gridMisfit(beatsS: number[], grid: number[], durationMs: number): number {
  if (!grid.length) return Infinity;
  const res: number[][] = [];
  let j = 0;
  for (const t of beatsS) {
    while (j + 1 < grid.length && Math.abs(grid[j + 1] - t) <= Math.abs(grid[j] - t)) j++;
    const w = Math.floor((t * 1000) / 15000);
    (res[w] ??= []).push(Math.abs(t - grid[j]));
  }
  const meds = res.filter((w) => w && w.length >= 6).map((w) => w.sort((x, y) => x - y)[Math.floor(w.length / 2)]);
  if (!meds.length || durationMs <= 0) return 0;
  meds.sort((x, y) => x - y);
  return meds[Math.floor(meds.length * 0.8)];
}

/**
 * Temps d'une grille à tempo variable : on numérote les temps détectés (un temps manqué saute un numéro,
 * un temps doublé est écarté), puis on lisse la courbe numéro -> instant par régression linéaire locale
 * robuste (±12 temps, pondération tricube, 2e passe sans les écarts > 70 ms). Prolongée au tempo des bords
 * jusqu'au début et à la fin du morceau.
 */
function smoothBeats(beatsS: number[], period: number, durationS: number): number[] {
  // numérotation
  const pts: { k: number; t: number }[] = [{ k: 0, t: beatsS[0] }];
  let localP = period;
  const recent: number[] = [];
  for (let i = 1; i < beatsS.length; i++) {
    const gap = beatsS[i] - pts[pts.length - 1].t;
    const n = Math.round(gap / localP);
    if (n < 1) continue;
    pts.push({ k: pts[pts.length - 1].k + n, t: beatsS[i] });
    if (n <= 2) {
      recent.push(gap / n);
      if (recent.length > 8) recent.shift();
      localP = [...recent].sort((x, y) => x - y)[Math.floor(recent.length / 2)];
    }
  }
  const kMax = pts[pts.length - 1].k;
  const fit = (k: number, W: number, excl: (p: { k: number; t: number }) => boolean) => {
    let sw = 0, sk = 0, st = 0, skk = 0, skt = 0;
    for (const p of pts) {
      const d = Math.abs(p.k - k);
      if (d > W || excl(p)) continue;
      const w = (1 - (d / (W + 1)) ** 3) ** 3;
      sw += w; sk += w * p.k; st += w * p.t; skk += w * p.k * p.k; skt += w * p.k * p.t;
    }
    const den = sw * skk - sk * sk;
    if (sw < 4 || Math.abs(den) < 1e-9) return null;
    const slope = (sw * skt - sk * st) / den;
    return { slope, at: (st - slope * sk) / sw + slope * k };
  };
  const curve: number[] = [];
  const slopes: number[] = [];
  for (let k = 0; k <= kMax; k++) {
    let W = 12;
    let f = fit(k, W, () => false);
    while (!f && W < 64) f = fit(k, (W *= 2), () => false);
    if (!f) return beatsS;
    const first = f;
    const robust = fit(k, W, (p) => Math.abs(p.t - (first.at + first.slope * (p.k - k))) > 0.07);
    const r = robust ?? first;
    curve.push(r.at);
    slopes.push(r.slope);
  }
  // garde-fou : une régression avec peu de temps (bord, passage sans temps détectés) peut donner une pente
  // aberrante. Chaque intervalle reste dans 0,7–1,4 fois la période globale (la courbe reste croissante).
  const lo = period * 0.7, hi = period * 1.4;
  const clampP = (x: number) => Math.min(hi, Math.max(lo, x));
  for (let k = 0; k < slopes.length; k++) slopes[k] = clampP(slopes[k]);
  for (let k = 1; k < curve.length; k++) {
    const d = curve[k] - curve[k - 1];
    if (d < lo || d > hi) curve[k] = curve[k - 1] + slopes[k];
  }
  // prolongement au tempo des bords
  const head: number[] = [];
  for (let t = curve[0] - slopes[0]; t >= -slopes[0] / 2; t -= slopes[0]) head.unshift(t);
  const tail: number[] = [];
  const last = slopes[slopes.length - 1];
  for (let t = curve[curve.length - 1] + last; t < durationS; t += last) tail.push(t);
  return [...head, ...curve, ...tail];
}

/**
 * Grille de temps à partir des temps détectés. Les morceaux électroniques ont un tempo constant :
 * une droite ajustée (moindres carrés robustes) donne une grille propre, comme rekordbox. Si les temps
 * s'en écartent trop (tempo variable, enregistrement live), on garde les temps détectés.
 */
export function fitGrid(beatsS: number[], downbeatsS: number[], durationMs: number): FittedGrid | null {
  if (beatsS.length < 16) return null;
  const ibis = beatsS.slice(1).map((t, i) => t - beatsS[i]).sort((a, b) => a - b);
  const med = ibis[Math.floor(ibis.length / 2)];
  // les temps sont quantifiés à 20 ms (50 images/s) : la MOYENNE des intervalles proches de la médiane
  // (mélange de 17 et 18 images, par exemple) donne la vraie période, pas la médiane
  const near = ibis.filter((x) => Math.abs(x - med) < 0.12 * med);
  const period = near.reduce((s, x) => s + x, 0) / near.length;
  // repli d'octave dans 100–200 BPM (drum and bass à 170–180, pas à 85–90)
  let factor = 1;
  while (60 / (period / factor) < 100) factor *= 2;
  while (60 / (period / factor) >= 200) factor /= 2;
  // Cohérence de phase : pour une période P, chaque temps donne un angle 2π·t/P ; si le tempo est juste,
  // les angles des vrais temps coïncident et la longueur moyenne du vecteur résultant R approche 1.
  // Mesure globale (aucune dérive) et robuste (les temps parasites ajoutent du bruit sans biais).
  const coherence = (P: number) => {
    let c = 0, s = 0;
    for (const t of beatsS) {
      const ang = (2 * Math.PI * t) / P;
      c += Math.cos(ang);
      s += Math.sin(ang);
    }
    return { R: Math.hypot(c, s) / beatsS.length, phase: Math.atan2(s, c) };
  };
  let best = { P: period, R: -1, phase: 0 };
  for (let P = period * 0.97; P <= period * 1.03; P += period * 0.0002) {
    const c = coherence(P);
    if (c.R > best.R) best = { P, R: c.R, phase: c.phase };
  }
  // cohérence faible (temps hésitants, swing) : recherche large 0,3–0,9 s, période la plus cohérente
  if (best.R < 0.5) {
    for (let P = 0.3; P <= 0.9; P += 0.0005) {
      const c = coherence(P);
      if (c.R > best.R * 1.15) best = { P, R: c.R, phase: c.phase };
    }
    factor = 1;
    while (60 / (best.P / factor) < 100) factor *= 2;
    while (60 / (best.P / factor) >= 200) factor /= 2;
  }
  for (let P = best.P - period * 0.0002; P <= best.P + period * 0.0002; P += period * 0.000005) {
    const c = coherence(P);
    if (c.R > best.R) best = { P, R: c.R, phase: c.phase };
  }
  let b = best.P;
  let a = ((best.phase / (2 * Math.PI)) * b + b) % b;
  // affinage par moindres carrés sur les temps alignés (indices exacts désormais : la période est juste)
  for (let pass = 0; pass < 2; pass++) {
    let n = 0, sk = 0, st = 0, skk = 0, skt = 0;
    for (const t of beatsS) {
      const k = Math.round((t - a) / b);
      if (Math.abs(t - (a + b * k)) > 0.035) continue;
      n++; sk += k; st += t; skk += k * k; skt += k * t;
    }
    const den = n * skk - sk * sk;
    if (n < 8 || !den) break;
    b = (n * skt - sk * st) / den;
    a = (st - b * sk) / n;
  }
  // BPM entier si l'écart est infime : la plupart des morceaux électroniques sont produits à tempo entier
  let bpm = (60 / b) * factor;
  const round = Math.round(bpm);
  const integerBpm = Math.abs(bpm - round) < 0.04;
  if (integerBpm) {
    bpm = round;
    b = (60 / bpm) * factor;
    const ks = beatsS.map((t) => Math.round((t - a) / b));
    const inl = beatsS.filter((t, i) => Math.abs(t - (a + b * ks[i])) < 0.035);
    if (inl.length) a = inl.reduce((s, t, i) => s + (t - b * Math.round((t - a) / b)), 0) / inl.length;
  }
  const resid = beatsS.map((t) => t - (a + b * Math.round((t - a) / b)));
  const inl = resid.filter((r) => Math.abs(r) < 0.035);
  // écart des temps alignés (les temps parasites sont comptés à part, dans la part d'alignés)
  const rmsMs = Math.sqrt(inl.reduce((s, r) => s + r * r, 0) / Math.max(1, inl.length)) * 1000;
  const inlierShare = inl.length / resid.length;
  // musique électronique : le tempo est constant dès qu'une part notable des temps détectés tombe sur la
  // grille (à 35 ms près) — les autres sont des temps parasites (passages sans batterie, hésitations du
  // modèle). Un vrai tempo variable (enregistrement live) s'aligne à moins de 20 % sur toute grille fixe.
  // Mais une part alignée ne suffit pas : un groupe sans métronome qui accélère lentement (September,
  // 122 -> 128 BPM) aligne tout son milieu sur une grille fixe. On mesure donc aussi le tempo local.
  const step = b / factor; // période en secondes, après repli d'octave
  const constTimes = () => {
    const out: number[] = [];
    let k = Math.ceil((0 - a) / step);
    for (let t = a + k * step; t * 1000 < durationMs; k++, t = a + k * step) if (t >= 0) out.push(t);
    return out;
  };
  // tempo variable : courbe de tempo lissée à partir des temps détectés, puis repli d'octave
  const varTimes = () => {
    const smooth = smoothBeats(beatsS, b, durationMs / 1000);
    const out: number[] = [];
    const keepEvery = factor < 1 ? Math.round(1 / factor) : 1;
    smooth.forEach((t, i) => {
      if (i % keepEvery) return;
      out.push(t);
      const next = smooth[i + 1];
      if (next !== undefined) for (let f = 1; f < factor; f++) out.push(t + ((next - t) * f) / factor);
    });
    return out.filter((t) => t >= 0 && t * 1000 < durationMs);
  };
  let constant = inlierShare >= 0.25;
  let times = constant ? constTimes() : varTimes();
  // Tempo local variable avec une part alignée : on ne suit le tempo que si la grille variable colle
  // nettement mieux aux temps détectés (sinon un morceau électronique aux temps hésitants basculerait).
  // Tempo entier : signature d'une production à tempo fixe (électronique, pop au métronome) ; les hésitations
  // de Beat This! y font varier le tempo local de 2-3 %, un groupe sans métronome tombe rarement pile.
  if (constant && tempoVariation(beatsS) >= (integerBpm ? VARIABLE_TEMPO_INTEGER : VARIABLE_TEMPO)) {
    const v = varTimes();
    const sc = gridMisfit(beatsS, times, durationMs), sv = gridMisfit(beatsS, v, durationMs);
    if (sc > 0.025 && sv < sc * 0.6) {
      constant = false;
      times = v;
    }
  }
  let localBpm: number[] | null = null;
  if (!constant) {
    // tempo local de chaque temps : jusqu'au temps suivant (le dernier reprend l'intervalle précédent)
    localBpm = times.map((_, i) => {
      const j = Math.max(0, Math.min(i, times.length - 2));
      return 60 / (times[j + 1] - times[j] || step);
    });
    const sorted = [...localBpm].sort((x, y) => x - y);
    bpm = sorted[Math.floor(sorted.length / 2)] ?? 60 / step;
  }
  if (times.length < 8) return null;

  // premier temps de mesure : vote des premiers temps détectés (position modulo 4 sur la grille)
  const votes = [0, 0, 0, 0];
  for (const d of downbeatsS) {
    let best = 0, dist = Infinity;
    for (let i = 0; i < times.length; i++) {
      const x = Math.abs(times[i] - d);
      if (x < dist) {
        dist = x;
        best = i;
      } else if (times[i] > d) break;
    }
    if (dist < step / 2) votes[best % 4]++;
  }
  const phase = votes.indexOf(Math.max(...votes));
  const beats: Beat[] = times.map((t, i) => ({
    beat: ((((i - phase) % 4) + 4) % 4) + 1,
    bpm: Math.round((localBpm ? localBpm[i] : bpm) * 100) / 100,
    timeMs: Math.round(t * 1000),
  }));
  return { bpm: Math.round(bpm * 100) / 100, beats, constant, rmsMs: Math.round(rmsMs * 10) / 10, aligned: Math.round(inlierShare * 100) / 100 };
}
