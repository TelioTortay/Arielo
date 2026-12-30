// Score d'une analyse par rapport à une vérité terrain (banc d'essai), au temps près.

import type { Section } from '../../shared/types';

export function fmt(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export /**
 * Score au temps près : une frontière de référence est trouvée si une section détectée commence à ±4 temps (1 mesure)
 * (appariement un pour un, la plus proche d'abord) ; elle est bien étiquetée si le type est le même.
 * Le début du morceau (intro à 0) n'est pas compté.
 */
function score(detected: Section[], truth: { kind: string; startMs: number }[], grid: number[]) {
  // index du temps le plus proche (grid = temps de tous les beats)
  const barOf = (t: number) => {
    let best = 0;
    for (let i = 1; i < grid.length; i++) if (Math.abs(grid[i] - t) < Math.abs(grid[best] - t)) best = i;
    return best;
  };
  const det = detected.filter((s) => s.startMs > 500).map((s) => ({ kind: s.kind as string, bar: barOf(s.startMs), ms: s.startMs, used: false }));
  const ref = truth.filter((s) => s.startMs > 500).map((s) => ({ kind: s.kind, bar: barOf(s.startMs), ms: s.startMs }));
  const pairs: { r: number; d: number; dist: number }[] = [];
  ref.forEach((r, i) => det.forEach((d, j) => Math.abs(r.bar - d.bar) <= 4 && pairs.push({ r: i, d: j, dist: Math.abs(r.bar - d.bar) + (r.kind === d.kind ? 0 : 2) })));
  pairs.sort((a, b) => a.dist - b.dist);
  const match = new Map<number, number>();
  for (const p of pairs) if (!match.has(p.r) && !det[p.d].used) {
    match.set(p.r, p.d);
    det[p.d].used = true;
  }
  const perKind: Record<string, { n: number; found: number; labeled: number }> = {};
  const misses: string[] = [];
  ref.forEach((r, i) => {
    const k = (perKind[r.kind] ??= { n: 0, found: 0, labeled: 0 });
    k.n++;
    const j = match.get(i);
    if (j === undefined) {
      // section détectée la plus proche, pour comprendre l'erreur
      const near = det.reduce<(typeof det)[number] | null>((b, d) => (!b || Math.abs(d.bar - r.bar) < Math.abs(b.bar - r.bar) ? d : b), null);
      misses.push(`manqué ${r.kind} ${fmt(r.ms)}${near ? ` (le plus proche : ${near.kind} ${fmt(near.ms)}, ${near.bar - r.bar > 0 ? '+' : ''}${near.bar - r.bar} temps)` : ''}`);
      return;
    }
    k.found++;
    if (det[j].kind === r.kind) k.labeled++;
    else misses.push(`étiquette ${r.kind} ${fmt(r.ms)} détecté comme ${det[j].kind}`);
  });
  const extra = det.filter((d) => !d.used);
  for (const d of extra) misses.push(`en trop ${d.kind} ${fmt(d.ms)}`);
  return { ref: ref.length, det: det.length, found: match.size, labeled: [...match].filter(([i, j]) => ref[i].kind === det[j].kind).length, extra: extra.length, perKind, misses };
}
