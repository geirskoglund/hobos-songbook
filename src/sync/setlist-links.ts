import type {Song} from '../core/song.ts';
import type {SyncState} from './state.ts';

/**
 * Koblingen av sangene i en mottatt setliste til sanger mottakeren har (#131, #128 F11–F13).
 *
 * Setlistefilen har for hver sang tittelen og, når sangen har en fil, filens ID og filnavn: for egne
 * sanger filen i sangboken, for importerte sanger kildens fil. Hos mottakeren kobles raden til en sang
 * med samme fil-ID, ellers samme filnavn, ellers samme tittel, i hvilken som helst sangbok. Passer
 * flere sanger på et trinn, velges den som ligger samme sted som flest av setlistens andre sanger med
 * entydig treff; står det likt, går raden videre til neste trinn. Stedet er sangboken for egne sanger
 * og importen for importerte.
 */

/** En sangrad slik setlistefilen har den. */
export interface ListedSong {
  title: string;
  fileId?: string;
  filename?: string;
}
/** En sang mottakeren har: sky-ID, stedet den ligger, og det den kan kjennes igjen på. */
export interface KnownSong {
  id: string;
  place: string;
  title: string;
  fileId?: string;
  filename?: string;
}

const text = (value: string) => value.normalize('NFC').trim().toLocaleLowerCase('nb');
const stem = (filename: string) => text(filename.trim().replace(/\.[^.]*$/, ''));
const equal = (a: string, b: string) => a !== '' && a === b;
/** Trinnene i rekkefølge: fil-ID, filnavn uten filendelse og tittel. */
const steps: ((row: ListedSong, song: KnownSong) => boolean)[] = [
  (row, song) => Boolean(row.fileId) && row.fileId === song.fileId,
  (row, song) => Boolean(row.filename && song.filename) && equal(stem(row.filename!), stem(song.filename!)),
  (row, song) => equal(text(row.title), text(song.title)),
];

/** Sangen hver rad kobles til, som sky-ID, eller undefined når raden ikke har treff. */
export function linkSongs(rows: ListedSong[], songs: KnownSong[]): (string | undefined)[] {
  const found = rows.map(row => steps.map(step => songs.filter(song => step(row, song))));
  // A row has one match when the first step that finds songs finds exactly one.
  const sure = found.map(matches => {
    const first = matches.find(songs => songs.length);
    return first?.length === 1 ? first[0] : undefined;
  });
  const counts = new Map<string, number>();
  for (const song of sure) if (song) counts.set(song.place, (counts.get(song.place) ?? 0) + 1);
  const count = (song: KnownSong) => counts.get(song.place) ?? 0;
  return found.map((matches, i) => {
    if (sure[i]) return sure[i].id;
    for (const songs of matches) {
      if (!songs.length) continue;
      const most = Math.max(...songs.map(count)),
        best = songs.filter(song => count(song) === most);
      if (best.length === 1) return best[0].id;
    }
    return undefined;
  });
}

const leaf = (path: string) => path.split('/').at(-1)!;
type Located = {fileId: string; filename: string; importId?: string};

/** The songs in the imports' overview, with the source's file, by cloud ID. */
function importedSongs(state: SyncState) {
  const songs = new Map<string, Located>();
  for (const [importId, source] of Object.entries(state.sharedImports?.file?.value.imports ?? {}))
    for (const [fileId, file] of Object.entries(source.files))
      if ((file.field ?? 'songs') === 'songs' && file.songId)
        songs.set(file.songId, {fileId, filename: leaf(file.path), importId});
  return songs;
}

/**
 * Filen til hver sang, etter sky-ID: for en importert sang kildens fil i importens oversikt, for en egen
 * sang filen i biblioteket. En sang uten kjent fil har ingen.
 */
export function songFiles(state: SyncState, imported = importedSongs(state)): (id: string) => Located | undefined {
  return id => {
    const known = imported.get(id);
    if (known) return known;
    const link = state.manifest.songs[id] ?? state.reservations[id];
    return link?.fileId && link.origin?.kind !== 'external'
      ? {fileId: link.fileId, filename: leaf(link.path)}
      : undefined;
  };
}

/**
 * Sangene mottakeren har, egne og importerte, i alle sangbøker, også importerte sanger som kommer i
 * denne kjøringen; ikke de `gone` sier er borte.
 */
export function knownSongs(
  state: SyncState,
  songs: Iterable<Pick<Song, 'id' | 'title' | 'songbookId' | 'origin'>>,
  gone: (id: string) => boolean,
): KnownSong[] {
  const imported = importedSongs(state),
    files = songFiles(state, imported),
    known = new Map<string, KnownSong>();
  const add = (id: string, title: string, place: string) => {
    if (gone(id)) return;
    const file = files(id);
    known.set(id, {
      id,
      title,
      place: file?.importId ? `import:${file.importId}` : place,
      ...(file ? {fileId: file.fileId, filename: file.filename} : {}),
    });
  };
  for (const song of songs)
    add(
      song.id,
      song.title,
      song.origin.kind === 'external' ? `import:${song.origin.sourceId ?? ''}` : `book:${song.songbookId}`,
    );
  // An imported song fetched in this run is on its way to the device: it is known by its file.
  for (const [id, file] of imported) if (!known.has(id)) add(id, '', `import:${file.importId}`);
  return [...known.values()];
}
