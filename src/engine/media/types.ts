import type { TrackInfo } from '../../shared/types';

export interface Beat {
  /** Position dans la mesure, 1..4. */
  beat: number;
  /** BPM * 1 (ex. 128.00). */
  bpm: number;
  timeMs: number;
}

/** Waveform détaillée, 3 bandes 0..255, `pps` points par seconde. */
export interface Waveform {
  pps: number;
  low: Uint8Array;
  mid: Uint8Array;
  high: Uint8Array;
}

export type PhraseKind = 'intro' | 'up' | 'down' | 'chorus' | 'verse' | 'bridge' | 'outro';

export interface Phrase {
  /** Beat de début (1 = premier beat du beatgrid). */
  beat: number;
  kind: PhraseKind;
  /** Libellé rekordbox d'origine, ex. "Up 2". */
  label: string;
}

export interface PhraseData {
  mood: 'high' | 'mid' | 'low';
  endBeat: number;
  phrases: Phrase[];
}

export interface TrackAssets {
  info: TrackInfo;
  beats: Beat[];
  waveform: Waveform | null;
  phrases: PhraseData | null;
  /** Beatgrid calculé par Arielo (mode Local) : version de l'algorithme. Absent = beatgrid rekordbox. */
  gridVersion?: number;
}
