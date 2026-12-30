// Beat This! (CPJKU, ISMIR 2024, licence MIT) : temps et premiers temps de mesure par réseau de neurones,
// exécuté avec ONNX Runtime (natif, multi-thread) dans le moteur.
//
//  - modèle `final0` (20,3 M paramètres, 190 Mo) téléchargé depuis les réglages dans le dossier de données ;
//  - inférence par fenêtres de 1500 images (30 s, le contexte d'entraînement) avec bordures de 6 images,
//    recomposées comme la référence (`split_piece` / `aggregate_prediction`, mode "keep_first") ;
//  - post-traitement "minimal" de la référence (maxima sur ±3 images, logit > 0, dédoublonnage,
//    premiers temps recalés sur le temps le plus proche) ;
//  - puis, propre à Arielo : grille à tempo constant quand le morceau le permet (comme rekordbox),
//    tempo ramené dans 100–200 BPM, premier temps de mesure voté par les premiers temps détectés.

import { type ChildProcess, fork } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BT } from '../../shared/beatthis';
import { msg, MsgError, msgOf, type Msg } from '../../shared/i18n/messages';

type Ort = typeof import('onnxruntime-node');

/**
 * Export ONNX "musetric" du checkpoint final0 : parité vérifiée avec le modèle PyTorch (logits à 1e-4 près,
 * F-mesure 1.000). Fenêtres d'exactement 1500 images. NB : l'export "songbird" (83 Mo) a été écarté —
 * ses sorties sont erratiques selon la fenêtre (constaté sur le banc d'essai, même spectrogramme).
 */
export const MODEL = {
  file: 'beat_this_final0_musetric.onnx',
  url: 'https://huggingface.co/musetric/beat-this-onnx/resolve/main/beat_this.onnx',
  size: 190649026,
  sha256: '1337dc6c21257ed6b803418efc320df42b5d8eb296ef16648ef60457cd4b9e55',
};

let ort: Ort | null = null;
let ortError = '';
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ort = require('onnxruntime-node') as Ort;
} catch (e) {
  ortError = (e as Error).message;
}

export class BeatTracker {
  private session: Promise<import('onnxruntime-node').InferenceSession> | null = null;
  private download: Promise<string> | null = null;
  /** Avancement du téléchargement (0-100), null hors téléchargement. */
  progress: number | null = null;

  constructor(private dir: string, private onStatus: (m: Msg) => void = () => {}) {}

  available(): boolean {
    return !!ort;
  }

  private file(): string {
    return path.join(this.dir, MODEL.file);
  }

  /** Modèle présent et complet. */
  installed(): boolean {
    const f = this.file();
    return fs.existsSync(f) && fs.statSync(f).size === MODEL.size;
  }

  /** Supprime le modèle (libère 190 Mo) ; un téléchargement en cours se termine d'abord. */
  async removeModel(): Promise<void> {
    if (this.download) await this.download.catch(() => {});
    this.stopWorker();
    const s = this.session;
    this.session = null;
    if (s) await s.then((x) => x.release()).catch(() => {});
    fs.rmSync(this.file(), { force: true });
    this.onStatus(msg('bt.removed'));
  }

  /** Chemin du modèle, téléchargé et vérifié s'il n'est pas encore là. */
  ensureModel(): Promise<string> {
    const file = this.file();
    if (this.installed()) return Promise.resolve(file);
    if (this.download) return this.download;
    this.download = (async () => {
      fs.mkdirSync(this.dir, { recursive: true });
      this.progress = 0;
      this.onStatus(msg('bt.downloading', { pct: null }));
      const r = await fetch(MODEL.url);
      if (!r.ok || !r.body) throw new MsgError(msg('bt.http', { status: r.status }));
      const tmp = file + '.part';
      const out = fs.createWriteStream(tmp);
      const hash = crypto.createHash('sha256');
      let done = 0, lastPct = -1;
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        out.write(chunk);
        done += chunk.length;
        const pct = Math.floor((done / MODEL.size) * 100);
        if (pct !== lastPct) {
          this.progress = pct;
          if (pct % 2 === 0) this.onStatus(msg('bt.downloading', { pct }));
        }
        lastPct = pct;
      }
      await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
      if (hash.digest('hex') !== MODEL.sha256) {
        fs.rmSync(tmp, { force: true });
        throw new MsgError(msg('bt.corrupt'));
      }
      fs.renameSync(tmp, file);
      this.progress = null;
      this.onStatus(msg('bt.ready'));
      return file;
    })();
    this.download.then(
      () => (this.download = null),
      (e) => {
        this.download = null;
        this.progress = null;
        this.onStatus(msg('bt.failed', { cause: msgOf(e) }));
      },
    );
    return this.download;
  }

  private getSession() {
    if (!ort) throw new MsgError(msg('bt.onnx', { detail: ortError }));
    if (!this.session) {
      const o = ort;
      this.session = this.ensureModel().then((file) => o.InferenceSession.create(file, sessionOptions()));
      this.session.catch(() => (this.session = null));
    }
    return this.session;
  }

  /**
   * Logits temps / premiers temps image par image (50 images/s) pour un spectrogramme [frames × 128].
   * Dans un processus séparé quand c'est possible : ONNX Runtime calcule sur le fil qui l'appelle, et
   * une inférence dans le moteur le bloquerait ~1 s par fenêtre (positions des decks, timecode, interface).
   */
  async logits(mel: Float32Array, frames: number): Promise<{ beat: Float32Array; downbeat: Float32Array }> {
    const file = await this.ensureModel();
    if (fs.existsSync(WORKER) && !this.workerBroken) {
      try {
        const r = await this.inWorker(file, mel, frames);
        this.workerOk = true;
        return r;
      } catch (e) {
        // le processus n'a jamais marché (lancement impossible sur ce système) : calcul sur place désormais
        if (this.workerOk) throw e;
        this.workerBroken = true;
        console.warn('[beatthis] processus de calcul indisponible, calcul dans le moteur :', (e as Error).message);
      }
    }
    return computeLogits(await this.getSession(), ort!, mel, frames);
  }

  // ---- processus de calcul ----

  private child: ChildProcess | null = null;
  private pending = new Map<number, { resolve: (r: Logits) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private idle: NodeJS.Timeout | null = null;
  private workerOk = false;
  private workerBroken = false;

  private worker(): ChildProcess {
    if (this.child) return this.child;
    const c = fork(WORKER, [], {
      serialization: 'advanced', // tableaux typés transmis tels quels
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, // Electron : le processus tourne en Node, sans fenêtre
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    // priorité basse : l'interface, le son et le timecode passent avant
    try {
      if (c.pid) os.setPriority(c.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      /* pas le droit : priorité normale */
    }
    c.on('message', (m: { id: number; beat?: Float32Array; downbeat?: Float32Array; error?: string }) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error || !m.beat || !m.downbeat) p.reject(m.error ? new Error(m.error) : new MsgError(msg('bt.empty')));
      else p.resolve({ beat: m.beat, downbeat: m.downbeat });
    });
    c.on('error', (e) => {
      for (const p of this.pending.values()) p.reject(e);
      this.pending.clear();
      if (this.child === c) this.child = null;
    });
    c.on('exit', () => {
      if (this.child === c) this.child = null;
      for (const p of this.pending.values()) p.reject(new MsgError(msg('bt.workerStopped')));
      this.pending.clear();
    });
    this.child = c;
    return c;
  }

  private inWorker(file: string, mel: Float32Array, frames: number): Promise<Logits> {
    if (this.idle) clearTimeout(this.idle);
    const c = this.worker();
    const id = this.nextId++;
    return new Promise<Logits>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      c.send({ t: 'logits', id, file, mel, frames, threads: inferenceThreads() });
    }).finally(() => {
      // processus (et ses ~400 Mo) libéré après une minute sans calcul
      if (this.idle) clearTimeout(this.idle);
      this.idle = setTimeout(() => this.stopWorker(), 60000);
      this.idle.unref(); // ne retient pas un processus qui se termine
    });
  }

  stopWorker(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.child?.kill();
    this.child = null;
  }

  /** Temps et premiers temps (secondes), post-traitement "minimal" de la référence. */
  async track(mel: Float32Array, frames: number): Promise<{ beats: number[]; downbeats: number[] }> {
    const { beat, downbeat } = await this.logits(mel, frames);
    const beats = peaks(beat).map((f) => f / BT.fps);
    const downs = peaks(downbeat).map((f) => f / BT.fps);
    // chaque premier temps recalé sur le temps le plus proche
    const snapped = new Set<number>();
    for (const d of downs) {
      let best = -1, dist = Infinity;
      for (let i = 0; i < beats.length; i++) {
        const x = Math.abs(beats[i] - d);
        if (x < dist) {
          dist = x;
          best = i;
        }
      }
      if (best >= 0) snapped.add(best);
    }
    return { beats, downbeats: [...snapped].sort((a, b) => a - b).map((i) => beats[i]) };
  }
}

type Logits = { beat: Float32Array; downbeat: Float32Array };

/** Processus de calcul (dist/main/beatthis-worker.js), absent des outils de banc : calcul sur place. */
const WORKER = path.join(__dirname, 'beatthis-worker.js');

/** Threads de calcul : la moitié des cœurs logiques moins un, 8 au plus (le reste pour l'interface et le son). */
export function inferenceThreads(): number {
  return Math.max(1, Math.min(8, Math.floor(os.cpus().length / 2) - 1));
}

export function sessionOptions(threads = inferenceThreads()): import('onnxruntime-node').InferenceSession.SessionOptions {
  return { executionProviders: ['cpu'], logSeverityLevel: 3, intraOpNumThreads: threads, interOpNumThreads: 1 };
}

/** Inférence par fenêtres de 1500 images (contexte d'entraînement), recomposée comme la référence. */
export async function computeLogits(session: import('onnxruntime-node').InferenceSession, o: Ort, mel: Float32Array, frames: number): Promise<Logits> {
  const { chunk, border } = BT;
  // découpage de la référence (split_piece, avoid_short_end)
  const starts: number[] = [];
  for (let s = -border; s < frames - border; s += chunk - 2 * border) starts.push(s);
  if (frames > chunk - 2 * border) starts[starts.length - 1] = frames - (chunk - border);
  const beat = new Float32Array(frames).fill(-1000);
  const downbeat = new Float32Array(frames).fill(-1000);
  const inName = session.inputNames[0];
  // "keep_first" : on écrit de la dernière fenêtre à la première, les premières l'emportent
  for (let c = starts.length - 1; c >= 0; c--) {
    const start = starts[c];
    const from = Math.max(start, 0), to = Math.min(start + chunk, frames);
    const left = Math.max(0, -start);
    // le graphe attend toujours [1, 1500, 128] : complément par des zéros (morceaux courts, bords)
    const len = chunk;
    const input = new Float32Array(len * BT.nMels);
    input.set(mel.subarray(from * BT.nMels, to * BT.nMels), left * BT.nMels);
    const out = await session.run({ [inName]: new o.Tensor('float32', input, [1, len, BT.nMels]) });
    const b = out.beat.data as Float32Array, d = out.downbeat.data as Float32Array;
    // on jette les bordures, puis on place la prédiction dans le morceau
    for (let k = border; k < len - border; k++) {
      const pos = start + k;
      if (pos < 0 || pos >= frames) continue;
      beat[pos] = b[k];
      downbeat[pos] = d[k];
    }
  }
  return { beat, downbeat };
}

/** Maxima locaux sur ±3 images avec logit > 0, pics voisins (≤ 1 image) fusionnés à leur position moyenne. */
function peaks(x: Float32Array): number[] {
  const raw: number[] = [];
  for (let i = 0; i < x.length; i++) {
    if (x[i] <= 0) continue;
    let max = -Infinity;
    for (let k = Math.max(0, i - 3); k <= Math.min(x.length - 1, i + 3); k++) if (x[k] > max) max = x[k];
    if (x[i] === max) raw.push(i);
  }
  const out: number[] = [];
  let group: number[] = [];
  for (const p of raw) {
    if (group.length && p - group[group.length - 1] > 1) {
      out.push(group.reduce((s, v) => s + v, 0) / group.length);
      group = [];
    }
    group.push(p);
  }
  if (group.length) out.push(group.reduce((s, v) => s + v, 0) / group.length);
  return out;
}
