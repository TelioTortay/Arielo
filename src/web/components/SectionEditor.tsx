// Éditeur de sections (mode Local) : on écoute, on pose les débuts de sections à la tête de lecture,
// calés sur le temps (un fake drop sur les temps 1-2 et le drop sur le 3, c'est courant). L'annotation remplace l'analyse automatique et
// sert de référence pour mesurer la précision de l'analyse (banc d'essai).

import { useEffect, useState } from 'preact/hooks';
import { OUTPUT_KINDS } from '../../shared/types';
import type { DeckState, SectionKind, SectionMark, TrackAnalysis } from '../../shared/types';
import { beatInBarLabel, currentSectionIndex, SECTION_META, snapTime, stepTime } from '../sections';
import { deckPosition, getState, getWaveform, send, useAppState } from '../store';
import { localCmd } from './LocalPlayer';
import { T } from '../i18n';

function fmt(ms: number): string {
  const s = ms / 1000;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

const marksOf = (a: TrackAnalysis): SectionMark[] => a.sections.map((s) => ({ kind: s.kind, startMs: s.startMs }));

export function SectionEditor({ deck, analysis, onClose }: { deck: DeckState; analysis: TrackAnalysis; onClose: () => void }) {
  const key = analysis.key;
  const [confirmReset, setConfirmReset] = useState(false);
  // marque sélectionnée (dernière posée / cliquée) : cible des flèches et de Suppr
  const [selected, setSelected] = useState<number | null>(null);
  const marks = marksOf(analysis);
  const pos = deckPosition(deck);
  const current = currentSectionIndex(analysis, pos);
  const wf = getWaveform(key);
  // correction de la grille (morceaux de la bibliothèque locale)
  const libTrack = useAppState().library.tracks.find((t) => t.id === key);
  const adj = libTrack?.gridAdjust;
  const adjustGrid = (shift: number, offsetMs: number, reset = false) => send({ t: 'adjustGrid', key, shift, offsetMs, reset });
  const adjLabel = adj
    ? [adj.shift ? adj.shift === 2 ? T.editor.shift2 : adj.shift === 1 ? T.editor.shift1 : T.editor.shift3 : '', adj.offsetMs ? `${adj.offsetMs > 0 ? '+' : '−'}${Math.abs(adj.offsetMs)} ms` : '']
        .filter(Boolean)
        .join(', ')
    : '';
  /** Durée en mesures (et temps restants) d'après la grille. */
  const lengthLabel = (a: number, b: number): string => {
    if (!wf?.beats.length) return '';
    const n = wf.beats.filter((x) => x >= a - 30 && x < b - 30).length;
    const bars = Math.floor(n / 4), rest = n % 4;
    return [bars ? T.common.bars(bars) : '', rest ? T.common.beats(rest) : ''].filter(Boolean).join(' ');
  };

  const commit = (next: SectionMark[]) => {
    // deux marques au même endroit : la dernière posée l'emporte
    const byTime = new Map<number, SectionMark>();
    for (const m of next) byTime.set(Math.round(m.startMs), m);
    send({ t: 'annotate', key, marks: [...byTime.values()].sort((a, b) => a.startMs - b.startMs) });
  };

  /** Pose (ou remplace) une marque à la tête de lecture. */
  const markHere = (kind: SectionKind) => {
    const d = getState().decks.find((x) => x.deck === deck.deck);
    if (!d) return;
    const wf = getWaveform(key);
    const t = snapTime(deckPosition(d), wf);
    // une marque à moins d'un demi-temps est remplacée (correction du type)
    const half = deck.track?.bpm ? 30000 / deck.track.bpm : 250;
    setSelected(t);
    commit([...marks.filter((m) => Math.abs(m.startMs - t) >= half), { kind, startMs: t }]);
  };

  const setKind = (i: number, kind: SectionKind) => commit(marks.map((m, k) => (k === i ? { ...m, kind } : m)));
  const nudge = (i: number, dir: 1 | -1, unit: 'beat' | 'bar' = 'beat') => {
    const m = marks[i];
    const t = stepTime(m.startMs, getWaveform(key), unit, dir);
    if ((i > 0 && t <= marks[i - 1].startMs) || (i + 1 < marks.length && t >= marks[i + 1].startMs)) return;
    setSelected(t);
    commit(marks.map((x, k) => (k === i ? { ...x, startMs: t } : x)));
  };
  const remove = (i: number) => commit(marks.filter((_, k) => k !== i));
  const seek = (t: number) => localCmd({ action: 'seek', positionMs: t });

  // clavier : 1-8 pose une marque ; sur la marque sélectionnée (sinon la section en cours) : Suppr la retire,
  // ← → la décalent d'un temps, Maj + ← → d'une mesure
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
      // e.code : touches 1 à 8 du clavier (AZERTY sans Maj compris) ou du pavé numérique
      const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      const n = digit ? Number(digit[1]) : 0;
      if (n >= 1 && n <= OUTPUT_KINDS.length) {
        e.preventDefault();
        return markHere(OUTPUT_KINDS[n - 1]);
      }
      const d = getState().decks.find((x) => x.deck === deck.deck);
      const a = getState().analyses[key];
      if (!d || !a) return;
      const sel = selected === null ? -1 : a.sections.findIndex((s) => Math.abs(s.startMs - selected) < 2);
      const i = sel >= 0 ? sel : currentSectionIndex(a, deckPosition(d));
      if (i < 0) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        remove(i);
        setSelected(null);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        nudge(i, e.key === 'ArrowRight' ? 1 : -1, e.shiftKey ? 'bar' : 'beat');
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  return (
    <aside class="se">
      <div class="se-tools">
        <div class="se-head">
          <h2>{T.editor.title}</h2>
          <button class="primary" onClick={onClose}>
            {T.editor.done}
          </button>
        </div>
        <div class="se-hint">{T.editor.markHere}</div>
        <div class="se-kinds">
          {OUTPUT_KINDS.map((k, i) => (
            <button class="se-kind" style={{ '--c': SECTION_META[k].color }} key={k} title={T.editor.shortcut(i + 1)} onClick={() => markHere(k)}>
              <span class="se-key">{i + 1}</span>
              {T.sections[k]}
            </button>
          ))}
        </div>
        {libTrack && wf?.beats.length ? (
          <div class="se-grid">
            <span class="se-hint">{T.editor.grid}</span>
            <span class="se-grid-group">
              <button class="se-grid-btn" title={T.editor.beat4} onClick={() => adjustGrid(-1, 0)}>
                4 → 1
              </button>
              <button class="se-grid-btn" title={T.editor.beat2} onClick={() => adjustGrid(1, 0)}>
                2 → 1
              </button>
            </span>
            <span class="se-grid-group" title={T.editor.nudgeHint}>
              {T.editor.nudge}
              <button class="se-btn" onClick={(e) => adjustGrid(0, e.shiftKey ? -1 : -10)}>‹</button>
              <button class="se-btn" onClick={(e) => adjustGrid(0, e.shiftKey ? 1 : 10)}>›</button>
            </span>
            {adjLabel ? (
              <>
                <span class="muted mono">{adjLabel}</span>
                <button class="link-btn" title={T.editor.resetGrid} onClick={() => adjustGrid(0, 0, true)}>
                  {T.editor.undo}
                </button>
              </>
            ) : (
              <span class="muted">{T.editor.computed}</span>
            )}
          </div>
        ) : null}
      </div>
      <div class="se-list">
        {marks.length === 0 && <div class="empty">{T.editor.empty}</div>}
        {analysis.sections.map((s, i) => (
          <div class={`se-row ${i === current ? 'current' : ''} ${selected !== null && Math.abs(s.startMs - selected) < 2 ? 'selected' : ''}`} onClick={() => setSelected(s.startMs)} style={{ '--c': SECTION_META[s.kind].color }} key={`${s.startMs}:${s.kind}`}>
            <span class="se-dot" />
            <select class="se-select" value={s.kind} onChange={(e) => setKind(i, (e.currentTarget as HTMLSelectElement).value as SectionKind)}>
              {OUTPUT_KINDS.map((k) => (
                <option value={k} key={k}>
                  {T.sections[k]}
                </option>
              ))}
            </select>
            <button class="se-time mono" title={T.editor.goTo} onClick={() => seek(s.startMs)}>
              {fmt(s.startMs)}
              {beatInBarLabel(s.startMs, wf) && <span class="se-beat">{beatInBarLabel(s.startMs, wf)}</span>}
            </button>
            <span class="se-bars muted">{lengthLabel(s.startMs, s.endMs)}</span>
            <button class="se-btn" title={T.editor.earlier} onClick={(e) => nudge(i, -1, e.shiftKey ? 'bar' : 'beat')}>
              ‹
            </button>
            <button class="se-btn" title={T.editor.later} onClick={(e) => nudge(i, 1, e.shiftKey ? 'bar' : 'beat')}>
              ›
            </button>
            <button class="se-btn se-del" title={T.editor.del} onClick={() => remove(i)}>
              ×
            </button>
          </div>
        ))}
      </div>
      <footer class="se-foot">
        {analysis.manual ? (
          confirmReset ? (
            <span class="se-confirm">
              {T.editor.resetAsk}
              <button class="link-btn danger" onClick={() => (send({ t: 'annotate', key, marks: null }), setConfirmReset(false))}>
                {T.editor.resetYes}
              </button>
              <button class="link-btn" onClick={() => setConfirmReset(false)}>
                {T.editor.no}
              </button>
            </span>
          ) : (
            <button class="link-btn" onClick={() => setConfirmReset(true)}>
              {T.editor.reset}
            </button>
          )
        ) : (
          <span class="muted">{T.editor.draft}</span>
        )}
      </footer>
    </aside>
  );
}
