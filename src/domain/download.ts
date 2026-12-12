import {strToU8, zipSync} from 'fflate';
import type {Song} from '../core/song.ts';
import type {Songbook} from './songbook.ts';
import {safeFilename, songFilename} from './import.ts';

/**
 * #206: Last ned gir sangfilens gjeldende innhold, tegn for tegn, slik Råtekst viser det, under sangens
 * filnavn med endelsen `.cho`. Det personlige laget er aldri med. Reglene gjelder også hver fil i en ZIP.
 */
export function songDownload(song: Song): {filename: string; text: string} {
  return {filename: songFilename(song), text: song.original};
}

/** Navnene sammenlignes uten forskjell på store og små bokstaver (#207 6). */
const nameKey = (name: string) => name.normalize('NFC').toLowerCase();

/**
 * #207: sangene som én ZIP med `.cho`-filer rett i roten, i UTF-8. `paths` er sangens sti i Dropbox etter
 * ID når den er kjent. Sangene sorteres på den stien, ellers på filnavnet, så samme bibliotek alltid gir
 * samme navn. Den første beholder navnet; neste med samme navn får løpenummer, for eksempel `Sang (2).cho`.
 */
function songsArchive(songs: Song[], paths: Record<string, string> = {}): Uint8Array {
  const key = (song: Song) => paths[song.id] ?? songFilename(song);
  const ordered = [...songs].sort((a, b) => compare(key(a), key(b)) || compare(a.id, b.id));
  const taken = new Set<string>(),
    files: Record<string, Uint8Array> = {};
  for (const song of ordered) {
    const {filename, text} = songDownload(song);
    let name = filename;
    for (let number = 2; taken.has(nameKey(name)); number++) name = filename.replace(/\.cho$/, ` (${number}).cho`);
    taken.add(nameKey(name));
    files[name] = strToU8(text);
  }
  return zipSync(files);
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** #207: Last ned sangbok gir sangbokens sanger, og ikke setlister eller personlige lag, som `<sangbok>.zip`. */
export function songbookDownload(
  library: {songs: Song[]; songbooks: Songbook[]},
  songbookId: string,
  paths: Record<string, string> = {},
): {filename: string; data: Uint8Array} {
  const book = library.songbooks.find(item => item.id === songbookId);
  return {
    filename: `${safeFilename(book?.name ?? '')}.zip`,
    data: songsArchive(
      library.songs.filter(song => song.songbookId === songbookId),
      paths,
    ),
  };
}
