// État client : connexion WebSocket au moteur, synchro d'horloge, cache des analyses/waveforms.

import { useEffect, useState } from 'preact/hooks';
import type {
  AudioApi, AudioDevice, LinuxAudioApi,
  AxisConfig,
  ClientMessage,
  DeckState,
  EngineStatus,
  Library,
  NetInterface,
  ServerMessage,
  TcOutputStatus,
  TrackAnalysis,
  WaveformPayload,
} from '../shared/types';
import { extrapolate } from '../shared/position';
import type { Lang } from '../shared/i18n';
import { applyLang } from './i18n';

export interface DecodedWaveform {
  pps: number;
  durationMs: number;
  n: number;
  data: Uint8Array; // [low, mid, high] * n
  bars: number[];
  beats: number[];
}

/** 'rgb' : 3 bandes empilées (bleu, orange, blanc) ; 'cdjrgb' : RGB des CDJ-3000 (une couleur par instant). */
export type WaveStyle = 'violet' | 'rgb' | 'cdjrgb' | 'mono';

/** Préférences d'affichage, propres à chaque poste (localStorage). */
export interface Prefs {
  waveStyle: WaveStyle;
  zoomS: number;
  showGrid: boolean;
  /** Tête de lecture des vues détaillées : au tiers (plus de morceau à venir visible) ou au centre, comme une CDJ. */
  playhead: 'third' | 'center';
  monitor: boolean;
  /** Volume de l'écoute Local (0 à 1, sur ce poste). */
  volume: number;
  /** Langue de l'interface ('auto' : celle du système). */
  lang: Lang | 'auto';
}

/** Étape d'un import ; textes : rubrique `imp` des dictionnaires. */
export type ImportStep = 'decoding' | 'waveform' | 'beatgrid' | 'waiting' | 'relocating';

export interface ImportJob {
  name: string;
  step: ImportStep;
}

export interface AppState {
  prefs: Prefs;
  library: Library;
  imports: ImportJob[];
  connected: boolean;
  readOnly: boolean;
  version: string;
  decks: DeckState[];
  config: AxisConfig | null;
  status: EngineStatus | null;
  interfaces: NetInterface[];
  audioDevices: AudioDevice[];
  /** Audio drivers to choose from (Windows, Linux); empty on Mac. */
  audioApis: (AudioApi | LinuxAudioApi)[];
  tc: TcOutputStatus[];
  analyses: Record<string, TrackAnalysis>;
  /** Deck épinglé dans le panneau Key Points (null = suit le master). */
  pinned: number | null;
}

const DEFAULT_PREFS: Prefs = {
  waveStyle: 'violet',
  zoomS: 12,
  showGrid: true,
  playhead: 'third',
  monitor: location.hostname === '127.0.0.1' || location.hostname === 'localhost',
  volume: 1,
  lang: 'auto',
};

function loadPrefs(): Prefs {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem('axis.prefs') ?? '{}') };
  } catch {
    return DEFAULT_PREFS;
  }
}

let state: AppState = {
  prefs: loadPrefs(),
  library: { tracks: [], playlists: [] },
  imports: [],
  connected: false,
  readOnly: true,
  version: '',
  decks: [],
  config: null,
  status: null,
  interfaces: [],
  audioDevices: [],
  audioApis: [],
  tc: [],
  analyses: {},
  pinned: null,
};

const listeners = new Set<() => void>();

function set(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function getState(): AppState {
  return state;
}

/** Redessine à chaque changement de l'état, ou seulement si l'un des champs `keys` change (liste constante). */
export function useAppState(keys?: readonly (keyof AppState)[]): AppState {
  const [, force] = useState(0);
  useEffect(() => {
    let seen = state;
    const l = () => {
      const prev = seen;
      seen = state;
      if (!keys || keys.some((k) => prev[k] !== state[k])) force((x) => x + 1);
    };
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return state;
}

export function setPinned(deck: number | null): void {
  set({ pinned: deck });
}

/**
 * Table de mixage vue sur le réseau Pro DJ Link : les platines savent alors si leur voie est ouverte
 * (fader, crossfader, trim…). Sans table, cet indicateur ne veut rien dire. Le simulateur le donne aussi.
 */
export function mixerSeen(st: AppState): boolean {
  const s = st.status;
  return s?.mode === 'sim' || (s?.mode === 'prolink' && s.devices.some((d) => d.kind === 'mixer'));
}

/** Decks « à l'écoute » : voie ouverte sur la table si une table est là, sinon le master. */
export function liveDecks(st: AppState): DeckState[] {
  const online = st.decks.filter((d) => d.online && d.track);
  if (mixerSeen(st)) return online.filter((d) => d.onAir);
  return online.filter((d) => d.master);
}

let lastFollowed: number | null = null;

/**
 * Deck suivi par les Key Points : celui épinglé à la main, sinon un deck à l'écoute (le master s'il est
 * ouvert ; sinon on reste sur le même tant qu'il est ouvert, pour ne pas sauter d'un deck à l'autre pendant
 * un mix ; sinon celui qui joue), et à défaut le master.
 */
export function followedDeck(st: AppState): DeckState | undefined {
  if (st.pinned !== null) return st.decks.find((d) => d.deck === st.pinned);
  const live = liveDecks(st);
  const master = st.decks.find((d) => d.online && d.master);
  const pick =
    live.find((d) => d.master) ??
    live.find((d) => d.deck === lastFollowed) ??
    live.find((d) => d.playing) ??
    live[0] ??
    master;
  lastFollowed = pick?.deck ?? null;
  return pick;
}

export function setPrefs(patch: Partial<Prefs>): void {
  const prefs = { ...state.prefs, ...patch };
  localStorage.setItem('axis.prefs', JSON.stringify(prefs));
  if (patch.lang) applyLang(patch.lang); // avant le rendu que déclenche set()
  set({ prefs });
}

export function setImports(imports: ImportJob[]): void {
  set({ imports });
}

/** Modifie la config (copie) et l'envoie au moteur. */
export function updateConfig(f: (c: AxisConfig) => void): void {
  if (!state.config) return;
  const next = structuredClone(state.config);
  f(next);
  set({ config: next });
  send({ t: 'setConfig', config: next });
}

// ---- Horloge : décalage serveur - client (on garde l'échantillon de plus faible latence) ----

const offsets: number[] = [];
let clockOffset = 0;

function sampleClock(serverTime: number): void {
  offsets.push(serverTime - Date.now());
  if (offsets.length > 60) offsets.shift();
  clockOffset = Math.max(...offsets);
}

export function serverNow(): number {
  return Date.now() + clockOffset;
}

// ---- Déplacement manuel (scrub) : position affichée immédiatement, sans attendre le moteur ----

const scrubs = new Map<number, { posMs: number; until: number }>();

/** Fixe la position affichée d'un deck pendant un geste (et ~250 ms après, le temps que le moteur suive). */
export function setScrub(deck: number, posMs: number | null, holdMs = 0): void {
  if (posMs === null) {
    const s = scrubs.get(deck);
    if (s) s.until = performance.now() + holdMs;
    return;
  }
  scrubs.set(deck, { posMs, until: Infinity });
}

/**
 * Position selon le moteur seul, sans la position d'un geste en cours ou tout juste fini : c'est celle
 * que suit l'écoute pendant la lecture (la position du geste, gardée 300 ms après le relâchement pour
 * l'affichage, ferait rejouer plusieurs fois le même passage).
 */
export function enginePosition(d: DeckState, at = serverNow()): number {
  const p = extrapolate(d, at);
  return Math.max(0, d.track ? Math.min(p, d.track.durationMs) : p);
}

export function deckPosition(d: DeckState, at = serverNow()): number {
  const s = scrubs.get(d.deck);
  if (s) {
    if (performance.now() < s.until) return Math.max(0, d.track ? Math.min(s.posMs, d.track.durationMs) : s.posMs);
    scrubs.delete(d.deck);
  }
  const p = extrapolate(d, at);
  return Math.max(0, d.track ? Math.min(p, d.track.durationMs) : p);
}

/**
 * Position à dessiner (waveforms) : suit la position extrapolée en douceur. Les positions des platines
 * arrivent ~30 fois par seconde et chaque arrivée corrige un peu l'extrapolation : dessinées telles
 * quelles, ces corrections font trembler la waveform (jog, scratch). On avance à la vitesse du deck et on
 * rattrape l'écart en ~80 ms ; un vrai saut (hot cue, recherche, autre morceau, geste à la souris) est
 * affiché tout de suite. Le timecode n'est pas concerné (calculé par le moteur).
 */
const shown = new Map<number, { pos: number; at: number; key: string }>();

export function displayPosition(d: DeckState): number {
  const l = d.looping ? d.loop : null;
  let loop = l && l.endMs > l.startMs ? l : null;
  // Région de boucle périmée : elle vient du statut de la platine (~5 fois par seconde), les positions
  // ~30 fois. Après un changement de taille (boucle doublée, sortie…), la platine continue au-delà de
  // l'ancienne fin : anticiper le retour avec l'ancienne région ramenait la tête au début, puis la position
  // suivante la renvoyait au milieu de la nouvelle boucle. Dès qu'une position dépasse nettement la fin,
  // on n'anticipe plus jusqu'à ce que la région change.
  const regionKey = loop ? `${loop.startMs}:${loop.endMs}` : '';
  const st = stale.get(d.deck);
  if (loop && d.positionMs > loop.endMs + 60 && st !== regionKey) stale.set(d.deck, regionKey);
  if (loop && stale.get(d.deck) === regionKey) loop = null;
  if (st && st !== regionKey) stale.delete(d.deck);
  // région périmée : position du deck sans retour de boucle anticipé
  const target = loop || !l ? deckPosition(d) : deckPosition({ ...d, looping: false });
  const t = performance.now();
  const key = d.track?.key ?? '';
  const s = shown.get(d.deck);
  let pos = target;
  if (s && s.key === key && !scrubs.has(d.deck)) {
    const dt = Math.min(100, t - s.at);
    let predicted = s.pos + dt * d.rate;
    // boucle en cours : la position lissée revient au début de la boucle en même temps que la position du deck
    if (loop && s.pos < loop.endMs + 50 && predicted >= loop.endMs) {
      predicted = loop.startMs + ((predicted - loop.startMs) % (loop.endMs - loop.startMs));
    }
    let err = target - predicted;
    const len = loop ? loop.endMs - loop.startMs : 0;
    const inLoop = (x: number) => !!loop && x >= loop.startMs - 50 && x < loop.endMs + 50;
    if (loop && inLoop(target) && inLoop(predicted)) {
      // dans une boucle, l'écart se compte modulo la boucle : la position du deck qui vient de reboucler
      // n'est pas « 250 ms en arrière » (lissée, la tête reculait jusqu'au milieu d'une boucle courte)
      err = ((((err + len / 2) % len) + len) % len) - len / 2;
      pos = predicted + err * Math.min(1, dt / 80);
      if (pos >= loop.endMs) pos -= len;
      else if (pos < loop.startMs) pos += len;
    } else if (Math.abs(err) < 400) pos = predicted + err * Math.min(1, dt / 80);
  }
  shown.set(d.deck, { pos, at: t, key });
  return pos;
}

/** Par deck : région de boucle reconnue périmée (la platine est passée au-delà de sa fin). */
const stale = new Map<number, string>();

// ---- WebSocket ----

let ws: WebSocket | null = null;
const requested = new Set<string>();

export function send(msg: ClientMessage): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

export function requestAnalysis(key: string): void {
  if (requested.has(key) || state.analyses[key]) return;
  requested.add(key);
  send({ t: 'getAnalysis', key });
}

function onMessage(msg: ServerMessage): void {
  switch (msg.t) {
    case 'hello':
      sampleClock(msg.serverTime);
      set({ readOnly: msg.readOnly, version: msg.version });
      break;
    case 'decks':
      sampleClock(msg.serverTime);
      set({ decks: msg.decks });
      for (const d of msg.decks) if (d.track && d.analysis === 'ready') requestAnalysis(d.track.key);
      break;
    case 'analysis':
      requested.delete(msg.analysis.key);
      // le beatgrid a pu changer (réanalyse) : la grille des mesures sera rechargée avec la waveform
      {
        // (une annotation manuelle ne change pas la grille : pas de rechargement à chaque correction)
        const prev = state.analyses[msg.analysis.key];
        const next = msg.analysis;
        const gridChanged = !!prev?.grid && !!next.grid && prev.grid !== next.grid;
        if (prev && (prev.bpm !== next.bpm || gridChanged || (!prev.manual && !next.manual && prev.createdAt !== next.createdAt))) waveforms.delete(next.key);
      }
      set({ analyses: { ...state.analyses, [msg.analysis.key]: msg.analysis } });
      break;
    case 'config':
      set({ config: msg.config });
      break;
    case 'status':
      set({ status: msg.status });
      for (const l of libraryListeners) l();
      break;
    case 'interfaces':
      set({ interfaces: msg.interfaces, audioDevices: msg.audioDevices, audioApis: msg.audioApis });
      break;
    case 'tc':
      set({ tc: msg.outputs });
      break;
    case 'library':
      // un morceau fraîchement analysé : oublier un éventuel "waveform absente" en cache
      for (const t of msg.library.tracks) if (t.analyzed && waveforms.get(t.id) === 'missing') waveforms.delete(t.id);
      set({ library: msg.library });
      for (const l of libraryListeners) l();
      break;
  }
}

export function connect(): void {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  ws = new WebSocket(url);
  ws.onopen = () => {
    requested.clear();
    set({ connected: true });
  };
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = () => {
    set({ connected: false });
    setTimeout(connect, 1000);
  };
}

const libraryListeners = new Set<() => void>();
/** Appelé à chaque mise à jour de la bibliothèque ou du statut du moteur (ex. modèle Beat This! téléchargé). */
export function onLibrary(l: () => void): void {
  libraryListeners.add(l);
}

// ---- Waveforms (HTTP, mises en cache) ----

const waveforms = new Map<string, DecodedWaveform | 'loading' | 'missing'>();

/** Signature de grille de la waveform chargée (voir TrackAnalysis.grid). */
const waveformGrid = new Map<string, string>();

export function getWaveform(key: string): DecodedWaveform | null {
  // la grille a changé depuis le chargement (correction, Beat This!) : on recharge. La signature est dans
  // l'adresse : le navigateur garde les waveforms en cache, il ne doit pas resservir l'ancienne grille.
  const grid = state.analyses[key]?.grid ?? '';
  const loaded = waveforms.get(key);
  if (grid && loaded !== undefined && loaded !== 'loading' && waveformGrid.get(key) !== grid) waveforms.delete(key);
  const w = waveforms.get(key);
  if (w === undefined) {
    waveforms.set(key, 'loading');
    waveformGrid.set(key, grid);
    // v=3 : ignore les réponses gardées en cache par les versions précédentes (max-age d'une heure)
    fetch(`/api/waveform/${key}?v=3&g=${encodeURIComponent(grid)}`)
      .then((r) => (r.ok ? (r.json() as Promise<WaveformPayload>) : null))
      .then((p) => {
        if (!p) return void waveforms.set(key, 'missing');
        const bin = atob(p.data);
        const data = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
        waveforms.set(key, { pps: p.pps, durationMs: p.durationMs, n: data.length / 3, data, bars: p.bars, beats: p.beats ?? [] });
      })
      .catch(() => waveforms.set(key, 'missing'));
    return null;
  }
  return typeof w === 'object' ? w : null;
}
