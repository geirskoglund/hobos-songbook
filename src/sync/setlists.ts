import {fallbackSongbook, type Setlist} from '../domain/setlist.ts';
import type {FileValue} from '../core/sync-model.ts';
import {failureCodes, SyncFailure} from '../core/failure.ts';
import {same} from './model.ts';
import {pathKey} from './remote.ts';
import {isBookPath} from '../core/paths.ts';
import {numberedPath, setlistFilename} from './filenames.ts';
import type {Manifest, SetlistContent, SetlistRecord} from './state.ts';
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
function setlistContent(setlist: Setlist): SetlistContent {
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
        !same(s.state.setlists?.[setlist.id]?.base, setlistContent(setlist)),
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

/**
 * Finner eller lager filen til en setliste som ikke har en ennå. Stien journalføres før skrivingen,
 * så et tapt svar gir samme sti neste gang. En fil som finnes og har samme setliste-ID, er vår og
 * tas i bruk; ellers prøves neste nummererte navn. Svarer med posten, eller undefined når
 * setlisten må vente.
 */
async function createFile(s: SyncSession, setlist: Setlist, folder: string): Promise<SetlistRecord | undefined> {
  const records = (s.state.setlists ??= {});
  let reserved: string | undefined = records[setlist.id]?.path;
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
 * Laster opp nye og endrede setlister. Svarer false når en setliste holdes tilbake: sangboken finnes
 * ikke i Dropbox ennå, filen er ikke flyttet til setlistens nye sangbok ennå, eller filen er endret i
 * Dropbox siden siste opplasting (#134).
 */
export async function uploadSetlists(s: SyncSession, merged: Manifest) {
  let complete = true;
  const records = (s.state.setlists ??= {});
  for (const setlist of s.snapshot.setlists) {
    const content = setlistContent(setlist);
    let record = records[setlist.id];
    if (same(record?.base, content)) continue;
    const folder = privateFolder(s, merged, setlist.songbookId);
    if (!folder) {
      complete = false;
      continue;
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
      if (bookOf(s, merged, current.path) === content.songbookId) {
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
      record.base?.songbookId !== content.songbookId ||
      !current ||
      current.rev !== record.rev ||
      pathKey(parent(current.path)) !== pathKey(folder)
    ) {
      complete = false;
      continue;
    }
    const value = await attempt(s, current.path, fileText(setlist), record.rev ?? null);
    if (!value) {
      complete = false;
      continue;
    }
    records[setlist.id] = {path: value.path, fileId: value.id, rev: value.rev, base: content};
    await s.save();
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

/** Sangboken (sky-ID) som eier Private-mappen filen ligger direkte i. */
function bookOf(s: SyncSession, merged: Manifest, path: string) {
  const folder = parent(path);
  if (!/\/Private$/i.test(folder)) return undefined;
  const bookPath = parent(folder);
  return Object.values(merged.books).find(
    book =>
      !book.deleted &&
      book.folderId &&
      pathKey(s.index.find(book.folderId)?.path ?? book.path ?? '') === pathKey(bookPath),
  )?.id;
}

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
 * eller en kjent fil er slettet eller flyttet til en annen sangbok (#148).
 */
export const setlistsIncoming = (s: SyncSession, library: Manifest) =>
  unknownFiles(s).length > 0 ||
  s.snapshot.setlists.some(setlist => {
    const record = s.state.setlists?.[setlist.id];
    if (!record?.fileId || !record.base) return false;
    const current = s.index.find(record.fileId);
    const book = current && bookOf(s, library, current.path);
    return !current || Boolean(book && book !== record.base.songbookId);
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
    if (record?.fileId ? same(content, record.base) : ownWrite) {
      records[setlist.id] = linked;
      if (ownWrite) continue;
      fetched.push(setlist);
      s.snapshot.setlists[index] = setlist;
      continue;
    }
    // Changed on both sides. Without a known revision the local change is held back too.
    if (!record?.fileId) records[setlist.id] = {path: remote.path, fileId: remote.fileId};
    complete = false;
  }
  await s.save(fetched.length ? {setlists: fetched} : {});
  return complete;
}

/**
 * Sletter filene til setlister som er slettet på enheten (#148). Er filen endret i Dropbox siden
 * siste opplasting, står den: endringen går foran slettingen, og Synkroniser henter setlisten igjen.
 */
export async function removeSetlists(s: SyncSession) {
  const records = s.state.setlists ?? {},
    local = new Set(s.snapshot.setlists.map(setlist => setlist.id));
  for (const [id, record] of Object.entries(records)) {
    if (local.has(id)) continue;
    let file: {path: string; rev?: string} | undefined;
    if (record.fileId) {
      const current = s.index.find(record.fileId);
      if (current?.rev && current.rev === record.rev) file = current;
    } else {
      // A reserved path holds our file only when the answer to the first upload was lost.
      const existing = await s.step(() => (s.files.inspectFile ?? s.files.read)(record.path));
      if (existing && readFile(existing.text)?.id === id) file = existing;
    }
    if (file) {
      if (!s.index.files.deleteFile)
        throw new SyncFailure({code: failureCodes.unexpected, stage: 'sync.setlist'}, 'Kan ikke slette filer.');
      await s.check();
      await s.index.files.deleteFile(file.path, file.rev!);
      await s.check();
    }
    delete records[id];
    await s.save();
  }
}

const active = (merged: Manifest, id: string | undefined) =>
  Boolean(id && merged.books[id] && !merged.books[id].deleted);

/**
 * Målboken for hver slettet sangbok: boken sangene og setlistene fra den er flyttet til. Uten noe å
 * gå etter gjelder #119 F38. Må leses før biblioteket bekreftes lokalt.
 */
export function deletedBookTargets(s: SyncSession, merged: Manifest) {
  const targets = new Map<string, string>(),
    note = (from: string | undefined, to: string | undefined) => {
      if (from && to && from !== to && merged.books[from]?.deleted && active(merged, to) && !targets.has(from))
        targets.set(from, to);
    };
  for (const setlist of s.snapshot.setlists) note(s.state.setlists?.[setlist.id]?.base?.songbookId, setlist.songbookId);
  for (const link of Object.values(s.state.manifest.songs)) note(link.songbookId, merged.songs[link.id]?.songbookId);
  for (const song of s.snapshot.songs) note(song.songbookId, merged.songs[song.id]?.songbookId);
  const fallback = fallbackSongbook(Object.values(merged.books).filter(book => !book.deleted));
  for (const book of Object.values(merged.books))
    if (book.deleted && fallback && !targets.has(book.id)) targets.set(book.id, fallback);
  return targets;
}

/**
 * Flytter setlistefilene i slettede sangbøker til målbokens Private-mappe, før bokmappen arkiveres
 * (#119 F37). Alle filene flyttes, også de enheten ikke har hentet. Svarer false når en fil må vente.
 */
export async function relocateSetlists(s: SyncSession, merged: Manifest, targets: Map<string, string>) {
  let complete = true;
  for (const [id, target] of targets) {
    const book = merged.books[id],
      folder = book?.folderId && !book.archive?.done ? s.index.find(book.folderId) : undefined;
    if (!folder?.folder || !isBookPath(folder.path)) continue;
    const source = pathKey(`${folder.path}/Private`),
      files = Object.values(s.state.remote?.entries ?? {}).filter(
        entry => !entry.folder && entry.id && /\.setlist$/i.test(entry.path) && pathKey(parent(entry.path)) === source,
      );
    if (!files.length) continue;
    const destination = privateFolder(s, merged, target);
    if (!destination) {
      complete = false;
      continue;
    }
    for (const file of files) {
      const taken = new Set(Object.values(s.state.setlists ?? {}).map(record => pathKey(record.path)));
      const first = `${destination}/${file.path.split('/').at(-1)}`;
      let path: string | undefined;
      for (let n = 1; n <= 999 && !path; n++) {
        const candidate = numberedPath(first, n);
        if (!s.index.find(candidate) && !taken.has(pathKey(candidate))) path = candidate;
      }
      if (!path) {
        complete = false;
        continue;
      }
      await s.check();
      const moved = await s.files.move(file.path, path);
      await s.check();
      for (const record of Object.values(s.state.setlists ?? {}))
        if (record.fileId === file.id) record.path = moved.path;
      await s.save();
    }
  }
  return complete;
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
    if (record?.fileId && record.base) {
      const current = s.index.find(record.fileId);
      if (!current) {
        delete records[setlist.id];
        if (same(setlistContent(setlist), record.base)) {
          deleteSetlists.push(setlist.id);
          return [];
        }
      } else {
        const book = bookOf(s, merged, current.path);
        if (book && book !== record.base.songbookId && setlist.songbookId === record.base.songbookId) {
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
