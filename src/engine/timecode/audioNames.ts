// Noms des cartes son sous macOS. RtAudio les lit dans l'ancien encodage du système (MacRoman) : tout caractère
// spécial arrive abîmé (« R�DE ») et ne peut pas être retrouvé à partir du texte reçu. Le vrai nom est demandé à
// macOS (system_profiler), dans un processus à part : ~0,2 s, sans bloquer le moteur.

import { execFile } from 'node:child_process';

const BROKEN = '\uFFFD';

/** Nom abîmé par RtAudio -> vrai nom. */
const known = new Map<string, string>();
let running: Promise<boolean> | null = null;

/** Vrai nom correspondant à un nom abîmé : identique, sauf là où les caractères sont perdus. */
export function matchDeviceName(raw: string, real: string[]): string | null {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // une suite de n caractères perdus vaut 1 à n vrais caractères
  const re = new RegExp(`^${raw.split(/(\uFFFD+)/).map((p) => (p.startsWith(BROKEN) ? `[^\\x00-\\x7f]{1,${p.length}}` : esc(p))).join('')}$`, 'u');
  return real.find((n) => re.test(n)) ?? null;
}

/** Noms « fabricant: carte », comme RtAudio les compose. */
export function parseProfiler(json: string): string[] {
  const data = JSON.parse(json) as { SPAudioDataType?: { _items?: Record<string, unknown>[] }[] };
  return (data.SPAudioDataType ?? []).flatMap((g) => g._items ?? []).map((d) => `${d.coreaudio_device_manufacturer ?? ''}: ${d._name ?? ''}`);
}

export const deviceName = (raw: string): string => known.get(raw) ?? raw;

/** Cherche les vrais noms qui manquent. Vrai si au moins un nom a été retrouvé. */
export function resolveDeviceNames(names: string[]): Promise<boolean> {
  const missing = names.filter((n) => n.includes(BROKEN) && !known.has(n));
  if (process.platform !== 'darwin' || !missing.length) return Promise.resolve(false);
  running ??= new Promise<boolean>((resolve) => {
    execFile('/usr/sbin/system_profiler', ['SPAudioDataType', '-json'], { timeout: 10_000 }, (err, out) => {
      running = null;
      if (err) return resolve(false);
      try {
        const real = parseProfiler(out);
        let found = false;
        for (const n of missing) {
          const m = matchDeviceName(n, real);
          if (m) known.set(n, m);
          found ||= !!m;
        }
        resolve(found);
      } catch {
        resolve(false);
      }
    });
  });
  return running;
}
