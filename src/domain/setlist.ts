import type {Songbook} from './songbook.ts';

/**
 * En sang i setlisten. Tittel og toneart huskes, slik at raden kan vises også om sangen senere
 * forsvinner fra biblioteket (#119 F23).
 */
interface SetlistSong {
  /** Elementets egen identitet i setlisten. */
  id: string;
  type: 'song';
  songId: string;
  title: string;
  key: string | null;
}
/** #119 F06: pauser og påminnelser kommer som egne elementtyper. */
export type SetlistItem = SetlistSong;

export interface Setlist {
  id: string;
  name: string;
  createdAt: number;
  /** Elementene i setlistens rekkefølge. */
  items: SetlistItem[];
  /** #119 F34: en setliste hører til nøyaktig én sangbok, som en sang. */
  songbookId: string;
}

/**
 * Setlisten slik appen bruker den. Eldre setlister har bare `songIds`; de blir sangelementer uten
 * kjent tittel og toneart. Ukjente felt beholdes.
 */
export function readSetlist<T extends {items?: SetlistItem[]; songIds?: string[]}>(
  stored: T,
): Omit<T, 'songIds' | 'items'> & {items: SetlistItem[]} {
  const {songIds, items, ...rest} = stored;
  return {
    ...rest,
    items: items ?? (songIds ?? []).map(songId => ({id: songId, type: 'song', songId, title: '', key: null})),
  };
}

/** Antall sanger i setlisten, som oversikten viser. */
export const setlistSongCount = (items: readonly SetlistItem[]) => items.filter(item => item.type === 'song').length;

/**
 * Legger sangene nederst i den rekkefølgen de er gitt. #119 F11: en sang som allerede står i
 * setlisten, legges ikke inn igjen.
 */
export function addSongs(
  items: readonly SetlistItem[],
  songs: readonly {id: string; title: string; key: string | null}[],
  newId: () => string,
): SetlistItem[] {
  const present = new Set(items.filter(item => item.type === 'song').map(item => item.songId));
  const added: SetlistItem[] = [];
  for (const song of songs) {
    if (present.has(song.id)) continue;
    present.add(song.id);
    added.push({id: newId(), type: 'song', songId: song.id, title: song.title, key: song.key});
  }
  return [...items, ...added];
}

export function setlistName(value: string) {
  const name = value.trim();
  if (!name) throw new Error('Skriv inn et navn på setlisten.');
  return name;
}

/** #119 F10: Fjern tar bare elementet ut av setlisten; sangen og filen berøres ikke. */
export const removeItem = (items: readonly SetlistItem[], id: string): SetlistItem[] =>
  items.filter(item => item.id !== id);

/**
 * #119 F38: en setliste uten gyldig sangbok får første bok alfabetisk. Svarer undefined når det
 * ikke finnes noen sangbok.
 */
export function fallbackSongbook(books: readonly Songbook[]): string | undefined {
  return [...books].sort((a, b) => a.name.localeCompare(b.name, 'nb'))[0]?.id;
}

/** Setlistene med gyldig sangbok, og de som måtte få en ny. */
export function placeSetlists<T extends {songbookId?: string}>(setlists: readonly T[], books: readonly Songbook[]) {
  const fallback = fallbackSongbook(books);
  const placed: (T & {songbookId: string})[] = [],
    changed: (T & {songbookId: string})[] = [];
  for (const setlist of setlists) {
    if (setlist.songbookId && books.some(book => book.id === setlist.songbookId)) {
      placed.push(setlist as T & {songbookId: string});
    } else if (fallback) {
      const moved = {...setlist, songbookId: fallback};
      placed.push(moved);
      changed.push(moved);
    } else placed.push(setlist as T & {songbookId: string});
  }
  return {placed, changed};
}
