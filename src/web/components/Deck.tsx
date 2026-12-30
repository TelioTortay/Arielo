import { useEffect, useRef, useState } from 'preact/hooks';
import type { DeckState, TcOutputStatus } from '../../shared/types';
import { formatClock, normalizeTc } from '../../shared/timecode';
import { currentSectionIndex, focusOnMount, SECTION_META, sectionLabel } from '../sections';
import { displayPosition, getState, getWaveform, send } from '../store';
import { drawDetail, drawOverview, headFraction } from '../waveform';
import { T } from '../i18n';

interface Props {
  slot: number;
  deck: DeckState | undefined;
  selected: boolean;
  /** À l'écoute : voie ouverte sur la table de mixage, ou master sans table. */
  live: boolean;
  tc: TcOutputStatus | undefined;
  readOnly: boolean;
  onSelect: () => void;
}

function useCanvasSize(ref: { current: HTMLCanvasElement | null }) {
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ro = new ResizeObserver(() => {
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.max(1, Math.round(c.clientWidth * dpr));
      c.height = Math.max(1, Math.round(c.clientHeight * dpr));
    });
    ro.observe(c);
    return () => ro.disconnect();
  }, []);
}

/**
 * Un deck = une piste : à gauche une colonne d'infos de largeur fixe, à droite les waveforms sur toute la
 * hauteur. Les têtes de lecture de tous les decks sont ainsi alignées.
 */
export function Deck({ slot, deck, selected, live, tc, readOnly, onSelect }: Props) {
  const overview = useRef<HTMLCanvasElement>(null);
  const detail = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const sectionRef = useRef<HTMLSpanElement>(null);
  const [editing, setEditing] = useState(false);
  // Échap annule (le champ retiré déclenche un blur, qui ne doit pas enregistrer)
  const cancelEdit = useRef(false);
  useCanvasSize(overview);
  useCanvasSize(detail);

  const track = deck?.track ?? null;
  const key = track?.key ?? '';

  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const st = getState();
      const d = st.decks.find((x) => x.deck === slot);
      if (!overview.current || !detail.current) return;
      if (!d?.online || !d.track) {
        overview.current.getContext('2d')?.clearRect(0, 0, overview.current.width, overview.current.height);
        detail.current.getContext('2d')?.clearRect(0, 0, detail.current.width, detail.current.height);
        return;
      }
      // position lissée : waveforms fluides au jog (voir displayPosition)
      const pos = displayPosition(d);
      const t = d.track;
      const wf = getWaveform(t.key);
      const an = st.analyses[t.key] ?? null;
      const { waveStyle, zoomS, showGrid, playhead } = st.prefs;
      // en pause : waveform en noir et blanc, pour voir d'un coup d'œil quels decks jouent
      const opts = { style: d.playing ? waveStyle : 'mono', dpr: window.devicePixelRatio || 1 } as const;
      drawOverview(overview.current, d, wf, an, pos, opts);
      drawDetail(detail.current, d, wf, an, pos, zoomS * 1000, showGrid, headFraction(playhead), opts);
      if (timeRef.current) timeRef.current.textContent = `${formatClock(pos)} / ${formatClock(t.durationMs)}`;
      if (sectionRef.current) {
        const i = an ? currentSectionIndex(an, pos) : -1;
        const s = an && i >= 0 ? an.sections[i] : null;
        sectionRef.current.textContent = s && an ? sectionLabel(s, an) : '';
        sectionRef.current.style.setProperty('--c', s ? SECTION_META[s.kind].color : '');
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [slot]);

  const stop = (e: Event) => e.stopPropagation();

  const cfg = getState().config;
  const ownOffset = key && cfg ? cfg.timecode.trackOffsets[key] : undefined;
  // à défaut, celui du même morceau dans la bibliothèque Local (morceau joué sur CDJ)
  const twin = track?.localTwin;
  const twinOffset = !ownOffset && twin && cfg ? cfg.timecode.trackOffsets[twin] : undefined;
  const trackOffset = ownOffset ?? twinOffset;
  const offsetLabel = ownOffset ? T.common.offsetTrack : twinOffset ? T.deck.offsetTwin : T.common.offsetDeck;
  const saveOffset = (value: string) => {
    setEditing(false);
    if (!key) return;
    const raw = value.trim();
    const v = raw && cfg ? normalizeTc(raw, cfg.timecode.fps) : raw;
    if (raw && !v) return alert(T.common.badTc(raw));
    send({ t: 'setTrackOffset', key, offset: v || null });
  };

  // hors ligne (même si un morceau y était chargé) : l'emplacement se replie
  const empty = !deck?.online;
  // pitch à -100 % : tempo nul (et non inconnu)
  const stalled = !!track && (deck?.pitch ?? 0) <= -99.99;
  // seulement ce qui sort de l'ordinaire : offset propre au morceau, sorties actives
  const tcNotes = [trackOffset && offsetLabel, tc?.ltc && 'LTC', tc?.artnet && 'ART'].filter(Boolean).join(' · ');

  return (
    <div
      class={`deck ${selected ? 'selected' : ''} ${live ? 'live' : ''} ${empty ? 'empty-slot' : ''}`}
      onClick={() => deck && onSelect()}
    >
      <div class="deck-side">
        <div class="deck-id">
          <span class="deck-num">{slot}</span>
          <div class="deck-title">
            {track && !empty ? (
              <>
                <div class="title" title={track.title}>{track.title}</div>
                <div class="artist">
                  {track.artist || '—'}
                  {track.musicalKey && <span class="key">{track.musicalKey}</span>}
                </div>
              </>
            ) : (
              <>
                <div class="title muted">{deck?.online ? T.common.noTrack : T.common.offline}</div>
                {/* débranchée en cours de set : le dernier morceau reste lisible */}
                {(track?.title || deck?.model) && <div class="artist">{track?.title || deck?.model}</div>}
              </>
            )}
          </div>
        </div>

        {!empty && (
          <div class="deck-state">
            <span class="cur-section" ref={sectionRef} />
            {deck?.analysis === 'pending' && <span class="soft">{T.deck.analyzing}</span>}
            {deck?.analysis === 'error' && <span class="soft">{T.deck.analysisFailed}</span>}
            <span class="flags">
              {deck?.master && <span>Master</span>}
              {deck?.synced && <span>Sync</span>}
              {deck?.looping && <span class="loop">Loop</span>}
            </span>
          </div>
        )}

        {!empty && (
          <div class="deck-figs">
            <div class="deck-bpm" title={T.deck.tempo}>
              {/* comme sur les CDJ : entier en grand, décimale en petit */}
              <span class="bpm-val">
                {deck?.bpm ? Math.floor(deck.bpm + 0.05) : stalled ? '0' : '---'}
                <small>.{deck?.bpm ? Math.round(deck.bpm * 10) % 10 : stalled ? '0' : '-'}</small>
              </span>
              <span class="pitch">{deck?.pitch ? `${deck.pitch > 0 ? '+' : ''}${deck.pitch.toFixed(2)} %` : '0.00 %'}</span>
            </div>
            <div class="deck-times">
              <div class="deck-tc" onClick={stop}>
                {editing && !readOnly ? (
                  <input
                    class="tc-input"
                    ref={focusOnMount}
                    placeholder="HH:MM:SS:FF"
                    // valeur de départ seulement : avec value=, chaque rafraîchissement des decks (~20/s)
                    // effaçait la saisie
                    defaultValue={trackOffset ?? ''}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') {
                        cancelEdit.current = true;
                        setEditing(false);
                      }
                    }}
                    onBlur={(e) => (cancelEdit.current ? setEditing(false) : saveOffset((e.target as HTMLInputElement).value))}
                  />
                ) : (
                  <button
                    class={`tc ${tc ? '' : 'off'} ${tc?.running ? 'running' : ''}`}
                    title={!tc ? T.deck.outputOffHint : readOnly || !track ? T.deck.tc(offsetLabel) : T.deck.tcEdit(offsetLabel)}
                    disabled={readOnly || !track}
                    onClick={() => {
                      cancelEdit.current = false;
                      setEditing(true);
                    }}
                  >
                    {tc ? tc.tc : T.deck.outputOff}
                  </button>
                )}
              </div>
              <div class="deck-time">
                <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true">
                  <path d={deck?.playing ? 'M1.5 0v10L10 5z' : 'M1 0h3v10H1zM6 0h3v10H6z'} fill="currentColor" />
                </svg>
                <span ref={timeRef}>--:-- / --:--</span>
              </div>
              {tcNotes && <div class="tc-notes">{tcNotes}</div>}
            </div>
          </div>
        )}
      </div>

      <div class="deck-waves">
        <div class="wave-detail-wrap">
          <canvas ref={detail} class="wave-detail" />
          {deck && !deck.precise && deck.online && track && <div class="badge-approx">{T.deck.interpolated}</div>}
        </div>
        <canvas ref={overview} class="wave-overview" />
      </div>
    </div>
  );
}
