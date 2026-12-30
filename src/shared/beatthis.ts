// Spectrogramme log-mel au contrat exact de Beat This! (Foscarin, Schlüter, Widmer, ISMIR 2024) :
// 22050 Hz mono (moyenne des canaux), STFT n_fft 1024 / hop 441 (50 images/s), fenêtre de Hann périodique,
// center=True avec padding "reflect", magnitude / sqrt(n_fft), banc de filtres mel "slaney" 30–11000 Hz
// sans normalisation (torchaudio MelScale), puis log1p(1000 · x).
// Code pur (pas de dépendance) : utilisé dans la fenêtre (mode Local, banc d'essai) et dans les tests.

/**
 * Version des beatgrids calculés par Arielo (mode Local) : 1-2 = algorithme interne, 3 = Beat This!,
 * 4 = Beat This! avec grille qui suit le tempo (groupes sans métronome). Un morceau avec une version
 * inférieure est réanalysé (si Beat This! est activé).
 */
export const BEAT_GRID_VERSION = 4;

export const BT = {
  sampleRate: 22050,
  nFft: 1024,
  hop: 441,
  fps: 50,
  nMels: 128,
  fMin: 30,
  fMax: 11000,
  chunk: 1500,
  border: 6,
} as const;

const N_FREQS = BT.nFft / 2 + 1;

function hzToMelSlaney(f: number): number {
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27;
  return f >= minLogHz ? minLogMel + Math.log(f / minLogHz) / logStep : f / fSp;
}

function melToHzSlaney(m: number): number {
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = minLogHz / fSp;
  const logStep = Math.log(6.4) / 27;
  return m >= minLogMel ? minLogHz * Math.exp(logStep * (m - minLogMel)) : fSp * m;
}

let fbCache: Float32Array | null = null;

/** Banc de filtres [513 × 128] (ligne = bin de fréquence), identique à torchaudio.functional.melscale_fbanks. */
export function melFilterbank(): Float32Array {
  if (fbCache) return fbCache;
  const fb = new Float32Array(N_FREQS * BT.nMels);
  const allFreqs = Array.from({ length: N_FREQS }, (_, i) => (i * (BT.sampleRate / 2)) / (N_FREQS - 1));
  const mMin = hzToMelSlaney(BT.fMin), mMax = hzToMelSlaney(BT.fMax);
  const fPts = Array.from({ length: BT.nMels + 2 }, (_, i) => melToHzSlaney(mMin + ((mMax - mMin) * i) / (BT.nMels + 1)));
  for (let f = 0; f < N_FREQS; f++) {
    for (let m = 0; m < BT.nMels; m++) {
      const down = (allFreqs[f] - fPts[m]) / (fPts[m + 1] - fPts[m]);
      const up = (fPts[m + 2] - allFreqs[f]) / (fPts[m + 2] - fPts[m + 1]);
      fb[f * BT.nMels + m] = Math.max(0, Math.min(down, up));
    }
  }
  return (fbCache = fb);
}

// ---- FFT réelle de 1024 points (radix 2) ----

const N = BT.nFft;
const LOG2N = Math.log2(N);
const bitrev = new Uint16Array(N);
for (let i = 0; i < N; i++) {
  let r = 0;
  for (let b = 0; b < LOG2N; b++) r |= ((i >> b) & 1) << (LOG2N - 1 - b);
  bitrev[i] = r;
}
const cosT = new Float64Array(N / 2), sinT = new Float64Array(N / 2);
for (let i = 0; i < N / 2; i++) {
  cosT[i] = Math.cos((2 * Math.PI * i) / N);
  sinT[i] = Math.sin((2 * Math.PI * i) / N);
}
const hann = new Float64Array(N);
for (let n = 0; n < N; n++) hann[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N); // périodique

/** Magnitudes |X[k]|, k = 0..512, d'une trame déjà fenêtrée (re modifié en place). */
function fftMag(re: Float64Array, im: Float64Array, out: Float64Array): void {
  for (let i = 0; i < N; i++) {
    const j = bitrev[i];
    if (j > i) {
      const t = re[i]; re[i] = re[j]; re[j] = t;
      const u = im[i]; im[i] = im[j]; im[j] = u;
    }
  }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let s = 0; s < N; s += size) {
      for (let k = 0; k < half; k++) {
        const c = cosT[k * step], sn = -sinT[k * step];
        const a = s + k, b = a + half;
        const tr = re[b] * c - im[b] * sn;
        const ti = re[b] * sn + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  for (let k = 0; k <= N / 2; k++) out[k] = Math.hypot(re[k], im[k]);
}

/**
 * Spectrogramme log-mel [frames × 128] d'un signal mono à 22050 Hz.
 * `onProgress` (0..1) permet d'afficher l'avancement sur les longs morceaux.
 */
export function logMelSpectrogram(x: Float32Array, onProgress?: (p: number) => void): { frames: number; data: Float32Array } {
  const pad = N / 2;
  const L = x.length;
  // padding "reflect" (sans répéter l'échantillon du bord), comme torch.stft(center=True)
  const at = (i: number) => {
    if (L === 0) return 0;
    while (i < 0 || i >= L) i = i < 0 ? -i : 2 * (L - 1) - i;
    return x[i];
  };
  const frames = 1 + Math.floor(L / BT.hop);
  const fb = melFilterbank();
  // banc de filtres creux : chaque bin de fréquence ne touche que 1 ou 2 filtres
  const sparse: { m: number; w: number }[][] = [];
  for (let k = 0; k < N_FREQS; k++) {
    const row: { m: number; w: number }[] = [];
    for (let m = 0; m < BT.nMels; m++) if (fb[k * BT.nMels + m] > 0) row.push({ m, w: fb[k * BT.nMels + m] });
    sparse.push(row);
  }
  const data = new Float32Array(frames * BT.nMels);
  const re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(N_FREQS);
  const norm = 1 / Math.sqrt(N);
  for (let t = 0; t < frames; t++) {
    const start = t * BT.hop - pad;
    for (let n = 0; n < N; n++) {
      const i = start + n;
      re[n] = (i >= 0 && i < L ? x[i] : at(i)) * hann[n];
      im[n] = 0;
    }
    fftMag(re, im, mag);
    const o = t * BT.nMels;
    for (let k = 0; k < N_FREQS; k++) {
      const v = mag[k] * norm;
      if (v === 0) continue;
      for (const { m, w } of sparse[k]) data[o + m] += v * w;
    }
    for (let m = 0; m < BT.nMels; m++) data[o + m] = Math.log1p(1000 * data[o + m]);
    if (onProgress && t % 2000 === 0) onProgress(t / frames);
  }
  return { frames, data };
}
