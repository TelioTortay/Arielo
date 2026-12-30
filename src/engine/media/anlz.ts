// Parseur des fichiers d'analyse rekordbox (ANLZxxxx.DAT / .EXT / .2EX).
// Format documenté par Deep Symmetry (crate-digger / dysentery). Big-endian.
//
//  PQTZ  beatgrid                       (.DAT)
//  PWV3  waveform détaillée mono        (.EXT)
//  PWV5  waveform détaillée couleur     (.EXT)
//  PWV7  waveform détaillée 3 bandes    (.2EX, CDJ-3000)
//  PSSI  phrases (song structure)       (.EXT)

import { RB_CALIBRATION } from './calibration';
import type { Beat, PhraseData, PhraseKind, Waveform } from './types';
import { msg, MsgError } from '../../shared/i18n/messages';

export interface AnlzFile {
  beats?: Beat[];
  waveform?: Waveform;
  waveformKind?: 'PWV3' | 'PWV5' | 'PWV7';
  phrases?: PhraseData;
  /** Chemin du fichier audio d'origine (tag PPTH). */
  path?: string;
}

const PSSI_MASK = [0xcb, 0xe1, 0xee, 0xfa, 0xe5, 0xee, 0xad, 0xee, 0xe9, 0xd2, 0xe9, 0xeb, 0xe1, 0xe9, 0xf3, 0xe8, 0xe9, 0xf4, 0xe1];

/**
 * raw : bandes telles que rekordbox les stocke. Par défaut, elles sont ramenées à l'échelle des bandes
 * qu'Arielo calcule depuis l'audio (`calibration.ts`), sur lesquelles l'analyse de structure est réglée.
 */
export function parseAnlz(buf: Buffer, opts: { raw?: boolean } = {}): AnlzFile {
  const out: AnlzFile = {};
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'PMAI') throw new MsgError(msg('anlz.bad'));
  let pos = buf.readUInt32BE(4);
  while (pos + 12 <= buf.length) {
    const tag = buf.toString('ascii', pos, pos + 4);
    const lenHeader = buf.readUInt32BE(pos + 4);
    const lenTag = buf.readUInt32BE(pos + 8);
    if (lenTag < 12 || pos + lenTag > buf.length) break;
    const t = buf.subarray(pos, pos + lenTag);
    try {
      switch (tag) {
        case 'PQTZ':
          out.beats = parseBeatGrid(t, lenHeader);
          break;
        case 'PWV7':
          out.waveform = parsePwv7(t, lenHeader);
          out.waveformKind = 'PWV7';
          break;
        case 'PWV5':
          if (out.waveformKind !== 'PWV7') {
            out.waveform = parsePwv5(t, lenHeader);
            out.waveformKind = 'PWV5';
          }
          break;
        case 'PWV3':
          if (!out.waveform) {
            out.waveform = parsePwv3(t, lenHeader);
            out.waveformKind = 'PWV3';
          }
          break;
        case 'PSSI':
          out.phrases = parsePssi(t, lenHeader);
          break;
        case 'PPTH': {
          // chemin du fichier audio analysé (UTF-16BE, terminé par un nul)
          const len = t.readUInt32BE(12);
          const raw = Buffer.from(t.subarray(lenHeader, lenHeader + (len & ~1)));
          out.path = raw.swap16().toString('utf16le').replace(/\0+$/, '');
          break;
        }
      }
    } catch {
      /* section corrompue : on l'ignore */
    }
    pos += lenTag;
  }
  if (!opts.raw && out.waveform && (out.waveformKind === 'PWV7' || out.waveformKind === 'PWV5')) out.waveform = calibrate(out.waveform, out.waveformKind);
  return out;
}

/** Bandes rekordbox -> échelle des bandes Arielo (table de correspondance des quantiles). */
function calibrate(w: Waveform, kind: 'PWV7' | 'PWV5'): Waveform {
  const c = RB_CALIBRATION[kind];
  if (!c) return w;
  // 0 reste 0 : un silence reste un silence, et surtout la fin d'une waveform que le player n'a pas encore
  // calculée (complétée par des zéros) reste reconnaissable (waveformFilledMs). La table envoyait 0 sur
  // (0, 1, 5) : une waveform à moitié calculée passait pour complète.
  const map = (a: Uint8Array, lut: number[]) => a.map((v) => (v === 0 ? 0 : lut[v] ?? v));
  return { pps: w.pps, low: map(w.low, c.low), mid: map(w.mid, c.mid), high: map(w.high, c.high) };
}

/**
 * Nombre de points d'une waveform. Celui annoncé est gardé tel quel s'il est plausible : une platine qui
 * analyse encore le morceau envoie une section plus courte que le nombre annoncé, la fin à zéro veut dire
 * « pas encore calculé » (waveformFilledMs). Au-delà de 2 h de morceau, la section est abîmée : on s'en tient
 * aux points présents (des centaines de millions de points annoncés faisaient allouer des centaines de Mo et
 * figeaient le moteur plusieurs secondes).
 */
function pointCount(t: Buffer, lenHeader: number, bytesPerPoint: number): number {
  const declared = t.readUInt32BE(16);
  if (declared <= 150 * 7200) return declared;
  return Math.max(0, Math.floor((t.length - lenHeader) / bytesPerPoint));
}

function parseBeatGrid(t: Buffer, lenHeader: number): Beat[] {
  const n = t.readUInt32BE(20);
  const beats: Beat[] = [];
  for (let i = 0; i < n; i++) {
    const o = lenHeader + i * 8;
    if (o + 8 > t.length) break;
    beats.push({ beat: t.readUInt16BE(o), bpm: t.readUInt16BE(o + 2) / 100, timeMs: t.readUInt32BE(o + 4) });
  }
  return beats;
}

/**
 * PWV7 : 3 octets par point (grave, médium, aigu), 150 points/s. Ordre vérifié par corrélation avec des
 * bandes calculées depuis l'audio sur de vrais exports CDJ-3000 (0,9 sur la diagonale) : l'ordre
 * « médium, aigu, grave » lu auparavant faisait chercher les drops dans les aigus.
 */
function parsePwv7(t: Buffer, lenHeader: number): Waveform {
  const n = pointCount(t, lenHeader, 3);
  const low = new Uint8Array(n), mid = new Uint8Array(n), high = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = lenHeader + i * 3;
    if (o + 3 > t.length) break;
    low[i] = t[o];
    mid[i] = t[o + 1];
    high[i] = t[o + 2];
  }
  return { pps: 150, low, mid, high };
}

/**
 * PWV5 : 2 octets par point. Bits 15-13 rouge, 12-10 vert, 9-7 bleu, 6-2 hauteur.
 * rekordbox colore grave=rouge, médium=vert, aigu=bleu : on en déduit 3 bandes approximatives.
 */
function parsePwv5(t: Buffer, lenHeader: number): Waveform {
  const n = pointCount(t, lenHeader, 2);
  const low = new Uint8Array(n), mid = new Uint8Array(n), high = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = lenHeader + i * 2;
    if (o + 2 > t.length) break;
    const v = t.readUInt16BE(o);
    const r = (v >> 13) & 7, g = (v >> 10) & 7, b = (v >> 7) & 7;
    const h = ((v >> 2) & 31) / 31;
    low[i] = Math.round(h * (r / 7) * 255);
    mid[i] = Math.round(h * (g / 7) * 255);
    high[i] = Math.round(h * (b / 7) * 255);
  }
  return { pps: 150, low, mid, high };
}

/** PWV3 : 1 octet par point, hauteur 5 bits + blancheur 3 bits. */
function parsePwv3(t: Buffer, lenHeader: number): Waveform {
  const n = pointCount(t, lenHeader, 1);
  const low = new Uint8Array(n), mid = new Uint8Array(n), high = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = lenHeader + i;
    if (o >= t.length) break;
    const h = (t[o] & 31) / 31;
    const w = ((t[o] >> 5) & 7) / 7;
    low[i] = Math.round(h * (1 - w * 0.5) * 255);
    mid[i] = Math.round(h * 0.6 * 255);
    high[i] = Math.round(h * w * 255);
  }
  return { pps: 150, low, mid, high };
}

function parsePssi(tag: Buffer, lenHeader: number): PhraseData {
  const t = Buffer.from(tag); // copie : on va peut-être démasquer
  const lenEntryBytes = t.readUInt32BE(12);
  const count = t.readUInt16BE(16);
  let mood = t.readUInt16BE(18);
  if (mood < 1 || mood > 3) {
    // Exports rekordbox 6+ : contenu masqué par XOR à partir de l'octet 18.
    for (let i = 18; i < t.length; i++) t[i] ^= (PSSI_MASK[(i - 18) % PSSI_MASK.length] + count) & 0xff;
    mood = t.readUInt16BE(18);
  }
  const moodName = mood === 1 ? 'high' : mood === 2 ? 'mid' : 'low';
  const endBeat = t.readUInt16BE(26);
  const phrases: PhraseData['phrases'] = [];
  for (let i = 0; i < count; i++) {
    const o = lenHeader + i * lenEntryBytes;
    if (o + 6 > t.length) break;
    const beat = t.readUInt16BE(o + 2);
    const kind = t.readUInt16BE(o + 4);
    const [k, label] = phraseKind(moodName, kind);
    phrases.push({ beat, kind: k, label });
  }
  return { mood: moodName, endBeat, phrases };
}

function phraseKind(mood: 'high' | 'mid' | 'low', id: number): [PhraseKind, string] {
  if (mood === 'high') {
    switch (id) {
      case 1: return ['intro', 'Intro'];
      case 2: return ['up', 'Up'];
      case 3: return ['down', 'Down'];
      case 5: return ['chorus', 'Chorus'];
      case 6: return ['outro', 'Outro'];
    }
  } else if (mood === 'mid') {
    if (id === 1) return ['intro', 'Intro'];
    if (id >= 2 && id <= 7) return ['verse', `Verse ${id - 1}`];
    if (id === 8) return ['bridge', 'Bridge'];
    if (id === 9) return ['chorus', 'Chorus'];
    if (id === 10) return ['outro', 'Outro'];
  } else {
    if (id === 1) return ['intro', 'Intro'];
    if (id >= 2 && id <= 4) return ['verse', 'Verse 1'];
    if (id >= 5 && id <= 7) return ['verse', 'Verse 2'];
    if (id === 8) return ['bridge', 'Bridge'];
    if (id === 9) return ['chorus', 'Chorus'];
    if (id === 10) return ['outro', 'Outro'];
  }
  return ['verse', `Phrase ${id}`];
}
