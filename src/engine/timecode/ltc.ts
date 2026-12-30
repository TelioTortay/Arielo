// Encodeur LTC (SMPTE 12M) : trames de 80 bits en codage biphase mark.

import type { FrameRate } from '../../shared/types';
import { realFps, type Timecode } from '../../shared/timecode';

const SYNC_WORD = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1]; // bits 64..79

/** Construit les 80 bits d'une trame LTC (LSB en premier dans chaque champ). */
export function ltcFrameBits(tc: Timecode, fps: FrameRate): Uint8Array {
  const bits = new Uint8Array(80);
  const put = (start: number, len: number, v: number) => {
    for (let i = 0; i < len; i++) bits[start + i] = (v >> i) & 1;
  };
  put(0, 4, tc.f % 10);
  put(8, 2, Math.floor(tc.f / 10));
  bits[10] = fps === 29.97 ? 1 : 0; // drop frame
  put(16, 4, tc.s % 10);
  put(24, 3, Math.floor(tc.s / 10));
  put(32, 4, tc.m % 10);
  put(40, 3, Math.floor(tc.m / 10));
  put(48, 4, tc.h % 10);
  put(56, 2, Math.floor(tc.h / 10));
  for (let i = 0; i < 16; i++) bits[64 + i] = SYNC_WORD[i];
  // bit de correction de polarité : nombre pair de "0" sur la trame
  const parityBit = fps === 25 ? 59 : 27;
  let ones = 0;
  for (let i = 0; i < 80; i++) if (i !== parityBit) ones += bits[i];
  bits[parityBit] = ones & 1;
  return bits;
}

/**
 * Générateur LTC continu pour un canal.
 * `next(i)` est appelé au début de chaque trame pour obtenir le timecode à émettre (null = silence) ;
 * `i` est l'index de l'échantillon dans le buffer en cours de remplissage.
 */
export class LtcGenerator {
  private bits: Uint8Array | null = null;
  private bitIndex = 80;
  private halfPhase = 0; // position (échantillons) dans le demi-bit courant
  private half = 0; // 0 = première moitié du bit, 1 = seconde
  private level = 1;
  private halfLen: number;
  private smooth = 0;

  constructor(sampleRate: number, private fps: FrameRate, private amplitude: number, private next: (sampleIndex: number) => Timecode | null) {
    this.halfLen = sampleRate / (realFps(fps) * 80 * 2);
  }

  /** Remplit `out` (échantillons float -1..1) avec un pas `stride` (sortie entrelacée). */
  fill(out: Float32Array, offset: number, stride: number, frames: number): void {
    for (let i = 0; i < frames; i++) {
      if (this.bitIndex >= 80) this.startFrame(i);
      const target = this.bits ? this.level * this.amplitude : 0;
      // légère pente (temps de montée ~25 µs) pour limiter les harmoniques
      this.smooth += (target - this.smooth) * 0.65;
      out[offset + i * stride] = this.smooth;
      this.halfPhase += 1;
      if (this.halfPhase >= this.halfLen) {
        this.halfPhase -= this.halfLen;
        if (this.half === 0) {
          // milieu du bit : transition seulement pour un "1"
          if (this.bits && this.bits[this.bitIndex]) this.level = -this.level;
          this.half = 1;
        } else {
          // fin du bit : transition systématique
          this.level = -this.level;
          this.half = 0;
          this.bitIndex++;
        }
      }
    }
  }

  private startFrame(sampleIndex: number): void {
    const tc = this.next(sampleIndex);
    this.bits = tc ? ltcFrameBits(tc, this.fps) : null;
    this.bitIndex = 0;
    this.half = 0;
  }
}
