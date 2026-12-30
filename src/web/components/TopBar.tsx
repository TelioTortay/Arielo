// Barre du haut : source, carte réseau, affichage, lien sondier, réglages. Elle tient lieu de barre de titre.

import { useState } from 'preact/hooks';
import type { SourceMode } from '../../shared/types';
import { send, setPinned, setPrefs, updateConfig, useAppState, type WaveStyle } from '../store';
import { Dropdown, MenuItem, MenuLabel } from './Dropdown';
import { T, tr } from '../i18n';
import { type Lang, LANGS } from '../../shared/i18n';
import { isAlert } from '../../shared/i18n/messages';

const MODES: SourceMode[] = ['prolink', 'tcnet', 'local', 'sim'];
const WAVE_STYLES = { violet: 'waveViolet', rgb: 'waveRgb', cdjrgb: 'waveCdjRgb', mono: 'waveMono' } as const satisfies Record<WaveStyle, string>;

/** Change de source (menu de la barre et menu macOS). */
export function setSource(m: SourceMode, current: SourceMode | undefined): void {
  if (m === current) return;
  setPinned(null);
  updateConfig((c) => (c.sources.mode = m));
}

function SourceMenu() {
  const st = useAppState();
  const s = st.status;
  const mode = s?.mode ?? st.config?.sources.mode ?? 'prolink';
  const players = s?.devices.filter((d) => d.kind === 'player').length ?? 0;
  const mixer = s?.devices.some((d) => d.kind === 'mixer');
  const tracks = st.library.tracks.length;
  const detail =
    mode === 'prolink' || mode === 'tcnet'
      ? T.top.players(players, !!mixer)
      : mode === 'local'
        ? T.common.tracks(tracks)
        : '';
  const label = (
    <>
      <span class={`dot ${s?.source.running ? 'ok' : 'err'}`} />
      {T.modes[mode]}
      {detail && <span class="top-detail">{detail}</span>}
    </>
  );
  if (st.readOnly) {
    return (
      <span class="top-source" title={tr(s?.source.message)}>
        {label}
      </span>
    );
  }
  return (
    <Dropdown label={label} title={tr(s?.source.message) || T.top.sourceTitle} align="left">
      {(close) =>
        MODES.map((m) => (
          <MenuItem key={m} active={mode === m} hint={T.modes[`${m}Hint`]} onClick={() => (close(), setSource(m, mode))}>
            {T.modes[m]}
          </MenuItem>
        ))
      }
    </Dropdown>
  );
}

function NetworkMenu() {
  const st = useAppState();
  const mode = st.status?.mode ?? st.config?.sources.mode;
  if (st.readOnly || (mode !== 'prolink' && mode !== 'tcnet')) return null;
  const net = st.config?.network;
  const name = mode === 'tcnet' ? net?.tcnetIface : net?.prolinkIface;
  const iface = st.interfaces.find((i) => i.name === name);
  const pick = (v: string | null) => updateConfig((c) => (mode === 'tcnet' ? (c.network.tcnetIface = v) : (c.network.prolinkIface = v)));
  return (
    <div class="top-net">
      <Dropdown label={T.top.network(name ?? null)} title={iface ? `${iface.name} — ${iface.address}` : T.top.networkTitle} align="left">
        {(close) => (
          <>
            <MenuLabel>{T.top.networkOf(T.modes[mode])}</MenuLabel>
            <MenuItem active={!name} hint={T.top.autoHint} onClick={() => (close(), pick(null))}>
              {T.top.auto}
            </MenuItem>
            {st.interfaces.map((i) => (
              <MenuItem key={`${i.name}-${i.address}`} active={name === i.name} hint={i.address} onClick={() => (close(), pick(i.name))}>
                {i.name}
              </MenuItem>
            ))}
            <div class="dd-sep" />
            <MenuItem onClick={() => send({ t: 'refreshInterfaces' })}>{T.top.refresh}</MenuItem>
          </>
        )}
      </Dropdown>
    </div>
  );
}

function DisplayMenu() {
  const st = useAppState();
  const p = st.prefs;
  return (
    <Dropdown label={T.top.display} align="left">
      {() => (
        <>
          <MenuLabel>{T.top.zoom}</MenuLabel>
          <div class="dd-seg">
            {[6, 12, 20, 32].map((s) => (
              <button key={s} class={p.zoomS === s ? 'on' : ''} title={T.top.seconds(s)} onClick={() => setPrefs({ zoomS: s })}>
                {s} s
              </button>
            ))}
          </div>
          <MenuLabel>{T.top.playhead}</MenuLabel>
          <div class="dd-seg">
            <button class={p.playhead === 'third' ? 'on' : ''} title={T.top.thirdHint} onClick={() => setPrefs({ playhead: 'third' })}>
              {T.top.third}
            </button>
            <button class={p.playhead === 'center' ? 'on' : ''} title={T.top.centerHint} onClick={() => setPrefs({ playhead: 'center' })}>
              {T.top.center}
            </button>
          </div>
          <MenuLabel>{T.top.colors}</MenuLabel>
          {(Object.keys(WAVE_STYLES) as WaveStyle[]).map((k) => (
            <MenuItem key={k} active={p.waveStyle === k} onClick={() => setPrefs({ waveStyle: k })}>
              {T.top[WAVE_STYLES[k]]}
            </MenuItem>
          ))}
          <div class="dd-sep" />
          <MenuItem active={p.showGrid} onClick={() => setPrefs({ showGrid: !p.showGrid })}>
            {T.top.grid}
          </MenuItem>
          <MenuLabel>{T.top.language}</MenuLabel>
          <div class="dd-seg">
            {(['auto', ...(Object.keys(LANGS) as Lang[])] as const).map((l) => (
              <button key={l} class={p.lang === l ? 'on' : ''} title={l === 'auto' ? T.top.languageAutoHint : undefined} onClick={() => setPrefs({ lang: l })}>
                {l === 'auto' ? T.top.languageAuto : LANGS[l]}
              </button>
            ))}
          </div>
        </>
      )}
    </Dropdown>
  );
}

export function TopBar({ onSettings }: { onSettings: () => void }) {
  const st = useAppState();
  const s = st.status;
  const url = s?.webUrls[0];
  const [copied, setCopied] = useState(false);
  return (
    <header class="topbar">
      <div class="brand">
        {/* les barres et la tête de lecture de l'icône d'Arielo */}
        <svg viewBox="0 0 22 18" width="22" height="18" aria-hidden="true">
          <path d="M1.5 7v4M5 5.5v7" stroke="currentColor" opacity="0.45" stroke-width="2" />
          <path d="M9 0v18" stroke="#fff" stroke-width="2" />
          <path d="M13 3v12M16.5 5.5v7M20 7v4" stroke="currentColor" stroke-width="2" />
        </svg>
        <span class="brand-name">Arielo</span>
      </div>
      <SourceMenu />
      <NetworkMenu />
      <DisplayMenu />
      <div class="top-right">
        {!st.connected && <span class="warn">{T.top.disconnected}</span>}
        {s && isAlert(s.source.message) && (
          <span class="warn top-warn" title={tr(s.source.message)}>
            {tr(s.source.message)}
          </span>
        )}
        {st.readOnly && <span class="muted read-only">{T.top.readOnly}</span>}
        {url && !st.readOnly && (
          <button
            class="top-btn top-link"
            title={T.top.copyLink}
            onClick={() => {
              void navigator.clipboard?.writeText(url);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? T.top.copied : url.replace(/^http:\/\//, '').replace(/\/$/, '')}
          </button>
        )}
        {!st.readOnly && (
          <button class="top-btn top-settings" onClick={onSettings}>
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.8 1.17V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 3.09 14H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 2.82 1.17l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            {T.common.settings}
          </button>
        )}
      </div>
    </header>
  );
}
