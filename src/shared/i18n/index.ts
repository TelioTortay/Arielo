// Langues de l'interface. En ajouter une : copier en.ts, traduire, puis l'inscrire dans LANGS et DICTS.
// Un texte oublié empêche la compilation (type Dict).

import { en } from './en';
import { fr } from './fr';

export type Dict = typeof fr;
export const LANGS = { fr: 'Français', en: 'English' } as const;
export type Lang = keyof typeof LANGS;
export const DICTS: Record<Lang, Dict> = { fr, en };

export const isLang = (v: unknown): v is Lang => typeof v === 'string' && Object.hasOwn(DICTS, v);

/** Première langue du système qu'Arielo connaît ; sinon l'anglais. */
export function detectLang(wanted: readonly string[]): Lang {
  for (const w of wanted) {
    const l = w.toLowerCase().split(/[-_]/)[0];
    if (isLang(l)) return l;
  }
  return 'en';
}
