// Waveform 3 bandes (grave / médium / aigu) à partir d'un AudioBuffer, via des filtres Web Audio hors temps réel.
// Même découpage que les waveforms 3 bandes des CDJ-3000, pour que l'analyse se comporte pareil en mode Local et en Pro DJ Link.

import { envelope, PPS } from './envelope';

export { PPS };

type Band = { type: BiquadFilterType; freq: number }[];
const BANDS: Band[] = [
  [{ type: 'lowpass', freq: 150 }, { type: 'lowpass', freq: 150 }],
  [{ type: 'highpass', freq: 200 }, { type: 'lowpass', freq: 2500 }],
  [{ type: 'highpass', freq: 2500 }, { type: 'highpass', freq: 2500 }],
];

async function renderBand(audio: AudioBuffer, band: Band): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, audio.length, audio.sampleRate);
  const src = ctx.createBufferSource();
  src.buffer = audio;
  let node: AudioNode = src;
  for (const f of band) {
    const b = ctx.createBiquadFilter();
    b.type = f.type;
    b.frequency.value = f.freq;
    b.Q.value = 0.707;
    node.connect(b);
    node = b;
  }
  node.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/**
 * Waveform 3 bandes. `env` calcule l'enveloppe d'une bande : par défaut ici, ou dans un worker
 * (import dans l'interface, pour ne pas la figer).
 */
export async function computeBands(
  audio: AudioBuffer,
  env: (x: Float32Array, sampleRate: number) => Uint8Array | Promise<Uint8Array> = envelope,
): Promise<{ low: Uint8Array; mid: Uint8Array; high: Uint8Array }> {
  const out: Uint8Array[] = [];
  for (const b of BANDS) out.push(await env(await renderBand(audio, b), audio.sampleRate));
  return { low: out[0], mid: out[1], high: out[2] };
}

/**
 * Signal mono à 22050 Hz pour Beat This! : le mixage stéréo -> mono de Web Audio est la moyenne
 * des canaux (0,5·(G+D)), exactement ce qu'attend le modèle.
 */
export async function monoAt(audio: AudioBuffer, sampleRate: number): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, Math.ceil(audio.duration * sampleRate), sampleRate);
  const src = ctx.createBufferSource();
  src.buffer = audio;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/**
 * Décode un fichier audio, ramené à 48 kHz. Contexte hors ligne : aucun périphérique audio n'est ouvert. Un
 * AudioContext « temps réel », ouvert ici pour rien, faisait demander par macOS l'accès au micro au dépôt
 * d'un morceau.
 */
export async function decodeAudio(data: ArrayBuffer): Promise<AudioBuffer> {
  return new OfflineAudioContext(1, 1, 48000).decodeAudioData(data);
}

export function toBase64(u: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
