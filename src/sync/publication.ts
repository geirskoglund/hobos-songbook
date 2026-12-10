import {parseChordPro} from '../domain/chordpro.ts';
import type {Song} from '../core/song.ts';
import type {SyncSnapshot} from './store.ts';
import {DeferredSync, failureCodes, failureInfo, PublicationInProgress} from '../core/failure.ts';
import {syncIdentities} from './identities.ts';
import type {PublicationChoice, PublicationView} from './model.ts';
import type {RemoteEntry, SongLink} from '../core/sync-model.ts';
import {fileKinds, songKind, type FileKind, type FileLink} from './kinds.ts';
import {metadataView, pathKey} from './remote.ts';
import {isBookPath} from '../core/paths.ts';

/** Et element brukeren kan publisere: lokalt, i Dropbox eller begge steder, med filtypen. */
export interface PublicationRecord {
  kind: FileKind;
  id: string;
  songbookId: string;
  local?: FileItem;
  link?: FileLink;
  entry?: RemoteEntry;
}
type FileItem = {id: string; songbookId: string} & Record<string, unknown>;

/**
 * Elementene som kan publiseres, for alle filtyper, etter filtypens nøkkel (`itemKey`): egne
 * elementer på enheten, og egne koblinger med fil i sangboken koblingen peker på.
 */
export function publicationCatalog(snapshot: SyncSnapshot) {
  const {state} = snapshot;
  const manifest = state.library?.value ?? state.manifest;
  const {find} = metadataView(Object.values(state.remote?.entries ?? {}));
  const books = new Map(snapshot.songbooks.map(book => [book.id, book]));
  const roots = new Map<string, RemoteEntry>();
  for (const book of Object.values(manifest.books)) {
    if (book.deleted || snapshot.journal.deletedBooks[book.id] || !book.folderId) continue;
    const root = find(book.folderId);
    if (!root?.folder || !isBookPath(root.path)) continue;
    roots.set(book.id, root);
    if (!books.has(book.id)) books.set(book.id, {id: book.id, name: book.name});
  }

  const records = new Map<string, PublicationRecord>();
  for (const kind of fileKinds) {
    const items = kind.items(snapshot) as FileItem[];
    for (const local of items.filter(item => kind.own(item)))
      records.set(kind.itemKey(local.id), {kind, id: local.id, songbookId: local.songbookId, local});
    const localIds = new Set(items.map(item => item.id));
    for (const link of Object.values(kind.links(manifest))) {
      if (!kind.own(link) || !link.fileId || manifest[kind.deletedField]?.[link.id]) continue;
      const key = kind.itemKey(link.id),
        local = records.get(key)?.local;
      if (localIds.has(link.id) && !local) continue;
      const physical = find(link.fileId),
        root = roots.get(link.songbookId);
      const location = physical && !physical.folder && kind.locate(physical.path);
      const entry = root && location && pathKey(location.bookPath) === pathKey(root.path) ? physical : undefined;
      if (entry || local?.songbookId === link.songbookId)
        records.set(key, {kind, id: link.id, songbookId: link.songbookId, local, link, entry});
    }
  }
  return {manifest, records, roots, books, find};
}

/** Elementene siden Publisering viser: sangene (#128 F17). */
export const shownRecords = (catalog: ReturnType<typeof publicationCatalog>) =>
  Array.from(catalog.records.values()).filter(record => record.kind === songKind);

/**
 * Elementet er publisert: filen ligger i sangbokens Shared, etter metadataindeksen, eller etter
 * koblingen når enheten ikke har indeksen. Leses fra det enheten har lagret, også uten nett.
 */
const published = (record: PublicationRecord, snapshot: SyncSnapshot) =>
  record.kind.locate(record.entry?.path ?? (snapshot.state.remote ? '' : (record.link?.path ?? '')))?.area === 'Shared';

export function publicationView(source: SyncSnapshot, identities = syncIdentities(source)): PublicationView {
  const snapshot = identities.project();
  const catalog = publicationCatalog(snapshot);
  const songId = (id: string) => identities.localId('songs', id);
  const bookId = (id: string) => identities.localId('books', id);
  const setlists = Array.from(catalog.records.values())
    .filter(record => record.kind.field === 'setlists')
    .map(record => ({
      id: identities.localId('setlists', record.id),
      songbookId: bookId(record.songbookId),
      published: published(record, snapshot),
    }));
  const songs = shownRecords(catalog).map(record => {
    const {id, songbookId, entry} = record,
      local = record.local as Song | undefined,
      link = record.link as SongLink | undefined;
    const stored = entry?.id ? snapshot.state.publicationContent?.[entry.id] : undefined;
    const base = snapshot.state.bases[id];
    const localEdit = local && (!base || local.original !== base.original);
    const filename = link?.origin.filename || entry?.path.split('/').at(-1) || '';
    const metadata =
      stored && stored.rev === entry?.rev && !localEdit
        ? stored
        : local
          ? parseChordPro(local.original, local.title)
          : {title: filename.replace(/\.cho$/i, ''), key: null, time: null};
    return {
      id: songId(id),
      songbookId: bookId(songbookId),
      title: metadata.title,
      key: metadata.key,
      time: metadata.time,
      published: published(record, snapshot),
    };
  });
  const books = Array.from(catalog.books.values(), book => ({id: bookId(book.id), name: book.name}));
  return {songs, setlists, books};
}

/**
 * Ordlyden der valgene gjelder filtypen: Publisering viser sanger, og radmenyen i Setlister
 * publiserer én setliste uten å nevne sanger eller Publisering (#185).
 */
const wording = {
  songs: {
    conflict: 'Synkroniser og avklar sangversjonen før du prøver de gjenstående valgene igjen.',
    incomplete: 'Kontroller tilkoblingen og at sangene er synkronisert, og prøv de gjenstående valgene igjen.',
    unreachable: 'Dropbox er utilgjengelig akkurat nå. Åpne Publisering på nytt når forbindelsen er tilbake.',
  },
  setlists: {
    conflict: 'Synkroniser og avklar versjonen av setlisten før du prøver igjen.',
    incomplete: 'Kontroller tilkoblingen og at setlisten er synkronisert, og prøv igjen.',
    unreachable: 'Dropbox er utilgjengelig akkurat nå. Prøv igjen når forbindelsen er tilbake.',
  },
} satisfies Record<FileKind['field'], Record<string, string>>;

/** Filtypen meldingene til valgene gjelder: setlister når alle valgene er setlister, ellers sanger. */
export const choicesField = (choices: PublicationChoice[]): FileKind['field'] =>
  choices.length && choices.every(choice => choice.field === 'setlists') ? 'setlists' : 'songs';

/** Meldingen når valgene ikke er fullført: versjonen må avklares, eller noe annet hindret dem. */
export const publicationMessage = (field: FileKind['field'], reason: 'conflict' | 'incomplete') =>
  wording[field][reason];

export function publicationError(error: unknown, field: FileKind['field'] = 'songs'): string {
  const {code, action} = failureInfo(error, 'publication');
  if (code === failureCodes.throttled) return 'Dropbox ber om en pause. Prøv igjen om litt.';
  if (action === 'reconnect') return 'Koble til Dropbox på nytt i Synkronisering.';
  if (code === failureCodes.permission)
    return 'Dropbox ga ikke nødvendig tilgang. Kontroller tilkoblingen i Synkronisering.';
  if (action === 'check-move' || error instanceof PublicationInProgress)
    return 'Dropbox har ennå ikke bekreftet alle flyttingene. Prøv igjen for å kontrollere status.';
  if (code === failureCodes.network || (error instanceof DeferredSync && error.reason === 'connection'))
    return wording[field].unreachable;
  if (error instanceof DeferredSync && error.reason === 'remote')
    return 'Dropbox har en uferdig overføring. Prøv igjen når den er ferdig.';
  return 'Kunne ikke fullføre Dropbox-handlingen. Prøv igjen.';
}
