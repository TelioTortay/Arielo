// Langue de l'interface, propre à chaque poste. `T` est le dictionnaire en cours : à lire au moment du rendu
// (jamais dans une constante de module, qui garderait la langue du démarrage).

import { DICTS, detectLang, type Dict, type Lang } from '../shared/i18n';
import { MsgError, type Msg, renderMsg } from '../shared/i18n/messages';

export let T: Dict = DICTS.en;

/** 'auto' : langue du système (ou du navigateur). */
export function applyLang(pref: Lang | 'auto' | undefined): void {
  const lang = pref && pref in DICTS ? (pref as Lang) : detectLang(navigator.languages ?? [navigator.language]);
  T = DICTS[lang];
  document.documentElement.lang = lang;
  window.axis?.setLanguage?.(lang);
}

export const tr = (m: Msg | null | undefined): string => (m ? renderMsg(m, T.msg) : '');
export const errText = (e: unknown): string => (e instanceof MsgError ? tr(e.msg) : e instanceof Error ? e.message : String(e));
