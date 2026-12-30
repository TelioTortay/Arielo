// Worker d'import : les calculs lourds de l'import (enveloppes de la waveform, spectrogramme log-mel
// de Beat This!) tournent ici, hors du fil de l'interface, pour qu'elle reste fluide pendant l'analyse.

import { logMelSpectrogram } from '../shared/beatthis';
import { envelope } from './envelope';

type Req =
  | { id: number; op: 'envelope'; samples: Float32Array; sampleRate: number }
  | { id: number; op: 'mel'; mono: Float32Array };

self.onmessage = (e: MessageEvent<Req>) => {
  const r = e.data;
  try {
    if (r.op === 'envelope') {
      const env = envelope(r.samples, r.sampleRate);
      (self as unknown as Worker).postMessage({ id: r.id, env }, [env.buffer]);
    } else {
      const mel = logMelSpectrogram(r.mono);
      (self as unknown as Worker).postMessage({ id: r.id, data: mel.data, frames: mel.frames }, [mel.data.buffer]);
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: r.id, error: (err as Error).message });
  }
};
