// LTC decoder for the tests (self-tests and Linux end-to-end test).

import type { Timecode } from '../shared/timecode';
import type { FrameRate } from '../shared/types';

/** Minimal biphase decoder: returns the timecodes found in the signal. */
export function decodeLtc(sig: Float32Array, sr: number, fps: FrameRate): Timecode[] {
  const bitLen = sr / ((fps === 29.97 ? 30000 / 1001 : fps) * 80);
  const bits: number[] = [];
  let last = 0, pendingShort = false;
  for (let i = 1; i < sig.length; i++) {
    if ((sig[i - 1] < 0) === (sig[i] < 0)) continue;
    const d = i - last;
    last = i;
    if (d > bitLen * 0.75) {
      bits.push(0);
      pendingShort = false;
    } else if (d > bitLen * 0.25) {
      if (pendingShort) {
        bits.push(1);
        pendingShort = false;
      } else pendingShort = true;
    }
  }
  const sync = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];
  const out: Timecode[] = [];
  for (let i = 80; i + 16 <= bits.length; i++) {
    if (!sync.every((b, k) => bits[i - 16 + k] === b)) continue;
    const f = bits.slice(i - 80, i - 16);
    const v = (s: number, n: number) => f.slice(s, s + n).reduce((a, b, k) => a + (b << k), 0);
    out.push({ f: v(0, 4) + 10 * v(8, 2), s: v(16, 4) + 10 * v(24, 3), m: v(32, 4) + 10 * v(40, 3), h: v(48, 4) + 10 * v(56, 2) });
  }
  return out;
}
