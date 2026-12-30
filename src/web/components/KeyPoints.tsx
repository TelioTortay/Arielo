// les sections terminées s'effacent (animation) : la section en cours est toujours en tête
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { DeckState } from '../../shared/types';
import { formatClock } from '../../shared/timecode';
import { formatDelta, keyPointItems, SECTION_META, sectionLabel, stageAt } from '../sections';
import { deckPosition, displayPosition, followedDeck, getState, mixerSeen, send, setPinned, useAppState } from '../store';
import { Dropdown, MenuItem, MenuLabel } from './Dropdown';
import { SectionEditor } from './SectionEditor';
import { T } from '../i18n';

/** Redessine toutes les `ms` (comptes à rebours) ; la fonction renvoyée redessine tout de suite. */
function useTick(ms: number): () => void {
  const [, set] = useState(0);
  const tick = useCallback(() => set((x) => x + 1), []);
  useEffect(() => {
    const id = setInterval(tick, ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}

/** Section plus courte (pre-drop, petit breakdown) : sa case ne s'agrandit pas, elle n'en aurait pas le temps. */
const SHORT_MS = 4000;

/** Durée de l'animation de sortie d'une section terminée (doit couvrir l'animation CSS). */
const LEAVE_MS = 520;

/**
 * Ruban des Key Points, au-dessus des decks : la section en cours en aplat de sa couleur, qui se remplit, puis
 * les suivantes. Sur téléphone, le même ruban est une liste verticale (styles.css).
 */
export function KeyPoints() {
  const st = useAppState();
  const tick = useTick(100);
  const list = useRef<HTMLDivElement>(null);
  /** Section en cours (bornes), lue à chaque image pour la remplir. */
  const curSpan = useRef<{ startMs: number; endMs: number } | null>(null);
  // sections terminées en train de s'effacer : index -> instant de sortie
  const leaving = useRef(new Map<number, number>());
  const prevVisible = useRef(new Set<number>());
  const prevKey = useRef('');
  const [editing, setEditing] = useState(false);

  const deck: DeckState | undefined = followedDeck(st);
  const mixer = mixerSeen(st);
  const track = deck?.track;
  const analysis = track ? st.analyses[track.key] : undefined;
  const pos = deck ? deckPosition(deck) : 0;
  // builds à paliers regroupés en un seul repère
  const items = analysis ? keyPointItems(analysis) : [];
  const current = items.findIndex((it) => it.section.startMs <= pos && it.section.endMs > pos);

  curSpan.current = current >= 0 ? items[current].section : null;

  // remplissage à chaque image, hors du rendu : dix pas par seconde se voyaient, surtout sur les sections
  // courtes. Et dès que la position sort de la section, on passe à la suivante sans attendre le prochain tick.
  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const s = curSpan.current;
      const d = followedDeck(getState());
      if (!s || !d) return;
      const p = displayPosition(d);
      const k = Math.max(0, Math.min(1, (p - s.startMs) / (s.endMs - s.startMs)));
      const fill = list.current?.querySelector<HTMLElement>('.kp.current .kp-fill');
      if (fill) fill.style.clipPath = `inset(0 ${(100 - k * 100).toFixed(3)}% 0 0)`;
      const real = deckPosition(d);
      if (real < s.startMs || real >= s.endMs) tick();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  // seules la section en cours et les suivantes restent ; les terminées s'effacent en animation
  const listKey = analysis ? `${deck?.deck}:${analysis.key}:${analysis.createdAt}` : '';
  if (listKey !== prevKey.current) {
    prevKey.current = listKey;
    leaving.current.clear();
    prevVisible.current = new Set();
  }
  const now = performance.now();
  const visible = new Set<number>();
  items.forEach((it, i) => it.section.endMs > pos && visible.add(i));
  for (const i of prevVisible.current) if (!visible.has(i) && !leaving.current.has(i)) leaving.current.set(i, now);
  for (const [i, t] of leaving.current) if (visible.has(i) || now - t > LEAVE_MS) leaving.current.delete(i);
  prevVisible.current = visible;
  // correction à la main : mode Local (il faut pouvoir écouter et se déplacer dans le morceau), et seulement si
  // l'éditeur est activé dans Réglages > Analyse (il sert surtout à annoter des morceaux pour mesurer l'analyse)
  const canEdit = !st.readOnly && !!st.config?.analysis.editor && st.status?.mode === 'local' && deck?.source === 'local' && !!analysis;
  const isEditing = editing && canEdit;

  const followLabel = mixer ? T.kp.followMixer : T.kp.followMaster;

  return (
    <>
      <section class="keypoints">
        <header class="kp-head">
          <div class="kp-target">
            <h2>
              {T.common.structure}
              {analysis?.manual && <span class="kp-manual" title={T.kp.manualTitle}>{T.kp.manual}</span>}
            </h2>
            {deck ? (
              <span class="kp-track" title={track?.title}>
                {T.kp.target(deck.deck, track?.title)}
              </span>
            ) : (
              <span class="kp-track">{mixer ? T.kp.noOpen : T.kp.noMaster}</span>
            )}
          </div>
          <div class="kp-tools">
            {st.pinned === null ? (
              <span
                class="soft"
                title={
                  mixer
                    ? T.kp.followMixerHint
                    : T.kp.followMasterHint
                }
              >
                {mixer ? T.kp.followsMixer : T.kp.followsMaster}
              </span>
            ) : (
              <button class="primary" title={T.kp.pinned(st.pinned)} onClick={() => setPinned(null)}>
                {followLabel}
              </button>
            )}
            {canEdit && !isEditing && (
              <button title={T.kp.fixHint} onClick={() => setEditing(true)}>
                {T.kp.fix}
              </button>
            )}
            {analysis && !st.readOnly && (
              <Dropdown label={<span class="dots">⋯</span>} title={T.kp.menuTitle} align="left" bare>
                {(close) => (
                  <>
                    <MenuLabel>{analysis.manual ? T.kp.manualTitle : T.kp.auto}</MenuLabel>
                    <div class="dd-note">{T.kp.sources(analysis.inputs.map((x) => (x === 'manuel' ? T.kp.manualSource : x)).join(', ') || '—')}</div>
                    {!analysis.manual && <MenuItem onClick={() => (send({ t: 'reanalyze', key: analysis.key }), close())}>{T.kp.rerun}</MenuItem>}
                  </>
                )}
              </Dropdown>
            )}
          </div>
        </header>

        <div
          class="kp-list"
          ref={list}
          // molette d'une souris : fait défiler le ruban en largeur
          onWheel={(e) => {
            if (!e.deltaX && e.deltaY) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {!deck && <div class="empty">{mixer ? T.kp.waitOpen : T.kp.waitMaster}</div>}
          {deck && !track && <div class="empty">{T.kp.notLoaded(deck.deck)}</div>}
          {track && !analysis && (
            <div class="empty">
              {deck?.analysis === 'pending'
                ? T.common.analyzing
                : track.hasWaveform
                  ? T.kp.unavailable
                  : T.kp.noData}
            </div>
          )}
          {analysis &&
            items.map((it, i) => {
              const s = it.section;
              const isLeaving = leaving.current.has(i);
              if (!visible.has(i) && !isLeaving) return null;
              const isCur = i === current;
              const span = s.endMs - s.startMs;
              const stage = it.stages.length ? stageAt(it, pos) : 0;
              const time = isCur ? formatDelta(s.endMs - pos) : isLeaving ? '' : T.kp.in(formatDelta(s.startMs - pos));
              // section de moins d'une seconde (pre-drop d'un temps) : le début seulement
              const range = isCur && span >= SHORT_MS ? `${formatClock(s.startMs)} → ${formatClock(s.endMs)}` : formatClock(s.startMs);
              const length = span < 1000 ? '<1 s' : s.bars > 0 ? T.common.bars(s.bars) : '';
              const stages = it.stages.length > 1 ? (isCur ? T.kp.stage(stage + 1, it.stages.length) : T.kp.stages(it.stages.length)) : '';
              const content = (
                <>
                  <span class="kp-label">
                    {sectionLabel(s, analysis)}
                    {s.confidence < 0.5 && <span class="kp-doubt" title={T.kp.doubt}>?</span>}
                  </span>
                  <span class="kp-time">{time}</span>
                  <span class="kp-sub">{[range, length, stages].filter(Boolean).join(' · ')}</span>
                </>
              );
              return (
                <div class={`kp ${isCur ? 'current' : ''} ${isLeaving ? 'leaving' : ''} ${(isCur || isLeaving) && span >= SHORT_MS ? 'big' : ''}`} style={{ '--c': SECTION_META[s.kind].color }} key={`${listKey}:${i}`}>
                  <div class="kp-in">{content}</div>
                  {/* le même texte en sombre sur l'aplat, découpé à l'avancement : lisible des deux côtés du bord */}
                  {(isCur || isLeaving) && (
                    <div class="kp-in kp-fill" aria-hidden="true">
                      {content}
                    </div>
                  )}
                  {/* paliers d'un build : une barre à chaque changement d'intensité */}
                  {it.stages.slice(1).map((t) => (
                    <i class={`kp-stage ${isCur && pos >= t ? 'passed' : ''}`} style={{ left: `${((t - s.startMs) / span) * 100}%` }} key={t} />
                  ))}
                </div>
              );
            })}
          {analysis && visible.size === 0 && leaving.current.size === 0 && <div class="empty">{T.kp.end}</div>}
        </div>
      </section>
      {isEditing && deck && analysis && <SectionEditor deck={deck} analysis={analysis} onClose={() => setEditing(false)} />}
    </>
  );
}
