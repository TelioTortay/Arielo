import { performance } from 'node:perf_hooks';
import { extrapolate, type PositionSample } from '../../shared/position';

/** Horloge haute résolution du moteur, en ms depuis l'epoch (comparable à Date.now()). */
export function now(): number {
  return performance.timeOrigin + performance.now();
}

/** Position extrapolée d'un deck à l'instant `at` (boucles comprises). */
export function positionAt(d: PositionSample, at = now()): number {
  return extrapolate(d, at);
}
