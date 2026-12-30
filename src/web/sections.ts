import type { Section, SectionKind, TrackAnalysis } from '../shared/types';
import { T } from './i18n';
import type { DecodedWaveform } from './store';

export const SECTION_META: Record<SectionKind, { color: string }> = {
  intro: { color: '#8a8f98' },
  breakdown: { color: '#8b5cf6' },
  buildup: { color: '#22c55e' },
  rhythmicbuild: { color: '#4ade80' },
  predrop: { color: '#2dd4bf' },
  drop: { color: '#f97316' },
  dropbreak: { color: '#fbbf24' },
  fakedrop: { color: '#eab308' },
  groove: { color: '#f472b6' },
  bridge: { color: '#38bdf8' },
  outro: { color: '#64748b' },
};

export function sectionLabel(s: Section, a: TrackAnalysis): string {
  const label = T.sections[s.kind];
  // numéro affiché s'il y a plusieurs occurrences (un drop qui reprend après un drop break garde son numéro)
  const max = Math.max(...a.sections.filter((x) => x.kind === s.kind).map((x) => x.n));
  return max > 1 ? `${label} ${s.n}` : label;
}

/**
 * Liste affichée dans Key Points : des builds qui se suivent sont les paliers d'un même build
 * (changement d'intensité / de rythme) et forment un seul repère, découpé par paliers.
 */
export interface KeyPointItem {
  section: Section;
  /** début de chaque palier (le premier = début du build) ; vide hors build à paliers */
  stages: number[];
}

export function keyPointItems(a: TrackAnalysis): KeyPointItem[] {
  const out: KeyPointItem[] = [];
  for (const s of a.sections) {
    const last = out[out.length - 1];
    if (last && s.kind === 'buildup' && last.section.kind === 'buildup' && Math.abs(last.section.endMs - s.startMs) < 5) {
      if (!last.stages.length) last.stages.push(last.section.startMs);
      last.stages.push(s.startMs);
      last.section = { ...last.section, endMs: s.endMs, bars: last.section.bars + s.bars };
    } else out.push({ section: { ...s }, stages: [] });
  }
  return out;
}

/** Palier en cours (0 = premier) d'un repère à paliers. */
export function stageAt(item: KeyPointItem, posMs: number): number {
  let k = 0;
  item.stages.forEach((t, i) => posMs >= t && (k = i));
  return k;
}

export function currentSectionIndex(a: TrackAnalysis, posMs: number): number {
  return a.sections.findIndex((s) => s.startMs <= posMs && s.endMs > posMs);
}

/**
 * Grille de calage d'une marque : le temps (un fake drop sur les temps 1-2 suivi du drop sur le 3 existe).
 * `unit` = 'bar' pour les déplacements d'une mesure entière.
 */
function gridFor(wf: DecodedWaveform, unit: 'beat' | 'bar' = 'beat'): number[] {
  return unit === 'beat' && wf.beats.length ? wf.beats : wf.bars;
}

function nearestIndex(grid: number[], t: number): number {
  let best = 0;
  for (let i = 1; i < grid.length; i++) if (Math.abs(grid[i] - t) < Math.abs(grid[best] - t)) best = i;
  return best;
}

/** Cale un temps sur le temps (beat) le plus proche. */
/** Positions où un repère peut se caler : les temps de la grille, plus le tout début du morceau (le premier
 *  temps tombe rarement pile à 0, et une intro doit pouvoir commencer à 00:00:00:00). */
function snapPoints(wf: DecodedWaveform): number[] {
  const g = gridFor(wf);
  return g.length && g[0] > 1 ? [0, ...g] : g;
}

export function snapTime(t: number, wf: DecodedWaveform | null): number {
  if (!wf) return Math.max(0, t);
  const g = snapPoints(wf);
  return g.length ? g[nearestIndex(g, t)] : Math.max(0, t);
}

/** Décale d'un temps ou d'une mesure (en gardant la position dans la mesure). */
export function stepTime(t: number, wf: DecodedWaveform | null, unit: 'beat' | 'bar', dir: 1 | -1): number {
  if (!wf) return Math.max(0, t + dir * 500);
  const beats = gridFor(wf);
  if (!beats.length) return t;
  // depuis le début du morceau (avant le premier temps) : on avance au premier temps
  if (t < beats[0] - 1) return dir > 0 ? beats[0] : 0;
  const i = nearestIndex(beats, t);
  const step = unit === 'bar' && wf.beats.length ? 4 : 1;
  // reculer depuis le premier temps (ou la première mesure) : début du morceau
  if (dir < 0 && i - step < 0 && beats[0] > 1) return 0;
  return beats[Math.max(0, Math.min(beats.length - 1, i + dir * step))];
}

/** Position dans la mesure ("temps 3") d'un instant calé sur un temps : '' si sur le premier temps. */
export function beatInBarLabel(t: number, wf: DecodedWaveform | null): string {
  if (!wf || !wf.beats.length || !wf.bars.length) return '';
  const bar = wf.bars.reduce((b, x) => (x <= t + 30 ? x : b), wf.bars[0]);
  const k = wf.beats.filter((x) => x >= bar - 30 && x < t - 30).length;
  return k > 0 && k < 4 ? T.common.beatPos(k + 1) : '';
}

export function formatDelta(ms: number): string {
  const s = ms / 1000;
  if (s < 1) return '<1s';
  if (s < 60) return `${Math.floor(s)}s`;
  return `${Math.floor(s / 60)}m${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

/**
 * À utiliser comme ref d'un champ qui apparaît à l'édition : focus + sélection du texte à l'apparition.
 * (L'attribut autofocus n'est appliqué par Chromium qu'au premier champ de la page : les suivants
 * apparaissaient sans focus, et la saisie partait ailleurs.)
 */
export function focusOnMount(el: HTMLInputElement | null): void {
  if (!el || el.dataset.focused) return;
  el.dataset.focused = '1';
  requestAnimationFrame(() => {
    el.focus();
    el.select();
  });
}