import type { LoopRegion } from './types';

export interface PositionSample {
  positionMs: number;
  positionAt: number;
  rate: number;
  looping?: boolean;
  loop?: LoopRegion | null;
}

/**
 * Position extrapolée à l'instant `at` (même horloge que `positionAt`).
 * Si une boucle active est connue, la position reboucle sans attendre le prochain paquet.
 */
export function extrapolate(d: PositionSample, at: number): number {
  let p = d.positionMs + (at - d.positionAt) * d.rate;
  const l = d.loop;
  if (d.looping && l && l.endMs > l.startMs && d.positionMs < l.endMs + 50 && p >= l.endMs) {
    const len = l.endMs - l.startMs;
    p = l.startMs + ((p - l.startMs) % len);
  }
  return p;
}
