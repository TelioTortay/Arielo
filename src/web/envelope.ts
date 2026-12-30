// Enveloppe d'une bande de la waveform (sans dépendance au DOM : utilisée dans le worker d'import).

export const PPS = 150;

/** Enveloppe (mélange crête / RMS) à PPS points par seconde, normalisée sur 0..255. */
export function envelope(x: Float32Array, sampleRate: number): Uint8Array {
  const win = sampleRate / PPS;
  const n = Math.floor(x.length / win);
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * win), b = Math.floor((i + 1) * win);
    let peak = 0, sq = 0;
    for (let k = a; k < b; k++) {
      const v = Math.abs(x[k]);
      if (v > peak) peak = v;
      sq += v * v;
    }
    env[i] = 0.5 * peak + 0.5 * Math.sqrt(sq / (b - a)) * 1.41;
  }
  const sorted = Float32Array.from(env).sort();
  const ref = sorted[Math.floor(sorted.length * 0.997)] || 1;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.min(255, Math.round((env[i] / ref) * 255));
  return out;
}
