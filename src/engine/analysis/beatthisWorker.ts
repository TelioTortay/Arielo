// Processus de calcul de Beat This! (lancé par BeatTracker, voir beatthis.ts). ONNX Runtime calcule sur le
// fil qui l'appelle : dans le moteur, chaque fenêtre de 30 s le bloquerait ~1 s (positions des decks,
// timecode, interface). Ici, en priorité basse, le moteur n'attend plus que le résultat.

import { computeLogits, sessionOptions } from './beatthis';

type Ort = typeof import('onnxruntime-node');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ort = require('onnxruntime-node') as Ort;

let session: Promise<import('onnxruntime-node').InferenceSession> | null = null;
let sessionKey = '';

interface Req {
  t: 'logits';
  id: number;
  file: string;
  mel: Float32Array;
  frames: number;
  threads: number;
}

// les requêtes passent une par une
let queue: Promise<unknown> = Promise.resolve();

process.on('message', (m: Req) => {
  if (m?.t !== 'logits') return;
  queue = queue.then(async () => {
    try {
      const key = `${m.file}|${m.threads}`;
      if (!session || sessionKey !== key) {
        sessionKey = key;
        session = ort.InferenceSession.create(m.file, sessionOptions(m.threads));
      }
      const r = await computeLogits(await session, ort, m.mel, m.frames);
      process.send!({ id: m.id, beat: r.beat, downbeat: r.downbeat });
    } catch (e) {
      session = null;
      process.send!({ id: m.id, error: (e as Error).message });
    }
  });
});

// le moteur est parti (fermeture d'Arielo) : on s'arrête aussi
process.on('disconnect', () => process.exit(0));
