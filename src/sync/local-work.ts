import type {SyncSnapshot} from './store.ts';
import {awaitsChoice, ownSong, personalData, same} from './model.ts';
import {emptyManifest, type Manifest} from './state.ts';
import {needsArchive} from './archive.ts';
import type {SyncSession} from './session.ts';
import {fileKinds, type FileLink} from './kinds.ts';
export const personalOf = (snapshot: SyncSnapshot, id: string) =>
  personalData(snapshot.personal.find(p => p.songId === id) ?? {songId: id, version: 3, chorus: {}});
export function localManifest(s: SyncSession): Manifest {
  const local = emptyManifest();
  for (const book of s.snapshot.songbooks)
    local.books[book.id] = {...s.state.manifest.books[book.id], ...s.state.folders[book.id], ...book};
  for (const [id, {moved: _, ...book}] of Object.entries(s.snapshot.journal.deletedBooks))
    local.books[id] = {...s.state.manifest.books[id], ...s.state.folders[id], ...book};
  // Each item on the device gives its link, from the link the library confirmed or the file reserved.
  // A new item has a link without a file: the path is reserved and the file uploaded (#177).
  for (const kind of fileKinds) {
    const links: Record<string, FileLink> = {};
    for (const item of kind.items(s.snapshot).filter(kind.own)) {
      const previous = kind.links(s.state.manifest)[item.id] ?? kind.reservations(s.state)[item.id];
      links[item.id] = {
        ...previous,
        id: item.id,
        songbookId: item.songbookId,
        ...kind.extra(item),
        path: previous?.path ?? '',
      };
    }
    local[kind.field] = links as never;
  }
  return local;
}
export function hasLocalWork(s: SyncSession) {
  if (
    s.state.archivePending ||
    s.state.cleanupPending ||
    Object.values(s.state.manifest.books).some(book => needsArchive(book, s.index.find)) ||
    s.state.mutationPending ||
    s.state.namespaceJob ||
    Object.keys(s.state.movedPublications ?? {}).length ||
    Object.keys(s.state.renames ?? {}).length ||
    Object.keys(s.state.decisions).length ||
    Object.values(s.state.uploads ?? {}).some(job => job.status !== 'done')
  )
    return true;
  // Content added to a songbook deleted without a current target joins its post (#173).
  const posts = s.state.conflicts.flatMap(conflict => (conflict.kind === 'deleted-book' ? [conflict] : []));
  if (
    fileKinds.some(kind =>
      kind
        .items(s.snapshot)
        .some(
          item =>
            awaitsChoice(s.state.manifest, item.songbookId) &&
            !posts.some(post => post.songbookId === item.songbookId && post[kind.field].includes(item.id)),
        ),
    )
  )
    return true;
  for (const book of s.snapshot.songbooks) {
    const known = s.state.manifest.books[book.id];
    if (known?.deleted) continue;
    if (!known?.folderId || known.name !== book.name) return true;
  }
  for (const book of Object.values(s.snapshot.journal.deletedBooks))
    if (!s.state.manifest.books[book.id]?.deleted) return true;
  // Every item synced as its own file, of every file kind (#176): new or changed here, or with a link
  // the library does not have. An item deleted here, in the journal, whose file this device has
  // reserved and which has no deletion mark yet, is a deletion (#179); a link without content is not.
  for (const kind of fileKinds) {
    const items = kind.items(s.snapshot),
      here = new Set(items.map(item => item.id));
    if (
      (s.snapshot.journal.deleted?.[kind.field] ?? []).some(
        id => !here.has(id) && kind.reservations(s.state)[id] && !s.state.manifest[kind.deletedField]?.[id],
      )
    )
      return true;
    for (const item of items.filter(kind.own)) {
      if (
        s.state.manifest[kind.deletedField]?.[item.id] ||
        s.state.manifest.books[item.songbookId]?.deleted ||
        s.state.held?.[kind.itemKey(item.id)]
      )
        continue;
      const base = kind.bases(s.state)[item.id] as never,
        link = kind.links(s.state.manifest)[item.id];
      if (
        !base ||
        !kind.plan.rev(base) ||
        !(kind.plan.stored?.(base) ?? true) ||
        !link ||
        link.songbookId !== item.songbookId ||
        !kind.plan.unchanged(s, item, link, base)
      )
        return true;
    }
  }
  // Imported songs are never edited, but their personal layer syncs like any other (#101 F16).
  for (const song of s.snapshot.songs.filter(song => !ownSong(song))) {
    const base = s.state.bases[song.id];
    if (s.state.manifest.songs[song.id] && base && !same(personalOf(s.snapshot, song.id), base.personal.data))
      return true;
  }
  return false;
}
export function hasUnconfirmedNamespaceChanges(s: SyncSession) {
  return (
    s.state.namespaceJob?.submitted ||
    s.state.archivePending ||
    fileKinds.some(kind => Object.keys(s.state[kind.movedField] ?? {}).length) ||
    Object.keys(s.state.movedPublications ?? {}).length ||
    Object.keys(s.state.movedBooks ?? {}).length ||
    Object.keys(s.state.renames ?? {}).length
  );
}
