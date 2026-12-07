import {awaitsChoice, songLocation} from './model.ts';
import type {BookLink, SongLink} from '../core/sync-model.ts';
import type {DeletedBookConflict, Manifest} from './state.ts';
import {pathKey} from './remote.ts';
import type {SyncSession} from './session.ts';
import {isBookPath} from '../core/paths.ts';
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
  const setlist = /^(\/Songbooks\/[^/]+)\/Private\/[^/]+\.setlist$/i.exec(path),
    location = songLocation(path) ?? (setlist ? {bookPath: setlist[1], area: 'Private' as const} : undefined);
  if (!location) return {kind: 'unknown'};
  const owners = books.filter(book => book.path && pathKey(book.path) === pathKey(location.bookPath)),
    active = owners.find(book => !book.deleted),
    deleted = owners.find(book => book.deleted);
  if (active) return {kind: 'active', book: active, area: location.area};
  if (deleted) return {kind: 'deleted', book: deleted};
  return {kind: 'unknown'};
}
export function deleteSong(remote: Manifest, link: SongLink) {
  (remote.deletedSongs ??= {})[link.id] = {
    id: link.id,
    ...(link.fileId ? {fileId: link.fileId} : {}),
    songbookId: link.songbookId,
  };
  delete remote.songs[link.id];
}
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
  const confirmed = Object.fromEntries(
    Object.values(s.state.reservations)
      .filter(link => link.fileId)
      .map(link => [link.id, link]),
  );
  const knownSongs = {...s.state.manifest.songs, ...confirmed, ...remote.songs};
  const books = Object.values(knownBooks).map(book =>
    remote.books[book.id]?.deleted ? {...book, deleted: true} : book,
  );
  for (const link of Object.values(knownSongs)) {
    if (remote.deletedSongs?.[link.id]) {
      delete remote.songs[link.id];
      continue;
    }
    const entry = s.state.remote ? s.index.find(link.fileId ?? link.path) : undefined;
    if (s.state.remote && !entry) {
      deleteSong(remote, link);
      continue;
    }
    if (entry && !entry.folder) {
      const place = filePlacement(entry.path, books);
      // A song file renamed to another kind of file by hand is no song placement.
      if (place.kind === 'active' && songLocation(entry.path)) {
        // A manually relocated initial upload is still waiting for its
        // private first-upload receipt and sidecar. It has no active link yet.
        if (place.area === 'Shared' && !s.state.manifest.songs[link.id] && !s.state.library?.value.songs[link.id])
          s.state.held[link.id] = true;
        else remote.songs[link.id] = {...link, songbookId: place.book.id, path: entry.path};
      }
      // A file in a deleted songbook keeps its link: it follows the target, or waits (#173).
      else if (place.kind === 'deleted' && songLocation(entry.path))
        remote.songs[link.id] = {...link, songbookId: place.book.id, path: entry.path};
      else if (place.kind === 'removed') deleteSong(remote, link);
      else s.state.held[link.id] = true;
    } else if (remote.books[link.songbookId]?.deleted) deleteSong(remote, link);
  }
  // Songs on the device in a deleted songbook follow its current target, or wait for the user's choice
  // (#169, #173): the deletion of a songbook never deletes them.
  // A song waiting for the user's choice stays on the device, and its upload intents are dropped (#173).
  const waiting = new Set(
    s.snapshot.songs
      .filter(song => awaitsChoice(remote, remote.songs[song.id]?.songbookId ?? song.songbookId))
      .map(song => song.id),
  );
  const dropped = (id: string) => Boolean(remote.deletedSongs?.[id]) || waiting.has(id);
  const discarded = Object.values(s.state.uploads ?? {})
    .filter(job => job.creation && dropped(job.songId))
    .map(job => job.songId);
  if (discarded.length) await s.uploads.discardMany([...new Set(discarded)]);
  for (const [key, job] of Object.entries(s.state.uploads ?? {})) if (dropped(job.songId)) delete s.state.uploads![key];
}
/**
 * Innhold i en sangbok som er slettet uten gjeldende målbok, venter på brukerens valg (#173): én post
 * per sangbok i konfliktlisten, med sangene og setlistene i det flettede biblioteket og på enheten som
 * står i boken. Posten følger innholdet, og går når boken får gjeldende målbok eller ikke har innhold.
 */
export function awaitChoices(s: SyncSession, merged: Manifest) {
  const posts = new Map<string, DeletedBookConflict>();
  const add = (field: 'songs' | 'setlists', id: string, bookId: string) => {
    if (!awaitsChoice(merged, bookId)) return;
    let post = posts.get(bookId);
    if (!post) {
      post = {kind: 'deleted-book', songbookId: bookId, name: merged.books[bookId].name, songs: [], setlists: []};
      posts.set(bookId, post);
    }
    if (!post[field].includes(id)) post[field].push(id);
  };
  for (const link of Object.values(merged.songs)) add('songs', link.id, link.songbookId);
  for (const song of s.snapshot.songs)
    if (!merged.deletedSongs?.[song.id]) add('songs', song.id, merged.songs[song.id]?.songbookId ?? song.songbookId);
  for (const link of Object.values(merged.setlists ?? {})) add('setlists', link.id, link.songbookId);
  for (const setlist of s.snapshot.setlists)
    if (!merged.deletedSetlists?.[setlist.id])
      add('setlists', setlist.id, merged.setlists?.[setlist.id]?.songbookId ?? setlist.songbookId);
  for (const post of posts.values()) {
    post.songs.sort();
    post.setlists.sort();
  }
  s.state.conflicts = [...s.state.conflicts.filter(conflict => conflict.kind !== 'deleted-book'), ...posts.values()];
}
export function removedChanges(s: SyncSession, remote: Manifest) {
  const removed = Object.keys(remote.deletedSongs ?? {}),
    books = Object.values(remote.books)
      .filter(b => b.deleted)
      .map(b => b.id);
  for (const id of removed) {
    delete s.state.bases[id];
    delete s.state.reservations[id];
    delete s.state.reservations[`copy:${id}`];
    delete s.state.originals?.[id];
    delete s.state.held?.[id];
    delete s.state.decisions[`${id}:content`];
    delete s.state.decisions[`${id}:personal`];
  }
  s.state.conflicts = s.state.conflicts.filter(c => !('songId' in c) || !removed.includes(c.songId));
  return {deleteSongs: removed, deleteBooks: books};
}
