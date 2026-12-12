import type {Song} from '../core/song.ts';
import {sameImportFilename, setlistFilename, songFilename} from './import.ts';

/** Filtypene en sangbok inneholder, etter feltet deres i biblioteket. */
type TransferField = 'songs' | 'setlists';
/** En setliste slik kontrollen før overføringen leser den. */
interface TransferSetlist {
  id: string;
  songbookId: string;
  name: string;
}
/** Filene i sangbøkene, for hver filtype. */
export type TransferFiles = {songs: Song[]; setlists?: TransferSetlist[]};
/** Filnavnet hver fil har i Dropbox, for hver filtype, etter ID-en på enheten. */
export type TransferNames = Partial<Record<TransferField, Record<string, string>>>;
/**
 * Det kontrollen før overføringen skiller på mellom filtypene (F1 b og c): tittelen, filnavnet fra en
 * import, som bare sanger har, og filnavnet en ny fil får.
 */
const transferKinds = {
  songs: {
    title: (song: Song) => song.title,
    imported: (song: Song) => song.origin.filename,
    fresh: (song: Song) => songFilename({...song, origin: {...song.origin, filename: ''}}),
  },
  setlists: {
    title: (setlist: TransferSetlist) => setlist.name,
    imported: () => '',
    fresh: (setlist: TransferSetlist) => setlistFilename(setlist.name),
  },
} as const;

interface TransferMatch {
  field: TransferField;
  songId: string;
  title: string;
  filename: string;
  matches: string[];
}
export interface TransferPlan {
  sourceId: string;
  targetId: string | null;
  signature: string;
  matches: TransferMatch[];
}
/** Tittelen slik Flytt til sangbok sammenligner den: uten mellomrom rundt og uten skille på store og små bokstaver. */
const titleKey = (title: string) => title.trim().normalize('NFC').toLocaleLowerCase('nb');
/**
 * Mulige duplikater når sangboken `sourceId` slettes og filene overføres til `targetId`: en fil med samme
 * filnavn av samme filtype i målboken. Med `song` gjelder kontrollen bare den ene sangen, som flyttes til
 * `targetId` (#201): en sang med samme tittel i målboken, egen eller importert. Signaturen endres når
 * filene i kilde- eller målboken endres.
 */
export function transferPlan(
  files: TransferFiles,
  sourceId: string,
  targetId: string | null,
  names: TransferNames = {},
  song?: {songId: string},
): TransferPlan {
  const rows: unknown[] = [],
    matches: TransferMatch[] = [];
  const fields = song ? (['songs'] as const) : (Object.keys(transferKinds) as TransferField[]);
  for (const field of fields) {
    const kind = transferKinds[field] as {
        title: (item: unknown) => string;
        imported: (item: unknown) => string;
        fresh: (item: unknown) => string;
      },
      items = (files[field] ?? []) as {id: string; songbookId: string}[];
    const filename = (item: {id: string}) => kind.imported(item) || names[field]?.[item.id] || kind.fresh(item);
    const source = items.filter(item => item.songbookId === sourceId && (!song || item.id === song.songId)),
      target = items.filter(item => item.songbookId === targetId);
    const same = song
      ? (item: {id: string}, other: {id: string}) => titleKey(kind.title(item)) === titleKey(kind.title(other))
      : (item: {id: string}, other: {id: string}) => sameImportFilename(filename(item), filename(other));
    const listed = (group: {id: string}[]) =>
      group.map(item => [item.id, song ? kind.title(item) : filename(item)]).sort(([a], [b]) => a.localeCompare(b));
    rows.push(listed(source), listed(target));
    for (const item of source) {
      const name = filename(item),
        found = target.filter(other => same(item, other));
      if (found.length)
        matches.push({
          field,
          songId: item.id,
          title: kind.title(item),
          filename: name,
          matches: found.map(other => other.id).sort(),
        });
    }
  }
  return {sourceId, targetId, signature: JSON.stringify([sourceId, targetId, ...rows]), matches};
}
