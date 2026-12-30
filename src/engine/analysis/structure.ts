// Analyse de structure v2 : intro, breakdown, buildup, pre-drop, drop, fake drop, bridge, outro.
//
// Entrées : waveform 3 bandes (grave / médium / aigu), beatgrid, phrases rekordbox (optionnelles).
//
// 1. Par mesure : "drive" (grave + attaques du grave = kick et basse) et "brillance" (médium + aigu).
// 2. Drops = plus forts sauts de drive vers un niveau de drop, à la mesure près (pas de seuil fixe
//    mesure par mesure, qui découpe la drum and bass en morceaux). Un drop dure tant que le drive ne
//    retombe pas pendant au moins 4 mesures : les creux et fills de 1 à 3 mesures restent dans le drop.
// 3. Avant chaque drop : le build commence au point le plus bas de la zone, sur une longueur musicale
//    (4, 8, 12, 16, 24 ou 32 mesures avant le drop) ; ce qui précède est le breakdown (ou l'intro).
// 4. Fake drop : drop de moins de 4 mesures suivi d'un autre drop. Outro : après le dernier drop,
//    ou fin de dernier drop qui perd sa brillance (outro "batterie seule" des morceaux DJ).
// 5. Pre-drop : trou d'énergie juste avant l'impact (dernière mesure, demi-mesure ou dernier temps).

import type { Section, SectionKind, SectionMark } from '../../shared/types';
import type { Beat, PhraseData, PhraseKind, Waveform } from '../media/types';
import { analyzeBeats } from './beatstructure';

// 10 : bandes rekordbox (PWV7) dans le bon ordre et converties à l'échelle Arielo -> analyses CDJ à refaire
export const ANALYSIS_VERSION = 10;

export interface StructureInput {
  durationMs: number;
  bpm: number;
  beats: Beat[];
  waveform: Waveform | null;
  phrases: PhraseData | null;
}

interface Bar {
  t0: number;
  t1: number;
  bass: number;
  bright: number;
  energy: number;
  kick: number;
}

interface Part {
  kind: SectionKind;
  a: number; // première mesure (incluse)
  b: number; // dernière mesure (exclue)
  confidence: number;
}

/** Temps (ms) des débuts de mesure, plus la fin du morceau. */
export function barTimes(beats: Beat[], durationMs: number, bpm: number): number[] {
  let starts: number[] = [];
  if (beats.length >= 8) {
    starts = beats.filter((b) => b.beat === 1).map((b) => b.timeMs);
    if (starts.length < 2) starts = beats.filter((_, i) => i % 4 === 0).map((b) => b.timeMs);
    if (starts[0] > 0) {
      // compléter avant le premier downbeat
      const len = starts[1] - starts[0];
      while (starts[0] - len > -len / 2) starts.unshift(Math.max(0, starts[0] - len));
    }
  } else {
    const len = (4 * 60000) / (bpm || 128);
    for (let t = 0; t < durationMs; t += len) starts.push(t);
  }
  starts = starts.filter((t) => t < durationMs);
  starts.push(durationMs);
  return starts;
}

function percentile(values: number[], p: number): number {
  const v = values.filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return 1;
  return v[Math.min(v.length - 1, Math.floor(p * v.length))] || 1;
}

function bandEnergy(w: Waveform, t0: number, t1: number) {
  const i0 = Math.max(0, Math.floor((t0 / 1000) * w.pps)), i1 = Math.min(w.low.length, Math.ceil((t1 / 1000) * w.pps));
  let low = 0, mid = 0, high = 0, att = 0;
  for (let i = i0; i < i1; i++) {
    low += w.low[i];
    mid += w.mid[i];
    high += w.high[i];
    if (i > 0) att += Math.max(0, w.low[i] - w.low[i - 1]);
  }
  const n = Math.max(1, i1 - i0);
  return { low: low / n, mid: mid / n, high: high / n, att: att / n };
}

function total(e: { low: number; mid: number; high: number }): number {
  return 0.5 * e.low + 0.3 * e.mid + 0.2 * e.high;
}

function computeBars(times: number[], w: Waveform): Bar[] {
  const raw = [];
  for (let i = 0; i + 1 < times.length; i++) {
    const e = bandEnergy(w, times[i], times[i + 1]);
    raw.push({ t0: times[i], t1: times[i + 1], low: e.low, bright: (e.mid + e.high) / 2, total: total(e), att: e.att });
  }
  const pLow = percentile(raw.map((r) => r.low), 0.95);
  const pBright = percentile(raw.map((r) => r.bright), 0.95);
  const pTotal = percentile(raw.map((r) => r.total), 0.95);
  const pAtt = percentile(raw.map((r) => r.att), 0.95);
  return raw.map((r) => ({
    t0: r.t0,
    t1: r.t1,
    bass: Math.min(1, r.low / pLow),
    bright: Math.min(1, r.bright / pBright),
    energy: Math.min(1, r.total / pTotal),
    kick: Math.min(1, r.att / pAtt),
  }));
}

/** Caractéristiques par mesure, normalisées 0..1 (pour le diagnostic). */
export function barFeatures(times: number[], w: Waveform): { bass: number; bright: number; energy: number; kick: number }[] {
  return computeBars(times, w).map(({ bass, bright, energy, kick }) => ({ bass, bright, energy, kick }));
}

const mean = (a: number[], i0: number, i1: number) => {
  i0 = Math.max(0, i0);
  i1 = Math.min(a.length, i1);
  if (i1 <= i0) return 0;
  let s = 0;
  for (let i = i0; i < i1; i++) s += a[i];
  return s / (i1 - i0);
};

const median = (a: number[], i0: number, i1: number) => {
  const v = a.slice(Math.max(0, i0), Math.min(a.length, i1)).sort((x, y) => x - y);
  return v.length ? v[Math.floor(v.length / 2)] : 0;
};

/**
 * Lissage 1-2-1 sur 3 mesures. Pas une médiane : en drum and bass beaucoup de passages alternent une
 * mesure forte et une faible ; la médiane laisse passer l'alternance, la moyenne pondérée la gomme
 * (a, b, a -> (a + b) / 2) et divise par deux un pic isolé.
 */
const smooth3 = (a: number[]) => a.map((v, i) => (a[Math.max(0, i - 1)] + 2 * v + a[Math.min(a.length - 1, i + 1)]) / 4);

/**
 * Détection des drops sur le niveau combiné (grave + attaques + brillance).
 * Un impact doit atteindre le niveau de crête du morceau : la montée d'un build (où grave et kick
 * reviennent déjà, typique en drum and bass) n'y arrive pas, le vrai drop si. Renvoie des régions [a, b).
 */
function findDrops(level: number[], rawLevel: number[], rawBright: number[]): { a: number; b: number; jump: number }[] {
  const n = level.length;
  // moyennes (pas médianes) sur 4 et 8 mesures : les drops de drum and bass alternent souvent une mesure
  // pleine et une plus creuse ; sur 8 mesures le contraste avec le build ressort quand même
  const after4 = (i: number) => mean(rawLevel, i, i + 4);
  const high = percentile(rawLevel.map((_, i) => after4(i)), 0.9);
  // un drop a AUSSI de la brillance (lead, synthés) : batterie + basse seules = groove, pas drop
  const brightHigh = percentile(rawBright.map((_, i) => mean(rawBright, i, i + 4)), 0.9);
  const cands: { i: number; jump: number }[] = [];
  for (let i = 2; i < n - 1; i++) {
    const j4 = after4(i) - mean(rawLevel, i - 4, i);
    const j8 = i + 8 <= n ? mean(rawLevel, i, i + 8) - mean(rawLevel, i - 8, i) : -1;
    const jump = Math.max(j4, j8);
    const after = Math.max(after4(i), i + 8 <= n ? mean(rawLevel, i, i + 8) : 0);
    const brightAfter = Math.max(mean(rawBright, i, i + 4), i + 8 <= n ? mean(rawBright, i, i + 8) : 0);
    if (jump >= 0.17 && after >= 0.75 * high && brightAfter >= 0.68 * brightHigh) cands.push({ i, jump });
  }
  // suppression des non-maxima (±6 mesures), puis impact exact, de 3 mesures avant à 8 mesures après le
  // premier franchissement : un build avec batterie franchit déjà le seuil, le vrai drop vient au bout de
  // la montée, souvent juste après un trou (pre-drop). Score = bond d'une mesure à l'autre + contraste
  // entre les 4 mesures d'avant et d'après.
  cands.sort((x, y) => y.jump - x.jump);
  const impacts: { i: number; jump: number }[] = [];
  for (const c of cands) {
    if (impacts.some((p) => Math.abs(p.i - c.i) <= 6)) continue;
    const scores: { j: number; s: number }[] = [];
    for (let j = Math.max(1, c.i - 3); j <= Math.min(n - 1, c.i + 8); j++) {
      scores.push({ j, s: rawLevel[j] - rawLevel[j - 1] + 0.5 * (median(rawLevel, j, j + 4) - median(rawLevel, j - 4, j)) });
    }
    // à quasi-égalité (drops qui alternent mesure pleine / creuse), le premier impact entendu
    const top = Math.max(...scores.map((x) => x.s));
    const best = scores.find((x) => x.s >= top * 0.92)?.j ?? c.i;
    if (impacts.some((p) => Math.abs(p.i - best) <= 6)) continue;
    impacts.push({ i: best, jump: c.jump });
  }
  impacts.sort((x, y) => x.i - y.i);

  // étendue de chaque drop : il s'arrête quand les 8 mesures suivantes tombent en moyenne sous 78 % de
  // son niveau (break de drum and bass qui garde sa batterie) ou sur une chute franche de 3 mesures.
  // Les creux brefs (fills, coupures de 1 à 3 mesures) restent dans le drop.
  const regions: { a: number; b: number; jump: number }[] = [];
  for (let k = 0; k < impacts.length; k++) {
    const { i, jump } = impacts[k];
    if (regions.length && i < regions[regions.length - 1].b) continue; // ré-impact après un petit creux
    const next = impacts[k + 1]?.i ?? n;
    // niveau de référence : sur 4 mesures pour qu'un sursaut bref (fake drop) ait sa propre référence
    const ref = Math.max(mean(rawLevel, i, i + 4), mean(rawLevel, i, i + 8));
    let end = next;
    for (let j = i + 1; j < next; j++) {
      const run = Math.min(3, n - j);
      let sharp = run > 0;
      for (let r = 0; r < run; r++) if (rawLevel[j + r] >= 0.65 * ref) sharp = false;
      const soft = j >= i + 2 && j + 8 <= next && mean(rawLevel, j, j + 8) < 0.78 * ref;
      if (sharp || soft) {
        // fin exacte : la plus forte chute d'une mesure à l'autre (la moyenne sur 8 mesures
        // déclenche avant la vraie frontière : on cherche jusqu'à 8 mesures plus loin)
        let best = j, bestFall = -Infinity;
        for (let q = Math.max(i + 1, j - 1); q <= Math.min(next - 1, j + (sharp ? 1 : 8)); q++) {
          const fall = rawLevel[q - 1] - rawLevel[q];
          if (fall > bestFall) {
            bestFall = fall;
            best = q;
          }
        }
        end = best;
        break;
      }
    }
    regions.push({ a: i, b: Math.max(i + 1, end), jump });
  }
  return regions;
}

/** Début du build avant un drop en `d` : point le plus bas, sur une longueur musicale. */
function buildStart(level: number[], a: number, d: number): { c: number; rise: number } | null {
  // la dernière mesure avant le drop contient souvent le trou du pre-drop : on l'ignore
  const e = d - 1;
  if (e - a < 3) return null;
  const peak = Math.max(...level.slice(Math.max(a, e - 3), e));
  // plancher mesuré sur la zone où un build peut commencer (32 mesures au plus avant le drop) :
  // un début d'intro quasi muet ne doit pas faire démarrer le build trop tôt
  const from = Math.max(a, d - 32);
  const floor = Math.min(...level.slice(from, e));
  if (peak - floor < 0.1) return null;
  // le build commence quand le niveau quitte définitivement le plancher du breakdown
  const th = floor + 0.25 * (peak - floor);
  let last = from - 1;
  for (let i = from; i < e; i++) if (level[i] <= th) last = i;
  const start = last + 1;
  // calage sur une longueur musicale (4 à 32 mesures avant le drop)
  let c = -1;
  for (const L of [4, 8, 12, 16, 24, 32]) {
    const x = d - L;
    if (x < a) break;
    // à égalité de distance, le build le plus long (la montée a déjà commencé au point trouvé)
    if (c < 0 || Math.abs(x - start) <= Math.abs(c - start)) c = x;
  }
  if (c < 0) return null;
  return { c, rise: peak - floor };
}

/** Pre-drop : trou d'énergie dans la dernière mesure avant un drop. Renvoie [début, fin] en ms. */
function predrop(bars: Bar[], w: Waveform, i: number): [number, number] | null {
  if (i < 3) return null;
  const last = bars[i - 1];
  const ref = total(bandEnergy(w, bars[i - 3].t0, bars[i - 1].t0));
  if (ref <= 0) return null;
  const len = last.t1 - last.t0;
  for (const frac of [1, 0.5, 0.25]) {
    const t0 = last.t1 - len * frac;
    if (total(bandEnergy(w, t0, last.t1)) < (frac === 0.25 ? 0.4 : 0.45) * ref) return [t0, last.t1];
  }
  return null;
}

/** Ajuste les frontières sur celles des phrases rekordbox (±2 mesures), plus fiables quand elles existent. */
function snapToPhrases(parts: Part[], bars: Bar[], phrases: PhraseData, beats: Beat[]): void {
  const barOf = (t: number) => {
    let i = 0;
    while (i + 1 < bars.length && bars[i + 1].t0 <= t + 30) i++;
    return i;
  };
  const marks = phrases.phrases.map((p) => barOf(beats[Math.max(0, p.beat - 1)]?.timeMs ?? 0));
  for (let k = 1; k < parts.length; k++) {
    const p = parts[k];
    const m = marks.filter((x) => Math.abs(x - p.a) <= 2).sort((x, y) => Math.abs(x - p.a) - Math.abs(y - p.a))[0];
    if (m === undefined || m <= parts[k - 1].a || m >= p.b) continue;
    parts[k - 1].b = m;
    p.a = m;
  }
}

/** Mapping direct des phrases rekordbox (quand il n'y a pas de waveform exploitable). */
function fromPhrasesOnly(input: StructureInput, times: number[]): Section[] {
  const p = input.phrases!;
  const map: Record<PhraseKind, SectionKind> = {
    intro: 'intro', up: 'buildup', down: 'breakdown', chorus: 'drop', verse: 'bridge', bridge: 'bridge', outro: 'outro',
  };
  const beatMs = (b: number) => input.beats[Math.max(0, Math.min(input.beats.length - 1, b - 1))]?.timeMs ?? 0;
  const out: Section[] = [];
  p.phrases.forEach((ph, i) => {
    const startMs = beatMs(ph.beat);
    const endMs = i + 1 < p.phrases.length ? beatMs(p.phrases[i + 1].beat) : input.durationMs;
    const kind = map[ph.kind];
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.endMs = endMs;
    else out.push({ kind, n: 0, startMs, endMs, bars: 0, energy: 0, confidence: 0.5 });
  });
  const barLen = times.length > 1 ? times[1] - times[0] : 2000;
  for (const s of out) s.bars = Math.round((s.endMs - s.startMs) / barLen);
  return out;
}

/**
 * Sortie en liste réduite : rhythmic build -> build, groove -> bridge, drop break fondu dans son drop.
 * Les sections voisines devenues identiques sont fusionnées (sauf les fake drops).
 */
// (un trou dans un drop s'annote 'breakdown' ; deux builds qui se suivent sont deux paliers : pas de fusion)
const REDUCE: Partial<Record<SectionKind, SectionKind>> = { rhythmicbuild: 'buildup', groove: 'bridge', dropbreak: 'breakdown' };
export function reduceKinds(sections: Section[]): Section[] {
  const out: Section[] = [];
  for (const s of sections) {
    const kind = REDUCE[s.kind] ?? s.kind;
    const last = out[out.length - 1];
    if (last && last.kind === kind && kind !== 'fakedrop' && kind !== 'buildup' && s.startMs - last.endMs < 5) {
      const total = last.bars + s.bars;
      last.energy = total ? Math.round(((last.energy * last.bars + s.energy * s.bars) / total) * 100) / 100 : last.energy;
      last.confidence = Math.min(last.confidence, s.confidence);
      last.endMs = s.endMs;
      last.bars = total;
    } else out.push({ ...s, kind });
  }
  return numberSections(out);
}

/** Sections d'une annotation manuelle : chaque marque court jusqu'à la suivante. */
export function sectionsFromMarks(marks: SectionMark[], durationMs: number, bars: number[]): Section[] {
  const sorted = [...marks].filter((m) => m.startMs < durationMs).sort((a, b) => a.startMs - b.startMs);
  const barAt = (t: number) => {
    let i = 0;
    while (i + 1 < bars.length && bars[i + 1] <= t + 30) i++;
    return i;
  };
  const out: Section[] = sorted.map((m, i) => {
    const endMs = sorted[i + 1]?.startMs ?? durationMs;
    return {
      kind: m.kind,
      n: 0,
      startMs: m.startMs,
      endMs,
      bars: bars.length ? Math.max(0, barAt(endMs) - barAt(m.startMs) + (endMs >= durationMs ? 1 : 0)) : 0,
      energy: 0,
      confidence: 1,
    };
  });
  return numberSections(out.filter((s) => s.endMs > s.startMs));
}

function numberSections(sections: Section[]): Section[] {
  const count: Partial<Record<SectionKind, number>> = {};
  sections.forEach((s, i) => {
    // palier d'un build (build qui suit un build) : même numéro que le build
    if (s.kind === 'buildup' && sections[i - 1]?.kind === 'buildup') {
      s.n = sections[i - 1].n;
      return;
    }
    s.n = count[s.kind] = (count[s.kind] ?? 0) + 1;
  });
  return sections;
}

export function analyzeStructure(input: StructureInput): Section[] {
  const times = barTimes(input.beats, input.durationMs, input.bpm);
  if (!input.waveform || input.waveform.low.length < 10) {
    return input.phrases?.phrases.length ? reduceKinds(fromPhrasesOnly(input, times)) : [];
  }
  const w = input.waveform;
  // analyse au temps près dès qu'il y a une grille exploitable
  if (input.beats.length >= 64) return reduceKinds(analyzeBeats(input.beats, input.durationMs, w));
  return reduceKinds(legacyAnalyze(input, times, w));
}

/** Ancienne analyse mesure par mesure (morceaux sans grille exploitable). */
function legacyAnalyze(input: StructureInput, times: number[], w: Waveform): Section[] {
  const bars = computeBars(times, w);
  const n = bars.length;
  if (n < 8) return [];

  const rawDrive = bars.map((b) => (b.bass + b.kick) / 2);
  const rawBright = bars.map((b) => (b.bright + b.energy) / 2);
  const drive = smooth3(rawDrive);
  const bright = smooth3(rawBright);
  const level = drive.map((d, i) => 0.6 * d + 0.4 * bright[i]);
  const rawLevel = rawDrive.map((d, i) => 0.6 * d + 0.4 * rawBright[i]);

  const drops = findDrops(level, rawLevel, rawBright);
  const parts: Part[] = [];
  const dropDrive = drops.length ? Math.max(...drops.map((r) => median(drive, r.a, r.b))) : 1;

  /**
   * Sursaut bref (1 à 4 mesures) au niveau d'un drop, après au moins 4 mesures basses et suivi d'une
   * retombée : fake drop.
   */
  const dropLevel = drops.length ? Math.max(...drops.map((r) => median(level, r.a, r.b))) : 1;
  const findBurst = (a: number, d: number): [number, number] | null => {
    for (let i = a + 4; i < d - 2; i++) {
      if (rawLevel[i] < 0.85 * dropLevel) continue;
      let quiet = true;
      for (let k = i - 4; k < i; k++) if (rawLevel[k] >= 0.6 * dropLevel) quiet = false;
      let j = i;
      while (j < d && rawLevel[j] >= 0.7 * dropLevel) j++;
      if (quiet && j - i <= 4 && j < d - 1 && rawLevel[j] < 0.6 * dropLevel) return [i, j];
      i = j;
    }
    return null;
  };

  // zone sans drop [a, d) suivie (ou non) d'un drop en d
  const valley = (a: number, d: number, first: boolean, last: boolean): void => {
    if (d <= a) return;
    if (last) {
      parts.push({ kind: 'outro', a, b: d, confidence: 0.7 });
      return;
    }
    // fake drop dans la zone : ce qui précède est traité comme une zone menant à ce sursaut
    const burst = drops.length ? findBurst(a, d) : null;
    if (burst) {
      valley(a, burst[0], first, false);
      parts.push({ kind: 'fakedrop', a: burst[0], b: burst[1], confidence: 0.6 });
      valley(burst[1], d, false, false);
      return;
    }
    // pre-drop long (1 à 4 mesures) : trou juste après la crête du build, avant le drop
    const e = drops.length ? longPredrop(a, d) : d;
    if (e < d) parts.push({ kind: 'predrop', a: e, b: d, confidence: 0.7 });
    // build avec batterie = rhythmic build
    const buildKind = (c: number, b: number): SectionKind => (median(drive, c, b) >= 0.5 * dropDrive ? 'rhythmicbuild' : 'buildup');
    // l'intro garde au moins 4 mesures
    const bs = buildStart(level, first ? a + 4 : a, e);
    let restEnd = e;
    if (bs && bs.rise >= 0.1) {
      parts.push({ kind: buildKind(bs.c, e), a: bs.c, b: e, confidence: Math.min(0.95, 0.5 + bs.rise) });
      restEnd = bs.c;
    } else if (!first && e - a <= 8 && e > a) {
      // creux court entre deux drops : build s'il remonte, sinon breakdown (calme) ou bridge
      const rises = mean(level, e - 2, e) - mean(level, a, a + 2) >= 0.08;
      const calm = median(level, a, e) < 0.6 * dropLevel;
      parts.push({ kind: rises ? buildKind(a, e) : calm ? 'breakdown' : 'bridge', a, b: e, confidence: 0.45 });
      restEnd = a;
    }
    if (restEnd <= a) return;
    if (first) {
      // intro avec beat puis vraie chute du grave : la suite est un breakdown
      let cut = -1;
      for (let i = a + 4; i <= restEnd - 4; i++) {
        if (median(drive, i - 4, i) - median(drive, i, i + 4) >= 0.25) {
          cut = i;
          break;
        }
      }
      if (cut > 0) {
        while (cut + 1 < restEnd && rawDrive[cut] - rawDrive[cut + 1] > rawDrive[cut - 1] - rawDrive[cut]) cut++;
        parts.push({ kind: 'intro', a, b: cut, confidence: 0.65 }, { kind: 'breakdown', a: cut, b: restEnd, confidence: 0.6 });
      } else parts.push({ kind: 'intro', a, b: restEnd, confidence: 0.65 });
      return;
    }
    // entre deux drops : passages "batterie + basse sans lead" (groove), le reste breakdown ou bridge
    const runs: { g: boolean; a: number; b: number }[] = [];
    for (let i = a; i < restEnd; i++) {
      const g = drive[i] >= 0.6 * dropDrive;
      const last = runs[runs.length - 1];
      if (last && last.g === g) last.b = i + 1;
      else runs.push({ g, a: i, b: i + 1 });
    }
    // un groove de moins de 4 mesures n'en est pas un ; puis fusion des plages voisines de même type
    for (const r of runs) if (r.b - r.a < 4) r.g = false;
    const merged: typeof runs = [];
    for (const r of runs) {
      const last = merged[merged.length - 1];
      if (last && last.g === r.g) last.b = r.b;
      else merged.push({ ...r });
    }
    for (const r of merged) {
      if (r.g) parts.push({ kind: 'groove', a: r.a, b: r.b, confidence: 0.6 });
      else {
        const calm = median(level, r.a, r.b) < 0.75 * dropLevel || median(drive, r.a, r.b) < 0.55 * dropDrive;
        parts.push({ kind: calm ? 'breakdown' : 'bridge', a: r.a, b: r.b, confidence: 0.65 });
      }
    }
  };

  /**
   * Pre-drop long : dernières 1 à 4 mesures avant le drop, toutes nettement plus basses que la crête
   * qui les précède immédiatement (le build s'arrête net : vocal seul, silence, riser coupé).
   * Renvoie la mesure de début du pre-drop (= d s'il n'y en a pas).
   */
  function longPredrop(a: number, d: number): number {
    let best = d;
    for (let L = 1; L <= 4; L++) {
      const p = d - L;
      if (p - 1 < a) break;
      const peak = Math.max(...rawLevel.slice(Math.max(a, p - 4), p));
      let quiet = true;
      for (let k = p; k < d; k++) if (rawLevel[k] >= 0.5 * peak) quiet = false;
      if (quiet && rawLevel[p - 1] >= 0.6 * peak && peak >= 0.3 * dropLevel) best = p;
    }
    return best;
  }

  /** Dans un drop : passage d'au moins 8 mesures qui perd sa brillance en gardant le grave = bridge. */
  const splitBridges = (a: number, b: number, conf: number): void => {
    const ref = median(bright, a, a + 8);
    let i = a + 4;
    let start = a;
    while (i < b) {
      if (bright[i] < 0.55 * ref && drive[i] >= 0.6 * dropDrive) {
        let j = i;
        while (j < b && bright[j] < 0.6 * ref) j++;
        if (j - i >= 8) {
          parts.push({ kind: 'drop', a: start, b: i, confidence: conf }, { kind: 'bridge', a: i, b: j, confidence: 0.55 });
          start = j;
        }
        i = j;
      } else i++;
    }
    if (b > start) parts.push({ kind: 'drop', a: start, b, confidence: conf });
  };

  let cursor = 0;
  drops.forEach((r, k) => {
    valley(cursor, r.a, k === 0, false);
    const next = drops[k + 1];
    const conf = Math.max(0.3, Math.min(1, 0.4 + r.jump));
    if (r.b - r.a < 4 && next && next.a - r.b <= 32) {
      parts.push({ kind: 'fakedrop', a: r.a, b: r.b, confidence: 0.6 });
      cursor = r.b;
      return;
    }
    let b = r.b;
    // dernier drop : la fin qui perd sa brillance (batterie seule) devient l'outro
    if (!next && b >= n - 4) {
      const ref = median(bright, r.a, r.a + 8);
      let tail = b;
      while (tail - 1 > r.a + 8 && bright[tail - 1] < 0.6 * ref) tail--;
      if (b - tail >= 4) b = tail;
    }
    splitBridges(r.a, b, conf);
    cursor = b;
  });
  valley(cursor, n, drops.length === 0, drops.length > 0);
  parts.sort((x, y) => x.a - y.a);

  if (input.phrases?.phrases.length && input.beats.length) snapToPhrases(parts, bars, input.phrases, input.beats);

  // fusion des parties consécutives de même nature
  const fused: Part[] = [];
  for (const p of parts) {
    const lastP = fused[fused.length - 1];
    if (lastP && lastP.kind === p.kind && lastP.b === p.a && p.kind !== 'fakedrop') lastP.b = p.b;
    else fused.push({ ...p });
  }

  // drop breaks : coupures de 1 à 4 mesures nettement plus basses à l'intérieur d'un drop
  const merged: Part[] = [];
  for (const p of fused) {
    if (p.kind !== 'drop' || p.b - p.a < 6) {
      merged.push(p);
      continue;
    }
    const ref = median(rawLevel, p.a, p.b);
    let start = p.a;
    let i = p.a + 1;
    while (i < p.b - 1) {
      if (rawLevel[i] < 0.55 * ref) {
        let j = i;
        while (j < p.b && rawLevel[j] < 0.6 * ref) j++;
        if (j - i <= 4 && j < p.b) {
          merged.push({ ...p, a: start, b: i }, { kind: 'dropbreak', a: i, b: j, confidence: 0.65 });
          start = j;
        }
        i = j;
      } else i++;
    }
    merged.push({ ...p, a: start, b: p.b });
  }

  // [début de drop][coupure][drop nettement plus fort] juste après un passage sans drop : le premier
  // morceau est en fait la fin d'un build (avec batterie), la coupure son pre-drop
  for (let k = 0; k + 2 < merged.length; k++) {
    const A = merged[k], gap = merged[k + 1], B = merged[k + 2];
    const prev = merged[k - 1];
    if (A.kind !== 'drop' || gap.kind !== 'dropbreak' || B.kind !== 'drop') continue;
    if (prev && (prev.kind === 'drop' || prev.kind === 'dropbreak')) continue;
    const len = A.b - A.a;
    // impact d'une ou deux mesures, coupure, puis le vrai drop plus fort : fake drop. Le build qui
    // précède se mesure par rapport au vrai drop (les builds font 8/16/32 mesures jusqu'à lui).
    if (len <= 2) {
      if (mean(level, B.a, Math.min(B.b, B.a + 8)) - mean(level, A.a, A.b) < 0.05) continue;
      A.kind = 'fakedrop';
      gap.kind = 'predrop';
      let bi = k - 1;
      if (merged[bi]?.kind === 'predrop') bi--;
      const build = merged[bi];
      if (build && (build.kind === 'buildup' || build.kind === 'rhythmicbuild')) {
        const before = merged[bi - 1];
        const lo = before ? before.a + (before.kind === 'intro' ? 4 : 0) : build.a;
        const bs = buildStart(level, lo, B.a);
        if (bs && bs.c >= lo && bs.c < build.b && (!before || bs.c > before.a)) {
          if (before) before.b = bs.c;
          build.a = bs.c;
        }
      }
      continue;
    }
    if (len > 16) continue;
    if (mean(level, B.a, Math.min(B.b, B.a + 8)) - mean(level, A.a, A.b) < 0.08) continue;
    // un build MONTE ; un premier drop plat suivi d'un drop plus fort reste un drop
    const halfA = Math.max(1, Math.floor(len / 2));
    if (mean(rawLevel, A.b - halfA, A.b) - mean(rawLevel, A.a, A.a + halfA) < 0.08) continue;
    A.kind = median(drive, A.a, A.b) >= 0.5 * dropDrive ? 'rhythmicbuild' : 'buildup';
    gap.kind = 'predrop';
    // le build qui précède éventuellement se prolonge dans celui-ci ; son début est recalculé par
    // rapport au vrai drop (B), pas au faux impact (A)
    if (prev && (prev.kind === 'buildup' || prev.kind === 'rhythmicbuild')) {
      prev.b = A.b;
      prev.kind = A.kind;
      merged.splice(k, 1);
      const before = merged[k - 2];
      if (before) {
        const bs = buildStart(level, before.a + (before.kind === 'intro' ? 4 : 0), gap.a);
        if (bs && bs.c > before.a && bs.c < gap.a) {
          before.b = bs.c;
          prev.a = bs.c;
        }
      }
    }
  }

  // fin de drop calée sur la phrase : un drop dure un multiple de 8 mesures. La plus forte chute
  // d'énergie tombe souvent une mesure trop tard (la dernière mesure du drop se vide déjà) ou trop tôt.
  for (let k = 0; k + 1 < merged.length; k++) {
    const p = merged[k], nx = merged[k + 1];
    if (p.kind !== 'drop' || nx.kind === 'drop' || nx.kind === 'dropbreak') continue;
    let s = k;
    while (s > 0 && (merged[s - 1].kind === 'drop' || merged[s - 1].kind === 'dropbreak')) s--;
    const len = p.b - merged[s].a;
    const target = Math.round(len / 8) * 8;
    if (target < 8 || Math.abs(target - len) !== 1) continue;
    const e = merged[s].a + target;
    if (e <= p.a || e >= nx.b) continue;
    p.b = e;
    nx.a = e;
  }

  const sections: Section[] = [];
  for (const p of merged) {
    let startMs = bars[p.a].t0;
    const endMs = bars[p.b - 1].t1;
    const prevKind = sections[sections.length - 1]?.kind;
    if ((p.kind === 'drop' || p.kind === 'fakedrop') && prevKind !== 'predrop' && prevKind !== 'dropbreak') {
      const pd = predrop(bars, w, p.a);
      const prev = sections[sections.length - 1];
      if (pd && prev && prev.endMs > pd[0]) {
        prev.endMs = pd[0];
        if (prev.endMs <= prev.startMs) sections.pop();
        sections.push({ kind: 'predrop', n: 0, startMs: pd[0], endMs: pd[1], bars: 0, energy: 0.1, confidence: 0.7 });
      }
      startMs = bars[p.a].t0;
    }
    sections.push({
      kind: p.kind,
      n: 0,
      startMs,
      endMs,
      bars: p.b - p.a,
      energy: Math.round(mean(level, p.a, p.b) * 100) / 100,
      confidence: Math.round(p.confidence * 100) / 100,
    });
  }
  return sections;
}
