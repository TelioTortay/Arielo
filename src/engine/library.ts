// Bibliothèque du mode Local : morceaux LIÉS à leur fichier d'origine (aucune copie) + playlists.
// Seuls le chemin, les métadonnées et l'analyse sont stockés dans le dossier de données d'Arielo.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GridAdjust, Library, LibraryTrack, Playlist } from '../shared/types';
import { msg, MsgError } from '../shared/i18n/messages';

export const AUDIO_EXT = ['.mp3', '.wav', '.aif', '.aiff', '.flac', '.m4a', '.aac', '.ogg'];

/** Lecture minimale des tags ID3v2 (titre, artiste). */
export function readId3(buf: Buffer): { title?: string; artist?: string } {
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return {};
  const ver = buf[3];
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
  const end = Math.min(buf.length, 10 + size);
  const out: { title?: string; artist?: string } = {};
  let p = 10;
  while (p + 10 <= end) {
    const id = buf.toString('latin1', p, p + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const len = ver >= 4
      ? ((buf[p + 4] & 0x7f) << 21) | ((buf[p + 5] & 0x7f) << 14) | ((buf[p + 6] & 0x7f) << 7) | (buf[p + 7] & 0x7f)
      : buf.readUInt32BE(p + 4);
    const body = buf.subarray(p + 10, Math.min(end, p + 10 + len));
    if ((id === 'TIT2' || id === 'TPE1') && body.length > 1) {
      const enc = body[0];
      let text: string;
      if (enc === 1 || enc === 2) {
        let b = body.subarray(1);
        let le = true;
        if (b[0] === 0xff && b[1] === 0xfe) b = b.subarray(2);
        else if (b[0] === 0xfe && b[1] === 0xff) {
          b = b.subarray(2);
          le = false;
        } else if (enc === 2) le = false;
        if (!le) b = Buffer.from(b.subarray(0, b.length - (b.length % 2))).swap16();
        text = b.subarray(0, b.length - (b.length % 2)).toString('utf16le');
      } else text = body.subarray(1).toString(enc === 3 ? 'utf8' : 'latin1');
      text = text.replace(/\0.*$/s, '').trim();
      if (id === 'TIT2') out.title = text;
      else out.artist = text;
    }
    p += 10 + len;
  }
  return out;
}

function guessFromName(fileName: string): { title: string; artist: string } {
  const base = path.basename(fileName, path.extname(fileName)).replace(/_/g, ' ');
  const m = /^(.+?)\s+-\s+(.+)$/.exec(base);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: '', title: base.trim() };
}

/** Empreinte du contenu (lecture en flux, sans charger le fichier en mémoire). */
function hashFile(p: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    fs.createReadStream(p)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex').slice(0, 16)));
  });
}

function readHead(p: string, bytes = 512 * 1024): Buffer {
  const fd = fs.openSync(p, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

export class LibraryStore {
  private dir: string;
  private legacyDir: string;
  private file: string;
  data: Library = { tracks: [], playlists: [] };

  constructor(dataDir: string, private onChange: () => void) {
    this.dir = path.join(dataDir, 'library');
    this.legacyDir = path.join(this.dir, 'files');
    this.file = path.join(this.dir, 'library.json');
    fs.mkdirSync(this.dir, { recursive: true });
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      /* bibliothèque vide */
    }
    // v0.2 : morceaux copiés dans les données d'Arielo -> on pointe vers ces copies
    for (const t of this.data.tracks) {
      if (!t.path) t.path = path.join(this.legacyDir, t.id + path.extname(t.fileName).toLowerCase());
    }
    this.refreshMissing();
  }

  /** Met à jour l'indicateur "fichier introuvable". Renvoie true si quelque chose a changé. */
  refreshMissing(): boolean {
    let changed = false;
    for (const t of this.data.tracks) {
      const missing = !fs.existsSync(t.path);
      if (!!t.missing !== missing) {
        t.missing = missing || undefined;
        changed = true;
      }
    }
    return changed;
  }

  private save(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
    this.onChange();
  }

  track(id: string): LibraryTrack | undefined {
    return this.data.tracks.find((t) => t.id === id);
  }

  audioPath(id: string): string | null {
    return this.track(id)?.path ?? null;
  }

  private checkFile(p: string): void {
    if (!path.isAbsolute(p)) throw new MsgError(msg('lib.badPath'));
    if (!AUDIO_EXT.includes(path.extname(p).toLowerCase())) throw new MsgError(msg('lib.badFormat'));
    if (!fs.statSync(p, { throwIfNoEntry: false })?.isFile()) throw new MsgError(msg('lib.notFound'));
  }

  /** Lie un fichier audio à la bibliothèque (même contenu déjà présent : on met juste à jour le chemin). */
  async link(filePath: string, playlistId?: string): Promise<LibraryTrack> {
    this.checkFile(filePath);
    const id = await hashFile(filePath);
    let t = this.track(id);
    if (t) {
      t.path = filePath;
      t.fileName = path.basename(filePath);
      t.missing = undefined;
    } else {
      const tags = readId3(readHead(filePath));
      const guess = guessFromName(filePath);
      t = {
        id,
        fileName: path.basename(filePath),
        path: filePath,
        title: tags.title || guess.title,
        artist: tags.artist || guess.artist,
        durationMs: 0,
        bpm: 0,
        addedAt: Date.now(),
        analyzed: false,
      };
      this.data.tracks.push(t);
    }
    if (playlistId) {
      const p = this.data.playlists.find((x) => x.id === playlistId);
      if (p && !p.trackIds.includes(id)) p.trackIds.push(id);
    }
    this.save();
    return t;
  }

  /**
   * Relocalise un morceau introuvable. Si le contenu a changé, l'analyse est à refaire
   * (l'identifiant est conservé pour garder playlists et offsets TC).
   */
  async relink(id: string, filePath: string): Promise<LibraryTrack> {
    const t = this.track(id);
    if (!t) throw new MsgError(msg('lib.unknown'));
    this.checkFile(filePath);
    const same = (await hashFile(filePath)) === id;
    Object.assign(t, { path: filePath, fileName: path.basename(filePath), missing: undefined });
    if (!same) t.analyzed = false;
    this.save();
    return t;
  }

  setAnalyzed(id: string, durationMs: number, bpm: number, gridVersion?: number): void {
    const t = this.track(id);
    if (!t) return;
    Object.assign(t, { durationMs, bpm, analyzed: true });
    if (gridVersion !== undefined) t.gridVersion = gridVersion;
    this.save();
  }

  setGridAdjust(id: string, adj: GridAdjust | null): void {
    const t = this.track(id);
    if (!t) return;
    if (adj && (adj.shift % 4 !== 0 || adj.offsetMs !== 0)) t.gridAdjust = { shift: (((adj.shift % 4) + 4) % 4), offsetMs: adj.offsetMs, gridVersion: adj.gridVersion };
    else delete t.gridAdjust;
    this.save();
  }

  /** Retire le morceau de la bibliothèque. Le fichier d'origine n'est jamais touché. */
  deleteTrack(id: string): void {
    const t = this.track(id);
    this.data.tracks = this.data.tracks.filter((x) => x.id !== id);
    for (const pl of this.data.playlists) pl.trackIds = pl.trackIds.filter((x) => x !== id);
    // seule exception : les anciennes copies (v0.2) qui vivent dans les données d'Arielo
    if (t && path.resolve(t.path).startsWith(path.resolve(this.legacyDir) + path.sep)) fs.rmSync(t.path, { force: true });
    this.save();
  }

  createPlaylist(name: string): Playlist {
    const p = { id: crypto.randomBytes(5).toString('hex'), name: name.trim().slice(0, 200) || 'Nouvelle playlist', trackIds: [] };
    this.data.playlists.push(p);
    this.save();
    return p;
  }

  renamePlaylist(id: string, name: string): void {
    const p = this.data.playlists.find((x) => x.id === id);
    if (p && name.trim()) {
      p.name = name.trim().slice(0, 200);
      this.save();
    }
  }

  deletePlaylist(id: string): void {
    this.data.playlists = this.data.playlists.filter((x) => x.id !== id);
    this.save();
  }

  addToPlaylist(id: string, trackIds: string[]): void {
    const p = this.data.playlists.find((x) => x.id === id);
    if (!p) return;
    for (const t of trackIds) if (this.track(t) && !p.trackIds.includes(t)) p.trackIds.push(t);
    this.save();
  }

  /** Déplace un morceau dans une playlist (glisser-déposer). */
  moveInPlaylist(id: string, trackId: string, toIndex: number): void {
    const p = this.data.playlists.find((x) => x.id === id);
    const from = p?.trackIds.indexOf(trackId) ?? -1;
    if (!p || from < 0) return;
    p.trackIds.splice(from, 1);
    p.trackIds.splice(Math.max(0, Math.min(toIndex, p.trackIds.length)), 0, trackId);
    this.save();
  }

  removeFromPlaylist(id: string, trackId: string): void {
    const p = this.data.playlists.find((x) => x.id === id);
    if (!p) return;
    p.trackIds = p.trackIds.filter((x) => x !== trackId);
    this.save();
  }
}
