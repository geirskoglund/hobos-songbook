import {cleanPersonal} from '../domain/annotations.ts';
import type {Song, SongPersonal} from '../core/song.ts';
import {failureCodes, SyncFailure} from '../core/failure.ts';
import type {BookLink, PersonalFile, SetlistLink, SongLink} from '../core/sync-model.ts';
import type {BookNameConflict, DeletedSong, Manifest} from './state.ts';
import {fileKinds, type FileKind, type FileLink} from './kinds.ts';

export const ownSong = ({origin}: Pick<Song, 'origin'>) =>
  origin.kind === 'local' || (origin.provider === 'dropbox' && !origin.sourceId);
type FileArea = 'Private' | 'Shared' | 'Import';
/**
 * Sangboken og området for en fil med filendelsen `extension`, for alle filtyper: direkte i `Private`
 * eller `Shared`, eller under en import i `Import`. I Import er `name` stien under Import:
 * `<import>/<undermapper>/<fil>`.
 */
export function fileLocation(path: string, extension: string) {
  const file = `[^/]+\\.${extension}`;
  const match =
    new RegExp(`^(/Songbooks/[^/]+)/(Private|Shared)/(${file})$`, 'i').exec(path) ??
    new RegExp(`^(/Songbooks/[^/]+)/(Import)/((?:[^/]+/)+${file})$`, 'i').exec(path);
  if (!match) return undefined;
  const kind = match[2].toLowerCase(),
    area: FileArea = kind === 'shared' ? 'Shared' : kind === 'import' ? 'Import' : 'Private';
  return {bookPath: match[1], area, name: match[3]};
}
/** A song file's book and area. */
export const songLocation = (path: string) => fileLocation(path, 'cho');
interface PublicationSong {
  id: string;
  songbookId: string;
  title: string;
  key: string | null;
  time: string | null;
  published: boolean;
}
export interface PublicationView {
  songs: PublicationSong[];
  /** Egne setlister og om de er publisert, for radmenyen i Setlister (#185). */
  setlists: {id: string; published: boolean}[];
  books: {id: string; name: string}[];
}
/** Brukerens valg for ett element. Uten filtype er valget en sang. */
export interface PublicationChoice {
  id: string;
  published: boolean;
  field?: FileKind['field'];
}
/** `completed` og `moved` nevner elementene med filtypens nøkkel (`itemKey`): en sangs er ID-en. */
export interface PublicationResult {
  view: PublicationView;
  completed: string[];
  moved: string[];
  message?: string;
  unavailable?: boolean;
}
function canonical(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
    .join(',')}}`;
}
export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
export const personalData = (value: SongPersonal) => cleanPersonal({...value, version: 3});
export type Choice = 'same' | 'upload' | 'download' | 'conflict' | 'remote';
export function direction(local: unknown, remote: unknown, base: unknown, manual: boolean): Choice {
  if (same(local, remote)) return 'same';
  if (remote === undefined) return base === undefined ? 'upload' : 'conflict';
  if (local === undefined) return manual ? 'download' : 'remote';
  if (base === undefined) return 'conflict';
  if (same(remote, base)) return 'upload';
  if (same(local, base)) return manual ? 'download' : 'remote';
  return 'conflict';
}
export async function hash(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, '0')).join('');
}
/** Dropbox' content_hash av teksten: SHA-256 av hver blokk på 4 MiB, så SHA-256 av blokkenes hasher (#267). */
export async function contentHash(text: string) {
  const bytes = new TextEncoder().encode(text),
    block = 4 * 1024 * 1024,
    hashes: Uint8Array[] = [];
  for (let start = 0; start < bytes.length; start += block)
    hashes.push(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.subarray(start, start + block))));
  const all = new Uint8Array(hashes.length * 32);
  hashes.forEach((h, i) => all.set(h, i * 32));
  const digest = await crypto.subtle.digest('SHA-256', all);
  return [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
}
/** Samme form for sang-, setliste- og bok-ID-er. */
export const validId = (id: string) =>
  /^[a-zA-Z0-9_-]{1,128}$/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id);
function readManifest(text: string): Manifest {
  const value = JSON.parse(text);
  if (value?.version !== 1 || !value.books || typeof value.books !== 'object' || Array.isArray(value.books))
    throw new Error('Ukjent Dropbox-bibliotekformat.');
  for (const [id, book] of Object.entries(value.books) as [string, BookLink][]) {
    if (
      !validId(id) ||
      book.id !== id ||
      !book.name ||
      /[\\/]/.test(book.name) ||
      (book.path && !book.path.toLowerCase().startsWith('/songbooks/'))
    )
      throw new Error('Ugyldig sangbokmetadata i Dropbox.');
    if (book.archive) {
      const a = book.archive,
        archivePath = (v: unknown) => typeof v === 'string' && /^\/Deleted\/[^/\\\u0000-\u001f]+$/.test(v);
      if (
        !book.deleted ||
        !book.folderId ||
        typeof a.at !== 'string' ||
        !Number.isFinite(Date.parse(a.at)) ||
        !archivePath(a.basePath) ||
        !archivePath(a.path) ||
        !a.path.startsWith(a.basePath) ||
        (a.path !== a.basePath && !/^ \((?:[2-9]|[1-9]\d+)\)$/.test(a.path.slice(a.basePath.length))) ||
        typeof a.parentId !== 'string' ||
        !a.parentId ||
        (a.done !== undefined && typeof a.done !== 'boolean')
      )
        throw new Error('Ugyldig arkivintensjon.');
    }
  }
  // Every kind's links are checked alike (#180). A link without a file ID is valid: the file is found at
  // the path, and the plan records its ID.
  const fileIds = new Set<string>();
  for (const kind of fileKinds) {
    const links: unknown = value[kind.field];
    if (links === undefined && kind.optional) continue;
    if (!links || typeof links !== 'object' || Array.isArray(links)) throw new Error('Ugyldige koblinger.');
    for (const [id, link] of Object.entries(links) as [string, Partial<FileLink> | null][]) {
      if (
        !validId(id) ||
        link?.id !== id ||
        typeof link.songbookId !== 'string' ||
        !Object.hasOwn(value.books, link.songbookId) ||
        (link.fileId !== undefined && (typeof link.fileId !== 'string' || !link.fileId)) ||
        typeof link.path !== 'string' ||
        !kind.isFile(link.path) ||
        !kind.validLink(link)
      )
        throw new Error('Ugyldig kobling i Dropbox.');
      if (link.fileId) {
        if (fileIds.has(link.fileId)) throw new Error('Dropbox-filen har flere identiteter.');
        fileIds.add(link.fileId);
      }
    }
  }
  for (const {deletedField} of fileKinds) {
    const marks: unknown = value[deletedField];
    if (marks === undefined) continue;
    if (!marks || typeof marks !== 'object' || Array.isArray(marks)) throw new Error('Ugyldige slettemarkeringer.');
    for (const [id, entry] of Object.entries(marks) as [string, DeletedSong][])
      if (
        !validId(id) ||
        entry?.id !== id ||
        (entry.fileId !== undefined && typeof entry.fileId !== 'string') ||
        (entry.songbookId !== undefined && typeof entry.songbookId !== 'string') ||
        (entry.trashed !== undefined && entry.trashed !== true)
      )
        throw new Error('Ugyldig slettemarkering.');
  }
  return value;
}
export function parseManifest(text: string): Manifest {
  try {
    return readManifest(text);
  } catch (cause) {
    throw new SyncFailure(
      {code: failureCodes.manifest, stage: 'sync.manifest'},
      'Bibliotekformatet kunne ikke leses.',
      cause,
    );
  }
}
function readPersonal(text: string, songId: string): PersonalFile {
  const value = JSON.parse(text);
  if (
    value?.version !== 1 ||
    value.songId !== songId ||
    value.data?.songId !== songId ||
    value.data.version !== 3 ||
    !value.data.chorus ||
    typeof value.original?.rev !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value.original.hash)
  )
    throw new Error('Personfilen mangler gyldig originalreferanse. Ingen persondata overskrives.');
  if (!same(value.data, personalData(value.data)))
    throw new Error('Personfilen inneholder ugyldige data. Ingen persondata overskrives.');
  return value;
}
export function parsePersonal(text: string, songId: string): PersonalFile {
  try {
    return readPersonal(text, songId);
  } catch (cause) {
    throw new SyncFailure(
      {code: failureCodes.personal, stage: 'sync.personal'},
      'Personformatet kunne ikke leses.',
      cause,
    );
  }
}
function logicalBook(book: BookLink | undefined) {
  return book && {id: book.id, name: book.name, deleted: Boolean(book.deleted)};
}
/** Koblingen slik flettingen sammenligner den: sangbok, og opprinnelsen sanger har. */
function logicalFile(link: (SongLink | SetlistLink) | undefined) {
  return link && {id: link.id, songbookId: link.songbookId, origin: 'origin' in link ? link.origin : undefined};
}
/**
 * Gjeldende målbok for en slettet sangbok: målboken som er lagret med slettingen i biblioteket
 * (#161). Er den også slettet, følges dens lagrede mål videre. Svarer undefined når kjeden ikke ender
 * i en aktiv bok; da har boken ingen gjeldende målbok.
 */
export function storedTarget(library: Manifest, id: string) {
  const seen = new Set<string>();
  let book = library.books[id];
  while (book?.deleted && typeof book.target === 'string' && !seen.has(book.id)) {
    seen.add(book.id);
    const next = library.books[book.target];
    if (next && !next.deleted) return book.target;
    book = next;
  }
  return undefined;
}
/** Sangboken er slettet uten gjeldende målbok: innholdet i den venter på brukerens valg (#173). */
export const awaitsChoice = (library: Manifest, id: string) =>
  Boolean(library.books[id]?.deleted) && !storedTarget(library, id);
/**
 * En lokal kobling i en sangbok som er slettet i Dropbox, følger gjeldende målbok når Dropbox ikke
 * har koblingen (#169), og står i den slettede boken uten målbok: innholdet venter på brukerens valg
 * (#173). Har Dropbox koblingen, svarer den undefined, og Dropbox-koblingen gjelder; står den selv i
 * den slettede boken, gir kontrollen etter flettingen målboken. Gjelder sanger og setlister likt.
 */
function followTarget<T extends {id: string; songbookId: string}>(remote: Manifest, link: T, remoteLinks: object) {
  if (!remote.books[link.songbookId]?.deleted) return link;
  if (Object.hasOwn(remoteLinks, link.id)) return undefined;
  const target = storedTarget(remote, link.songbookId);
  return target ? {...link, songbookId: target} : link;
}
/**
 * Per-identity three-way merge; absence in a local snapshot never deletes remote identities. A songbook
 * named one way here and another in Dropbox, both active, keeps the Dropbox name and is given to
 * `named` as a conflict for the user (#171 2); without `named`, it stops the merge.
 */
export function mergeManifest(
  base: Manifest,
  local: Manifest,
  remote: Manifest,
  named?: (conflict: BookNameConflict) => void,
): Manifest {
  const result: Manifest = structuredClone(remote);
  const merge = (
    entries: Record<string, unknown>,
    locals: Record<string, unknown>,
    bases: Record<string, unknown>,
    remotes: Record<string, unknown>,
    logical: (value: never) => unknown,
    skip: (id: string, value: never) => unknown,
    differ?: (id: string, local: never, remote: never, base: never) => boolean,
  ) => {
    for (const [id, value] of Object.entries(locals)) {
      const entry = skip(id, value as never);
      if (!entry) continue;
      const previous = bases[id],
        other = remotes[id];
      const a = logical(entry as never),
        b = logical(other as never),
        p = logical(previous as never);
      if (same(a, b) || same(a, p)) {
        if (other) entries[id] = {...(entry as object), ...(other as object)};
      } else if ((other === undefined && previous === undefined) || same(b, p)) entries[id] = entry;
      else if (differ?.(id, entry as never, other as never, previous as never))
        entries[id] = {...(entry as object), ...(other as object)};
      else
        throw new SyncFailure(
          {code: failureCodes.bookChanges, stage: 'sync.book-state'},
          'Bibliotekendringer kan ikke samordnes trygt.',
        );
    }
  };
  merge(
    result.books,
    local.books,
    base.books,
    remote.books,
    logicalBook,
    (id, value) => (remote.books[id]?.deleted ? undefined : value),
    (id, here: BookLink, there: BookLink | undefined, before: BookLink | undefined) => {
      if (!named || !there || !before || here.deleted || there.deleted || before.deleted) return false;
      named({kind: 'book-name', songbookId: id, name: before.name, local: here.name, remote: there.name});
      return true;
    },
  );
  for (const kind of fileKinds) {
    const deleted = {...base[kind.deletedField], ...local[kind.deletedField], ...remote[kind.deletedField]};
    if (Object.keys(deleted).length) result[kind.deletedField] = deleted;
    const entries: Record<string, unknown> = (result[kind.field] ??= {});
    merge(
      entries,
      kind.links(local),
      kind.links(base),
      kind.links(remote),
      logicalFile,
      // A link without a file is no change to a link the library has: the linked file is the item's
      // file, and the plan takes it in (#177).
      (id, value: {id: string; songbookId: string; fileId?: string}) =>
        deleted[id] || (!value.fileId && kind.links(remote)[id])
          ? undefined
          : followTarget(remote, value, kind.links(remote)),
    );
    for (const id of Object.keys(deleted)) delete entries[id];
    if (kind.optional && !Object.keys(entries).length) delete result[kind.field];
  }
  const names = new Map<string, string>();
  for (const book of Object.values(result.books).filter(b => !b.deleted)) {
    const key = book.name.normalize('NFC').toLocaleLowerCase('nb');
    if (names.has(key) && names.get(key) !== book.id)
      throw new SyncFailure({code: failureCodes.bookName, stage: 'sync.book-name'}, 'Flere sangbøker har samme navn.');
    names.set(key, book.id);
  }
  // Content of a deleted songbook follows its current target (#169). Without one, it waits (#173).
  for (const link of fileKinds.flatMap(kind => Object.values(kind.links(result)))) {
    const target = result.books[link.songbookId]?.deleted && storedTarget(result, link.songbookId);
    if (target) link.songbookId = target;
  }
  const fileIds = new Set<string>();
  for (const link of fileKinds.flatMap(kind => Object.values(kind.links(result))))
    if (link.fileId) {
      if (fileIds.has(link.fileId))
        throw new SyncFailure(
          {code: failureCodes.manifest, stage: 'sync.manifest'},
          'Dropbox-filen har flere identiteter.',
        );
      fileIds.add(link.fileId);
    }
  return result;
}
