import {fallbackSongbook, type Setlist} from '../domain/setlist.ts';
import type {FileValue, MoveEntry, RemoteEntry} from '../core/sync-model.ts';
import {failureCodes, failureInfo, SyncFailure} from '../core/failure.ts';
import {direction, same, validId} from './model.ts';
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
 * Henting (#147, #166), bare ved Synkroniser: koblingen i biblioteket sier hvilken fil som er hvilken
 * setliste, og innholdet sammenlignes som for sanger. En kopi av en fil blir en egen setliste. En
 * lokal endring som ikke er lastet opp, overskrives aldri; begge versjoner står i konfliktlisten.
 * Plassering (#172), som for sanger: en fil som er borte eller tatt ut av appen, gir slettemerke, og
 * Synkroniser fjerner setlisten, også når den er endret på enheten. Bokvalget følger filen.
 * Sletting (#167): en slettet setliste får slettemerke i biblioteket, og filen flyttes til sangbokens
 * Deleted, også når den er endret et annet sted. Slettes en sangbok, flyttes setlistefilene til
 * målboken før bokmappen arkiveres, og setlistene følger filene.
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
        !s.state.manifest.deletedSetlists?.[setlist.id] &&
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
 * Innholdet i setlistefilen i Dropbox, i sangboken posten sist lastet opp til (uten grunnlag:
 * setlistens sangbok). Har filen postens rev, er innholdet grunnlaget; har den rev-en en konflikt ble
 * ført med, er det innholdet konflikten viste, så en konflikt leses ikke på nytt. Ellers leses filen,
 * og svaret har også filen. Svarer undefined når filen mangler eller ikke er en setliste.
 */
async function remoteContent(
  s: SyncSession,
  id: string,
  record: SetlistRecord & {fileId: string},
  songbookId: string,
  current: RemoteEntry,
): Promise<{path: string; rev: string; content: SetlistContent; file?: SetlistFile} | undefined> {
  if (record.base && current.rev && current.rev === record.rev)
    return {path: current.path, rev: current.rev, content: record.base};
  const conflict = conflictOf(s, id);
  if (current.rev && conflict?.rev === current.rev)
    return {path: current.path, rev: current.rev, content: conflict.remote};
  const value = await s.step(() => s.files.read(record.fileId));
  const file = value && readFile(value.text);
  if (!value || !file) return undefined;
  return {path: value.path, rev: value.rev, content: setlistContent({...file, songbookId}), file};
}

/**
 * Planlegger én setliste som har fil, med sangenes sammenligning (TV-3): innholdet her, i Dropbox og
 * sist opplastet avgjør med `direction`. Likt innhold gjør filen til nytt grunnlag. En endring bare her
 * lastes opp med filens rev. En endring bare i Dropbox hentes ved Synkroniser og venter ellers, og en
 * endring begge steder, eller ulikt innhold uten grunnlag, blir en konflikt i sangenes konfliktliste.
 * Dropbox avviser skrivingen når filen er endret siden den ble lest (409); da leses filen på nytt og
 * avgjøres igjen. En fil som er flyttet ut av setlistens sangbok siden listingen, venter. Svarer om
 * setlisten er ferdig.
 */
async function prepareSetlist(
  s: SyncSession,
  merged: Manifest,
  setlist: Setlist,
  record: SetlistRecord & {fileId: string},
  current: RemoteEntry,
  manual: boolean,
) {
  const content = setlistContent(setlist),
    records = s.state.setlists!;
  let entry: RemoteEntry | undefined = current;
  for (let tries = 0; tries < 2 && entry; tries++) {
    const remote = await remoteContent(s, setlist.id, record, record.base?.songbookId ?? setlist.songbookId, entry);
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
    if (choice === 'download') {
      // The content a conflict showed has no remembered titles: the file is read.
      if (!remote.file) {
        entry = {...entry, rev: undefined};
        continue;
      }
      const {version: _, ...file} = remote.file,
        fetched = {...file, id: setlist.id, songbookId: setlist.songbookId};
      records[setlist.id] = {path: remote.path, fileId: record.fileId, rev: remote.rev, base: remote.content};
      s.snapshot.setlists = s.snapshot.setlists.map(local => (local.id === setlist.id ? fetched : local));
      await s.save({setlists: [fetched]});
      return true;
    }
    // Changed only in Dropbox, on an automatic run: Synkroniser fetches it.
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
  // A record without a file ID reserves its path.
  let reserved: string | undefined = record?.path;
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
  const place = placement(s, merged, path);
  return place.kind === 'active' ? place.book.id : undefined;
}

/**
 * Plasseringen av setlistefilen etter plasseringsregelen (#163), med sangbøkenes mapper slik de heter
 * i Dropbox nå. Mappen avgjør, ikke filnavnet.
 */
function placement(s: SyncSession, library: Manifest, path: string) {
  const books = Object.values(library.books).flatMap(book =>
    book.folderId ? [{...book, path: s.index.find(book.folderId)?.path ?? book.path}] : [],
  );
  return filePlacement(`${parent(path)}/${setlistFilename('')}`, books);
}

/** Filen ligger direkte i Private i en sangbok, aktiv eller slettet. */
const inPrivate = (s: SyncSession, library: Manifest, path: string) =>
  ['active', 'deleted'].includes(placement(s, library, path).kind);

/**
 * Slettemerket for setlisten, med filen og sangboken koblingen hadde. Koblingen går ut. Filen er alt
 * borte eller tatt ut av appen, så merket har kvittering med en gang: appen flytter bare filen til en
 * setliste slettet i appen (#167), og en fil brukeren legger tilbake, kommer tilbake som setliste.
 */
function deleteSetlist(remote: Manifest, link: SetlistLink) {
  (remote.deletedSetlists ??= {})[link.id] = {
    id: link.id,
    fileId: link.fileId,
    songbookId: link.songbookId,
    trashed: true,
  };
  if (remote.setlists) delete remote.setlists[link.id];
}

/**
 * Som for sanger (inspectRemovals): plasseringen av setlistefilen avgjør (#172). En fil som er borte,
 * eller tatt ut av appen (utenfor sangbøkene, i Originals eller i en Deleted-mappe), gir slettemerke,
 * også når setlisten er endret på enheten. En fil i en aktiv sangboks Private gir koblingen den boken
 * og stien. En fil i Private i en slettet sangbok venter på flyttingen til målboken, og en fil et annet
 * sted under Songbooks holdes tilbake (HENG-02): koblingen står, og opplastingen venter.
 */
export function inspectSetlists(s: SyncSession, remote: Manifest) {
  if (!s.state.remote) return;
  const linked = new Set(Object.values(remote.setlists ?? {}).map(link => link.fileId));
  // The links this device knows, also those not written yet, unless the library links the file to
  // another ID.
  const own = [...Object.values(s.state.manifest.setlists ?? {}), ...Object.values(setlistLinks(s, remote.books))];
  const known = {
    ...Object.fromEntries(
      own.filter(link => remote.setlists?.[link.id] || !linked.has(link.fileId)).map(link => [link.id, link]),
    ),
    ...remote.setlists,
  };
  for (const link of Object.values(known)) {
    if (remote.deletedSetlists?.[link.id]) {
      if (remote.setlists) delete remote.setlists[link.id];
      continue;
    }
    const entry = s.index.find(link.fileId);
    if (entry?.folder) continue;
    const place = entry && placement(s, remote, entry.path);
    if (!entry || place?.kind === 'removed') deleteSetlist(remote, link);
    // A link names a .setlist file; a file renamed by hand to another kind keeps the link it had.
    else if (place?.kind === 'active' && remote.setlists?.[link.id] && /\.setlist$/i.test(entry.path))
      remote.setlists[link.id] = {...remote.setlists[link.id], songbookId: place.book.id, path: entry.path};
  }
}

/**
 * Setlister slettet på enheten (#167): setlisten får slettemerke i biblioteket før det skrives, med
 * filen og sangboken den var koblet til, og koblingen går ut. Filen flyttes til sangbokens Deleted
 * etter skrivingen (trashSetlists). En setliste som aldri ble lastet opp, etterlater ingenting: en
 * reservert sti er setlistens fil bare når svaret på første opplasting gikk tapt. En fil biblioteket
 * har koblet til en annen setliste, er ikke denne setlistens og får ikke merket.
 */
export async function markDeletedSetlists(s: SyncSession, remote: Manifest) {
  if (!s.state.remote) return;
  const records = s.state.setlists ?? {},
    local = new Set(s.snapshot.setlists.map(setlist => setlist.id));
  let changed = false;
  for (const [id, record] of Object.entries(records)) {
    if (local.has(id) || remote.deletedSetlists?.[id]) continue;
    if (!record.fileId) {
      const existing = await s.step(() => (s.files.inspectFile ?? s.files.read)(record.path));
      if (existing && readFile(existing.text)?.id === id && inPrivate(s, remote, existing.path)) {
        record.fileId = existing.id;
        record.rev = existing.rev;
      } else {
        delete records[id];
        dropConflict(s, id);
        changed = true;
        continue;
      }
    }
    const fileId = record.fileId;
    if (Object.values(remote.setlists ?? {}).some(link => link.fileId === fileId && link.id !== id)) {
      delete records[id];
      dropConflict(s, id);
      changed = true;
      continue;
    }
    const link = remote.setlists?.[id] ?? s.state.manifest.setlists?.[id] ?? setlistLinks(s, remote.books)[id],
      songbookId = link?.songbookId ?? record.base?.songbookId;
    (remote.deletedSetlists ??= {})[id] = {id, fileId, ...(songbookId ? {songbookId} : {})};
    if (remote.setlists) delete remote.setlists[id];
    changed = true;
  }
  if (changed) await s.save();
}

/** Filen ligger direkte i en sangboks Deleted-mappe. */
const trashed = (path: string) => /^\/Songbooks\/[^/]+\/Deleted\/[^/]+$/i.test(path);

/**
 * Kvitterer på slettemerket når filen er funnet i en sangboks Deleted (#167). Etter kvitteringen
 * flyttes filen aldri igjen: en fil brukeren legger tilbake for hånd, kommer tilbake som setliste.
 * Svarer om biblioteket er endret.
 */
export function confirmTrashed(s: SyncSession, library: Manifest) {
  let changed = false;
  for (const mark of Object.values(library.deletedSetlists ?? {})) {
    const entry = mark.fileId && !mark.trashed ? s.index.find(mark.fileId) : undefined;
    if (entry && !entry.folder && trashed(entry.path)) {
      mark.trashed = true;
      changed = true;
    }
  }
  return changed;
}

/**
 * Flytter filene til setlister med slettemerke til Deleted i sangboken filen ligger i (#167), gjennom
 * køen med Dropbox-ID og mål relativt til mappens ID; slettemerket godkjenner flyttingen. Gjelder
 * filer direkte i en aktiv sangboks Private, på hvilken som helst enhet, så en avbrutt sletting
 * fullføres av neste synk. Innholdet kontrolleres ikke (TV-4): slettingen vinner, og det som lå i
 * Dropbox, ligger i Deleted. Et navn som er tatt, gir ` (2)`, ` (3)` osv. Posten til en setliste
 * slettet her går når filen ikke lenger ligger i en sangboks Private. Svarer om biblioteket har fått
 * kvittering for en flytting.
 */
export async function trashSetlists(s: SyncSession, merged: Manifest) {
  const moves: MoveEntry[] = [],
    planned = new Set<string>();
  for (const mark of Object.values(merged.deletedSetlists ?? {})) {
    if (!mark.fileId || mark.trashed) continue;
    const entry = s.index.find(mark.fileId),
      place = entry && !entry.folder ? placement(s, merged, entry.path) : undefined;
    if (!entry || place?.kind !== 'active' || !place.book.path) continue;
    const folder = `${place.book.path}/Deleted`,
      folderId = s.index.find(folder)?.id ?? (await s.folder(folder)).id,
      first = `${folder}/${entry.path.split('/').at(-1)}`;
    let path: string | undefined;
    for (let n = 1; n <= 999 && !path; n++) {
      const candidate = numberedPath(first, n);
      if (!s.index.find(candidate) && !planned.has(pathKey(candidate))) path = candidate;
    }
    if (!path) continue;
    planned.add(pathKey(path));
    moves.push({
      key: 'trash:' + mark.fileId,
      from: mark.fileId,
      fileId: mark.fileId,
      to: path,
      toReference: `${folderId}/${path.split('/').at(-1)}`,
      trash: true,
    });
  }
  if (moves.length) await s.namespace.move(moves);
  const records = s.state.setlists ?? {};
  let changed = false;
  for (const [id, record] of Object.entries(records)) {
    if (!merged.deletedSetlists?.[id] || s.snapshot.setlists.some(setlist => setlist.id === id)) continue;
    const entry = record.fileId ? s.index.find(record.fileId) : undefined;
    if (entry && !entry.folder && inPrivate(s, merged, entry.path)) continue;
    delete records[id];
    dropConflict(s, id);
    changed = true;
  }
  if (changed) await s.save();
  return confirmTrashed(s, merged);
}

/**
 * Laster opp nye og endrede setlister, og planlegger hver setliste med fil (prepareSetlist): ved
 * Synkroniser hentes også en endring fra Dropbox (#166). En setliste med slettemerke eller med en
 * kobling enheten ikke har tatt inn, får ingen ny fil (#172). Svarer false når en setliste holdes
 * tilbake: sangboken finnes ikke i Dropbox ennå, filen ligger ikke i setlistens sangbok, filen er
 * endret i Dropbox og venter på Synkroniser, eller setlisten er i konflikt (#165).
 */
export async function uploadSetlists(s: SyncSession, merged: Manifest, manual: boolean) {
  let complete = true;
  const records = (s.state.setlists ??= {});
  for (const setlist of s.snapshot.setlists) {
    // A setlist with a deletion mark is never uploaded again (#172); Synkroniser removes it.
    if (merged.deletedSetlists?.[setlist.id]) continue;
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
    // A setlist with a link gets no new file: a linked file is taken in at Synkroniser (#166), and a
    // file that is gone gives a deletion mark (#172).
    if (!record?.fileId && merged.setlists?.[setlist.id]) {
      complete = false;
      continue;
    }
    if (!record?.fileId) {
      const created = await createFile(s, setlist, folder);
      if (!created) {
        complete = false;
        continue;
      }
      // A new file has nothing to be in conflict with.
      dropConflict(s, setlist.id);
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
    // Without a base (first connection), the plan compares the content here and in the file.
    if (
      (record.base && record.base.songbookId !== content.songbookId) ||
      !current ||
      activeBook(s, merged, current.path) !== content.songbookId
    ) {
      complete = false;
      continue;
    }
    complete =
      (await prepareSetlist(s, merged, setlist, {...record, fileId: record.fileId!}, current, manual)) && complete;
  }
  return complete;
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

/**
 * Setlistefilene direkte i en aktiv sangboks Private som enheten ikke har en post for, og som
 * Synkroniser skal lese: en fil uten kobling i biblioteket, og en fil koblet til en setliste enheten
 * ikke har fil for. En fil som er lest og ikke tatt inn, leses ikke igjen før den endres. Svarer med
 * filen og ID-en koblingen gir den.
 */
export function newFiles(s: SyncSession, library: Manifest) {
  const records = s.state.setlists ?? {},
    known = new Set(Object.values(records).flatMap(record => (record.fileId ? [record.fileId] : []))),
    ignored = s.state.ignoredSetlistFiles ?? {},
    linked = new Map(Object.values(library.setlists ?? {}).map(link => [link.fileId, link.id])),
    // A file with a deletion mark is on its way to Deleted, and never a new setlist. After the receipt,
    // a file put back by hand is (#167).
    marked = new Set(
      Object.values(library.deletedSetlists ?? {}).flatMap(mark => (mark.fileId && !mark.trashed ? [mark.fileId] : [])),
    ),
    local = new Set(s.snapshot.setlists.map(setlist => setlist.id)),
    // The path reserved for the first upload of a setlist deleted here: markDeletedSetlists looks at it.
    reserved = new Set(
      Object.entries(records).flatMap(([id, record]) =>
        !record.fileId && !local.has(id) ? [pathKey(record.path)] : [],
      ),
    );
  return Object.values(s.state.remote?.entries ?? {}).flatMap((entry): {entry: RemoteEntry; id?: string}[] => {
    if (
      entry.folder ||
      !entry.id ||
      !entry.rev ||
      !/\.setlist$/i.test(entry.path) ||
      known.has(entry.id) ||
      marked.has(entry.id) ||
      ignored[entry.id] === entry.rev ||
      !activeBook(s, library, entry.path)
    )
      return [];
    const id = linked.get(entry.id);
    if (id === undefined) return reserved.has(pathKey(entry.path)) ? [] : [{entry, id}];
    // A linked setlist with a record here is deleted here, or has its own file, unless it waits for one.
    const record = records[id];
    return !record || (local.has(id) && !record.fileId) ? [{entry, id}] : [];
  });
}

/**
 * Som for sanger: har biblioteket alt koblet filen til en annen setliste-ID enn den enheten ga den, og
 * er enhetens ID ikke skrevet til biblioteket ennå (en avbrutt kjøring), tar setlisten bibliotekets ID.
 * Har enheten alt en setliste med den ID-en, står posten, og flettingen stopper som før.
 */
export async function adoptSetlistIds(s: SyncSession, library: Manifest) {
  const records = s.state.setlists ?? {},
    renamed: Setlist[] = [],
    deleteSetlists: string[] = [];
  let changed = false;
  for (const [id, record] of Object.entries(records)) {
    if (!record.fileId || s.state.manifest.setlists?.[id]) continue;
    const winner = Object.values(library.setlists ?? {}).find(link => link.fileId === record.fileId && link.id !== id);
    if (!winner || records[winner.id] || s.snapshot.setlists.some(setlist => setlist.id === winner.id)) continue;
    records[winner.id] = record;
    delete records[id];
    dropConflict(s, id);
    changed = true;
    const local = s.snapshot.setlists.find(setlist => setlist.id === id);
    if (!local) continue;
    const setlist = {...local, id: winner.id};
    s.snapshot.setlists = s.snapshot.setlists.map(other => (other.id === id ? setlist : other));
    renamed.push(setlist);
    deleteSetlists.push(id);
  }
  if (changed) await s.save(renamed.length ? {setlists: renamed, deleteSetlists} : {});
}

/** Husker at filen er lest og ikke tatt inn, til den endres. */
function ignore(s: SyncSession, fileId: string, rev: string) {
  (s.state.ignoredSetlistFiles ??= {})[fileId] = rev;
}

/**
 * Synkroniser: tar inn setlistefilene enheten ikke har en post for (#166), som sangenes oppdaging av
 * nye filer. En fil med kobling i biblioteket er setlisten koblingen sier. En fil uten kobling får
 * ID-en i filen når den er ledig (ingen kobling eller slettemerke har den, og den har en sang-IDs
 * form), ellers en ny; en kopi av en fil blir altså en egen setliste. Har enheten setlisten uten fil
 * (første tilkobling), blir filen dens fil, og planen i uploadSetlists sammenligner innholdet: ulikt
 * innhold uten grunnlag er en konflikt. Ellers hentes setlisten. En fil som ikke er en setliste,
 * leses én gang per versjon. Filen skrives ikke om for å bytte ID-en i den.
 */
export async function discoverSetlists(s: SyncSession, merged: Manifest) {
  const records = (s.state.setlists ??= {}),
    local = (id: string) => s.snapshot.setlists.find(setlist => setlist.id === id);
  const files = newFiles(s, merged).sort((a, b) => (pathKey(a.entry.path) < pathKey(b.entry.path) ? -1 : 1));
  const read = new Map<string, FileValue | null>();
  await s.parallel(files, async ({entry}) => {
    read.set(entry.id!, await s.step(() => s.files.read(entry.id!)));
  });
  // Files no longer in Dropbox are forgotten.
  for (const fileId of Object.keys(s.state.ignoredSetlistFiles ?? {}))
    if (!s.index.find(fileId)) delete s.state.ignoredSetlistFiles![fileId];
  const taken = (id: string) =>
    !validId(id) ||
    Boolean(
      merged.setlists?.[id] || merged.deletedSetlists?.[id] || (records[id] && (records[id].fileId || !local(id))),
    );
  const fetched: Setlist[] = [];
  for (const {entry, id: linked} of files) {
    const value = read.get(entry.id!),
      file = value && readFile(value.text);
    if (value && !file) ignore(s, value.id, value.rev);
    const songbookId = value && activeBook(s, merged, value.path);
    if (!value || !file || !songbookId) continue;
    const id = linked ?? (taken(file.id) ? crypto.randomUUID() : file.id),
      content = setlistContent({...file, songbookId}),
      record = records[id],
      here = local(id);
    if (here) {
      // The file at the path reserved for the first upload is our own write whose answer was lost.
      // Otherwise the same content is the base.
      const ownWrite = Boolean(record && pathKey(record.path) === pathKey(value.path));
      const base = ownWrite || same(setlistContent(here), content) ? content : undefined;
      records[id] = {path: value.path, fileId: value.id, rev: value.rev, ...(base ? {base} : {})};
      continue;
    }
    const {version: _, ...rest} = file,
      setlist = {...rest, id, songbookId};
    records[id] = {path: value.path, fileId: value.id, rev: value.rev, base: content};
    s.snapshot.setlists.push(setlist);
    fetched.push(setlist);
  }
  await s.save(fetched.length ? {setlists: fetched} : {});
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
 * Synkroniser: en setliste med slettemerke fjernes, også når den er endret her (#172). Setlister i en
 * sangbok som er slettet, får målboken. Svarer med endringene som lagres sammen med sangbøkene.
 */
export function followSetlists(s: SyncSession, merged: Manifest, targets: Map<string, string>) {
  const records = (s.state.setlists ??= {}),
    setlists: Setlist[] = [],
    deleteSetlists: string[] = [];
  for (const id of Object.keys(merged.deletedSetlists ?? {})) {
    delete records[id];
    dropConflict(s, id);
  }
  s.snapshot.setlists = s.snapshot.setlists.flatMap(local => {
    if (merged.deletedSetlists?.[local.id]) {
      deleteSetlists.push(local.id);
      return [];
    }
    const target = targets.get(local.songbookId);
    if (!target) return [local];
    const setlist = {...local, songbookId: target};
    setlists.push(setlist);
    return [setlist];
  });
  return {...(setlists.length ? {setlists} : {}), ...(deleteSetlists.length ? {deleteSetlists} : {})};
}

/**
 * Synkroniser: bokvalget følger filen (#172). Har koblingen til setlistens fil en annen aktiv sangbok,
 * flytter setlisten dit, med mindre den har byttet sangbok her siden siste opplasting. Kommer etter
 * hentingen, så en setliste som får filen sin ved første tilkobling, følger den i samme kjøring.
 */
export async function followLinks(s: SyncSession, merged: Manifest) {
  const records = s.state.setlists ?? {},
    setlists: Setlist[] = [];
  s.snapshot.setlists = s.snapshot.setlists.map(local => {
    const record = records[local.id],
      link = merged.setlists?.[local.id];
    if (
      !record?.fileId ||
      link?.fileId !== record.fileId ||
      link.songbookId === local.songbookId ||
      !active(merged, link.songbookId) ||
      local.songbookId !== (record.base?.songbookId ?? local.songbookId)
    )
      return local;
    records[local.id] = {
      ...record,
      path: link.path,
      base: record.base && {...record.base, songbookId: link.songbookId},
    };
    const setlist = {...local, songbookId: link.songbookId};
    setlists.push(setlist);
    return setlist;
  });
  if (setlists.length) await s.save({setlists});
}
