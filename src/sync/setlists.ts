import type {Setlist} from '../domain/setlist.ts';
import type {FileValue} from '../core/sync-model.ts';
import {failureCodes, SyncFailure} from '../core/failure.ts';
import {same} from './model.ts';
import {pathKey} from './remote.ts';
import {numberedPath, setlistFilename} from './filenames.ts';
import type {Manifest, SetlistContent, SetlistRecord} from './state.ts';
import type {SyncSession} from './session.ts';

/**
 * Opplasting av setlister til sangbokens Private-mappe (#125). Hver setliste er én fil,
 * `<navn>.setlist`, med sangene referert med sky-ID. Filnavnet settes når filen lages; navnet inne
 * i filen gjelder. En fil som er endret i Dropbox siden siste opplasting, overskrives aldri.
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

/** Setlisten i en fil, eller undefined når filen ikke er en setlistefil. */
function readFile(text: string): SetlistFile | undefined {
  try {
    const value = JSON.parse(text) as Partial<SetlistFile>;
    return value?.version === 1 && typeof value.id === 'string' && Array.isArray(value.items)
      ? (value as SetlistFile)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Setlister som skal lastes opp. Slettede setlister hører til sletting (#148). */
export function setlistsChanged(s: SyncSession) {
  return s.snapshot.setlists.some(
    setlist =>
      !s.state.manifest.books[setlist.songbookId]?.deleted &&
      !same(s.state.setlists?.[setlist.id]?.base, setlistContent(setlist)),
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
 * ikke i Dropbox ennå, setlisten er flyttet til en annen sangbok (#148), eller filen er endret i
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
