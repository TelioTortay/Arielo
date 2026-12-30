// Fenêtre « À propos » : nom et waveform animée sur aplat violet, puis version, auteur et composants.

import { useEffect, useMemo, useRef } from 'preact/hooks';
import { useAppState } from '../store';
import { T } from '../i18n';

const BARS = 120;
const LOOP_S = 9.6;
const W = 640;
const H = 72;
const BAR_W = W / BARS;

/** Hauteurs des barres : pseudo-aléatoires mais fixes, avec une enveloppe de morceau (intro, refrains, fin). */
function barHeights(): number[] {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: BARS }, (_, i) => {
    const x = i / (BARS - 1);
    const env = 0.28 + 0.55 * Math.sin(Math.PI * x) ** 0.6 + 0.17 * Math.max(0, Math.sin(x * Math.PI * 5));
    return Math.max(0.08, Math.min(1, env * (0.55 + 0.45 * rnd())));
  });
}

/** Waveform qui se remplit au passage de sa tête de lecture. */
function Strip() {
  const heights = useMemo(barHeights, []);
  const clip = useRef<SVGRectElement>(null);
  const head = useRef<SVGLineElement>(null);

  useEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t0 = performance.now();
    let raf = 0;
    const draw = () => {
      const sec = still ? LOOP_S * 0.42 : ((performance.now() - t0) / 1000) % LOOP_S;
      const x = (sec / LOOP_S) * W;
      clip.current?.setAttribute('width', String(x));
      head.current?.setAttribute('transform', `translate(${x} 0)`);
      if (!still) raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);

  const bars = (key: string) =>
    heights.map((h, i) => <rect key={`${key}${i}`} x={i * BAR_W + 1.5} y={(H - h * H) / 2} width={BAR_W - 3} height={h * H} />);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" class="about-wave" aria-hidden="true">
      <defs>
        <clipPath id="ab-clip">
          <rect ref={clip} x="0" y="0" width="0" height={H} />
        </clipPath>
      </defs>
      <g fill="#ffffff" fill-opacity="0.28">{bars('b')}</g>
      <g fill="#ffffff" clip-path="url(#ab-clip)">
        {bars('p')}
      </g>
      <line ref={head} y1="0" y2={H} stroke="#ffffff" stroke-width="2" vector-effect="non-scaling-stroke" />
    </svg>
  );
}

export function About({ onClose }: { onClose: () => void }) {
  const st = useAppState();
  const versions = window.axis?.versions;
  return (
    <div class="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal about" tabIndex={-1} ref={(el) => el?.focus()} onKeyDown={(e) => (e.key === 'Escape' || e.key === 'Enter') && onClose()}>
        <button class="about-close" title={T.common.close} onClick={onClose}>
          ×
        </button>
        <div class="about-hero">
          <h1 class="about-name">Arielo</h1>
          <Strip />
        </div>
        <p class="about-tag">{T.about.tagline}</p>
        <p class="about-by">
          {T.about.by} <strong>Télio TORTAY</strong>
          {st.version && <span>{T.about.version(st.version)}</span>}
        </p>

        <div class="about-foot">
          <span>
            © 2026 Télio TORTAY · {T.about.license} ·{' '}
            <a href="https://github.com/TelioTortay/Arielo" target="_blank" rel="noreferrer">
              {T.about.source}
            </a>
          </span>
          {versions && (
            <span>
              Electron {versions.electron} · Chromium {versions.chrome.split('.')[0]} · Node {versions.node}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
