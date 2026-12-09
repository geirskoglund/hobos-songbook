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
/**
 * Mulige duplikater når sangboken `sourceId` slettes og filene overføres til `targetId`: en fil med samme
 * filnavn av samme filtype i målboken. Signaturen endres når filene i kilde- eller målboken endres.
 */
export function transferPlan(
  files: TransferFiles,
  sourceId: string,
  targetId: string | null,
  names: TransferNames = {},
): TransferPlan {
  const rows: unknown[] = [],
    matches: TransferMatch[] = [];
  for (const field of Object.keys(transferKinds) as TransferField[]) {
    const kind = transferKinds[field] as {
        title: (item: unknown) => string;
        imported: (item: unknown) => string;
        fresh: (item: unknown) => string;
      },
      items = (files[field] ?? []) as {id: string; songbookId: string}[];
    const filename = (item: {id: string}) => kind.imported(item) || names[field]?.[item.id] || kind.fresh(item);
    const source = items.filter(item => item.songbookId === sourceId),
      target = items.filter(item => item.songbookId === targetId);
    const listed = (group: {id: string}[]) =>
      group.map(item => [item.id, filename(item)]).sort(([a], [b]) => a.localeCompare(b));
    rows.push(listed(source), listed(target));
    for (const item of source) {
      const name = filename(item),
        found = target.filter(other => sameImportFilename(name, filename(other)));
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
