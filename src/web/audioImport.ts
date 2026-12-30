// Import de fichiers audio (mode Local) : liaison du fichier (chemin, sans copie), décodage dans la fenêtre,
// calcul de la waveform 3 bandes, puis envoi au moteur.
//
// Fluidité :
//  - les fichiers sont liés tout de suite (ils apparaissent dans la liste), l'analyse suit dans une file,
//    un morceau à la fois, en arrière-plan : on peut en ajouter d'autres pendant qu'elle tourne ;
//  - les calculs lourds (enveloppes, spectrogramme) tournent dans un worker, hors du fil de l'interface ;
//  - en deux temps : la waveform est envoyée dès qu'elle est prête (le morceau est utilisable, avec une
//    grille provisoire), puis Beat This! affine la grille et l'analyse quelques secondes plus tard.

import type { LibraryTrack } from '../shared/types';
import { BEAT_GRID_VERSION, BT } from '../shared/beatthis';
import { computeBands, decodeAudio, monoAt, PPS, toBase64 } from './bands';
import { errText, T } from './i18n';
import { MsgError, type Msg } from '../shared/i18n/messages';
import { getState, type ImportStep, send, setImports } from './store';

export const AUDIO_EXT = ['.mp3', '.wav', '.aif', '.aiff', '.flac', '.m4a', '.aac', '.ogg'];

export function isAudioFile(f: File): boolean {
  const n = f.name.toLowerCase();
  return AUDIO_EXT.some((e) => n.endsWith(e));
}

function job(name: string, step: ImportStep | null): void {
  const others = getState().imports.filter((j) => j.name !== name);
  setImports(step ? [...others, { name, step }] : others);
}

/** Beat This! activé dans les réglages, modèle téléchargé, moteur capable de l'exécuter. */
export function beatThisReady(): boolean {
  const b = getState().status?.beatTracker;
  return !!b && b.available && b.enabled && b.installed;
}

// ---- Worker de calcul ----

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

function work<T>(msg: Record<string, unknown>, transfer: Transferable[]): Promise<T> {
  if (!worker) {
    worker = new Worker('/importWorker.js');
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data);
    };
  }
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker!.postMessage({ ...msg, id }, transfer);
  });
}

/** Enveloppe d'une bande dans le worker (copie du signal : l'AudioBuffer garde le sien). */
const envelopeInWorker = async (x: Float32Array, sampleRate: number): Promise<Uint8Array> => {
  const samples = x.slice();
  return (await work<{ env: Uint8Array }>({ op: 'envelope', samples, sampleRate }, [samples.buffer])).env;
};

// ---- Analyse d'un morceau ----

/** Décode le fichier, envoie la waveform (morceau utilisable), puis le spectrogramme pour Beat This!. */
export async function analyzeTrack(id: string, name: string, data: ArrayBuffer, onWaveform?: () => void): Promise<void> {
  job(name, 'decoding');
  const audio = await decodeAudio(data);
  job(name, 'waveform');
  const bands = await computeBands(audio, envelopeInWorker);
  const r = await fetch(`/api/library/${id}/waveform`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pps: PPS, durationMs: audio.duration * 1000, low: toBase64(bands.low), mid: toBase64(bands.mid), high: toBase64(bands.high) }),
  });
  if (!r.ok) throw new Error(T.imp.analysisRefused(r.status));
  onWaveform?.();
  // grille précise : Beat This!, s'il est activé dans les réglages et son modèle téléchargé
  if (!beatThisReady()) return;
  job(name, 'beatgrid');
  const mono = await monoAt(audio, BT.sampleRate);
  const mel = await work<{ data: Float32Array; frames: number }>({ op: 'mel', mono }, [mono.buffer]);
  const b = await fetch(`/api/library/${id}/beats`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-mel-frames': String(mel.frames) },
    body: new Blob([mel.data as Float32Array<ArrayBuffer>]),
  });
  if (!b.ok) throw new Error(T.imp.gridRefused(b.status));
}

// ---- File d'analyse (un morceau à la fois, en arrière-plan) ----

interface Task {
  name: string;
  /** Morceau concerné : jamais deux fois dans la file (ou en cours). */
  trackId?: string;
  run: () => Promise<void>;
}
const queue: Task[] = [];
let running = false;
let current: Task | null = null;

function enqueue(t: Task): void {
  if (t.trackId && (current?.trackId === t.trackId || queue.some((q) => q.trackId === t.trackId))) return;
  queue.push(t);
  job(t.name, 'waiting');
  void pump();
}

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (let t = queue.shift(); t; t = queue.shift()) {
      current = t;
      try {
        await t.run();
      } catch (e) {
        alert(T.common.withDetail(t.name, errText(e)));
      } finally {
        current = null;
        job(t.name, null);
      }
    }
  } finally {
    running = false;
    setTimeout(upgradeOldTracks, 500);
  }
}

// ---- Réanalyse automatique des morceaux analysés avec une ancienne version du beatgrid ----

const failed = new Set<string>();
let upgrading = false;

/** Réanalyse (un par un, en arrière-plan, après les imports) des morceaux dont le beatgrid est antérieur à Beat This!. */
export function upgradeOldTracks(): void {
  if (upgrading || running || queue.length || !canLinkFiles() || !beatThisReady()) return;
  const st = getState();
  if (st.status?.mode !== 'local' || st.readOnly) return;
  const busy = new Set(st.imports.map((j) => j.name));
  const t = st.library.tracks.find(
    (x) => x.analyzed && !x.missing && (x.gridVersion ?? 0) < BEAT_GRID_VERSION && !failed.has(x.id) && !busy.has(x.fileName),
  );
  if (!t) return;
  upgrading = true;
  // une seule tentative par session : si Beat This! ne trouve pas de grille exploitable, la version reste
  // ancienne et le morceau serait repris en boucle
  failed.add(t.id);
  reanalyzeFromServer(t, true)
    .catch(() => {})
    .finally(() => {
      upgrading = false;
      setTimeout(upgradeOldTracks, 500);
    });
}

/** Ré-analyse un morceau déjà importé (fichier relu depuis le moteur). */
export async function reanalyzeFromServer(t: LibraryTrack, silent = false): Promise<void> {
  // demandé par l'utilisateur : dans la file, comme un import
  if (!silent) return enqueue({ name: t.fileName, trackId: t.id, run: () => reanalyzeFromServer(t, true) });
  try {
    const r = await fetch(`/api/library/${t.id}/audio`);
    if (!r.ok) throw new Error(T.imp.unreadable(r.status));
    await analyzeTrack(t.id, t.fileName, await r.arrayBuffer());
  } catch (e) {
    if (silent) throw e;
    alert(T.common.withDetail(t.fileName, errText(e)));
  } finally {
    job(t.fileName, null);
  }
}

declare global {
  interface Window {
    /** Exposé par le preload Electron (absent dans un navigateur). */
    axis?: {
      pathForFile(file: File): string;
      platform?: string;
      onFullscreen?(cb: (on: boolean) => void): void;
      onMenu?(cb: (action: string) => void): void;
      /** Langue de l'interface, pour le menu macOS. */
      setLanguage?(lang: string): void;
      versions?: { electron: string; chrome: string; node: string };
    };
  }
}

/** Les morceaux sont liés par leur chemin : possible seulement dans la fenêtre Arielo (Electron). */
export function canLinkFiles(): boolean {
  return !!window.axis;
}

function filePath(f: File): string {
  const p = window.axis?.pathForFile(f) ?? '';
  if (!p) throw new Error(T.imp.windowOnly);
  return p;
}

async function postJson(url: string, body: unknown): Promise<LibraryTrack> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) {
    const { error }: { error?: Msg } = await r.json().catch(() => ({}));
    throw error ? new MsgError(error) : new Error(T.imp.error(r.status));
  }
  return r.json();
}

/** Relocalise un morceau introuvable ; relance l'analyse si le contenu a changé. */
export async function relocate(t: LibraryTrack, f: File): Promise<void> {
  try {
    job(f.name, 'relocating');
    const nt = await postJson(`/api/library/${t.id}/relink`, { path: filePath(f) });
    if (!nt.analyzed) enqueue({ name: f.name, trackId: nt.id, run: async () => analyzeTrack(nt.id, f.name, await f.arrayBuffer()) });
    else job(f.name, null);
  } catch (e) {
    alert(T.common.withDetail(f.name, errText(e)));
    job(f.name, null);
  }
}

/**
 * Lie des fichiers à la bibliothèque (sans copie, immédiat), puis met leur analyse en file d'attente.
 * `deck` : le premier morceau est chargé sur ce deck dès que sa waveform est prête.
 */
export async function importFiles(files: File[], opts: { playlistId?: string; deck?: number } = {}): Promise<LibraryTrack[]> {
  const out: LibraryTrack[] = [];
  for (const f of files.filter(isAudioFile)) {
    try {
      const t = await postJson('/api/library/link', { path: filePath(f), playlist: opts.playlistId ?? '' });
      out.push(t);
      const load = opts.deck !== undefined && out.length === 1 ? opts.deck : null;
      if (t.analyzed) {
        if (load !== null) send({ t: 'local', deck: load, action: 'load', trackId: t.id });
        continue;
      }
      enqueue({
        name: f.name,
        trackId: t.id,
        run: async () =>
          analyzeTrack(t.id, f.name, await f.arrayBuffer(), () => {
            if (load !== null) send({ t: 'local', deck: load, action: 'load', trackId: t.id });
          }),
      });
    } catch (e) {
      alert(T.common.withDetail(f.name, errText(e)));
    }
  }
  return out;
}

/** Fichiers audio d'un événement de glisser-déposer. */
export function droppedFiles(e: DragEvent): File[] {
  return Array.from(e.dataTransfer?.files ?? []).filter(isAudioFile);
}

export const TRACK_MIME = 'application/x-axis-track';
