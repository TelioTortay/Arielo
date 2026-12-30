import crypto from 'node:crypto';
import path from 'node:path';
import type { TrackInfo } from '../../shared/types';
import { parseAnlz } from './anlz';
import { NfsClient } from './nfs';
import { parsePdb, type PdbDatabase, type PdbTrack } from './pdb';
import type { TrackAssets } from './types';

/** Lecture de fichiers sur un média rekordbox (réseau ou local). */
export interface MediaReader {
  readFile(p: string): Promise<Buffer>;
  describe(): string;
  close?(): void;
}

export class NfsMediaReader implements MediaReader {
  constructor(private nfs: NfsClient, private slot: 'usb' | 'sd', private label: string) {}
  readFile(p: string): Promise<Buffer> {
    return this.nfs.readFile(this.slot, p);
  }
  describe(): string {
    return this.label;
  }
}

export function norm(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Même morceau sous deux noms (bibliothèque Local d'un côté, rekordbox ou tags lus par la CDJ de l'autre) ?
 * Les mentions entre crochets sont ignorées (« [Amazon Music Original] », « [Remastered] »), un titre peut
 * prolonger l'autre (« Track » / « Track (Original Mix) »), les artistes doivent en partager un et les durées
 * différer de 2 s au plus (la CDJ arrondit à la seconde). Un morceau chargé depuis les dossiers de la clé, sans
 * tags lisibles par la CDJ, arrive avec son nom de fichier pour titre (« Artiste - Titre.mp3 ») : il est découpé.
 */
function fromFileName<T extends { title: string; artist: string }>(t: T): T {
  const m = /^(.*)\.(mp3|wav|aiff?|flac|m4a|aac|alac|ogg)$/i.exec(t.title.trim());
  if (!m) return t;
  const parts = t.artist.trim() ? null : /^(.+?)\s+-\s+(.+)$/.exec(m[1]);
  return { ...t, title: parts ? parts[2] : m[1], artist: parts ? parts[1] : t.artist };
}

export function sameTrack(a: { title: string; artist: string; durationMs: number }, b: { title: string; artist: string; durationMs: number }): boolean {
  if (!(a.durationMs > 0 && b.durationMs > 0) || Math.abs(a.durationMs - b.durationMs) > 2000) return false;
  a = fromFileName(a);
  b = fromFileName(b);
  const title = (t: string) => norm(t.replace(/\[[^\]]*\]/g, ' '));
  const ta = title(a.title), tb = title(b.title);
  if (!ta || !tb) return false;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (long !== short && !long.startsWith(short + ' ')) return false;
  const artists = (x: string) => new Set(x.split(/[;,&/]|\bfeat\.?|\bft\.?|\bx\b|\bvs\.?/i).map(norm).filter(Boolean));
  const aa = artists(a.artist), ab = artists(b.artist);
  if (!aa.size || !ab.size) return true; // artiste absent d'un côté : titre et durée suffisent
  const words = (set: Set<string>) => new Set([...set].flatMap((n) => [n, n.split(' ')[0]]));
  const wa = words(aa);
  return [...words(ab)].some((w) => wa.has(w));
}

/** Clé stable d'un morceau : même titre/artiste/durée => même analyse et même offset TC, quelle que soit la clé USB. */
export function trackKey(title: string, artist: string, durationSec: number): string {
  return crypto.createHash('sha1').update(`${norm(title)}|${norm(artist)}|${Math.round(durationSec)}`).digest('hex').slice(0, 16);
}

/** Base rekordbox d'un média (export.pdb) + accès aux fichiers d'analyse. */
export class MediaLibrary {
  private db: PdbDatabase | null = null;
  private loading: Promise<PdbDatabase> | null = null;

  constructor(readonly reader: MediaReader) {}

  async database(force = false): Promise<PdbDatabase> {
    if (this.db && !force) return this.db;
    if (!this.loading || force) {
      this.loading = this.readExport().then((b) => {
        this.db = parsePdb(b);
        return this.db;
      });
      this.loading.catch(() => (this.loading = null));
    }
    return this.loading;
  }

  /**
   * rekordbox 7 exporte dans le dossier caché « .PIONEER », les versions antérieures dans « PIONEER ».
   * Les chemins d'analyse de la base pointent déjà vers le bon dossier.
   */
  private async readExport(): Promise<Buffer> {
    let first: unknown;
    for (const dir of ['/.PIONEER', '/PIONEER']) {
      try {
        return await this.reader.readFile(`${dir}/rekordbox/export.pdb`);
      } catch (e) {
        first ??= e;
      }
    }
    throw first;
  }

  async track(id: number): Promise<PdbTrack | null> {
    let db = await this.database();
    if (!db.tracks.has(id)) db = await this.database(true); // le média a pu changer
    return db.tracks.get(id) ?? null;
  }

  info(t: PdbTrack, db: PdbDatabase, extra: Partial<TrackInfo> = {}): TrackInfo {
    const artist = db.artists.get(t.artistId) ?? '';
    return {
      key: trackKey(t.title, artist, t.duration),
      title: t.title || path.basename(t.filePath),
      artist,
      album: db.albums.get(t.albumId),
      genre: db.genres.get(t.genreId),
      musicalKey: db.keys.get(t.keyId),
      durationMs: t.duration * 1000,
      bpm: t.tempo,
      rekordboxId: t.id,
      filePath: t.filePath,
      hasWaveform: false,
      ...extra,
    };
  }

  /** Infos + beatgrid + waveform + phrases. Les fichiers d'analyse manquants sont ignorés. */
  async assets(id: number, extra: Partial<TrackInfo> = {}): Promise<TrackAssets | null> {
    const t = await this.track(id);
    if (!t) return null;
    const db = await this.database();
    const info = this.info(t, db, extra);
    const assets: TrackAssets = { info, beats: [], waveform: null, phrases: null };
    if (!t.analyzePath) return assets;
    const base = t.analyzePath.replace(/\.DAT$/i, '');
    for (const ext of ['.DAT', '.EXT', '.2EX']) {
      try {
        const a = parseAnlz(await this.reader.readFile(base + ext));
        if (a.beats?.length) assets.beats = a.beats;
        if (a.phrases) assets.phrases = a.phrases;
        if (a.waveform && (ext === '.2EX' || !assets.waveform)) assets.waveform = a.waveform;
      } catch {
        /* fichier absent (.2EX n'existe que pour les exports CDJ-3000) */
      }
    }
    info.hasWaveform = !!assets.waveform;
    return assets;
  }

  close(): void {
    this.reader.close?.();
  }
}
