import type { FrameRate } from './types';

export interface Timecode {
  h: number;
  m: number;
  s: number;
  f: number;
}

export function nominalFps(fps: FrameRate): number {
  return fps === 29.97 ? 30 : fps;
}

export function realFps(fps: FrameRate): number {
  return fps === 29.97 ? 30000 / 1001 : fps;
}

const DAY_FRAMES_DF = 24 * 6 * 17982; // 29.97 DF : 17982 images par tranche de 10 min

/** Convertit un nombre d'images (temps réel) en timecode, avec drop-frame en 29.97. */
export function framesToTc(frames: number, fps: FrameRate): Timecode {
  const nom = nominalFps(fps);
  frames = Math.floor(frames);
  if (fps === 29.97) {
    frames = ((frames % DAY_FRAMES_DF) + DAY_FRAMES_DF) % DAY_FRAMES_DF;
    const d = Math.floor(frames / 17982);
    const r = frames % 17982;
    // 2 numéros d'image sautés chaque minute sauf toutes les 10 minutes
    frames += 18 * d + (r > 1 ? 2 * Math.floor((r - 2) / 1798) : 0);
  } else {
    const day = 24 * 3600 * nom;
    frames = ((frames % day) + day) % day;
  }
  return {
    f: frames % nom,
    s: Math.floor(frames / nom) % 60,
    m: Math.floor(frames / (nom * 60)) % 60,
    h: Math.floor(frames / (nom * 3600)) % 24,
  };
}

/** Timecode -> nombre d'images (temps réel). */
export function tcToFrames(tc: Timecode, fps: FrameRate): number {
  const nom = nominalFps(fps);
  let frames = ((tc.h * 60 + tc.m) * 60 + tc.s) * nom + tc.f;
  if (fps === 29.97) {
    const totalMinutes = tc.h * 60 + tc.m;
    frames -= 2 * (totalMinutes - Math.floor(totalMinutes / 10));
  }
  return frames;
}

export function msToFrames(ms: number, fps: FrameRate): number {
  return Math.floor((ms * realFps(fps)) / 1000 + 1e-6);
}

export function formatTc(tc: Timecode, fps?: FrameRate): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(tc.h)}:${p(tc.m)}:${p(tc.s)}${fps === 29.97 ? ';' : ':'}${p(tc.f)}`;
}

/**
 * Parse "HH:MM:SS:FF" (ou ';' avant les images). Saisie courte acceptée : chiffres seuls ou zéros de tête
 * omis (« 1:0:0:0 »), champs manquants à droite mis à zéro (« 1 » = 01:00:00:00, « 1:30 » = 01:30:00:00),
 * séparateurs « : ; . , » ou espace. Renvoie null si invalide.
 */
export function parseTc(str: string, fps: FrameRate): Timecode | null {
  const parts = str.trim().split(/\s*[:;.,\s]\s*/);
  if (parts.length > 4 || !parts.every((p) => /^\d{1,2}$/.test(p))) return null;
  const [h, m = 0, s = 0, f = 0] = parts.map(Number);
  const tc = { h, m, s, f };
  if (tc.h > 23 || tc.m > 59 || tc.s > 59 || tc.f >= nominalFps(fps)) return null;
  return tc;
}

/** Saisie d'un timecode -> forme complète « 01:00:00:00 » (null si invalide). */
export function normalizeTc(str: string, fps: FrameRate): string | null {
  const tc = parseTc(str, fps);
  return tc ? formatTc(tc, fps) : null;
}

/** Position morceau (ms) + offset -> timecode. */
export function positionToTc(positionMs: number, offset: string, fps: FrameRate): Timecode {
  const off = parseTc(offset, fps) ?? { h: 0, m: 0, s: 0, f: 0 };
  return framesToTc(tcToFrames(off, fps) + msToFrames(Math.max(0, positionMs), fps), fps);
}

export function formatClock(ms: number): string {
  if (!isFinite(ms) || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
