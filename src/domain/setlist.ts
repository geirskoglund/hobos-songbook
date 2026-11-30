import {standardSongbook, type Songbook} from './songbook.ts';

export interface Setlist {
  id: string;
  name: string;
  createdAt: number;
  songIds: string[];
  /** #119 F34: en setliste hører til nøyaktig én sangbok, som en sang. */
  songbookId: string;
}

export function setlistName(value: string) {
  const name = value.trim();
  if (!name) throw new Error('Skriv inn et navn på setlisten.');
  return name;
}

/**
 * #119 F38: en setliste uten gyldig sangbok får Standard, eller første bok alfabetisk hvis
 * Standard ikke finnes. Svarer undefined når det ikke finnes noen sangbok.
 */
export function fallbackSongbook(books: readonly Songbook[]): string | undefined {
  if (books.some(book => book.id === standardSongbook.id)) return standardSongbook.id;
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
