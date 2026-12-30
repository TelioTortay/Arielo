// Mode Local : player unique, présenté comme une piste de deck (infos à gauche, waveforms à droite).

import { useEffect, useRef, useState } from 'preact/hooks';
import type { LocalAction } from '../../shared/types';
import { formatClock } from '../../shared/timecode';
import { droppedFiles, importFiles, TRACK_MIME } from '../audioImport';
import { currentSectionIndex, SECTION_META, sectionLabel } from '../sections';
import { deckPosition, getState, getWaveform, send, setPrefs, setScrub, useAppState } from '../store';
import { drawDetail, drawOverview, headFraction } from '../waveform';
import { T } from '../i18n';

export const LOCAL_DECK = 1;

export function localCmd(a: LocalAction): void {
  send({ t: 'local', deck: LOCAL_DECK, ...a });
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

const I = {
  play: 'M5.5 3.5v9l7.5-4.5z',
  pause: 'M4.5 3.5h2.5v9H4.5zM9 3.5h2.5v9H9z',
  sound: 'M2.5 6.5h2.5L8.5 3.5v9L5 9.5H2.5zM11 5.5a3.5 3.5 0 010 5M12.8 3.8a6 6 0 010 8.4',
  mute: 'M2.5 6.5h2.5L8.5 3.5v9L5 9.5H2.5zM11 6l3.5 4M14.5 6L11 10',
  soundLow: 'M2.5 6.5h2.5L8.5 3.5v9L5 9.5H2.5zM11 5.5a3.5 3.5 0 010 5',
};
const Svg = ({ d, fill }: { d: string; fill?: boolean }) => (
  <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
    <path d={d} fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

export function LocalPlayer() {
  const st = useAppState();
  const deck = st.decks.find((d) => d.deck === LOCAL_DECK);
  const track = deck?.track ?? null;
  const overview = useRef<HTMLCanvasElement>(null);
  const detail = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const sectionRef = useRef<HTMLSpanElement>(null);
  const [dragOver, setDragOver] = useState(false);
  useCanvasSize(overview);
  useCanvasSize(detail);

  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const s = getState();
      const d = s.decks.find((x) => x.deck === LOCAL_DECK);
      if (!overview.current || !detail.current) return;
      if (!d?.track) {
        overview.current.getContext('2d')?.clearRect(0, 0, overview.current.width, overview.current.height);
        detail.current.getContext('2d')?.clearRect(0, 0, detail.current.width, detail.current.height);
        if (timeRef.current) timeRef.current.textContent = '00:00';
        return;
      }
      const pos = deckPosition(d);
      const wf = getWaveform(d.track.key);
      const an = s.analyses[d.track.key] ?? null;
      const opts = { style: s.prefs.waveStyle, dpr: window.devicePixelRatio || 1 };
      drawOverview(overview.current, d, wf, an, pos, opts);
      drawDetail(detail.current, d, wf, an, pos, s.prefs.zoomS * 1000, s.prefs.showGrid, headFraction(s.prefs.playhead), opts);
      if (timeRef.current) timeRef.current.textContent = formatClock(pos);
      if (sectionRef.current) {
        const i = an ? currentSectionIndex(an, pos) : -1;
        const sec = an && i >= 0 ? an.sections[i] : null;
        sectionRef.current.textContent = sec && an ? sectionLabel(sec, an) : '';
        sectionRef.current.style.setProperty('--c', sec ? SECTION_META[sec.kind].color : '');
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  /**
   * Geste de déplacement (vue d'ensemble ou waveform) : l'affichage suit le pointeur immédiatement,
   * le moteur reçoit des seeks au fil de l'eau (~25/s). La lecture est suspendue pendant le geste
   * (comme une main posée sur la platine) puis reprend au relâchement.
   * `threshold` : distance (px) avant que le geste ne démarre (évite qu'un simple clic sur la waveform ne bouge).
   */
  const drag = (e: PointerEvent, posAt: (ev: PointerEvent) => number, threshold = 0) => {
    const d = getState().decks.find((x) => x.deck === LOCAL_DECK);
    if (e.button !== 0 || !d?.track || st.readOnly) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const duration = d.track.durationMs;
    const x0 = e.clientX;
    let started = false;
    let wasPlaying = false;
    let last = 0;
    let pending: number | null = null;
    let timer: number | undefined;
    const flush = () => {
      timer = undefined;
      if (pending === null) return;
      last = performance.now();
      localCmd({ action: 'seek', positionMs: pending });
      pending = null;
    };
    const update = (ev: PointerEvent) => {
      // bouton relâché sans que le relâchement nous parvienne (hors de la zone, hors de la fenêtre) : fin du geste
      if (ev.type === 'pointermove' && (ev.buttons & 1) === 0) return end();
      if (!started) {
        if (Math.abs(ev.clientX - x0) < threshold) return;
        started = true;
        wasPlaying = !!getState().decks.find((x) => x.deck === LOCAL_DECK)?.playing;
        if (wasPlaying) localCmd({ action: 'pause' });
        el.classList.add('dragging');
      }
      const pos = Math.max(0, Math.min(duration, posAt(ev)));
      setScrub(LOCAL_DECK, pos);
      pending = pos;
      const wait = 40 - (performance.now() - last);
      if (wait <= 0) flush();
      else if (timer === undefined) timer = window.setTimeout(flush, wait);
    };
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      window.removeEventListener('pointermove', update);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      el.removeEventListener('lostpointercapture', end);
      el.classList.remove('dragging');
      if (!started) return;
      if (timer !== undefined) clearTimeout(timer);
      flush();
      if (wasPlaying) localCmd({ action: 'play' });
      setScrub(LOCAL_DECK, null, 300);
    };
    // écoute sur la fenêtre : le geste suit le pointeur et se termine au relâchement, où qu'il soit
    window.addEventListener('pointermove', update);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    el.addEventListener('lostpointercapture', end);
    update(e);
  };

  /**
   * Haut-parleur : glisser verticalement règle le volume (150 px pour toute la plage), un clic sans
   * déplacement coupe ou rétablit l'écoute. Écoute coupée : monter le volume la réactive.
   */
  const [volDrag, setVolDrag] = useState(false);
  const onVolumeDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const p0 = getState().prefs;
    const v0 = p0.monitor ? p0.volume : 0;
    let moved = false;
    let done = false;
    const move = (ev: PointerEvent) => {
      if ((ev.buttons & 1) === 0) return end();
      const dy = y0 - ev.clientY;
      if (!moved && Math.abs(dy) < 3) return;
      if (!moved) setVolDrag(true);
      moved = true;
      const v = Math.round(Math.max(0, Math.min(1, v0 + dy / 150)) * 100) / 100;
      setPrefs(v > 0 ? { volume: v, monitor: true } : { volume: 0 });
    };
    const end = () => {
      if (done) return;
      done = true;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      el.removeEventListener('lostpointercapture', end);
      setVolDrag(false);
      const p = getState().prefs;
      if (!moved) {
        // rétablir l'écoute avec un volume nul ne s'entendrait pas : on repart d'un volume audible
        setPrefs(p.monitor ? { monitor: false } : { monitor: true, volume: p.volume > 0 ? p.volume : 0.8 });
      } else if (p.volume === 0) setPrefs({ monitor: false });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    el.addEventListener('lostpointercapture', end);
  };

  /** Vue d'ensemble : la position suit le pointeur (clic = saut direct). */
  const onOverviewDown = (e: PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const dur = track?.durationMs ?? 0;
    drag(e, (ev) => ((ev.clientX - r.left) / r.width) * dur);
  };

  /** Waveform détaillée : on attrape la waveform et on la fait glisser, comme sur une platine. */
  const onWaveDown = (e: PointerEvent) => {
    const d = getState().decks.find((x) => x.deck === LOCAL_DECK);
    if (!d) return;
    const startPos = deckPosition(d);
    const msPerPx = (getState().prefs.zoomS * 1000) / (e.currentTarget as HTMLElement).clientWidth;
    const x0 = e.clientX;
    drag(e, (ev) => startPos - (ev.clientX - x0) * msPerPx, 3);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation(); // une seule zone traite le dépôt (sinon import en double)
    setDragOver(false);
    if (st.readOnly) return;
    // (une sélection glissée : le premier morceau)
    const id = e.dataTransfer?.getData(TRACK_MIME)?.split('\n')[0];
    if (id) return localCmd({ action: 'load', trackId: id });
    const files = droppedFiles(e);
    if (files.length) void importFiles(files.slice(0, 1), { deck: LOCAL_DECK });
  };

  return (
    <div
      class={`lp ${dragOver ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        if (st.readOnly) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <div class="lp-side">
        <div class="lp-title">
          {track ? (
            <>
              <div class="title" title={track.title}>{track.title}</div>
              <div class="artist">{track.artist || track.filePath}</div>
            </>
          ) : (
            <div class="title muted">{T.local.empty}</div>
          )}
        </div>
        <div class="lp-info">
          <span class="cur-section" ref={sectionRef} />
          {deck?.analysis === 'pending' && <span class="muted">{T.common.analyzing}</span>}
          <span class={`lp-bpm ${track?.bpm ? '' : 'dim'}`}>{track?.bpm ? track.bpm.toFixed(1) : '---.-'} BPM</span>
        </div>
        <div class="lp-controls">
          <button
            class={`lp-play ${deck?.playing ? 'on' : ''}`}
            disabled={!track || st.readOnly}
            title={T.local.playPause}
            onClick={() => localCmd({ action: deck?.playing ? 'pause' : 'play' })}
          >
            <Svg d={deck?.playing ? I.pause : I.play} fill />
          </button>
          <div class={`lp-time ${track ? '' : 'dim'}`}>
            <span ref={timeRef}>00:00</span>
            {track && <small>{formatClock(track.durationMs)}</small>}
          </div>
          <button
            class={`lp-vol ${st.prefs.monitor ? 'on' : ''} ${volDrag ? 'dragging' : ''}`}
            title={
              st.prefs.monitor
                ? T.local.volume(Math.round(st.prefs.volume * 100))
                : T.local.muted
            }
            onPointerDown={onVolumeDown}
          >
            {st.prefs.monitor && <span class="lp-vol-fill" style={{ height: `${st.prefs.volume * 100}%` }} />}
            {volDrag ? (
              <span class="lp-vol-pct">{Math.round(st.prefs.volume * 100)}</span>
            ) : (
              <Svg d={!st.prefs.monitor || st.prefs.volume === 0 ? I.mute : st.prefs.volume < 0.5 ? I.soundLow : I.sound} />
            )}
          </button>
        </div>
      </div>
      <div class="lp-waves">
        <div class={`lp-wave ${track && !st.readOnly ? 'grabbable' : ''}`} onPointerDown={onWaveDown}>
          <canvas ref={detail} class="wave-detail" />
          {!track && <div class="lp-empty">{dragOver ? T.local.dropNow : T.local.dropHint}</div>}
        </div>
        <canvas ref={overview} class={`wave-overview ${track ? 'seekable' : ''}`} onPointerDown={onOverviewDown} />
      </div>
    </div>
  );
}
