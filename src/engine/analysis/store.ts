// Cache disque des morceaux vus (infos, beatgrid, waveform, phrases) et de leurs analyses.

import fs from 'node:fs';
import path from 'node:path';
import { OUTPUT_KINDS } from '../../shared/types';
import type { Annotation, SectionMark, TrackAnalysis, WaveformPayload } from '../../shared/types';
import type { Beat, TrackAssets, Waveform } from '../media/types';
import { buildBeatGrid, INTERNAL_GRID_VERSION } from './beats';
import { analyzeStructure, ANALYSIS_VERSION, barTimes, sectionsFromMarks } from './structure';

interface StoredAssets {
  info: TrackAssets['info'];
  beats: TrackAssets['beats'];
  phrases: TrackAssets['phrases'];
  waveform: { pps: number; low: string; mid: string; high: string } | null;
  gridVersion?: number;
}

/** Durée (ms) réellement couverte par une waveform : jusqu'à son dernier point non nul (une waveform en cours
 *  de calcul par un player est complétée par des zéros). */
export function waveformFilledMs(w: Waveform | null | undefined): number {
  if (!w) return 0;
  let i = w.low.length - 1;
  while (i >= 0 && !w.low[i] && !w.mid[i] && !w.high[i]) i--;
  return ((i + 1) / w.pps) * 1000;
}

/** Signature d'une grille : premier temps, position du premier temps 1, nombre de temps. */
export function gridSignature(beats: Beat[]): string {
  const d = beats.findIndex((b) => b.beat === 1);
  return beats.length ? `${beats[0].timeMs}:${d}:${beats.length}` : '';
}

/**
 * Applique une correction manuelle à une grille : décalage de tous les temps (ms), puis renumérotation
 * (shift = +1 : le temps 1 passe sur le temps suivant). Les temps sortis du morceau sont retirés, ceux qui
 * manquent au début sont ajoutés.
 */
export function adjustBeats(beats: Beat[], shift: number, offsetMs: number, durationMs: number): Beat[] {
  if (!beats.length) return beats;
  const step = beats.length > 1 ? (beats[beats.length - 1].timeMs - beats[0].timeMs) / (beats.length - 1) : 500;
  let out = beats.map((b) => ({ ...b, timeMs: Math.round(b.timeMs + offsetMs), beat: ((((b.beat - 1 - shift) % 4) + 4) % 4) + 1 }));
  out = out.filter((b) => b.timeMs >= 0 && b.timeMs < durationMs);
  while (out.length && out[0].timeMs - step >= 0) {
    const f = out[0];
    out.unshift({ ...f, timeMs: Math.round(f.timeMs - step), beat: ((f.beat + 2) % 4) + 1 });
  }
  return out;
}

export class AnalysisStore {
  private dir: string;
  private assets = new Map<string, TrackAssets>();
  private analyses = new Map<string, TrackAnalysis>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'tracks');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private file(key: string, kind: 'assets' | 'analysis' | 'annotation'): string {
    return path.join(this.dir, `${key.replace(/[^a-zA-Z0-9_-]/g, '_')}.${kind}.json`);
  }

  // ---- Annotations (sections posées à la main : remplacent l'analyse automatique) ----

  private annotations = new Map<string, Annotation | null>();

  getAnnotation(key: string): Annotation | null {
    if (this.annotations.has(key)) return this.annotations.get(key)!;
    let a: Annotation | null = null;
    try {
      a = JSON.parse(fs.readFileSync(this.file(key, 'annotation'), 'utf8'));
    } catch {}
    this.annotations.set(key, a);
    return a;
  }

  setAnnotation(key: string, marks: SectionMark[] | null): void {
    const f = this.file(key, 'annotation');
    if (!marks || !marks.length) {
      this.annotations.set(key, null);
      fs.promises.rm(f, { force: true }).catch(() => {});
      return;
    }
    const clean = marks
      .filter((m) => OUTPUT_KINDS.includes(m.kind) && Number.isFinite(m.startMs) && m.startMs >= 0)
      .map((m) => ({ kind: m.kind, startMs: Math.round(m.startMs) }))
      .sort((x, y) => x.startMs - y.startMs);
    const a: Annotation = { key, marks: clean, updatedAt: Date.now() };
    this.annotations.set(key, a);
    fs.writeFileSync(f, JSON.stringify(a, null, 1));
  }

  /** Nombre de morceaux qui ont une correction des Key Points. */
  annotationCount(): number {
    try {
      return fs.readdirSync(this.dir).filter((f) => f.endsWith('.annotation.json')).length;
    } catch {
      return 0;
    }
  }

  /**
   * Retire toutes les corrections des Key Points : les fichiers sont déplacés dans
   * `<données>/annotations-archive/<date>/` (récupérables, et le banc d'essai peut encore s'en servir).
   * Renvoie les clés des morceaux concernés.
   */
  archiveAnnotations(): string[] {
    const files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.annotation.json'));
    if (!files.length) return [];
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const dest = path.join(path.dirname(this.dir), 'annotations-archive', stamp);
    fs.mkdirSync(dest, { recursive: true });
    const keys: string[] = [];
    for (const f of files) {
      fs.renameSync(path.join(this.dir, f), path.join(dest, f));
      keys.push(f.slice(0, -'.annotation.json'.length));
    }
    this.annotations.clear();
    return keys;
  }

  // ---- Jumeaux : morceau CDJ (titre/artiste/durée) <-> morceau de la bibliothèque Local (fichier) ----

  private twins = new Map<string, string>();

  setTwin(key: string, localId: string | null): void {
    if (localId && localId !== key) this.twins.set(key, localId);
    else this.twins.delete(key);
  }

  /** Analyse affichée : l'annotation si elle existe (celle du jumeau Local à défaut), sinon l'analyse automatique. */
  private withAnnotation(auto: TrackAnalysis | null, key: string): TrackAnalysis | null {
    const twin = this.twins.get(key);
    const ann = this.getAnnotation(key) ?? (twin ? this.getAnnotation(twin) : null);
    if (!ann) return auto;
    const a = this.getAssets(key);
    const durationMs = a?.info.durationMs ?? auto?.durationMs ?? 0;
    if (!durationMs) return auto;
    const bars = a ? barTimes(a.beats, durationMs, a.info.bpm) : [];
    return {
      key,
      version: ANALYSIS_VERSION,
      durationMs,
      bpm: a?.info.bpm ?? auto?.bpm ?? 0,
      sections: sectionsFromMarks(ann.marks, durationMs, bars),
      inputs: ['manuel'],
      createdAt: ann.updatedAt,
      manual: true,
      grid: a ? `${gridSignature(a.beats)}~${Math.round(waveformFilledMs(a.waveform))}` : undefined,
    };
  }

  putAssets(a: TrackAssets): void {
    this.assets.set(a.info.key, a);
    const s: StoredAssets = {
      info: a.info,
      beats: a.beats,
      phrases: a.phrases,
      waveform: a.waveform && {
        pps: a.waveform.pps,
        low: Buffer.from(a.waveform.low).toString('base64'),
        mid: Buffer.from(a.waveform.mid).toString('base64'),
        high: Buffer.from(a.waveform.high).toString('base64'),
      },
      gridVersion: a.gridVersion,
    };
    fs.promises.writeFile(this.file(a.info.key, 'assets'), JSON.stringify(s)).catch(() => {});
  }

  getAssets(key: string): TrackAssets | null {
    const mem = this.assets.get(key);
    if (mem) return mem;
    try {
      const s: StoredAssets = JSON.parse(fs.readFileSync(this.file(key, 'assets'), 'utf8'));
      const dec = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
      const a: TrackAssets = {
        info: s.info,
        beats: s.beats,
        phrases: s.phrases,
        waveform: s.waveform && { pps: s.waveform.pps, low: dec(s.waveform.low), mid: dec(s.waveform.mid), high: dec(s.waveform.high) },
        gridVersion: s.gridVersion,
      };
      // beatgrid de la toute première version de l'algorithme interne : on le refait tout de suite avec la
      // version interne courante (l'interface relancera ensuite Beat This!, qui a besoin de l'audio)
      if (a.info.slot === 'Local' && a.waveform && (a.gridVersion ?? 1) < INTERNAL_GRID_VERSION) {
        const grid = buildBeatGrid(a.waveform, a.info.durationMs);
        a.beats = grid?.beats ?? [];
        a.info = { ...a.info, bpm: grid?.bpm ?? 0 };
        a.gridVersion = INTERNAL_GRID_VERSION;
        this.putAssets(a);
        this.analyses.delete(key);
      }
      this.assets.set(key, a);
      return a;
    } catch {
      return null;
    }
  }

  /** Analyse affichée en cache (annotation prioritaire), ou null s'il faut analyser. */
  getAnalysis(key: string): TrackAnalysis | null {
    const auto = this.getAutoAnalysis(key);
    return auto ? this.withAnnotation(auto, key) : null;
  }

  private getAutoAnalysis(key: string): TrackAnalysis | null {
    const mem = this.analyses.get(key);
    if (mem) return mem;
    try {
      const a: TrackAnalysis = JSON.parse(fs.readFileSync(this.file(key, 'analysis'), 'utf8'));
      if (a.version !== ANALYSIS_VERSION) return null;
      this.analyses.set(key, a);
      return a;
    } catch {
      return null;
    }
  }

  /** Analyse (ou renvoie le cache). `force` relance l'analyse automatique. L'annotation reste prioritaire. */
  analyze(key: string, force = false): TrackAnalysis | null {
    return this.withAnnotation(this.autoAnalyze(key, force), key);
  }

  /** Analyse automatique seule (ignore l'annotation). */
  autoAnalyze(key: string, force = false): TrackAnalysis | null {
    if (!force) {
      const cached = this.getAutoAnalysis(key);
      if (cached) return cached;
    }
    const a = this.getAssets(key);
    if (!a) return null;
    const inputs: string[] = [];
    if (a.waveform) inputs.push('waveform');
    if (a.beats.length) inputs.push('beatgrid');
    if (a.phrases) inputs.push('rekordbox-phrases');
    const analysis: TrackAnalysis = {
      key,
      version: ANALYSIS_VERSION,
      durationMs: a.info.durationMs,
      bpm: a.info.bpm,
      sections: analyzeStructure({ durationMs: a.info.durationMs, bpm: a.info.bpm, beats: a.beats, waveform: a.waveform, phrases: a.phrases }),
      inputs,
      createdAt: Date.now(),
      // grille + longueur de waveform : l'interface recharge la waveform si l'une ou l'autre change
      grid: `${gridSignature(a.beats)}~${Math.round(waveformFilledMs(a.waveform))}`,
    };
    this.analyses.set(key, analysis);
    fs.promises.writeFile(this.file(key, 'analysis'), JSON.stringify(analysis)).catch(() => {});
    return analysis;
  }

  waveformPayload(key: string): WaveformPayload | null {
    const a = this.getAssets(key);
    if (!a?.waveform) return null;
    const w = a.waveform;
    const n = w.low.length;
    const data = Buffer.alloc(n * 3);
    for (let i = 0; i < n; i++) {
      data[i * 3] = w.low[i];
      data[i * 3 + 1] = w.mid[i];
      data[i * 3 + 2] = w.high[i];
    }
    const bars = barTimes(a.beats, a.info.durationMs, a.info.bpm).slice(0, -1);
    const beats = a.beats.map((b) => b.timeMs);
    return { key, pps: w.pps, durationMs: a.info.durationMs, data: data.toString('base64'), bars, beats };
  }
}
