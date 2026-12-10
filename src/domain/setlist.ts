import type {Song} from '../core/song.ts';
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
  /** #131: filens ID og filnavn slik setlistefilen har dem; en mottatt setliste kobler sangen med dem. */
  fileId?: string;
  filename?: string;
  /** #131: sangen setlistefilen viser til, når en mottatt setliste har koblet raden til en sang her. */
  sourceSongId?: string;
}
/** #119 F06: en pause er en påminnelse med pauseikon og valgfri varighet i hele minutter. */
interface SetlistPause {
  id: string;
  type: 'pause';
  minutes: number | null;
}
interface SetlistReminder {
  id: string;
  type: 'reminder';
  text: string;
}
export type SetlistItem = SetlistSong | SetlistPause | SetlistReminder;
/** Pause eller påminnelse, slik dialogen lager og endrer dem. */
export type SetlistNote = Omit<SetlistPause, 'id'> | Omit<SetlistReminder, 'id'>;

/** #119 F18: pausens lengste varighet. */
export const maxPauseMinutes = 120;

export interface Setlist {
  id: string;
  name: string;
  createdAt: number;
  /** Elementene i setlistens rekkefølge. */
  items: SetlistItem[];
  /** #119 F34: en setliste hører til nøyaktig én sangbok, som en sang. */
  songbookId: string;
  /** #128 F08: en mottatt setliste har importen som opprinnelse, som en importert sang. Uten er den egen. */
  origin?: Song['origin'];
}

/** #128 F08: en setliste hentet fra en import er skrivebeskyttet. Bare Dupliser og Visning finnes. */
export const receivedSetlist = (setlist: Pick<Setlist, 'origin'>) => setlist.origin?.kind === 'external';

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

/**
 * #119 F32: kopien får ny identitet, samme elementer i samme rekkefølge og navnet «[navn] (kopi)», i
 * samme sangbok. Elementene kopieres, så endringer i kopien ikke når originalen.
 */
export function duplicateSetlist(
  source: Pick<Setlist, 'name' | 'songbookId'> & {items?: SetlistItem[]; songIds?: string[]},
  id: string,
  createdAt: number,
): Setlist {
  return {
    id,
    name: `${source.name} (kopi)`,
    createdAt,
    items: structuredClone(readSetlist(source).items),
    songbookId: source.songbookId,
  };
}

/** Sangene som står i setlisten. */
export const setlistSongIds = (items: readonly SetlistItem[]) =>
  new Set(items.flatMap(item => (item.type === 'song' ? [item.songId] : [])));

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
  const present = setlistSongIds(items);
  const added: SetlistItem[] = [];
  for (const song of songs) {
    if (present.has(song.id)) continue;
    present.add(song.id);
    added.push({id: newId(), type: 'song', songId: song.id, title: song.title, key: song.key});
  }
  return [...items, ...added];
}

/**
 * #119 F23: tittel og toneart på sangene som finnes i biblioteket, oppdateres til sist kjente
 * verdier. Sanger som mangler, beholder det setlisten husket. Svarer samme liste når ingenting
 * endres.
 */
export function rememberSongs(
  items: readonly SetlistItem[],
  known: ReadonlyMap<string, {title: string; key: string | null}>,
): readonly SetlistItem[] {
  let changed = false;
  const next = items.map(item => {
    const song = item.type === 'song' ? known.get(item.songId) : undefined;
    if (!song || item.type !== 'song' || (item.title === song.title && item.key === song.key)) return item;
    changed = true;
    return {...item, title: song.title, key: song.key};
  });
  return changed ? next : items;
}

export function setlistName(value: string) {
  const name = value.trim();
  if (!name) throw new Error('Skriv inn et navn på setlisten.');
  return name;
}

/** #119 F19: en påminnelse må ha tekst. */
export function reminderText(value: string) {
  const text = value.trim();
  if (!text) throw new Error('Skriv inn teksten i påminnelsen.');
  return text;
}

/** #119 F18: hele minutter, der 0 betyr at pausen ikke har varighet. */
export function pauseMinutes(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > maxPauseMinutes)
    throw new Error(`Varigheten må være 0–${maxPauseMinutes} minutter.`);
  return value || null;
}

/** Gyldig pause eller påminnelse, slik den lagres. */
function validNote(note: SetlistNote): SetlistNote {
  return note.type === 'pause'
    ? {type: 'pause', minutes: pauseMinutes(note.minutes ?? 0)}
    : {type: 'reminder', text: reminderText(note.text)};
}

/** #119 F07: nye pauser og påminnelser legges nederst. */
export const addNote = (items: readonly SetlistItem[], note: SetlistNote, id: string): SetlistItem[] => [
  ...items,
  {...validNote(note), id},
];

/**
 * #119 F20: Endre gir pausen eller påminnelsen nye verdier på samme plass. Elementet må finnes og
 * være av samme type.
 */
export function changeNote(items: readonly SetlistItem[], id: string, note: SetlistNote): SetlistItem[] {
  const index = items.findIndex(item => item.id === id);
  if (index < 0 || items[index].type !== note.type) throw new Error('Elementet finnes ikke lenger i setlisten.');
  const changed = {...validNote(note), id} as SetlistItem;
  return items.map(item => (item.id === id ? changed : item));
}

/** #119 F09: teksten på pause- og påminnelsesrader. */
export function noteTitle(note: SetlistNote) {
  if (note.type === 'reminder') return note.text;
  return note.minutes ? `Pause · ${note.minutes} min` : 'Pause';
}

/** #119 F10: Fjern tar bare elementet ut av setlisten; sangen og filen berøres ikke. */
export const removeItem = (items: readonly SetlistItem[], id: string): SetlistItem[] =>
  items.filter(item => item.id !== id);

/**
 * #119 F21–F22: flytter elementet til plass `to` i den nye rekkefølgen. Plassen begrenses til
 * listen; et element som ikke finnes, gir feil.
 */
export function moveItem(items: readonly SetlistItem[], id: string, to: number): SetlistItem[] {
  const from = items.findIndex(item => item.id === id);
  if (from < 0) throw new Error('Elementet finnes ikke lenger i setlisten.');
  const rest = items.filter(item => item.id !== id);
  const place = Math.max(0, Math.min(rest.length, Math.trunc(to)));
  return [...rest.slice(0, place), items[from], ...rest.slice(place)];
}
