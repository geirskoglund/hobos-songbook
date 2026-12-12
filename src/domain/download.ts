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
 * #207: sangene som `.cho`-filer i UTF-8, etter filnavn. `paths` er sangens sti i Dropbox etter ID når den
 * er kjent. Sangene sorteres på den stien, ellers på filnavnet, så samme bibliotek alltid gir samme navn.
 * Den første beholder navnet; neste med samme navn får løpenummer, for eksempel `Sang (2).cho`.
 */
function songFiles(songs: Song[], paths: Record<string, string> = {}): Record<string, Uint8Array> {
  const key = (song: Song) => paths[song.id] ?? songFilename(song);
  const ordered = [...songs].sort((a, b) => compare(key(a), key(b)) || compare(a.id, b.id));
  const files: Record<string, Uint8Array> = {},
    unique = uniqueNames();
  for (const song of ordered) {
    const {filename, text} = songDownload(song);
    files[unique(filename, number => filename.replace(/\.cho$/, ` (${number}).cho`))] = strToU8(text);
  }
  return files;
}
/** Gir hvert navn bare én gang; et navn som er tatt, får det første ledige løpenummeret fra 2. */
function uniqueNames() {
  const taken = new Set<string>();
  return (name: string, numbered: (number: number) => string) => {
    let result = name;
    for (let number = 2; taken.has(nameKey(result)); number++) result = numbered(number);
    taken.add(nameKey(result));
    return result;
  };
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
    data: zipSync(
      songFiles(
        library.songs.filter(song => song.songbookId === songbookId),
        paths,
      ),
    ),
  };
}

/**
 * #208: Last ned alle sanger gir én mappe per sangbok, oppkalt etter sangboken som i #207, med sangbokens
 * sanger rett under etter de samme reglene. En tom sangbok gir en tom mappe. Får to sangbøker samme
 * mappenavn, får den ene løpenummer; bøkene sorteres på navnet, så samme bibliotek alltid gir samme ZIP.
 * Filen heter `Hobo's Songbook ÅÅÅÅ-MM-DD.zip` med datoen `now` har i enhetens tidssone.
 */
export function allSongsDownload(
  library: {songs: Song[]; songbooks: Songbook[]},
  paths: Record<string, string>,
  now: Date,
): {filename: string; data: Uint8Array} {
  const ordered = [...library.songbooks].sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
  const folders: Record<string, Record<string, Uint8Array>> = {},
    unique = uniqueNames();
  for (const book of ordered) {
    const name = safeFilename(book.name);
    folders[unique(name, number => `${name} (${number})`)] = songFiles(
      library.songs.filter(song => song.songbookId === book.id),
      paths,
    );
  }
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0'));
  return {filename: `Hobo's Songbook ${date.join('-')}.zip`, data: zipSync(folders)};
}
