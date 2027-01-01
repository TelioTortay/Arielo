import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { About } from './components/About';
import { DecksPanel } from './components/DecksPanel';
import { KeyPoints } from './components/KeyPoints';
import { LOCAL_DECK, localCmd } from './components/LocalPlayer';
import { Settings } from './components/Settings';
import { TcPanel } from './components/TcPanel';
import { setSource, TopBar } from './components/TopBar';
import { startMonitor } from './monitor';
import { upgradeOldTracks } from './audioImport';
import { applyLang, T } from './i18n';
import { connect, getState, onLibrary, setPrefs, useAppState } from './store';
import type { SourceMode } from '../shared/types';

/** Téléphone (portrait, ou paysage peu haut) : un panneau à la fois, choisi par la barre d'onglets du bas. */
const PHONE_QUERY = '(max-width: 640px), (max-height: 500px) and (max-width: 1000px)';

function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

type Tab = 'decks' | 'kp' | 'tc';

const TABS: { id: Tab; label: 'decks' | 'structure' | 'timecode'; icon: string }[] = [
  { id: 'decks', label: 'decks', icon: 'M3 4.5h10M3 8h10M3 11.5h10' },
  { id: 'kp', label: 'structure', icon: 'M3 12.5l3-4 2.5 2.5L13 4.5M10 4.5h3v3' },
  { id: 'tc', label: 'timecode', icon: 'M8 4.5V8l2.4 1.6M14 8A6 6 0 112 8a6 6 0 0112 0z' },
];

function TabBar({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <nav class="tabbar">
      {TABS.map((t) => (
        <button key={t.id} class={`tabbar-btn ${tab === t.id ? 'active' : ''}`} aria-current={tab === t.id ? 'page' : undefined} onClick={() => onTab(t.id)}>
          <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true">
            <path d={t.icon} fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          {T.common[t.label]}
        </button>
      ))}
    </nav>
  );
}

const LANG = ['prefs'] as const;

function App() {
  useAppState(LANG); // changement de langue : tout se redessine
  const [settings, setSettings] = useState(false);
  const [about, setAbout] = useState(false);
  useEffect(() => {
    const openAbout = () => (setSettings(false), setAbout(true));
    const openSettings = () => (setAbout(false), setSettings(true));
    // menu de l'application (macOS) : la page fait ce que le menu demande
    window.axis?.onMenu?.((a) => {
      const st = getState();
      if (a === 'about') openAbout();
      else if (a === 'settings') !st.readOnly && openSettings();
      else if (a === 'grid') setPrefs({ showGrid: !st.prefs.showGrid });
      else if (a.startsWith('source:')) setSource(a.slice(7) as SourceMode, st.config?.sources.mode);
      else if (a === 'copyLink') {
        const url = st.status?.webUrls[0];
        if (url) void navigator.clipboard?.writeText(url);
      }
    });
    // Windows (pas de barre de menu) : Ctrl+, ouvre les réglages
    const onKey = (e: KeyboardEvent) => {
      if (window.axis?.platform !== 'darwin' && e.ctrlKey && e.key === ',' && !getState().readOnly) {
        e.preventDefault();
        openSettings();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const phone = useMedia(PHONE_QUERY);
  const [tab, setTab] = useState<Tab>('kp');
  return (
    <div class={`app ${phone ? 'phone' : ''}`}>
      <TopBar onSettings={() => setSettings(true)} />
      <main class={`layout ${phone ? `tab-${tab}` : ''}`}>
        <KeyPoints />
        <DecksPanel />
        <TcPanel />
      </main>
      {phone && <TabBar tab={tab} onTab={setTab} />}
      {settings && <Settings onClose={() => setSettings(false)} onAbout={() => (setSettings(false), setAbout(true))} />}
      {about && <About onClose={() => setAbout(false)} />}
    </div>
  );
}

// fenêtre Arielo sans barre de titre (Windows, Linux, macOS) : la barre du haut en tient lieu et accueille les boutons
// de fenêtre natifs. Dans un navigateur (lien sondier), rien ne change.
const platform = window.axis?.platform;
if (platform === 'win32' || platform === 'linux' || platform === 'darwin') document.documentElement.classList.add(platform === 'darwin' ? 'frame-mac' : 'frame-win');
// plein écran : plus de boutons de fenêtre (macOS masque ses pastilles), la barre reprend toute la largeur
window.axis?.onFullscreen?.((on) => document.documentElement.classList.toggle('fullscreen', on));

// un fichier lâché hors d'une zone de dépôt ne doit pas ouvrir le fichier dans la fenêtre
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// Mode Local : barre d'espace = lecture / pause du player (hors champs de saisie)
window.addEventListener('keydown', (e) => {
  const st = getState();
  if (e.code !== 'Space' || st.status?.mode !== 'local' || st.readOnly) return;
  const el = e.target as HTMLElement;
  if (el.closest('input, select, textarea, [contenteditable]')) return;
  const d = st.decks.find((x) => x.deck === LOCAL_DECK);
  if (!d?.track) return;
  e.preventDefault();
  localCmd({ action: d.playing ? 'pause' : 'play' });
});

applyLang(getState().prefs.lang);
connect();
startMonitor();
// morceaux analysés avec l'ancien beatgrid : réanalyse automatique (Beat This!) en arrière-plan
onLibrary(upgradeOldTracks);
render(<App />, document.getElementById('root')!);
