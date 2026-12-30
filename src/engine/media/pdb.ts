// Parseur de la base rekordbox "export.pdb" (DeviceSQL) présente sur les clés USB/SD.
// Structure documentée par Deep Symmetry (crate-digger, rekordbox_pdb.ksy). Little-endian.

export interface PdbTrack {
  id: number;
  title: string;
  artistId: number;
  albumId: number;
  genreId: number;
  keyId: number;
  tempo: number; // BPM
  duration: number; // secondes
  fileSize: number;
  sampleRate: number;
  filePath: string;
  analyzePath: string;
}

export interface PdbDatabase {
  tracks: Map<number, PdbTrack>;
  artists: Map<number, string>;
  albums: Map<number, string>;
  genres: Map<number, string>;
  keys: Map<number, string>;
}

const enum TableType {
  Tracks = 0,
  Genres = 1,
  Artists = 2,
  Albums = 3,
  Keys = 5,
}

/** Chaîne DeviceSQL : courte ASCII, longue ASCII ou longue UTF-16LE. */
export function readDeviceSqlString(buf: Buffer, pos: number): string {
  if (pos >= buf.length) return '';
  const head = buf[pos];
  if (head & 1) {
    const len = (head >> 1) - 1;
    return buf.toString('latin1', pos + 1, Math.min(buf.length, pos + 1 + len));
  }
  const len = buf.readUInt16LE(pos + 1);
  const end = Math.min(buf.length, pos + len);
  if (head === 0x40) return buf.toString('latin1', pos + 4, end);
  if (head === 0x90) return buf.toString('utf16le', pos + 4, end);
  return '';
}

export function parsePdb(buf: Buffer): PdbDatabase {
  const db: PdbDatabase = { tracks: new Map(), artists: new Map(), albums: new Map(), genres: new Map(), keys: new Map() };
  const pageSize = buf.readUInt32LE(4);
  const numTables = buf.readUInt32LE(8);
  for (let t = 0; t < numTables; t++) {
    const o = 0x1c + t * 16;
    const type = buf.readUInt32LE(o);
    const firstPage = buf.readUInt32LE(o + 8);
    const lastPage = buf.readUInt32LE(o + 12);
    if (![TableType.Tracks, TableType.Genres, TableType.Artists, TableType.Albums, TableType.Keys].includes(type)) continue;
    let page = firstPage;
    const seen = new Set<number>();
    while (!seen.has(page) && (page + 1) * pageSize <= buf.length) {
      seen.add(page);
      const p = buf.subarray(page * pageSize, (page + 1) * pageSize);
      readPage(p, type, db);
      if (page === lastPage) break;
      page = p.readUInt32LE(0x0c);
    }
  }
  return db;
}

function readPage(p: Buffer, type: number, db: PdbDatabase): void {
  const pageFlags = p[0x1b];
  if (pageFlags & 0x40) return; // page d'index, pas de données
  const small = p[0x18];
  const large = p.readUInt16LE(0x22);
  const numRows = large > small && large !== 0x1fff ? large : small;
  if (numRows === 0) return;
  const heap = 0x28;
  const groups = Math.floor((numRows - 1) / 16) + 1;
  for (let g = 0; g < groups; g++) {
    const base = p.length - g * 0x24;
    const flags = p.readUInt16LE(base - 4);
    for (let r = 0; r < 16; r++) {
      if (!((flags >> r) & 1)) continue;
      const ofs = p.readUInt16LE(base - 6 - 2 * r);
      const row = heap + ofs;
      if (row >= p.length) continue;
      try {
        readRow(p, row, type, db);
      } catch {
        /* ligne corrompue */
      }
    }
  }
}

function readRow(p: Buffer, row: number, type: number, db: PdbDatabase): void {
  switch (type) {
    case TableType.Tracks: {
      const str = (i: number) => readDeviceSqlString(p, row + p.readUInt16LE(row + 94 + i * 2));
      const t: PdbTrack = {
        id: p.readUInt32LE(row + 72),
        sampleRate: p.readUInt32LE(row + 8),
        fileSize: p.readUInt32LE(row + 16),
        keyId: p.readUInt32LE(row + 32),
        tempo: p.readUInt32LE(row + 56) / 100,
        genreId: p.readUInt32LE(row + 60),
        albumId: p.readUInt32LE(row + 64),
        artistId: p.readUInt32LE(row + 68),
        duration: p.readUInt16LE(row + 84),
        analyzePath: str(14),
        title: str(17),
        filePath: str(20),
      };
      db.tracks.set(t.id, t);
      break;
    }
    case TableType.Artists: {
      const subtype = p.readUInt16LE(row);
      const id = p.readUInt32LE(row + 4);
      const ofs = subtype === 0x64 ? p.readUInt16LE(row + 10) : p[row + 9];
      db.artists.set(id, readDeviceSqlString(p, row + ofs));
      break;
    }
    case TableType.Albums: {
      const subtype = p.readUInt16LE(row);
      const id = p.readUInt32LE(row + 12);
      const ofs = subtype === 0x84 ? p.readUInt16LE(row + 22) : p[row + 21];
      db.albums.set(id, readDeviceSqlString(p, row + ofs));
      break;
    }
    case TableType.Genres:
      db.genres.set(p.readUInt32LE(row), readDeviceSqlString(p, row + 4));
      break;
    case TableType.Keys:
      db.keys.set(p.readUInt32LE(row), readDeviceSqlString(p, row + 8));
      break;
  }
}
