// Partie Node du banc d'essai (processus principal Electron).
//  - Beat This! via ONNX Runtime (aide à l'annotation uniquement) ;
//  - lecture des fichiers d'analyse rekordbox (ANLZ) : les mêmes données que celles envoyées par les CDJ.
import fs from 'node:fs';
import path from 'node:path';
import { parseAnlz } from '../../engine/media/anlz';
import type { AnlzFile } from '../../engine/media/anlz';

export { BeatTracker } from '../../engine/analysis/beatthis';

/**
 * Index des analyses rekordbox d'un dossier (export clé USB : <clé>/PIONEER/USBANLZ, ou dossier
 * share/PIONEER/USBANLZ de rekordbox). Clé = nom du fichier audio en minuscules (tag PPTH).
 * Les tags du .DAT, .EXT et .2EX d'un même morceau sont fusionnés (PWV7 > PWV5 > PWV3).
 */
export function indexAnlz(dir: string): Map<string, AnlzFile> {
  const out = new Map<string, AnlzFile>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^ANLZ.*\.DAT$/i.test(e.name)) {
        const merged: AnlzFile = {};
        for (const ext of ['.DAT', '.EXT', '.2EX']) {
          const f = p.replace(/\.DAT$/i, ext);
          if (!fs.existsSync(f)) continue;
          try {
            const a = parseAnlz(fs.readFileSync(f));
            const rank = (k?: string) => (k === 'PWV7' ? 3 : k === 'PWV5' ? 2 : k === 'PWV3' ? 1 : 0);
            if (a.beats && !merged.beats) merged.beats = a.beats;
            if (a.phrases && !merged.phrases) merged.phrases = a.phrases;
            if (a.path && !merged.path) merged.path = a.path;
            if (a.waveform && rank(a.waveformKind) > rank(merged.waveformKind)) {
              merged.waveform = a.waveform;
              merged.waveformKind = a.waveformKind;
            }
          } catch {}
        }
        if (merged.path) out.set(path.basename(merged.path.replace(/\\/g, '/')).toLowerCase(), merged);
      }
    }
  };
  walk(dir);
  return out;
}

/** Résumé lisible de ce que contient une analyse rekordbox (pour vérifier les données réelles). */
export function describeAnlz(a: AnlzFile): string {
  const w = a.waveform;
  const ph = a.phrases ? `${a.phrases.phrases.length} phrases (${a.phrases.mood}) : ${a.phrases.phrases.map((p) => `${p.label}@${p.beat}`).join(' ')}` : 'pas de PSSI';
  return `grille ${a.beats?.length ?? 0} temps, waveform ${a.waveformKind ?? 'aucune'}${w ? ` (${w.low.length} pts)` : ''}, ${ph}`;
}
