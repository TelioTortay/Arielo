// Types partagés entre le moteur (Node/Electron) et l'interface web.

import type { Msg } from './i18n/messages';

export type SourceKind = 'prolink' | 'tcnet' | 'sim' | 'local';

/** Cadences timecode supportées. 29.97 = 29.97 drop-frame. */
export type FrameRate = 24 | 25 | 29.97 | 30;

export interface TrackInfo {
  /** Clé stable (indépendante de la clé USB) : sert au cache d'analyse et aux offsets TC. */
  key: string;
  title: string;
  artist: string;
  album?: string;
  genre?: string;
  musicalKey?: string;
  durationMs: number;
  /** BPM d'origine du morceau (sans pitch). */
  bpm: number;
  rekordboxId?: number;
  sourcePlayer?: number;
  slot?: string;
  filePath?: string;
  hasWaveform: boolean;
  /** Morceau de la bibliothèque Local correspondant (même titre, artiste, durée) : sa correction des Key Points
   *  et son offset TC servent aussi pour ce morceau joué sur CDJ, faute des siens. */
  localTwin?: string;
}

export interface DeckState {
  deck: number;
  source: SourceKind;
  online: boolean;
  model: string;
  name: string;
  track: TrackInfo | null;
  playing: boolean;
  master: boolean;
  synced: boolean;
  onAir: boolean;
  /** Position dans le morceau (ms) mesurée à l'instant `positionAt`. */
  positionMs: number;
  /** Horloge serveur (ms, epoch haute résolution) de la mesure. */
  positionAt: number;
  /** Vitesse de lecture : 1 = normale, 0 = à l'arrêt. */
  rate: number;
  /** BPM effectif (pitch inclus). */
  bpm: number;
  /** Pitch en %. */
  pitch: number;
  beatInBar: number;
  /** true = position absolue (CDJ-3000 / TCNet), false = interpolée depuis le beatgrid. */
  precise: boolean;
  analysis: 'none' | 'pending' | 'ready' | 'error';
  /** La platine est en boucle (tous players). */
  looping: boolean;
  /** Bornes de la boucle si connues (CDJ-3000, mode Local, simulateur). */
  loop: LoopRegion | null;
}

export interface LoopRegion {
  startMs: number;
  endMs: number;
  beats?: number;
}

export type SourceMode = 'prolink' | 'tcnet' | 'local' | 'sim';

// ---- Mode Local : bibliothèque ----

export interface LibraryTrack {
  /** Empreinte du contenu : stable si le fichier est déplacé puis relocalisé. */
  id: string;
  fileName: string;
  /** Chemin absolu du fichier d'origine (le fichier est lié, jamais copié). */
  path: string;
  /** Le fichier n'existe plus à cet emplacement. */
  missing?: boolean;
  title: string;
  artist: string;
  durationMs: number;
  bpm: number;
  addedAt: number;
  /** false tant que la waveform n'a pas été calculée. */
  analyzed: boolean;
  /** Version du beatgrid (voir BEAT_GRID_VERSION) ; inférieure = réanalyse automatique. */
  gridVersion?: number;
  /** Correction manuelle de la grille, réappliquée à chaque nouvelle grille calculée. */
  gridAdjust?: GridAdjust;
}

/** shift : le temps 1 avancé de n temps (+1 = un temps plus tard) ; offsetMs : toute la grille décalée. */
export interface GridAdjust {
  shift: number;
  offsetMs: number;
  /** Version de la grille corrigée : une grille calculée autrement (Beat This!…) annule la correction. */
  gridVersion?: number;
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
}

export interface Library {
  tracks: LibraryTrack[];
  playlists: Playlist[];
}

export type LocalAction =
  | { action: 'load'; trackId: string }
  | { action: 'eject' }
  | { action: 'play' }
  | { action: 'pause' }
  | { action: 'cue' }
  | { action: 'seek'; positionMs: number }
  | { action: 'master' };

export type SectionKind =
  | 'intro'
  | 'buildup'
  /** build avec batterie */
  | 'rhythmicbuild'
  | 'predrop'
  | 'drop'
  /** coupure brève (1 à 4 mesures) pendant un drop */
  | 'dropbreak'
  | 'fakedrop'
  | 'breakdown'
  /** batterie + basse sans lead, entre deux drops */
  | 'groove'
  | 'bridge'
  | 'outro';

export interface Section {
  kind: SectionKind;
  /** Numéro d'occurrence (Drop 1, Drop 2…). */
  n: number;
  startMs: number;
  endMs: number;
  bars: number;
  /** Énergie moyenne normalisée 0..1. */
  energy: number;
  confidence: number;
}

/** Labels proposés à l'annotation et en sortie d'analyse (liste réduite). */
export const OUTPUT_KINDS: SectionKind[] = ['intro', 'buildup', 'predrop', 'drop', 'fakedrop', 'breakdown', 'bridge', 'outro'];

/** Début de section posé à la main (la section dure jusqu'à la marque suivante). */
export interface SectionMark {
  kind: SectionKind;
  startMs: number;
}

/** Sections d'un morceau corrigées / annotées à la main : remplacent l'analyse automatique. */
export interface Annotation {
  key: string;
  marks: SectionMark[];
  updatedAt: number;
}

export interface TrackAnalysis {
  key: string;
  version: number;
  durationMs: number;
  bpm: number;
  sections: Section[];
  /** Sources ayant servi : 'waveform', 'beatgrid', 'rekordbox-phrases', 'manuel'… */
  inputs: string[];
  createdAt: number;
  /** Sections posées à la main (annotation). */
  manual?: boolean;
  /** Signature de la grille : change quand la grille change (l'interface recharge alors la waveform). */
  grid?: string;
}

/** Waveform transmise à l'UI : 3 bandes (grave/médium/aigu) 0..255, entrelacées. */
export interface WaveformPayload {
  key: string;
  pps: number;
  durationMs: number;
  /** base64 de [low, mid, high] * n */
  data: string;
  /** Temps des downbeats (ms) pour dessiner la grille. */
  bars: number[];
  /** Temps de tous les temps (ms) : calage des annotations au temps près. */
  beats?: number[];
}

export interface NetInterface {
  name: string;
  address: string;
  netmask: string;
  broadcast: string;
  mac: string;
}

/** Pilote audio sous Windows. 'auto' : ASIO s'il voit une carte, sinon WASAPI, sinon DirectSound. */
export const AUDIO_APIS = ['auto', 'asio', 'wasapi', 'ds'] as const;
export type AudioApi = (typeof AUDIO_APIS)[number];
/** Audio driver on Linux. 'system': PipeWire (or PulseAudio, in stereo), shared; 'alsa': the card itself, for Arielo alone. */
export const LINUX_AUDIO_APIS = ['system', 'alsa'] as const;
export type LinuxAudioApi = (typeof LINUX_AUDIO_APIS)[number];

export interface AudioDevice {
  id: number;
  name: string;
  outputChannels: number;
  isDefault: boolean;
  sampleRates: number[];
}

export type OutputId = string; // '1'..'6' ou 'master'

export interface TcOutputConfig {
  enabled: boolean;
  /** Art-Net StreamId (Art-Net 4). Master = 0 conventionnellement. */
  artnetStream: number;
  /** Canal de sortie audio (0-based) pour le LTC, null = pas de LTC. */
  ltcChannel: number | null;
  /** Offset par défaut, appliqué si aucun offset par morceau. */
  offset: string; // HH:MM:SS:FF
}

export interface AxisConfig {
  network: {
    prolinkIface: string | null;
    tcnetIface: string | null;
    artnetIface: string | null;
    /** null = toutes les interfaces. */
    webIface: string | null;
    webPort: number;
  };
  sources: {
    /** Une seule source active à la fois. */
    mode: SourceMode;
    /** Numéro de player virtuel annoncé sur le Pro DJ Link (7+ pour ne pas gêner 6 CDJ-3000). */
    virtualPlayer: number;
  };
  timecode: {
    fps: FrameRate;
    /** 'stop' : plus de TC quand la platine est en pause. 'freeze' : TC figé envoyé en continu. */
    whenPaused: 'stop' | 'freeze';
    /** 'track' : offset par morceau s'il existe, sinon offset de l'output. */
    useTrackOffsets: boolean;
    artnet: { enabled: boolean; target: string; port: number };
    /** deviceId : numéro propre au pilote choisi (remis à null quand le pilote change). */
    ltc: {
      enabled: boolean;
      api: AudioApi;
      deviceId: number | null;
      /** Linux has its own choice: the interface is known by name (RtAudio's numbers aren't stable there). */
      linuxApi: LinuxAudioApi;
      linuxDevice: string | null;
      sampleRate: number;
      levelDb: number;
    };
    outputs: Record<OutputId, TcOutputConfig>;
    trackOffsets: Record<string, string>;
  };
  web: { allowRemoteControl: boolean };
  analysis: {
    /** Grille du mode Local par Beat This! (modèle de 190 Mo à télécharger) ; sinon algorithme interne. */
    beatThis: boolean;
    /** Bouton « Corriger » de Key Points (annotation des sections et correction de grille, mode Local). */
    editor?: boolean;
  };
}

export interface TcOutputStatus {
  id: OutputId;
  deck: number | null;
  tc: string;
  running: boolean;
  artnet: boolean;
  ltc: boolean;
}

export interface DeviceInfo {
  number: number;
  name: string;
  address: string;
  kind: 'player' | 'mixer' | 'rekordbox' | 'bridge' | 'other';
  source: SourceKind;
}

export interface EngineStatus {
  mode: SourceMode;
  /** Nombre de morceaux avec une correction des Key Points. */
  annotations?: number;
  source: { running: boolean; message: Msg | null };
  devices: DeviceInfo[];
  ltc: { available: boolean; running: boolean; message: Msg };
  artnet: { running: boolean; message: Msg };
  /** État du détecteur de temps Beat This! (réglage, modèle installé, téléchargement, erreurs). */
  beatTracker: {
    /** ONNX Runtime chargé (sinon Beat This! est impossible sur cette machine). */
    available: boolean;
    enabled: boolean;
    installed: boolean;
    /** Avancement du téléchargement (0-100), null hors téléchargement. */
    progress: number | null;
    sizeMb: number;
    message: Msg | null;
  };
  webUrls: string[];
}

// ---- Protocole WebSocket ----

export type ServerMessage =
  | { t: 'hello'; serverTime: number; readOnly: boolean; version: string }
  | { t: 'decks'; serverTime: number; decks: DeckState[] }
  | { t: 'analysis'; analysis: TrackAnalysis }
  | { t: 'config'; config: AxisConfig }
  | { t: 'status'; status: EngineStatus }
  | { t: 'interfaces'; interfaces: NetInterface[]; audioDevices: AudioDevice[]; audioApis: (AudioApi | LinuxAudioApi)[] }
  | { t: 'tc'; outputs: TcOutputStatus[] }
  | { t: 'library'; library: Library };

export type ClientMessage =
  | { t: 'getAnalysis'; key: string }
  | { t: 'reanalyze'; key: string }
  /** marks = null : supprime l'annotation (retour à l'analyse automatique). */
  | { t: 'annotate'; key: string; marks: SectionMark[] | null }
  | { t: 'setConfig'; config: AxisConfig }
  | { t: 'setTrackOffset'; key: string; offset: string | null }
  /** Même offset (ou aucun : null) pour plusieurs morceaux d'un coup. */
  | { t: 'setTrackOffsets'; keys: string[]; offset: string | null }
  /** Correction de grille (mode Local), en relatif ; reset : retour à la grille calculée. */
  | { t: 'adjustGrid'; key: string; shift: number; offsetMs: number; reset?: boolean }
  | { t: 'refreshInterfaces' }
  | ({ t: 'local'; deck: number } & LocalAction)
  | { t: 'playlistCreate'; name: string }
  | { t: 'playlistRename'; id: string; name: string }
  | { t: 'playlistDelete'; id: string }
  | { t: 'playlistAdd'; id: string; trackIds: string[] }
  | { t: 'playlistRemove'; id: string; trackId: string }
  | { t: 'playlistMove'; id: string; trackId: string; toIndex: number }
  | { t: 'trackDelete'; id: string }
  | { t: 'beatThisModel'; action: 'download' | 'remove' }
  /** Retire (archive) toutes les corrections des Key Points. */
  | { t: 'clearAnnotations' };
