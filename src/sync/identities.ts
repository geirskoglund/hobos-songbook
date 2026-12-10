import type {Song, SongPersonal} from '../core/song.ts';
import type {SyncSnapshot, syncStorage} from './store.ts';
import type {Manifest} from './state.ts';
import {fileKinds, songKind, type FileKind} from './kinds.ts';
import {knownSongs, linkSongs, type ListedSong} from './setlist-links.ts';

const nameKey = (name: string) => name.normalize('NFC').toLocaleLowerCase('nb');
const filenameKey = (name: string) => name.normalize('NFC');
type Kind = 'books' | 'songs' | 'setlists';
type Changes = Parameters<ReturnType<typeof syncStorage>['commit']>[2];

/** Translate at the storage boundary; cloud IDs never replace existing local IDs. */
export function syncIdentities(source: SyncSnapshot) {
  const state = source.state;
  const emptySeed = () =>
    !source.songs.length &&
    source.songbooks.length === 1 &&
    source.songbooks[0].id === 'standard' &&
    source.songbooks[0].name === 'Standard' &&
    !source.journal.generation;
  const first = () => !state.joined && !state.lastManual;
  const wireId = (kind: Kind, id: string) => state.bindings?.[kind]?.[id] ?? id;
  function bind(kind: Kind, local: string, wire: string) {
    if (local === wire) return;
    ((state.bindings ??= {books: {}, songs: {}})[kind] ??= {})[local] = wire;
  }
  function localId(kind: Kind, wire: string) {
    const bindings = state.bindings?.[kind] ?? {},
      known = Object.keys(bindings).find(id => bindings[id] === wire);
    if (known) return known;
    if (bindings[wire] && bindings[wire] !== wire) {
      const id = crypto.randomUUID();
      bind(kind, id, wire);
      return id;
    }
    return wire;
  }
  // The songs this run has stored on the device or removed from it, by cloud ID (#131).
  const stored = new Map<string, Song>(),
    removed = new Set<string>();
  /**
   * Sangene hver rad i en mottatt setliste kobles til, som sky-ID (#131): blant sangene på enheten, også
   * dem kjøringen har lagret, og de importerte sangene som kommer nå.
   */
  function link(rows: ListedSong[]) {
    const songs = new Map<string, Song>();
    for (const song of source.songs) {
      const id = wireId('songs', song.id);
      songs.set(id, {...song, id, songbookId: wireId('books', song.songbookId)});
    }
    for (const [id, song] of stored) songs.set(id, song);
    return linkSongs(
      rows,
      knownSongs(state, songs.values(), id => removed.has(id)),
    );
  }
  function personal(value: SongPersonal, id: (id: string) => string): SongPersonal {
    const result = structuredClone(value);
    result.songId = id(value.songId);
    for (const annotation of Object.values(result.annotations ?? {}))
      annotation.anchor.songId = id(annotation.anchor.songId);
    return result;
  }
  function project(): SyncSnapshot {
    const snapshot = {...source, state, journal: structuredClone(source.journal)};
    snapshot.songbooks = snapshot.songbooks.map(book => {
      const id = wireId('books', book.id),
        known = state.folders[id];
      return {
        ...book,
        id,
        ...(first() && known && nameKey(book.name) === nameKey(known.name) ? {name: known.name} : {}),
      };
    });
    snapshot.personal = snapshot.personal.map(value => personal(value, id => wireId('songs', id)));
    // Filene går gjennom filtypene med den samme koden; beskrivelsen gir feltene koblingen i biblioteket
    // fører for filtypen (sangens opprinnelse, F1 c) og oversetter ID-ene i innholdet (F1 b).
    const files = snapshot as unknown as Record<string, {id: string; songbookId: string}[]>;
    for (const kind of fileKinds)
      files[kind.field] = kind.items(snapshot).map(item => {
        const id = wireId(kind.field, item.id),
          known = id !== item.id && (kind.links(state.manifest)[id] ?? kind.reservations(state)[id]);
        return kind.references(
          {
            ...item,
            id,
            songbookId: wireId('books', item.songbookId),
            ...(known ? structuredClone(kind.extra(known)) : {}),
          },
          {id: (field, id) => wireId(field, id)},
        ) as {id: string; songbookId: string};
      });
    snapshot.journal.deletedBooks = Object.fromEntries(
      Object.values(snapshot.journal.deletedBooks).map(book => {
        const id = wireId('books', book.id);
        return [
          id,
          {
            ...book,
            id,
            ...(book.target ? {target: wireId('books', book.target)} : {}),
            ...(book.moved
              ? {
                  moved: Object.fromEntries(
                    fileKinds.map(kind => [kind.field, book.moved![kind.field].map(id => wireId(kind.field, id))]),
                  ) as typeof book.moved,
                }
              : {}),
          },
        ];
      }),
    );
    // Items deleted here are remembered by their local ID; the sync knows them by their cloud ID (#179).
    if (snapshot.journal.deleted)
      snapshot.journal.deleted = Object.fromEntries(
        Object.entries(snapshot.journal.deleted).map(([field, ids]) => [
          field,
          ids.map(id => wireId(field as FileKind['field'], id)),
        ]),
      );
    return snapshot;
  }
  function books(remote: Manifest) {
    if (!first() || (emptySeed() && Object.keys(remote.books).length)) return false;
    let changed = false;
    const retired = new Set(Object.keys(source.journal.deletedBooks).map(id => wireId('books', id)));
    for (const book of source.songbooks) {
      const id = wireId('books', book.id);
      // A confirmed folder owns this identity even before its first manifest.
      // Its later rename must not trigger the independently seeded Standard rule.
      if (
        state.bindings?.books[book.id] ||
        state.manifest.books[id] ||
        (state.folders[id]?.folderId && state.folders[id].folderId === remote.books[id]?.folderId)
      )
        continue;
      // Standard is independently seeded on every installation, not a global identity.
      if (remote.books[id] && id !== 'standard') continue;
      const matches = Object.values(remote.books).filter(
        other => !other.deleted && !retired.has(other.id) && nameKey(other.name) === nameKey(book.name),
      );
      if (matches.length === 1) {
        const target = matches[0];
        if (state.folders[id]?.folderId && state.folders[id].folderId !== target.folderId) continue;
        if (
          Object.entries(state.bindings?.books ?? {}).some(([local, wire]) => wire === target.id && local !== book.id)
        )
          continue;
        if (id !== target.id) delete state.folders[id];
        bind('books', book.id, target.id);
        state.folders[target.id] = {...target};
        changed = true;
      } else if (
        id === 'standard' &&
        remote.books[id] &&
        (remote.books[id].deleted || remote.books[id].name !== book.name)
      ) {
        bind('books', book.id, crypto.randomUUID());
        changed = true;
      }
    }
    return changed;
  }
  async function songs(
    remote: Manifest,
    isPrivate: (song: Song) => boolean,
    release: (id: string) => Promise<boolean> = async () => true,
    releaseMany?: (ids: string[]) => Promise<Set<string>>,
  ) {
    if (!first()) return false;
    let changed = false;
    const snapshot = project(),
      locals = snapshot.songs.filter(isPrivate),
      remotes = Object.values(remote.songs).filter(
        link =>
          link.path &&
          (link.fileId || state.library?.value.songs[link.id] || state.manifest.songs[link.id]) &&
          !remote.books[link.songbookId]?.deleted &&
          !remote.deletedSongs?.[link.id] &&
          !state.held?.[songKind.itemKey(link.id)],
      );
    const remoteIds = new Set(remotes.map(link => link.id));
    const key = (book: string, filename: string) => JSON.stringify([book, filenameKey(filename)]);
    const candidates: {original: Song; id: string; link: (typeof remotes)[number]}[] = [];
    for (const original of source.songs.filter(isPrivate)) {
      if (!original.origin.filename) continue;
      const id = wireId('songs', original.id),
        reserved = state.reservations[id];
      const staged = state.uploads?.[songKind.jobKey('content', id)]?.creation;
      const legacyPath = reserved && /--[a-f0-9]{64}\.cho$/i.test(reserved.path);
      const ownsFile =
        reserved &&
        (reserved.fileId ||
          state.bases[id]?.contentRev ||
          (!staged &&
            legacyPath &&
            (!state.remote || state.remote.entries[reserved.path.normalize('NFC').toLowerCase()])));
      const explicitCopy = Object.entries(state.reservations).some(
        ([key, link]) => key.startsWith('copy:') && link.id === id,
      );
      if (
        state.bindings?.songs[original.id] ||
        state.manifest.songs[id] ||
        remoteIds.has(id) ||
        remote.deletedSongs?.[id] ||
        ownsFile ||
        explicitCopy
      )
        continue;
      const local = locals.find(song => song.id === id)!,
        matchKey = key(local.songbookId, local.origin.filename);
      if (locals.filter(song => key(song.songbookId, song.origin.filename) === matchKey).length !== 1) continue;
      const matches = remotes.filter(link => key(link.songbookId, link.origin.filename) === matchKey);
      if (matches.length !== 1 || locals.some(song => song.id === matches[0].id)) continue;
      candidates.push({original, id, link: matches[0]});
    }
    const released = releaseMany ? await releaseMany(candidates.map(candidate => candidate.id)) : null;
    for (const {original, id, link} of candidates) {
      if (released ? !released.has(id) : !(await release(id))) continue;
      bind('songs', original.id, link.id);
      // A planned name is not a cloud identity. A failed first attempt may have
      // reserved paths before another device published the same imported files.
      // Commit recovery precedes this pass; confirmed files never enter here.
      delete state.reservations[id];
      delete state.bases[id];
      delete state.originals?.[id];
      delete state.decisions[`${id}:content`];
      delete state.decisions[`${id}:personal`];
      state.conflicts = state.conflicts.filter(conflict => !('songId' in conflict) || conflict.songId !== id);
      for (const [key, job] of Object.entries(state.uploads ?? {}))
        if (job.field === 'songs' && job.songId === id) delete state.uploads![key];
      state.reservations[link.id] = {...link};
      changed = true;
    }
    return changed;
  }
  /** A published Dropbox ID wins over an unpublished reservation, on every retry.
   * This is physical identity, independent of the first-join filename heuristic. */
  function reconcile(remote: Manifest) {
    let changed = false;
    for (const [id, book] of Object.entries(state.folders)) {
      if (state.manifest.books[id] || !book.folderId) continue;
      const winner = Object.values(remote.books).find(
        other => !other.deleted && other.folderId === book.folderId && other.id !== id,
      );
      if (!winner) continue;
      for (const local of source.songbooks) if (wireId('books', local.id) === id) bind('books', local.id, winner.id);
      for (const kind of fileKinds)
        for (const record of kind.bookRecords(state)) if (record.songbookId === id) record.songbookId = winner.id;
      // An upload planned for the book places its new file in the winner's folder, for every file kind (#171 4).
      for (const job of Object.values(state.uploads ?? {}))
        if (job.link?.songbookId === id) job.link = {...job.link, songbookId: winner.id};
      delete state.folders[id];
      state.folders[winner.id] = {...winner};
      changed = true;
    }
    for (const kind of fileKinds) {
      const reservations = kind.reservations(state),
        locals = kind.items(source);
      for (const local of locals) {
        const id = wireId(kind.field, local.id),
          reserved = reservations[id];
        if (kind.links(state.manifest)[id] || !reserved?.fileId) continue;
        const winner = Object.values(kind.links(remote)).find(
          other => other.fileId === reserved.fileId && other.id !== id,
        );
        if (!winner) continue;
        if (locals.some(other => other.id !== local.id && wireId(kind.field, other.id) === winner.id))
          throw new Error('Ambiguous local Dropbox identity');
        bind(kind.field, local.id, winner.id);
        // No invented common basis: independently created files may differ.
        delete kind.bases(state)[id];
        delete reservations[id];
        kind.forgetOwn?.(state, id);
        for (const key of kind.decisions(id)) delete state.decisions[key];
        state.conflicts = state.conflicts.filter(conflict => kind.conflict(conflict) !== id);
        reservations[winner.id] = {...winner};
        changed = true;
      }
    }
    return changed;
  }
  /**
   * Endringene til enheten med lokale ID-er. Filene og slettingene av dem går gjennom filtypene med den
   * samme koden; beskrivelsen oversetter ID-ene i innholdet (F1 b).
   */
  function restore(changes: Changes = {}): Changes {
    const songId = (id: string) => localId('songs', id),
      bookId = (id: string) => localId('books', id);
    const result: Changes = {
      ...changes,
      ...(changes.books ? {books: changes.books.map(book => ({...book, id: bookId(book.id)}))} : {}),
      ...(changes.personal ? {personal: changes.personal.map(value => personal(value, songId))} : {}),
      ...(changes.deleteBooks ? {deleteBooks: changes.deleteBooks.map(bookId)} : {}),
    };
    const files = result as Record<string, {id: string; songbookId: string}[] | string[] | undefined>;
    for (const song of changes.songs ?? []) {
      stored.set(song.id, song);
      removed.delete(song.id);
    }
    for (const id of changes.deleteSongs ?? []) {
      stored.delete(id);
      removed.add(id);
    }
    for (const kind of fileKinds) {
      const items = changes[kind.field] as {id: string; songbookId: string}[] | undefined,
        removed = changes[kind.removeField];
      if (items)
        files[kind.field] = items.map(
          item =>
            kind.references(
              {...item, id: localId(kind.field, item.id), songbookId: bookId(item.songbookId)},
              {id: (field, id) => localId(field, id), link},
            ) as {id: string; songbookId: string},
        );
      if (removed) files[kind.removeField] = removed.map(id => localId(kind.field, id));
    }
    return result;
  }
  return {project, books, songs, reconcile, restore, emptySeed, wireId, localId, link};
}
