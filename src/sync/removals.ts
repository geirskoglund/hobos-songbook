import {awaitsChoice} from './model.ts';
import type {BookLink, MoveEntry} from '../core/sync-model.ts';
import type {DeletedBookConflict, Manifest, Resolution} from './state.ts';
import {pathKey} from './remote.ts';
import type {SyncSession} from './session.ts';
import {isBookPath} from '../core/paths.ts';
import {fileKind, fileKinds, type FileKind, type FileLink} from './kinds.ts';
import {numberedPath} from './filenames.ts';
/** Hvor en sang- eller setlistefil ligger, sett fra appen. */
export type FilePlacement =
  | {kind: 'active'; book: BookLink; area: 'Private' | 'Shared' | 'Import'}
  | {kind: 'deleted'; book: BookLink}
  | {kind: 'removed'}
  | {kind: 'unknown'};
/**
 * Plasseringsregelen: en sangfil eller setlistefil i en sangboks område hører til den boken,
 * aktiv eller slettet. Utenfor en sangbok, i `Originals` eller i bokens `Deleted` er filen tatt ut
 * av appen. Alt annet under `/Songbooks/` er et ukjent sted. En aktiv bok går foran en slettet bok
 * med samme sti.
 */
export function filePlacement(path: string, books: BookLink[]): FilePlacement {
  if (!/^\/Songbooks\/[^/]+\//i.test(path) || /^\/Songbooks\/[^/]+\/(?:Originals|Deleted)\//i.test(path))
    return {kind: 'removed'};
  const location = fileKinds.map(kind => kind.locate(path)).find(Boolean);
  if (!location) return {kind: 'unknown'};
  const owners = books.filter(book => book.path && pathKey(book.path) === pathKey(location.bookPath)),
    active = owners.find(book => !book.deleted),
    deleted = owners.find(book => book.deleted);
  if (active) return {kind: 'active', book: active, area: location.area};
  if (deleted) return {kind: 'deleted', book: deleted};
  return {kind: 'unknown'};
}
/**
 * Slettemerket for en sang eller setliste, med filen og sangboken koblingen hadde. Koblingen går ut.
 * Et merke plasseringsregelen setter (`trashed`), har kvittering med en gang: filen er alt borte eller
 * tatt ut av appen, så appen flytter den ikke, og en fil brukeren legger tilbake, kommer tilbake.
 */
export function markDeleted(
  kind: FileKind,
  remote: Manifest,
  link: {id: string; songbookId?: string; fileId?: string},
  trashed = false,
) {
  (remote[kind.deletedField] ??= {})[link.id] = {
    id: link.id,
    ...(link.fileId ? {fileId: link.fileId} : {}),
    ...(link.songbookId ? {songbookId: link.songbookId} : {}),
    ...(trashed ? {trashed: true as const} : {}),
  };
  delete kind.links(remote)[link.id];
}
/**
 * Plasseringen av filen avgjør, likt for sanger og setlister (#172). En fil som er borte, eller tatt
 * ut av appen (utenfor sangbøkene, i Originals eller i en Deleted-mappe), gir slettemerke, også når
 * elementet er endret på enheten. En fil av filtypen i en sangboks område gir koblingen den boken og
 * stien, også i en slettet sangbok: koblingen følger målboken, eller venter (#173). En fil et annet
 * sted under Songbooks holdes tilbake (HENG-02). Koblingene enheten kjenner, er de i biblioteket, de
 * bekreftede og filene enheten har skrevet, med mindre biblioteket har koblet filen til en annen ID.
 */
export async function inspectRemovals(s: SyncSession, remote: Manifest) {
  s.state.held = {};
  const knownBooks = {...s.state.manifest.books, ...s.state.folders, ...remote.books};
  for (const book of Object.values(knownBooks)) {
    if (remote.books[book.id]?.deleted || book.deleted) {
      remote.books[book.id] ??= {...book, deleted: true};
      s.state.folders[book.id] = {...remote.books[book.id]};
      continue;
    }
    if (!book.folderId || book.deleted) continue;
    const current = await s.step(() => s.files.locateFolder(book.folderId!));
    if (!current || !isBookPath(current.path)) {
      remote.books[book.id] = {...book, deleted: true};
      s.state.folders[book.id] = {...remote.books[book.id]};
    } else {
      knownBooks[book.id] = {...book, path: current.path};
      remote.books[book.id] ??= {...book};
    }
  }
  const books = Object.values(knownBooks).map(book =>
    remote.books[book.id]?.deleted ? {...book, deleted: true} : book,
  );
  for (const kind of fileKinds) {
    const links: Record<string, FileLink> = (remote[kind.field] ??= {}),
      linked = new Map(Object.values(links).map(link => [link.fileId, link.id]));
    const confirmed = Object.values(kind.reservations(s.state)).filter(link => link.fileId);
    const own = [...Object.values(kind.links(s.state.manifest)), ...confirmed].filter(
      link => links[link.id] || !link.fileId || !linked.has(link.fileId) || linked.get(link.fileId) === link.id,
    );
    const known: Record<string, Omit<FileLink, 'songbookId'> & {songbookId?: string}> = {
      ...Object.fromEntries(own.map(link => [link.id, link])),
      ...links,
    };
    for (const link of Object.values(known)) {
      if (remote[kind.deletedField]?.[link.id]) {
        delete links[link.id];
        continue;
      }
      const entry = s.state.remote ? s.index.find(link.fileId ?? link.path) : undefined;
      // A reservation names no book: the book is the one its path lies in.
      const reserved = filePlacement(link.path, books),
        songbookId =
          link.songbookId ?? (reserved.kind === 'active' || reserved.kind === 'deleted' ? reserved.book.id : undefined);
      if (s.state.remote && !entry) {
        markDeleted(kind, remote, {...link, songbookId}, true);
        continue;
      }
      if (!entry || entry.folder) continue;
      const place = filePlacement(entry.path, books);
      if (place.kind === 'active' && kind.isFile(entry.path)) {
        // A manually relocated initial upload is still waiting for its
        // private first-upload receipt and sidecar. It has no active link yet.
        if (
          place.area === 'Shared' &&
          !kind.links(s.state.manifest)[link.id] &&
          !(s.state.library && kind.links(s.state.library.value)[link.id])
        )
          s.state.held[kind.itemKey(link.id)] = true;
        else links[link.id] = {...link, songbookId: place.book.id, path: entry.path};
      }
      // A file in a deleted songbook keeps its link: it follows the target, or waits (#173).
      else if (place.kind === 'deleted' && kind.isFile(entry.path))
        links[link.id] = {...link, songbookId: place.book.id, path: entry.path};
      else if (place.kind === 'removed') markDeleted(kind, remote, {...link, songbookId}, true);
      else s.state.held[kind.itemKey(link.id)] = true;
    }
  }
  // Items on the device in a deleted songbook follow its current target, or wait for the user's choice
  // (#169, #173): the deletion of a songbook never deletes them.
  // An item waiting for the user's choice stays on the device, and an item with a deletion mark goes:
  // their upload intents are dropped, for every file kind (#173, #177).
  const waiting = new Set(
    fileKinds.flatMap(kind =>
      kind
        .items(s.snapshot)
        .filter(item => awaitsChoice(remote, kind.links(remote)[item.id]?.songbookId ?? item.songbookId))
        .map(item => `${kind.field}:${item.id}`),
    ),
  );
  const dropped = (job: {field: FileKind['field']; songId: string}) =>
    Boolean(remote[fileKind(job.field).deletedField]?.[job.songId]) || waiting.has(`${job.field}:${job.songId}`);
  for (const kind of fileKinds) {
    const discarded = Object.values(s.state.uploads ?? {})
      .filter(job => job.field === kind.field && job.creation && dropped(job))
      .map(job => job.songId);
    if (discarded.length) await s.uploads.discardMany(kind.field, [...new Set(discarded)]);
  }
  for (const [key, job] of Object.entries(s.state.uploads ?? {})) if (dropped(job)) delete s.state.uploads![key];
}
/**
 * Innhold i en sangbok som er slettet uten gjeldende målbok, venter på brukerens valg (#173): én post
 * per sangbok i konfliktlisten, med sangene og setlistene som står i boken: koblingene i det flettede
 * biblioteket og elementene på enheten, likt for begge filtyper. Posten følger innholdet, og går når
 * boken får gjeldende målbok eller ikke har innhold.
 */
export function awaitChoices(s: SyncSession, merged: Manifest) {
  const posts = new Map<string, DeletedBookConflict>();
  const noFiles = () =>
    Object.fromEntries(fileKinds.map(kind => [kind.field, [] as string[]])) as Record<FileKind['field'], string[]>;
  const add = (field: FileKind['field'], id: string, bookId: string) => {
    if (!awaitsChoice(merged, bookId)) return;
    let post = posts.get(bookId);
    if (!post) {
      post = {kind: 'deleted-book', songbookId: bookId, name: merged.books[bookId].name, ...noFiles()};
      posts.set(bookId, post);
    }
    if (!post[field].includes(id)) post[field].push(id);
  };
  for (const kind of fileKinds) {
    const links = kind.links(merged);
    for (const link of Object.values(links)) add(kind.field, link.id, link.songbookId);
    for (const item of kind.items(s.snapshot))
      if (!merged[kind.deletedField]?.[item.id])
        add(kind.field, item.id, links[item.id]?.songbookId ?? item.songbookId);
  }
  for (const post of posts.values()) for (const kind of fileKinds) post[kind.field].sort();
  s.state.conflicts = [...s.state.conflicts.filter(conflict => conflict.kind !== 'deleted-book'), ...posts.values()];
}
/**
 * Svaret på spørsmålet om innhold i en slettet sangbok (#170), tatt inn i det fjerne biblioteket før
 * flettingen. En sangbok lagres som bokens målbok, og innholdet følger den som annet innhold i en
 * slettet sangbok med målbok. Sletting gir slettemerke til sangene og setlistene dialogen viste og
 * som fortsatt står i boken; filene flyttes til bokens Deleted etter skrivingen (trashFiles).
 */
export async function answerChoice(
  s: SyncSession,
  remote: Manifest,
  {conflict, choice}: Extract<Resolution, {conflict: DeletedBookConflict}>,
) {
  const id = conflict.songbookId,
    book = remote.books[id];
  // The answer that reached Dropbox first applies: a book with a current target has its answer.
  if (!book || !awaitsChoice(remote, id)) return;
  if (choice !== 'delete') {
    book.target = s.identities.wireId('books', choice.songbookId);
    return;
  }
  // Content that never reached the library, in the book, with IDs the dialog showed: it leaves
  // nothing behind and is removed on the device now. Uploaded content gets a deletion mark and is
  // removed on the device as other deleted content, after the library is written.
  const removed = fileKinds.map(kind => {
    const ids = conflict[kind.field],
      links = kind.links(remote);
    const local = kind
      .items(s.snapshot)
      .filter(item => ids.includes(item.id) && item.songbookId === id && !links[item.id])
      .map(item => item.id);
    for (const itemId of ids) {
      const link = links[itemId];
      if (link?.songbookId === id) markDeleted(kind, remote, link);
    }
    return {kind, local};
  });
  if (!removed.some(({local}) => local.length)) return;
  const snapshot = s.snapshot as unknown as Record<FileKind['field'], {id: string}[]>;
  for (const {kind, local} of removed)
    snapshot[kind.field] = snapshot[kind.field].filter(item => !local.includes(item.id));
  await s.save(Object.fromEntries(removed.map(({kind, local}) => [kind.removeField, local])));
}
/** Sangbøkene med mappene slik de heter i Dropbox nå. */
const currentBooks = (s: SyncSession, library: Manifest) =>
  Object.values(library.books).flatMap(book =>
    book.folderId ? [{...book, path: s.index.find(book.folderId)?.path ?? book.path}] : [],
  );
/**
 * Glemmer elementet på enheten, likt for alle filtyper: filen det reserverte, grunnlaget, konfliktposten
 * og valget i konfliktdialogen, og det bare sanger har (F1 c).
 */
function forget(s: SyncSession, kind: FileKind, id: string) {
  delete kind.reservations(s.state)[id];
  delete kind.bases(s.state)[id];
  delete s.state.held?.[kind.itemKey(id)];
  for (const key of kind.decisions(id)) delete s.state.decisions[key];
  s.state.conflicts = s.state.conflicts.filter(conflict => kind.conflict(conflict) !== id);
  kind.forgetDeleted?.(s.state, id);
}
/**
 * Sanger og setlister slettet på enheten (#167, #179), likt for alle filtyper: et element i
 * slettejournalen som enheten har reservert en fil for, får slettemerke i biblioteket før det skrives,
 * med filen og sangboken det var koblet til, og koblingen går ut. Bare journalen sier at brukeren har
 * slettet noe: en kobling uten innhold på enheten (ikke hentet ennå) er ingen sletting. Et element som
 * aldri ble lastet opp, etterlater ingenting: køen forkaster opplastingen og filen i mellomlageret
 * (#177); et tapt svar er alt tatt fra journalen. En fil biblioteket har koblet til et annet element, er
 * ikke dette elementets og får ikke merket.
 */
export async function markDeletedHere(s: SyncSession, remote: Manifest) {
  if (!s.state.remote) return;
  let changed = false;
  for (const kind of fileKinds) {
    const here = new Set(kind.items(s.snapshot).map(item => item.id));
    for (const id of s.snapshot.journal.deleted?.[kind.field] ?? []) {
      if (here.has(id) || remote[kind.deletedField]?.[id] || !kind.reservations(s.state)[id]) continue;
      // Never uploaded: the upload is discarded with its staged file (#177). A file the queue finds
      // placed after all is the item's file, and gets the mark.
      if (!kind.reservations(s.state)[id].fileId) {
        if (await s.uploads.discard(kind.field, id)) {
          for (const [key, job] of Object.entries(s.state.uploads ?? {}))
            if (job.field === kind.field && job.songId === id) delete s.state.uploads![key];
          forget(s, kind, id);
          changed = true;
          continue;
        }
        if (!kind.reservations(s.state)[id]?.fileId) continue;
      }
      const reservation = kind.reservations(s.state)[id],
        fileId = reservation.fileId!;
      if (Object.values(kind.links(remote)).some(link => link.fileId === fileId && link.id !== id)) {
        forget(s, kind, id);
        changed = true;
        continue;
      }
      const place = filePlacement(reservation.path, currentBooks(s, remote)),
        songbookId =
          (kind.links(remote)[id] ?? kind.links(s.state.manifest)[id])?.songbookId ??
          (place.kind === 'active' || place.kind === 'deleted'
            ? place.book.id
            : kind.reserved(s.state)[id]?.songbookId);
      markDeleted(kind, remote, {id, fileId, songbookId});
      changed = true;
    }
  }
  if (changed) await s.save();
}
/**
 * Synkroniser: sanger og setlister med slettemerke fjernes på enheten, også når de er endret her
 * (#172), likt for alle filtyper (#179). Svarer med endringene som lagres sammen med sangbøkene.
 */
export function removeDeleted(s: SyncSession, merged: Manifest) {
  const changes: Partial<Record<FileKind['removeField'], string[]>> = {},
    snapshot = s.snapshot as unknown as Record<FileKind['field'], {id: string}[]>;
  for (const kind of fileKinds) {
    const removed = Object.keys(merged[kind.deletedField] ?? {});
    for (const id of removed) forget(s, kind, id);
    snapshot[kind.field] = snapshot[kind.field].filter(item => !merged[kind.deletedField]?.[item.id]);
    changes[kind.removeField] = removed;
  }
  return changes;
}
/** En fil direkte i Private eller Shared i en sangbok, med bokmappens sti. */
const trashable = /^(\/Songbooks\/[^/]+)\/(?:Private|Shared)\/[^/]+$/i;
/**
 * Sangboken filen til et slettemerke ligger i når appen skal flytte den til bokens Deleted, likt for
 * alle filtyper (#179): en fil direkte i Private eller Shared i en sangbok, aktiv eller slettet. En
 * importert kopi flyttes aldri. En aktiv bok går foran en slettet bok med samme sti.
 */
function trashSource(s: SyncSession, library: Manifest, path: string) {
  const match = trashable.exec(path);
  if (!match) return undefined;
  const owners = currentBooks(s, library).filter(book => book.path && pathKey(book.path) === pathKey(match[1]));
  return owners.find(book => !book.deleted) ?? owners.find(book => book.deleted);
}
/** Filen ligger direkte i en sangboks Deleted-mappe. */
const trashed = (path: string) => /^\/Songbooks\/[^/]+\/Deleted\/[^/]+$/i.test(path);
/**
 * Kvitterer på slettemerket når filen er funnet i en sangboks Deleted (#167), likt for alle filtyper.
 * Etter kvitteringen flyttes filen aldri igjen: en fil brukeren legger tilbake for hånd, kommer tilbake
 * som et nytt element. Svarer om biblioteket er endret.
 */
export function confirmTrashed(s: SyncSession, library: Manifest) {
  let changed = false;
  for (const mark of fileKinds.flatMap(kind => Object.values(library[kind.deletedField] ?? {}))) {
    const entry = mark.fileId && !mark.trashed ? s.index.find(mark.fileId) : undefined;
    if (entry && !entry.folder && trashed(entry.path)) {
      mark.trashed = true;
      changed = true;
    }
  }
  return changed;
}
/**
 * Flytter filene med slettemerke til Deleted i sangboken filen ligger i (#167, #179), likt for alle
 * filtyper, gjennom køen med Dropbox-ID og mål relativt til mappens ID; slettemerket godkjenner
 * flyttingen. Gjelder en fil direkte i Private eller Shared i en sangbok, også en slettet sangbok før
 * arkiveringen (#170), på hvilken som helst enhet, så en avbrutt sletting fullføres av neste synk. En
 * importert kopi flyttes aldri, og heller ikke en fil biblioteket har koblet til et levende element
 * (#170 8). Innholdet kontrolleres ikke (TV-4): slettingen vinner, og det som lå i Dropbox, ligger i
 * Deleted. Et navn som er tatt, gir ` (2)`, ` (3)` osv. Et element slettet her glemmes på enheten når
 * filen ikke lenger ligger der den ville blitt flyttet fra. Svarer om biblioteket har fått kvittering
 * for en flytting; kvitteringen skrives sammen med arkiv og navnebytte.
 */
export async function trashFiles(s: SyncSession, merged: Manifest) {
  const moves: MoveEntry[] = [],
    planned = new Set<string>();
  // A file the library links to a living item is not the mark's (#170 8): an old mark keeps the file ID
  // when the file is put back by hand.
  const linked = new Set(fileKinds.flatMap(kind => Object.values(kind.links(merged)).map(link => link.fileId)));
  for (const mark of fileKinds.flatMap(kind => Object.values(merged[kind.deletedField] ?? {}))) {
    if (!mark.fileId || mark.trashed || linked.has(mark.fileId)) continue;
    const entry = s.index.find(mark.fileId),
      book = entry && !entry.folder ? trashSource(s, merged, entry.path) : undefined;
    if (!entry || !book?.path) continue;
    const folder = `${book.path}/Deleted`,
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
  let changed = false;
  for (const kind of fileKinds) {
    const here = new Set(kind.items(s.snapshot).map(item => item.id));
    for (const [id, reservation] of Object.entries(kind.reservations(s.state))) {
      if (!merged[kind.deletedField]?.[id] || here.has(id)) continue;
      const entry = reservation.fileId ? s.index.find(reservation.fileId) : undefined;
      if (entry && !entry.folder && trashSource(s, merged, entry.path)) continue;
      forget(s, kind, id);
      changed = true;
    }
  }
  if (changed) await s.save();
  return confirmTrashed(s, merged);
}
