import {fallbackSongbook, type Setlist} from '../domain/setlist.ts';
import type {FileValue, MoveEntry, RemoteEntry} from '../core/sync-model.ts';
import {failureCodes, failureInfo, SyncFailure} from '../core/failure.ts';
import {direction, same} from './model.ts';
import {pathKey} from './remote.ts';
import {isBookPath} from '../core/paths.ts';
import {filePlacement} from './removals.ts';
import {numberedPath, setlistFilename} from './filenames.ts';
import type {Manifest, SetlistConflict, SetlistContent, SetlistLink, SetlistRecord} from './state.ts';
import type {SyncSession} from './session.ts';

/**
 * Setlister i sangbokens Private-mappe. Hver setliste er én fil, `<navn>.setlist`, med sangene
 * referert med sky-ID. Filnavnet settes når filen lages; navnet inne i filen gjelder.
 *
 * Opplasting (#125): en fil som er endret i Dropbox siden siste opplasting, overskrives aldri.
 * Henting (#147), bare ved Synkroniser: nye og endrede filer tas inn lokalt. En lokal endring som
 * ikke er lastet opp, overskrives aldri; begge versjoner står til konflikten løses (#134).
 * Sletting (#148): filen til en slettet setliste slettes, og Synkroniser sletter setlisten på andre
 * enheter. En endring på én enhet går foran sletting på en annen. Slettes en sangbok, flyttes
 * setlistefilene til målboken før bokmappen arkiveres, og setlistene følger filene.
 */

interface SetlistFile {
  version: 1;
  id: string;
  name: string;
  createdAt: number;
  items: Setlist['items'];
}

/** Innholdet som avgjør om setlisten er endret. Tittel og toneart er bare enhetens egen kopi. */
function setlistContent(setlist: Pick<Setlist, 'name' | 'createdAt' | 'songbookId' | 'items'>): SetlistContent {
  return {
    name: setlist.name,
    createdAt: setlist.createdAt,
    songbookId: setlist.songbookId,
    items: setlist.items.map(item =>
      item.type === 'song'
        ? {id: item.id, type: 'song', songId: item.songId}
        : item.type === 'pause'
          ? {id: item.id, type: 'pause', minutes: item.minutes}
          : {id: item.id, type: 'reminder', text: item.text},
    ),
  };
}

const fileText = (setlist: Setlist) =>
  JSON.stringify({
    version: 1,
    id: setlist.id,
    name: setlist.name,
    createdAt: setlist.createdAt,
    items: setlist.items,
  } satisfies SetlistFile);

const isText = (value: unknown): value is string => typeof value === 'string';
/** Elementet slik det står i filen, eller undefined når det ikke er et gyldig element. */
function readItem(value: unknown): Setlist['items'][number] | undefined {
  const item = value as Record<string, unknown> | null;
  if (!item || !isText(item.id)) return undefined;
  if (item.type === 'song' && isText(item.songId))
    return {
      id: item.id,
      type: 'song',
      songId: item.songId,
      title: isText(item.title) ? item.title : '',
      key: isText(item.key) ? item.key : null,
    };
  if (item.type === 'pause' && (item.minutes === null || typeof item.minutes === 'number'))
    return {id: item.id, type: 'pause', minutes: item.minutes};
  if (item.type === 'reminder' && isText(item.text)) return {id: item.id, type: 'reminder', text: item.text};
  return undefined;
}

/** Setlisten i en fil, eller undefined når filen ikke er en gyldig setlistefil. */
function readFile(text: string): SetlistFile | undefined {
  try {
    const value = JSON.parse(text) as Partial<SetlistFile>;
    if (value?.version !== 1 || !isText(value.id) || !isText(value.name) || !Array.isArray(value.items))
      return undefined;
    const items = value.items.map(readItem);
    if (items.some(item => !item)) return undefined;
    return {
      version: 1,
      id: value.id,
      name: value.name,
      createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
      items: items as Setlist['items'],
    };
  } catch {
    return undefined;
  }
}

/** Setlister som skal lastes opp, og slettede setlister som har en fil i Dropbox. */
export function setlistsChanged(s: SyncSession) {
  const local = new Set(s.snapshot.setlists.map(setlist => setlist.id));
  return (
    Object.keys(s.state.setlists ?? {}).some(id => !local.has(id)) ||
    s.snapshot.setlists.some(
      setlist =>
        !s.state.manifest.books[setlist.songbookId]?.deleted &&
        (!s.state.setlists?.[setlist.id]?.fileId || !same(s.state.setlists[setlist.id].base, setlistContent(setlist))),
    )
  );
}

/**
 * Skriver filen og svarer med resultatet, eller null når Dropbox avviser skrivingen fordi filen
 * finnes eller er endret. Andre feil stopper kjøringen.
 */
async function attempt(s: SyncSession, path: string, text: string, rev: string | null) {
  await s.check();
  let value: FileValue;
  try {
    value = await s.files.write(path, text, rev);
  } catch (error) {
    if (error instanceof SyncFailure && error.info.code === failureCodes.changed) return null;
    throw error;
  }
  await s.check();
  return value;
}

/** Mappen nye setlistefiler i sangboken legges i, slik den heter i Dropbox nå. */
function privateFolder(s: SyncSession, merged: Manifest, bookId: string) {
  const book = merged.books[bookId];
  if (!book || book.deleted || !book.folderId) return undefined;
  const folder = s.index.find(book.folderId);
  return folder?.folder ? `${folder.path}/Private` : undefined;
}

const parent = (path: string) => path.slice(0, path.lastIndexOf('/'));

/** Innholdet i filen, i sangboken posten sist lastet opp til. Boken står ikke i filen. */
const sameAsBase = (file: Pick<Setlist, 'name' | 'createdAt' | 'items'> | undefined, base: SetlistContent) =>
  Boolean(file && same(setlistContent({...file, songbookId: base.songbookId}), base));

/**
 * Filen til posten, når den har innholdet som sist ble lastet opp (#154). Avviker rev-en fra postens,
 * leses filen: en flytting gir ny rev uten at innholdet endres. Er innholdet likt, tar posten over rev
 * og sti. Svarer undefined når filen mangler eller er endret i Dropbox. Appens egen flytting gir
 * posten ny rev gjennom køen (#155).
 */
async function ownFile(s: SyncSession, record: SetlistRecord): Promise<{path: string; rev: string} | undefined> {
  const current = record.fileId ? s.index.find(record.fileId) : undefined;
  if (!current) return undefined;
  if (current.rev && current.rev === record.rev) return {path: current.path, rev: current.rev};
  if (!record.base) return undefined;
  const value = await s.step(() => s.files.read(record.fileId!));
  if (!value || !sameAsBase(readFile(value.text), record.base)) return undefined;
  record.path = value.path;
  record.rev = value.rev;
  await s.save();
  return {path: value.path, rev: value.rev};
}

const conflictOf = (s: SyncSession, id: string) =>
  s.state.conflicts.find(
    (conflict): conflict is SetlistConflict => conflict.kind === 'setlist' && conflict.setlistId === id,
  );
/** Fjerner setlistens konflikt fra sangenes konfliktliste. Sangkonfliktene står. */
function dropConflict(s: SyncSession, id: string) {
  const kept = s.state.conflicts.filter(conflict => conflict.kind !== 'setlist' || conflict.setlistId !== id);
  const changed = kept.length !== s.state.conflicts.length;
  s.state.conflicts = kept;
  return changed;
}

/**
 * Innholdet i setlistefilen i Dropbox, i sangboken posten sist lastet opp til. Har filen postens rev,
 * er innholdet grunnlaget; har den rev-en en konflikt ble ført med, er det innholdet konflikten viste,
 * så en konflikt leses ikke på nytt. Ellers leses filen. Svarer undefined når filen mangler eller ikke
 * er en setliste.
 */
async function remoteContent(
  s: SyncSession,
  id: string,
  record: SetlistRecord & {fileId: string; base: SetlistContent},
  current: RemoteEntry,
) {
  if (current.rev && current.rev === record.rev) return {path: current.path, rev: current.rev, content: record.base};
  const conflict = conflictOf(s, id);
  if (current.rev && conflict?.rev === current.rev)
    return {path: current.path, rev: current.rev, content: conflict.remote};
  const value = await s.step(() => s.files.read(record.fileId));
  const file = value && readFile(value.text);
  if (!value || !file) return undefined;
  return {path: value.path, rev: value.rev, content: setlistContent({...file, songbookId: record.base.songbookId})};
}

/**
 * Planlegger én setliste som har fil og grunnlag, med sangenes sammenligning (TV-3): innholdet her,
 * i Dropbox og sist opplastet avgjør med `direction`. Likt innhold gjør filen til nytt grunnlag. En
 * endring bare her lastes opp med filens rev. En endring bare i Dropbox venter på Synkroniser, og en
 * endring begge steder blir en konflikt i sangenes konfliktliste. Dropbox avviser skrivingen når filen
 * er endret siden den ble lest (409); da leses filen på nytt og avgjøres igjen. En fil som er flyttet ut
 * av setlistens sangbok siden listingen, venter. Svarer om setlisten er ferdig.
 */
async function prepareSetlist(
  s: SyncSession,
  merged: Manifest,
  setlist: Setlist,
  record: SetlistRecord & {fileId: string; base: SetlistContent},
  current: RemoteEntry,
  manual: boolean,
) {
  const content = setlistContent(setlist),
    records = s.state.setlists!;
  let entry: RemoteEntry | undefined = current;
  for (let tries = 0; tries < 2 && entry; tries++) {
    const remote = await remoteContent(s, setlist.id, record, entry);
    if (!remote || activeBook(s, merged, remote.path) !== setlist.songbookId) break;
    const choice = direction(content, remote.content, record.base, manual);
    if (choice === 'conflict') {
      const previous = conflictOf(s, setlist.id);
      if (previous?.rev === remote.rev && same(previous.local, content)) return false;
      dropConflict(s, setlist.id);
      s.state.conflicts.push({
        kind: 'setlist',
        setlistId: setlist.id,
        name: setlist.name,
        local: content,
        remote: remote.content,
        rev: remote.rev,
        generation: s.generation,
      });
      await s.save();
      return false;
    }
    if (dropConflict(s, setlist.id)) await s.save();
    if (choice === 'same') {
      records[setlist.id] = {path: remote.path, fileId: record.fileId, rev: remote.rev, base: content};
      await s.save();
      return true;
    }
    // Changed only in Dropbox: Synkroniser fetches it.
    if (choice !== 'upload') return false;
    const value = await attempt(s, remote.path, fileText(setlist), remote.rev);
    if (value) {
      records[setlist.id] = {path: value.path, fileId: value.id, rev: value.rev, base: content};
      await s.save();
      return true;
    }
    // Changed in Dropbox just before the write: the file is read again.
    entry = {...entry, rev: undefined};
  }
  return false;
}

/**
 * Finner eller lager filen til en setliste som ikke har en ennå. Stien journalføres før skrivingen,
 * så et tapt svar gir samme sti neste gang. En fil som finnes og har samme setliste-ID, er vår og
 * tas i bruk; ellers prøves neste nummererte navn. Svarer med posten, eller undefined når
 * setlisten må vente.
 */
async function createFile(s: SyncSession, setlist: Setlist, folder: string): Promise<SetlistRecord | undefined> {
  const records = (s.state.setlists ??= {});
  const record = records[setlist.id];
  // A record that only keeps the last upload (#154) reserves no path.
  let reserved = record && !record.base ? record.path : undefined;
  // A reservation in another folder is dropped while no file exists there.
  if (reserved && pathKey(parent(reserved)) !== pathKey(folder)) {
    if (s.index.find(reserved)) return undefined;
    reserved = undefined;
  }
  const taken = new Set(
    Object.entries(records)
      .filter(([id]) => id !== setlist.id)
      .map(([, record]) => pathKey(record.path)),
  );
  const first = `${folder}/${setlistFilename(setlist.name)}`,
    candidates = [...(reserved ? [reserved] : []), ...Array.from({length: 999}, (_, i) => numberedPath(first, i + 1))];
  const tried = new Set<string>();
  for (const path of candidates) {
    if (tried.has(pathKey(path)) || taken.has(pathKey(path))) continue;
    tried.add(pathKey(path));
    if (!s.index.find(path)) {
      records[setlist.id] = {path};
      await s.save();
      const value = await attempt(s, path, fileText(setlist), null);
      if (value) return {path: value.path, fileId: value.id, rev: value.rev, base: setlistContent(setlist)};
    }
    // The index may not know a file another device has just written.
    const existing = await s.step(() => (s.files.inspectFile ?? s.files.read)(path));
    if (!existing) continue;
    const file = readFile(existing.text);
    if (file?.id !== setlist.id) continue;
    // Our own earlier write, whose answer was lost. Its content is the base for the update.
    return {
      path: existing.path,
      fileId: existing.id,
      rev: existing.rev,
      base: setlistContent({...setlist, ...file, songbookId: setlist.songbookId}),
    };
  }
  return undefined;
}

/**
 * Den aktive sangboken (sky-ID) hvis Private-mappe filen ligger direkte i, etter plasseringsregelen og
 * med sangbøkenes mapper slik de heter i Dropbox nå. Mappen avgjør, ikke filnavnet: en setlistefil
 * omdøpt for hånd i samme Private er fortsatt setlistens.
 */
function activeBook(s: SyncSession, merged: Manifest, path: string) {
  const books = Object.values(merged.books).flatMap(book =>
    book.folderId ? [{...book, path: s.index.find(book.folderId)?.path ?? book.path}] : [],
  );
  const place = filePlacement(`${parent(path)}/${setlistFilename('')}`, books);
  return place.kind === 'active' ? place.book.id : undefined;
}

/**
 * Laster opp nye og endrede setlister. Svarer false når en setliste holdes tilbake: sangboken finnes
 * ikke i Dropbox ennå, filen er ikke flyttet til setlistens nye sangbok ennå, filen er endret i
 * Dropbox og venter på Synkroniser, eller setlisten er i konflikt (#165).
 */
export async function uploadSetlists(s: SyncSession, merged: Manifest, manual: boolean) {
  let complete = true;
  const records = (s.state.setlists ??= {});
  for (const setlist of s.snapshot.setlists) {
    const content = setlistContent(setlist);
    let record: SetlistRecord | undefined = records[setlist.id];
    // Unchanged here, and the file has the revision of the last upload: nothing to do. Another
    // revision is read and compared below.
    if (record?.fileId && same(record.base, content) && s.index.find(record.fileId)?.rev === record.rev) {
      if (dropConflict(s, setlist.id)) await s.save();
      continue;
    }
    const folder = privateFolder(s, merged, setlist.songbookId);
    if (!folder) {
      complete = false;
      continue;
    }
    // A file linked at first connection without a known upload, and since deleted: the local
    // setlist gets a new file (#154).
    if (record?.fileId && !record.base && !s.index.find(record.fileId)) {
      delete records[setlist.id];
      record = undefined;
    }
    if (!record?.fileId) {
      const created = await createFile(s, setlist, folder);
      if (!created) {
        complete = false;
        continue;
      }
      record = records[setlist.id] = created;
      await s.save();
      if (same(record.base, content)) continue;
    }
    const current = s.index.find(record.fileId!);
    // The file has followed the setlist to the target of a deleted songbook.
    if (record.base && current && record.base.songbookId !== content.songbookId) {
      if (activeBook(s, merged, current.path) === content.songbookId) {
        record = records[setlist.id] = {
          ...record,
          path: current.path,
          base: {...record.base, songbookId: content.songbookId},
        };
        await s.save();
        if (same(record.base, content)) continue;
      }
    }
    if (
      !record.base ||
      record.base.songbookId !== content.songbookId ||
      !current ||
      activeBook(s, merged, current.path) !== content.songbookId
    ) {
      complete = false;
      continue;
    }
    complete =
      (await prepareSetlist(
        s,
        merged,
        setlist,
        {...record, fileId: record.fileId!, base: record.base},
        current,
        manual,
      )) && complete;
  }
  return complete;
}

/** En setlistefil i Dropbox, lest i denne kjøringen. */
interface RemoteSetlist {
  fileId: string;
  path: string;
  rev: string;
  /** Setlisten med sky-ID-er, i sangboken filen ligger i. */
  setlist: Setlist;
}

/** Sangbøkene som har Private-mappen filen ligger direkte i. */
function owners(s: SyncSession, books: Manifest['books'], path: string) {
  const folder = parent(path);
  if (!/\/Private$/i.test(folder)) return [];
  const bookPath = pathKey(parent(folder));
  return Object.values(books).filter(
    book => book.folderId && pathKey(s.index.find(book.folderId)?.path ?? book.path ?? '') === bookPath,
  );
}

/** Sangboken (sky-ID) som eier Private-mappen filen ligger direkte i. */
const bookOf = (s: SyncSession, merged: Manifest, path: string) =>
  owners(s, merged.books, path).find(book => !book.deleted)?.id;

/** Filen ligger direkte i Private i en slettet sangbok og flyttes til målboken før arkiveringen. */
const awaitsMove = (s: SyncSession, merged: Manifest, path: string) =>
  owners(s, merged.books, path).some(book => book.deleted && !book.archive?.done);

/**
 * Koblingene til setlistefilene enheten kjenner (#164): setlisten, sangboken filen ligger i, og
 * filen. En post uten fil-ID, eller med en fil utenfor sangbøkenes Private-mapper, gir ingen kobling.
 * En fil i en slettet sangbok som ennå ikke er flyttet, kobles til den slettede boken.
 */
export function setlistLinks(s: SyncSession, books: Manifest['books']) {
  const links: Record<string, SetlistLink> = {};
  for (const [id, record] of Object.entries(s.state.setlists ?? {})) {
    const found = owners(s, books, record.path),
      book = found.find(book => !book.deleted) ?? found[0];
    if (record.fileId && book && /\.setlist$/i.test(record.path))
      links[id] = {id, songbookId: book.id, fileId: record.fileId, path: record.path};
  }
  return links;
}

/** En kobling som ikke er bekreftet skrevet til biblioteket, for eksempel etter et avbrudd (#164). */
export const setlistLinksPending = (s: SyncSession) =>
  Object.values(setlistLinks(s, s.state.manifest.books)).some(
    link => !same(link, s.state.manifest.setlists?.[link.id]),
  );

/** Setlistefilene i sangbøkenes Private-mapper som er nye eller endret siden enheten sist kjente dem. */
function unknownFiles(s: SyncSession) {
  const known = new Map(Object.values(s.state.setlists ?? {}).flatMap(r => (r.fileId ? [[r.fileId, r.rev]] : [])));
  const ignored = s.state.ignoredSetlistFiles ?? {};
  return Object.values(s.state.remote?.entries ?? {}).filter(
    entry =>
      !entry.folder &&
      entry.id &&
      entry.rev &&
      /^\/Songbooks\/[^/]+\/Private\/[^/]+\.setlist$/i.test(entry.path) &&
      known.get(entry.id) !== entry.rev &&
      ignored[entry.id] !== entry.rev,
  );
}

/**
 * Dropbox har setlistefiler som ikke er hentet, også filer som fantes før henting kom med (#147),
 * eller en kjent fil er slettet, flyttet til en annen sangbok (#148) eller flyttet ut av
 * sangbøkenes Private-mapper (#154).
 */
export const setlistsIncoming = (s: SyncSession, library: Manifest) =>
  unknownFiles(s).length > 0 ||
  s.snapshot.setlists.some(setlist => {
    const record = s.state.setlists?.[setlist.id];
    if (!record?.fileId) return false;
    const current = s.index.find(record.fileId);
    if (!current) return true;
    const book = bookOf(s, library, current.path);
    if (!book) return !awaitsMove(s, library, current.path);
    return Boolean(record.base && book !== record.base.songbookId);
  });

/** Husker at filen er lest og ikke tatt inn, til den endres. */
function ignore(s: SyncSession, fileId: string, rev: string) {
  (s.state.ignoredSetlistFiles ??= {})[fileId] = rev;
}

/**
 * Leser setlistefilene som er nye eller endret. Har flere filer samme setliste-ID, gjelder filen
 * setlisten er koblet til, ellers den første etter sti. De andre tas ikke inn.
 */
async function readRemote(s: SyncSession, merged: Manifest) {
  const files = unknownFiles(s)
    .flatMap(entry => {
      const songbookId = bookOf(s, merged, entry.path);
      return songbookId ? [{fileId: entry.id!, path: entry.path, songbookId}] : [];
    })
    .sort((a, b) => (pathKey(a.path) < pathKey(b.path) ? -1 : 1));
  const read = new Map<string, FileValue | null>();
  await s.parallel(files, async file => {
    read.set(file.fileId, await s.step(() => s.files.read(file.fileId)));
  });
  // Files no longer in Dropbox are forgotten.
  for (const fileId of Object.keys(s.state.ignoredSetlistFiles ?? {}))
    if (!s.index.find(fileId)) delete s.state.ignoredSetlistFiles![fileId];
  const found = new Map<string, RemoteSetlist>();
  for (const {fileId, songbookId} of files) {
    const value = read.get(fileId);
    if (!value) continue;
    const file = readFile(value.text);
    if (!file) {
      ignore(s, value.id, value.rev);
      continue;
    }
    const {version: _, ...setlist} = file,
      remote = {fileId: value.id, path: value.path, rev: value.rev, setlist: {...setlist, songbookId}},
      first = found.get(file.id);
    if (!first || (s.state.setlists?.[file.id]?.fileId === remote.fileId && first.fileId !== remote.fileId)) {
      if (first) ignore(s, first.fileId, first.rev);
      found.set(file.id, remote);
    } else ignore(s, remote.fileId, remote.rev);
  }
  return [...found.values()];
}

/**
 * Henter nye og endrede setlister fra Dropbox. Kjøres bare ved Synkroniser, før opplastingen, så en
 * setliste som finnes både lokalt og i Dropbox, får én fil. Svarer false når en setliste i Dropbox
 * er endret samtidig med en lokal endring som ikke er lastet opp; begge versjoner beholdes (#134).
 * En setliste som er slettet lokalt, hentes ikke på nytt; sletting hører til #148.
 */
export async function fetchSetlists(s: SyncSession, merged: Manifest) {
  let complete = true;
  const records = (s.state.setlists ??= {});
  const fetched: Setlist[] = [];
  for (const remote of await readRemote(s, merged)) {
    const {setlist} = remote,
      record = records[setlist.id],
      linked = {path: remote.path, fileId: remote.fileId, rev: remote.rev, base: setlistContent(setlist)};
    // Another file with this setlist's ID is not ours; the setlist keeps its own file.
    if (record?.fileId && record.fileId !== remote.fileId) {
      ignore(s, remote.fileId, remote.rev);
      continue;
    }
    const index = s.snapshot.setlists.findIndex(local => local.id === setlist.id),
      local = s.snapshot.setlists[index];
    if (!local) {
      if (record) continue;
      records[setlist.id] = linked;
      fetched.push(setlist);
      s.snapshot.setlists.push(setlist);
      continue;
    }
    const content = setlistContent(local);
    if (same(content, linked.base)) {
      records[setlist.id] = linked;
      continue;
    }
    // A file at the path reserved for our first upload is our own write whose answer was lost.
    const ownWrite = !record?.fileId && record?.path && pathKey(record.path) === pathKey(remote.path);
    if (record?.base ? same(content, record.base) : ownWrite) {
      records[setlist.id] = linked;
      if (ownWrite) continue;
      fetched.push(setlist);
      s.snapshot.setlists[index] = setlist;
      continue;
    }
    // The file holds the last upload: it has only moved, or it is a new file for a setlist whose
    // old file was moved out of Private (#154). The local change is uploaded.
    if (record?.base && sameAsBase(setlist, record.base)) {
      records[setlist.id] = linked;
      continue;
    }
    // Changed on both sides: the upload makes it a conflict (#165). Without a known revision the local
    // change is held back too.
    if (!record?.fileId) records[setlist.id] = {path: remote.path, fileId: remote.fileId};
    complete = false;
  }
  await s.save(fetched.length ? {setlists: fetched} : {});
  return complete;
}

/**
 * Sletter filene til setlister som er slettet på enheten (#148), gjennom køen med ID og forventet rev
 * (#155). Er filen endret i Dropbox siden siste opplasting, står den: endringen går foran slettingen,
 * og Synkroniser henter setlisten igjen. Posten slettes først når filen er borte eller skal stå.
 */
export async function removeSetlists(s: SyncSession, merged: Manifest) {
  const records = s.state.setlists ?? {},
    local = new Set(s.snapshot.setlists.map(setlist => setlist.id));
  // A file moved out of the songbooks' Private folders is no longer the setlist's (#154).
  const inPrivate = (path: string) => Boolean(bookOf(s, merged, path) || awaitsMove(s, merged, path));
  for (const [id, record] of Object.entries(records)) {
    if (local.has(id)) continue;
    let file: {path: string; rev: string} | undefined;
    if (record.fileId) {
      const own = await ownFile(s, record);
      if (own && inPrivate(own.path)) file = own;
    } else if (!record.base) {
      // A reserved path holds our file only when the answer to the first upload was lost.
      const existing = await s.step(() => (s.files.inspectFile ?? s.files.read)(record.path));
      if (existing && readFile(existing.text)?.id === id && inPrivate(existing.path)) {
        // The queue deletes only the file of a record.
        record.fileId = existing.id;
        record.rev = existing.rev;
        await s.save();
        file = existing;
      }
    }
    if (file)
      await s.namespace.remove([
        {
          key: 'setlist:' + id,
          path: record.fileId!,
          fileId: record.fileId!,
          rev: file.rev,
          sourcePath: file.path,
          category: 'setlist',
        },
      ]);
    delete records[id];
    dropConflict(s, id);
    await s.save();
  }
}

const active = (merged: Manifest, id: string | undefined) =>
  Boolean(id && merged.books[id] && !merged.books[id].deleted);

/**
 * Målboken som er lagret med slettingen av boken i biblioteket (#161). Er den også slettet, følges
 * dens lagrede mål videre. Svarer undefined når kjeden ikke ender i en aktiv bok.
 */
function storedTarget(library: Manifest, id: string) {
  const seen = new Set<string>();
  let book = library.books[id];
  while (book?.deleted && typeof book.target === 'string' && !seen.has(book.id)) {
    seen.add(book.id);
    if (active(library, book.target)) return book.target;
    book = library.books[book.target];
  }
  return undefined;
}

/**
 * Sletter en annen enhet samme sangbok først, gjelder målboken den lagret (#161). Sangene og
 * setlistene enhetens egen sletting flyttet, og som ennå står i enhetens eget mål, flyttes dit,
 * også de som aldri er lastet opp. Annet innhold i boken røres ikke. Det skjer én gang per sletting;
 * senere flyttinger er brukerens egne. Har enheten selv slettet målboken, følges dens egen sletting
 * videre. Er målboken ny for enheten, venter setlistene til Synkroniser henter boken.
 */
export async function followStoredTargets(s: SyncSession, library: Manifest, manual: boolean) {
  const own = s.snapshot.journal.deletedBooks,
    followed = new Set(s.state.followedDeletions ?? []),
    known = new Set(s.snapshot.songbooks.map(book => book.id));
  // The library as this device will write it: its own deletions not yet there are added.
  const view = (id: string) => (library.books[id]?.deleted || !own[id] ? library.books[id] : own[id]);
  const target = (id: string) => {
    const seen = new Set<string>();
    let book = view(id);
    while (book?.deleted && typeof book.target === 'string' && !seen.has(book.id)) {
      seen.add(book.id);
      const next = view(book.target);
      if (next && !next.deleted) return book.target;
      book = next;
    }
    return undefined;
  };
  // Item ID → the book this device's deletion moved it to, and the target stored first.
  const moves = new Map<string, {from: string; to: string}>();
  for (const [id, book] of Object.entries(own)) {
    if (followed.has(id) || !library.books[id]?.deleted) continue;
    const to = target(id);
    // A setlist in a book the device does not have is placed in another book when the app reads it.
    const setlistsToo = manual || !to || known.has(to);
    if (setlistsToo) followed.add(id);
    if (!book.target || !book.moved || !to || to === book.target) continue;
    const items = setlistsToo ? [...book.moved.songs, ...book.moved.setlists] : book.moved.songs;
    for (const itemId of items) moves.set(itemId, {from: book.target, to});
  }
  const follow = <T extends {id: string; songbookId: string}>(items: T[]) =>
    items.flatMap(item => {
      const move = moves.get(item.id);
      return move && item.songbookId === move.from ? [{...item, songbookId: move.to}] : [];
    });
  const songs = follow(s.snapshot.songs),
    setlists = follow(s.snapshot.setlists);
  const replace = <T extends {id: string}>(items: T[], changed: T[]) =>
    items.map(item => changed.find(other => other.id === item.id) ?? item);
  s.snapshot.songs = replace(s.snapshot.songs, songs);
  s.snapshot.setlists = replace(s.snapshot.setlists, setlists);
  if (followed.size === (s.state.followedDeletions?.length ?? 0) && !songs.length && !setlists.length) return;
  s.state.followedDeletions = [...followed];
  await s.save({...(songs.length ? {songs} : {}), ...(setlists.length ? {setlists} : {})});
}

/**
 * Målboken for hver slettet sangbok. Målboken som er lagret med slettingen i biblioteket, gjelder
 * (#161). Et lagret mål som ikke er en bok i biblioteket, fjernes før biblioteket skrives, så det
 * ikke blir gyldig senere. Uten lagret mål (bok slettet før #161 eller av en eldre appversjon):
 * boken sangene og setlistene fra den er flyttet til, og uten noe å gå etter gjelder #119 F38.
 * Må leses før biblioteket bekreftes lokalt. Målboken journalføres i
 * synktilstanden (#156), så den overlever et avbrudd før setlistefilene er flyttet; kalleren lagrer
 * tilstanden før biblioteket skrives. Svarer også om journalen er endret.
 */
export function deletedBookTargets(s: SyncSession, merged: Manifest) {
  const targets = new Map<string, string>(),
    journal = s.state.setlistTargets ?? {},
    next: NonNullable<typeof s.state.setlistTargets> = {},
    found = new Map<string, string>(),
    note = (from: string | undefined, to: string | undefined) => {
      if (from && to && from !== to && merged.books[from]?.deleted && active(merged, to) && !found.has(from))
        found.set(from, to);
    };
  for (const setlist of s.snapshot.setlists) note(s.state.setlists?.[setlist.id]?.base?.songbookId, setlist.songbookId);
  for (const link of Object.values(s.state.manifest.songs)) note(link.songbookId, merged.songs[link.id]?.songbookId);
  for (const song of s.snapshot.songs) note(song.songbookId, merged.songs[song.id]?.songbookId);
  // The files already moved show where the others from the same book belong.
  for (const record of Object.values(s.state.setlists ?? {})) {
    const current = record.fileId && record.base ? s.index.find(record.fileId) : undefined;
    if (current) note(record.base!.songbookId, bookOf(s, merged, current.path));
  }
  const fallback = fallbackSongbook(Object.values(merged.books).filter(book => !book.deleted));
  for (const book of Object.values(merged.books)) {
    if (!book.deleted) continue;
    if ('target' in book && (typeof book.target !== 'string' || !merged.books[book.target])) {
      const {target: _, ...kept} = book;
      merged.books[book.id] = kept;
    }
    const stored = storedTarget(merged, book.id),
      saved = journal[book.id];
    let entry: (typeof next)[string] | undefined;
    if (stored) entry = {bookId: stored};
    else if (saved && !saved.fallback && active(merged, saved.bookId)) entry = saved;
    else if (found.has(book.id)) entry = {bookId: found.get(book.id)!};
    else if (saved?.fallback && active(merged, saved.bookId)) entry = saved;
    else if (fallback) entry = {bookId: fallback, fallback: true};
    if (!entry) continue;
    targets.set(book.id, entry.bookId);
    if (journaled(s, book)) next[book.id] = entry;
  }
  const changed = !same(journal, next);
  if (Object.keys(next).length) s.state.setlistTargets = next;
  else delete s.state.setlistTargets;
  return {targets, changed};
}

/** Målboken journalføres mens boken har filer å flytte, eller setlister på enheten som skal følge dem. */
const journaled = (s: SyncSession, book: Manifest['books'][string]) =>
  s.snapshot.setlists.some(setlist => setlist.songbookId === book.id) ||
  Boolean(book.folderId && !book.archive?.done && isBookPath(s.index.find(book.folderId)?.path ?? ''));

/** Fjerner målbøkene som ikke lenger trengs, når bokmappen er arkivert og setlistene har fulgt filene. */
export function clearSetlistTargets(s: SyncSession, merged: Manifest) {
  const journal = s.state.setlistTargets;
  if (!journal) return;
  for (const id of Object.keys(journal))
    if (!merged.books[id]?.deleted || !journaled(s, merged.books[id])) delete journal[id];
  if (!Object.keys(journal).length) delete s.state.setlistTargets;
}

/** Setlistefilene direkte i bokmappens Private. Bare de flyttes til målboken, og bare de holder arkiveringen tilbake. */
export function privateSetlistFiles(entries: Iterable<RemoteEntry>, bookFolderPath: string) {
  const source = pathKey(`${bookFolderPath}/Private`);
  return [...entries].filter(
    entry => !entry.folder && /\.setlist$/i.test(entry.path) && pathKey(parent(entry.path)) === source,
  );
}

/**
 * Flytter setlistefilene i slettede sangbøker til målbokens Private-mappe, før bokmappen arkiveres
 * (#119 F37). Alle filene flyttes, også de enheten ikke har hentet. Flyttingen går gjennom køen med
 * Dropbox-ID og mål relativt til mappens ID (#155), og postene følger filene. Svarer false når en fil
 * må vente. En fil som ikke kan flyttes før noe endres i Dropbox (målboken har ingen mappe, eller alle
 * navnene er brukt), gir en feilmelding, og boken står i `waiting`: den arkiveres ikke, og synken
 * prøver ikke på nytt av seg selv (#156).
 */
export async function relocateSetlists(s: SyncSession, merged: Manifest, targets: Map<string, string>) {
  let complete = true;
  const moves: MoveEntry[] = [],
    planned = new Set<string>(),
    waiting = new Set<string>(),
    stuck = (id: string) => {
      complete = false;
      waiting.add(id);
    };
  for (const [id, target] of targets) {
    const book = merged.books[id],
      folder = book?.folderId && !book.archive?.done ? s.index.find(book.folderId) : undefined;
    if (!folder?.folder || !isBookPath(folder.path)) continue;
    const files = privateSetlistFiles(Object.values(s.state.remote?.entries ?? {}), folder.path);
    if (!files.length) continue;
    const destination = privateFolder(s, merged, target);
    if (!destination) {
      stuck(id);
      continue;
    }
    const folderId = s.index.find(destination)?.id ?? (await s.folder(destination)).id;
    for (const file of files) {
      // A file without a known ID or rev waits for a fresh listing; the queue moves only a known version.
      if (!file.id || !file.rev) {
        complete = false;
        continue;
      }
      const taken = new Set(Object.values(s.state.setlists ?? {}).map(record => pathKey(record.path)));
      const first = `${destination}/${file.path.split('/').at(-1)}`;
      let path: string | undefined;
      for (let n = 1; n <= 999 && !path; n++) {
        const candidate = numberedPath(first, n);
        if (!s.index.find(candidate) && !taken.has(pathKey(candidate)) && !planned.has(pathKey(candidate)))
          path = candidate;
      }
      if (!path) {
        stuck(id);
        continue;
      }
      planned.add(pathKey(path));
      moves.push({
        key: 'setlist:' + file.id,
        from: file.id,
        fileId: file.id,
        to: path,
        toReference: `${folderId}/${path.split('/').at(-1)}`,
        setlist: {bookId: id, targetBookId: target, sourcePath: file.path, rev: file.rev},
      });
    }
  }
  if (waiting.size) {
    const error = new SyncFailure(
      {code: failureCodes.bookChanges, stage: 'sync.setlists'},
      'En setlistefil i en slettet sangbok kan ikke flyttes til målboken.',
    );
    // An earlier failure in the same run is not hidden.
    s.state.failure ??= failureInfo(error);
    s.hooks.failed?.(error);
  }
  // The records follow their files through the queue's receipt (session `moved`).
  if (moves.length) await s.namespace.move(moves);
  return {complete, waiting};
}

/**
 * Synkroniser: setlistene følger filene sine (#148). En fil som er flyttet til en annen sangbok,
 * flytter setlisten dit. En fil som er slettet, sletter setlisten, men bare når den ikke er endret
 * lokalt; ellers lastes den opp som ny fil. Setlister i en sangbok som er slettet, får målboken.
 * Svarer med endringene som lagres sammen med sangbøkene.
 */
export function followSetlists(s: SyncSession, merged: Manifest, targets: Map<string, string>) {
  const records = (s.state.setlists ??= {}),
    setlists: Setlist[] = [],
    deleteSetlists: string[] = [];
  s.snapshot.setlists = s.snapshot.setlists.flatMap(local => {
    let setlist = local;
    const record = records[setlist.id];
    if (record?.fileId) {
      const current = s.index.find(record.fileId);
      if (!current) {
        delete records[setlist.id];
        if (record.base && same(setlistContent(setlist), record.base)) {
          deleteSetlists.push(setlist.id);
          return [];
        }
      } else {
        const book = bookOf(s, merged, current.path);
        // A file moved out of the songbooks' Private folders is no longer the setlist's. It is left
        // alone, and the setlist is uploaded as a new file in its own songbook (#154).
        if (!book && !awaitsMove(s, merged, current.path))
          records[setlist.id] = record.base ? {path: current.path, base: record.base} : {path: current.path};
        else if (
          record.base &&
          book &&
          book !== record.base.songbookId &&
          setlist.songbookId === record.base.songbookId
        ) {
          records[setlist.id] = {...record, path: current.path, base: {...record.base, songbookId: book}};
          setlist = {...setlist, songbookId: book};
        }
      }
    }
    const target = targets.get(setlist.songbookId);
    if (target) setlist = {...setlist, songbookId: target};
    if (setlist !== local) setlists.push(setlist);
    return [setlist];
  });
  return {...(setlists.length ? {setlists} : {}), ...(deleteSetlists.length ? {deleteSetlists} : {})};
}
