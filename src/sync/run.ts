import {awaitsChoice, hash, mergeManifest, ownSong, parseManifest, same} from './model.ts';
import type {FileValue, FolderEntry, MoveEntry, PersonalFile, SongLink, UploadIntent} from '../core/sync-model.ts';
import {
  emptyManifest,
  type BookNameConflict,
  type BookNameDecision,
  type DeletedBookConflict,
  type Manifest,
  type Resolution,
  type UploadClaim,
} from './state.ts';
import {
  AbandonedSync,
  DeferredSync,
  failureCodes,
  failureInfo,
  BatchStatusUnconfirmed,
  SyncFailure,
  RetrySync,
} from '../core/failure.ts';
import {pathKey} from './remote.ts';
import {maxFileBytes, SkippedFile} from '../core/limits.ts';
import {numberedPath} from './filenames.ts';
import {claimReady} from './bridge.ts';
import {archiveBooks, needsArchive} from './archive.ts';
import type {SyncSession} from './session.ts';
import {hasLocalWork, hasUnconfirmedNamespaceChanges, localManifest} from './local-work.ts';
import {
  answerChoice,
  awaitChoices,
  confirmTrashed,
  inspectRemovals,
  markDeletedHere,
  removeDeleted,
  trashFiles,
} from './removals.ts';
import {
  answerName,
  deletionTarget,
  discover,
  ensureBooks,
  finishBookNames,
  followStoredTargets,
  refreshBookNames,
} from './books.ts';
import {destination, finishFile, prepareFile} from './song-plan.ts';
import {
  fileKind,
  fileKinds,
  keyedKind,
  songKind,
  type FileDecision,
  type FileKind,
  type FileLink,
  type FilePlan,
  type Published,
} from './kinds.ts';
import {
  answered,
  answeringImports,
  fetchImports,
  finishRemovals,
  importsPending,
  removeImports,
} from './shared-imports.ts';
import {deletedFolder, isBookPath, libraryPath, mutationPath, personalPath, syncErrorsPath} from '../core/paths.ts';

type BookResolution = Extract<Resolution, {conflict: DeletedBookConflict}>;
type UploadResults = Awaited<ReturnType<SyncSession['uploads']['write']>>;

/**
 * Vanlig synkronisering. Fasene i rekkefølge:
 * 1. Ingen lokalt arbeid, eller manuell kontroll uten endringer i Dropbox: avslutt tidlig.
 * 2. Les biblioteket og flettegrunnlaget fra Dropbox under den delte låsen (readRemoteLibrary), og
 *    la plasseringen av sang- og setlistefilene avgjøre koblinger og slettemerker (inspectRemovals).
 *    Sanger og setlister slettet her får slettemerke (markDeletedHere), og en fil funnet i Deleted gir
 *    kvittering.
 * 3. Flett lokalt og fjernt bibliotek, opprett sangbokmapper, ta inn nye sang- og setlistefiler
 *    (discover) og reserver nye stier (mergeLibrary). Innhold i en sangbok slettet uten gjeldende
 *    målbok venter i én post per sangbok (awaitChoices).
 * 4. Synkroniser hver fil i biblioteket med planen og lagringen alle filtyper har (syncFiles): innhold,
 *    for sanger også persondata og originaler, og flytting til sangboken koblingen peker på, i én
 *    flyttejobb for alle filtyper (#178). Manuelt hentes koblede filer enheten ikke har, med fil-ID-en
 *    i koblingen (#176). En ny fil, av alle filtyper, skrives først til mellomlageret og plasseres
 *    derfra (#177).
 * 5. Skriv biblioteket én gang, med koblingene fra planen, og bekreft det lokalt. Manuelt tas
 *    sangbøker og slettinger inn lokalt.
 * 6. Manuelt fjernes sanger og setlister med slettemerke (removeDeleted). Filene med slettemerke flyttes
 *    til sangbokens Deleted, likt for alle filtyper (trashFiles, #179); slettemerket i det skrevne
 *    biblioteket godkjenner flyttingen.
 * 7. Fullfør arkivering og navneendringer, og skriv kvitteringene for flyttingen til Deleted sammen med
 *    dem.
 */
export async function run(s: SyncSession, manual: boolean, resolution?: Resolution, takeover?: string) {
  // The answer about content in a deleted songbook (#170), about a songbook with two names (#171 2), or a
  // song conflict choice. The answers about songbooks are given at Synkroniser and are processed as
  // Synkroniser.
  const answer = resolution?.conflict.kind === 'deleted-book' ? (resolution as BookResolution) : undefined,
    named = resolution?.conflict.kind === 'book-name' ? (resolution as BookNameDecision) : undefined,
    fileResolution = answer || named ? undefined : (resolution as FileDecision | undefined);
  if (answer || named) manual = true;
  s.manualRecovery = manual;
  await s.start();
  if (!manual && !resolution && !hasLocalWork(s)) {
    s.state.localGeneration = s.generation;
    s.hooks.idle?.();
    await s.save();
    return s.state;
  }
  const library = s.state.library?.value ?? s.state.manifest;
  const cleanState =
    !hasIncoming(s, library) &&
    !s.state.cleanupPending &&
    !s.state.pending &&
    !s.state.awaitingDownload &&
    !Object.keys(s.state.held ?? {}).length &&
    !fileKinds.some(kind => kind.items(s.snapshot).some(item => s.state.manifest[kind.deletedField]?.[item.id])) &&
    !s.snapshot.songbooks.some(book => s.state.manifest.books[book.id]?.deleted);
  delete s.state.error;
  delete s.state.failure;
  s.state.pending = true;
  s.state.awaitingDownload = false;
  let offer: string | undefined;
  try {
    // A cursor-only check has no namespace effects and needs no shared fence.
    // Ignore only our mutex and diagnostic log; library/provenance changes
    // still require fenced, fresh processing. No stale snapshot is published.
    if (
      cleanState &&
      manual &&
      !resolution &&
      !takeover &&
      !hasLocalWork(s) &&
      s.state.remote &&
      !s.state.conflicts.length &&
      s.state.localGeneration === s.generation &&
      (await confirmUnchanged(s, library))
    )
      return s.state;
    const {manifestFile, remote, base, published} = await readRemoteLibrary(s, manual, takeover);
    holdFirstJoinMatches(s);
    // The answer sees where the files lie now: inspectRemovals has run.
    if (answer) await answerChoice(s, remote, answer);
    if (named) await answerName(s, remote, base, named);
    await markDeletedHere(s, remote);
    confirmTrashed(s, remote);
    await followStoredTargets(s, remote, base, manual);
    const {local, merged, pendingNames} = await mergeLibrary(s, remote, base, published, manual);
    await answeringImports(s);
    awaitChoices(s, merged);
    await reservePaths(s, merged);
    // A published link stays as Dropbox has it until the plan finishes the file, for every file kind, and
    // the plan moves the file to the songbook the link points to (#178). A link the run has given a
    // deletion mark, as the fetch does for a received setlist gone from the source (#128 F10), goes.
    const ready = Object.fromEntries(
      fileKinds.map(kind => [
        kind.field,
        Object.fromEntries(
          Object.entries(kind.links(remote)).filter(
            ([id]) => published[kind.field].has(id) && !merged[kind.deletedField]?.[id],
          ),
        ),
      ]),
    ) as Record<FileKind['field'], Record<string, FileLink>>;
    const context = {remote, merged, manual, resolution: fileResolution};
    let complete = await syncFiles(
      s,
      fileKinds.map(kind => ({
        kind,
        context: {...context, publishedIds: published[kind.field], ready: ready[kind.field]},
        // A kind with a personal layer seeds the personal files before the plan (F1 c).
        ...(kind.plan.personal
          ? {
              before: (batch: SongBatch, entries: FileLink[]) =>
                seedPersonalFiles(s, batch, entries as SongLink[], published[kind.field]),
            }
          : {}),
      })),
    );
    // The library gets the links the plan has finished, for every file kind, in one write.
    for (const kind of fileKinds) {
      (merged as unknown as Record<FileKind['field'], Record<string, FileLink>>)[kind.field] = ready[kind.field];
      if (kind.optional && !Object.keys(ready[kind.field]).length) delete merged[kind.field];
    }
    complete = settleBooks(merged, remote, ready, pendingNames) && complete;
    await writeLibrary(s, manifestFile, merged);
    if (manual) await finishRemovals(s);
    acknowledgeLibrary(s, merged, local);
    if (manual) await applyLibrary(s, merged, local);
    await removePersonalFiles(s, merged);
    const trashed = await trashFiles(s, merged);
    complete = (await settleNamespace(s, merged, trashed, manual)) && complete;
    await clearReceipts(s, merged);
    // Every item on the device, of every file kind, has its link ready: a file held back waits (#176).
    complete &&=
      !s.state.conflicts.length &&
      !fileKinds.some(kind =>
        kind
          .items(s.snapshot)
          .some(item => kind.own(item) && !merged[kind.deletedField]?.[item.id] && !ready[kind.field][item.id]),
      );
    complete &&= !Object.values(s.state.uploadIndex?.value.entries ?? {}).some(claim => !claimReady(claim, merged));
    // A file changed only in Dropbox waits for Synkroniser, for every file kind (#176).
    const changed = fileKinds.flatMap(kind =>
      Object.values(ready[kind.field]).filter(
        link => kind.items(s.snapshot).some(item => item.id === link.id) && unprocessed(s, kind, link),
      ),
    );
    if (changed.length) {
      // A folder this Synkroniser moved gave the files in it new revs, and Dropbox's answer gives no
      // content_hash for them: they are read as a change, in a new plan in the same Synkroniser (#158).
      if (manual && changed.some(link => inMovedFolder(s, link))) throw new RetrySync();
      complete = false;
      s.state.awaitingDownload = true;
    }
    s.state.pending = !complete;
    if (complete) s.state.localGeneration = s.generation;
    if (manual && complete) s.state.lastManual = new Date().toISOString();
    if (manual && complete) s.state.joined = true;
    s.uploads.clearDone();
    await s.save({recoveryComplete: manual && complete});
    if (!s.state.archivePending) await s.fence.release();
    // Other devices' first uploads have stood unfinished for 3 minutes: Synkroniser offers them over once
    // everything else is done (#171 4).
    offer = manual && s.state.pending ? s.abandonedUploads : undefined;
    if (!offer) return s.state;
  } catch (error) {
    await recordFailure(s, error);
    throw error;
  }
  throw new AbandonedSync(offer, s.state);
}

/** Filen er endret i Dropbox siden siste kjente grunnlag, for alle filtyper (#176). */
function unprocessed(s: SyncSession, kind: FileKind, link: FileLink) {
  const basis = kind.bases(s.state)[link.id] as never,
    entry = s.index.find(link.fileId ?? link.path);
  return (
    !basis ||
    entry?.rev !== kind.plan.rev(basis) ||
    pathKey(entry?.path ?? '') !== pathKey(link.path) ||
    !(kind.plan.settled?.(s, link, basis) ?? true)
  );
}

/** Filen ligger i en mappe denne kjøringen flyttet (#158). */
function inMovedFolder(s: SyncSession, link: FileLink) {
  const path = pathKey(s.index.find(link.fileId ?? link.path)?.path ?? link.path);
  return s.movedFolders.some(folder => path.startsWith(pathKey(folder) + '/'));
}

/** Dropbox har endringer som ikke er tatt inn lokalt. */
function hasIncoming(s: SyncSession, library: Manifest) {
  const localBooks = new Map(s.snapshot.songbooks.map(book => [book.id, book]));
  const retiredPath = (path: string) =>
    Object.values(library.books).some(
      book => book.deleted && !book.folderId && book.path && pathKey(book.path) === pathKey(path),
    );
  // Reading the remote manifest in Publisering also advances the cursor.
  // The manual shortcut must still detect domain changes not applied locally.
  return (
    Object.values(library.books).some(book => {
      const local = localBooks.get(book.id);
      if (book.deleted) return Boolean(local);
      return (
        local?.name !== book.name ||
        Boolean(book.folderId && book.path && s.index.find(book.folderId)?.path !== book.path)
      );
    }) ||
    fileKinds.some(kind => {
      const items = new Map(kind.items(s.snapshot).map(item => [item.id, item]));
      return (
        Object.values(kind.links(library)).some(
          link => items.get(link.id)?.songbookId !== link.songbookId || unprocessed(s, kind, link),
        ) || [...items.keys()].some(id => library[kind.deletedField]?.[id])
      );
    }) ||
    Object.values(s.state.remote?.entries ?? {}).some(entry => {
      if (entry.folder && isBookPath(entry.path))
        return !retiredPath(entry.path) && !Object.values(library.books).some(book => book.folderId === entry.id);
      // A new file directly in Private. A file read and turned down waits until it changes.
      const kind = fileKinds.find(kind => kind.locate(entry.path)?.area === 'Private');
      if (!entry.folder && kind && (entry.size ?? 0) <= maxFileBytes)
        return (
          !retiredPath(entry.path.split('/').slice(0, 3).join('/')) &&
          !Object.values(kind.links(library)).some(link => link.fileId === entry.id) &&
          !(entry.id && entry.rev && s.state.ignoredFiles?.[entry.id] === entry.rev)
        );
      return false;
    })
  );
}

/**
 * Manuell synkronisering uten lokale endringer: les bare endringslisten fra Dropbox.
 * Er ingenting endret, lagres kjøringen som fullført og funksjonen svarer true.
 */
async function confirmUnchanged(s: SyncSession, library: Manifest) {
  const domain = () =>
    Object.fromEntries(
      Object.entries(s.state.remote!.entries)
        .filter(
          ([path]) =>
            path !== pathKey(deletedFolder) &&
            !path.startsWith(pathKey(deletedFolder) + '/') &&
            ![mutationPath, syncErrorsPath].includes(path),
        )
        .map(([path, entry]) => [
          path,
          {
            id: entry.id,
            path: entry.path,
            folder: Boolean(entry.folder),
            ...(!entry.folder ? {rev: entry.rev} : {}),
          },
        ]),
    );
  const before = structuredClone(domain()),
    epochBefore = s.state.remote!.epoch;
  // Imports are read from their shared folders, which the index does not cover. Both are
  // asked at once; a full sync reuses the listings, and a changed import list shows in the index.
  const imports = importsPending(s).then(
    pending => ({pending}),
    error => ({error}),
  );
  try {
    await s.step(() => s.index.refresh());
  } finally {
    await imports;
  }
  s.indexFresh = true;
  const probe = await imports;
  if ('error' in probe) throw probe.error;
  const resetCleanup =
    epochBefore !== s.state.remote!.epoch &&
    Object.values(library.books).some(book => needsArchive(book, s.index.find));
  if (!same(before, domain()) || resetCleanup || probe.pending) return false;
  s.state.pending = false;
  s.state.localGeneration = s.generation;
  s.state.lastManual = new Date().toISOString();
  s.state.joined = true;
  await s.save({recoveryComplete: true});
  return true;
}

/**
 * Tar den delte låsen og leser biblioteket i Dropbox. Svarer med bibliotekfilen, det fjerne
 * biblioteket etter sletting og kobling av identiteter, flettegrunnlaget og ID-ene som var publisert.
 */
async function readRemoteLibrary(s: SyncSession, manual: boolean, takeover?: string) {
  // Taken straight from our own release, the lock proves no device has changed the namespace
  // since this run's index refresh: the index is still current and needs no second listing.
  if (!((await s.fence.acquire(takeover)) && s.indexFresh)) await s.step(() => s.index.refresh());
  // A current index names the library's rev; the stored copy at that rev needs no download.
  const manifestFile = await s.read(libraryPath);
  if (manifestFile)
    s.state.library = {id: manifestFile.id, rev: manifestFile.rev, value: parseManifest(manifestFile.text)};
  if (!manifestFile && s.state.library)
    throw new SyncFailure({code: failureCodes.manifest, stage: 'sync.manifest'}, 'Kjent bibliotekmetadata mangler.');
  // Another device took over this device's lock (#171 4): its unfinished jobs and claims are discarded
  // rather than continued. Local data stays, and everything is planned again from Dropbox as it is now.
  if (s.state.mutationLost) {
    // A songbook folder this device asked Dropbox to create and that stands where it was asked for, is the
    // book's folder, also when the answer never came: the device that took over may have registered it as a
    // songbook, and the book follows that one.
    const job = s.state.namespaceJob;
    if (job?.kind === 'folders')
      for (const entry of job.entries as FolderEntry[]) {
        const known = entry.book && s.state.folders[entry.book.id],
          folder = s.index.find(entry.path);
        if (known && !known.folderId && folder?.folder && folder.id) known.folderId = folder.id;
      }
    delete s.state.namespaceJob;
    delete s.state.placement;
    await s.save();
    await s.uploads.forsake();
    delete s.state.mutationLost;
    await s.save();
  }
  await s.namespace.recover();
  const remote = manifestFile ? parseManifest(manifestFile.text) : emptyManifest();
  const published = structuredClone(remote);
  s.uploads.observeManifest(published);
  s.claims = Object.values((await s.uploads.claims()).entries).filter(claim => !claimReady(claim, published));
  // The first uploads of the device whose lock was taken over (#171 4), by the owner in the claim, and those
  // of devices that released the lock without finishing them, when the user chose «Ta over» for them: a file
  // in staging is placed where the claim says and taken in as a new file; the claim goes either way. A file
  // whose songbook is deleted goes where the content of the deleted songbook goes, when that songbook has a
  // folder, for every file kind.
  const placed = (claim: UploadClaim) => {
    const to = deletionTarget(remote, s.snapshot.journal.deletedBooks, claim.book.id),
      book = to ? remote.books[to] : undefined;
    return book?.folderId ? {...claim, book, song: {...claim.song, songbookId: book.id}} : claim;
  };
  const abandoned = s.state.mutationTakenFrom,
    others = s.uploads.others(s.claims),
    left = await s.fence.uploads(
      others.filter(claim => !abandoned || claim.owner !== abandoned),
      takeover,
    ),
    forgotten = await s.uploads.adopt(
      [...others.filter(claim => abandoned && claim.owner === abandoned), ...left.taken].map(placed),
    );
  s.abandonedUploads = left.offer;
  s.claims = s.claims.filter(claim => !forgotten.has(claim.stagePath));
  if (abandoned) {
    delete s.state.mutationTakenFrom;
    await s.save();
  }
  // A confirmed folder is a real component basis even before the first
  // manifest commit. Capture it before fresh remote bindings/names replace it.
  // For every file kind, the files this device has written or taken in, and the links the library
  // confirmed (#176).
  const base: Manifest = structuredClone({
    ...s.state.manifest,
    books: {
      ...Object.fromEntries(Object.entries(s.state.folders).filter(([, book]) => book.folderId)),
      ...s.state.manifest.books,
      ...s.state.createdBooks,
      ...s.state.movedBooks,
    },
    ...Object.fromEntries(
      fileKinds.map(kind => [kind.field, {...kind.reserved(s.state), ...kind.links(s.state.manifest)}]),
    ),
  });
  // Moves not yet confirmed by the library, for every file kind (#178).
  for (const kind of fileKinds)
    Object.assign((base[kind.field] ??= {}) as Record<string, FileLink>, structuredClone(s.state[kind.movedField]));
  for (const claim of s.claims) {
    if (
      Object.values(remote.books).some(book => book.folderId === claim.book.folderId) ||
      remote.books[claim.book.id]?.deleted
    )
      continue;
    const folder = s.index.find(claim.book.folderId!);
    if (folder?.folder && isBookPath(folder.path))
      remote.books[claim.book.id] = {
        ...claim.book,
        path: folder.path,
        name: s.state.renames?.[claim.book.id] ? claim.book.name : folder.path.split('/').at(-1)!,
      };
  }
  // A file of this device's that the library links under another ID, as when another device placed this
  // device's first upload (#171 4), has the library's link as its basis from now on, in this run too: a
  // change made here since is merged as a change, for every file kind.
  const reconcile = async () => {
    if (!s.identities.reconcile(remote)) return;
    s.snapshot = s.identities.project();
    for (const kind of fileKinds)
      for (const [id, link] of Object.entries(kind.reserved(s.state)))
        ((base[kind.field] ??= {}) as Record<string, FileLink>)[id] ??= structuredClone(link);
    await s.save();
  };
  await reconcile();
  // For every file kind, the IDs the library or this device's confirmed library has.
  const publishedIds = Object.fromEntries(
    fileKinds.map(kind => [
      kind.field,
      new Set([...Object.keys(kind.links(s.state.manifest)), ...Object.keys(kind.links(remote))]),
    ]),
  ) as Published;
  await inspectRemovals(s, remote);
  s.removedIds = new Set(Object.keys(remote.deletedSongs ?? {}));
  await s.uploads.recover();
  for (const kind of fileKinds)
    for (const [id, link] of Object.entries(s.confirmedLinks[kind.field] ?? {}))
      ((base[kind.field] ??= {}) as Record<string, FileLink>)[id] ??= structuredClone(link);
  await reconcile();
  await inspectRemovals(s, remote);
  s.state.skipped = {};
  if (manual) await refreshBookNames(s, remote);
  const joinedBooks = s.identities.books(remote),
    joinedSongs = await s.identities.songs(
      remote,
      ownSong,
      id => s.uploads.discard('songs', id),
      ids => s.uploads.discardMany('songs', ids),
    );
  if (joinedBooks || joinedSongs) {
    s.snapshot = s.identities.project();
    await s.save();
  }
  return {manifestFile, remote, base, published: publishedIds};
}

/**
 * Første synkronisering på en enhet: et lokalt element som har samme navn som en annen enhets
 * uferdige første opplasting i samme sangbok, venter til den opplastingen er ferdig. Navnet er
 * filtypens (#177); en filtype uten navn kjennes igjen på ID-en i filen.
 */
function holdFirstJoinMatches(s: SyncSession) {
  if (s.state.joined || s.state.lastManual) return;
  for (const kind of fileKinds) {
    const reservations = kind.reservations(s.state),
      locals = kind.items(s.snapshot).filter(kind.own),
      key = (item: object & {songbookId: string}) => JSON.stringify([item.songbookId, kind.joinName(item)]);
    for (const item of locals) {
      const name = kind.joinName(item);
      if (!name) continue;
      if (
        reservations[item.id]?.fileId ||
        kind.links(s.state.manifest)[item.id] ||
        Object.entries(reservations).some(([id, link]) => id.startsWith('copy:') && link.id === item.id) ||
        locals.filter(other => key(other) === key(item)).length !== 1
      )
        continue;
      const matches = s.claims.filter(
        claim =>
          claim.role === 'content' &&
          claim.song.id !== item.id &&
          claim.book.folderId === s.state.folders[item.songbookId]?.folderId &&
          kind.joinName(claim.song) === name,
      );
      if (new Set(matches.map(claim => claim.song.id)).size === 1) {
        s.state.held ??= {};
        s.state.held[kind.itemKey(item.id)] = true;
        s.state.awaitingDownload = true;
      }
    }
  }
}

/** Fletter lokalt og fjernt bibliotek og oppretter sangbokmappene. Manuelt også nye filer i Private. */
async function mergeLibrary(s: SyncSession, remote: Manifest, base: Manifest, published: Published, manual: boolean) {
  // A deleted import's songs are removed from the remote library before it is merged.
  if (manual) await removeImports(s, remote);
  let local = localManifest(s);
  // The automatically seeded Standard book is not a conflicting user edit on a new device.
  if (s.identities.emptySeed() && Object.keys(remote.books).length) local.books = {};
  // A songbook with one name here and another in Dropbox waits for the user's choice (#171 2), with the
  // Dropbox name in the library and the local name untouched. The post is made anew at every run.
  const names = new Map<string, BookNameConflict>(),
    named = (conflict: BookNameConflict) => names.set(conflict.songbookId, conflict);
  let merged = mergeManifest(base, local, remote, named);
  const pendingNames = await ensureBooks(s, merged);
  if (manual) {
    await discover(s, merged, published);
    if (
      await s.identities.songs(
        merged,
        ownSong,
        id => s.uploads.discard('songs', id),
        ids => s.uploads.discardMany('songs', ids),
      )
    ) {
      const previous = local;
      s.snapshot = s.identities.project();
      local = localManifest(s);
      for (const id of Object.keys(previous.songs)) if (!local.songs[id] && !remote.songs[id]) delete merged.songs[id];
      await s.save();
    }
    // New imported items have no personal file yet, so they are not treated as published (F1 c).
    const fetched = await fetchImports(s, merged);
    for (const kind of fileKinds.filter(kind => kind.imported))
      for (const id of fetched[kind.field]) published[kind.field].delete(id);
    merged = mergeManifest(base, local, merged, named);
  }
  const others = s.state.conflicts.filter(conflict => conflict.kind !== 'book-name');
  s.state.conflicts = [
    ...others.filter(conflict => conflict.kind !== 'deleted-book'),
    ...names.values(),
    ...others.filter(conflict => conflict.kind === 'deleted-book'),
  ];
  return {local, merged, pendingNames};
}

/**
 * Reserverer stien til hver ny fil før Dropbox kontaktes, også ved nye forsøk etter et tapt svar, for
 * alle filtyper (#177). Filnavnet er filtypens; køen gir et tatt navn ` (2)`.
 */
async function reservePaths(s: SyncSession, merged: Manifest) {
  for (const kind of fileKinds)
    for (const item of kind.items(s.snapshot).filter(kind.own)) {
      const entry = kind.links(merged)[item.id];
      if (!entry || entry.path || !merged.books[item.songbookId]) continue;
      const reservations = kind.reservations(s.state);
      entry.path =
        reservations[item.id]?.path || `${merged.books[item.songbookId].path}/Private/${kind.filename(item)}`;
      reservations[item.id] = kind.plan.reserve({...entry});
      await s.save();
    }
}

/** Feil som stopper hele kjøringen. Andre feil gjelder bare den ene sangen. */
function fatal(error: unknown) {
  return (
    error instanceof DeferredSync ||
    error instanceof BatchStatusUnconfirmed ||
    (error instanceof SyncFailure &&
      [failureCodes.network, failureCodes.authentication, failureCodes.permission, failureCodes.throttled].some(
        code => code === error.info.code,
      ))
  );
}

/**
 * Felles bokføring for filene i én kjøring: hvilke som feilet, etter filtype og ID (#177), og om
 * kjøringen er komplett.
 */
function songBatch(s: SyncSession) {
  const failed = new Set<string>();
  const batch = {
    complete: true,
    failed: (field: FileKind['field'], id: string) => failed.has(`${field}:${id}`),
    fail(field: FileKind['field'], id: string, error: unknown) {
      batch.complete = false;
      failed.add(`${field}:${id}`);
      if (error instanceof SkippedFile) {
        (s.state.skipped ??= {})[fileKind(field).itemKey(id)] = true;
        return;
      }
      s.state.failure = failureInfo(error, 'sync.song');
      s.hooks.failed?.(error);
    },
    async send(intents: UploadIntent[]) {
      try {
        const results = await s.uploads.write(intents);
        for (const intent of intents) {
          const result = results.get(intent.key);
          if (result && 'failure' in result)
            batch.fail(intent.field, intent.songId, new SyncFailure(result.failure, 'En fil ble ikke overført.'));
        }
        return results;
      } catch (error) {
        if (fatal(error)) throw error;
        for (const intent of intents) batch.fail(intent.field, intent.songId, error);
        await s.save();
        return new Map() as UploadResults;
      }
    },
  };
  return batch;
}
type SongBatch = ReturnType<typeof songBatch>;

interface SyncContext {
  remote: Manifest;
  merged: Manifest;
  publishedIds: Set<string>;
  manual: boolean;
  resolution?: FileDecision;
  /** Koblingene som er klare til publisering. */
  ready: Record<string, FileLink>;
}
/** Filene av én filtype i kjøringen, med det bare sanger gjør før planen: persondata (F1 c). */
interface KindWork {
  kind: FileKind;
  context: SyncContext;
  before?(batch: SongBatch, entries: FileLink[]): Promise<void>;
}

/**
 * Synkroniserer filene i det flettede biblioteket, med samme plan, opplasting, flytting og lagring for
 * alle filtyper (#176, #177, #178): planlegg, last opp innholdet gjennom sangenes kø, flytt filene av
 * alle typer i én flyttejobb, og lagre. Svarer om alle er ferdige.
 */
async function syncFiles(s: SyncSession, work: KindWork[]) {
  const batch = songBatch(s);
  const planned: {work: KindWork; plans: FilePlan[]}[] = [];
  for (const item of work) {
    const {kind, context} = item;
    // Content in a songbook deleted without a current target waits for the user's choice (#173), and
    // content in a songbook the library does not have waits for it.
    const entries = Object.values(kind.links(context.merged)).filter(
      link => context.merged.books[link.songbookId] && !awaitsChoice(context.merged, link.songbookId),
    );
    await item.before?.(batch, entries);
    planned.push({work: item, plans: await planFiles(s, kind, batch, entries, context)});
  }
  const plans = planned.flatMap(({plans}) => plans);
  const contentResults = await batch.send(
    plans.flatMap(plan =>
      plan.contentIntent && !batch.failed(plan.contentIntent.field, plan.link.id) ? [plan.contentIntent] : [],
    ),
  );
  for (const plan of plans) {
    const result = plan.contentIntent && contentResults.get(plan.contentIntent.key);
    if (result && 'value' in result) plan.content = result.value;
  }
  await moveFiles(
    s,
    batch,
    planned.map(({work, plans}) => ({kind: work.kind, plans, books: work.context.merged.books})),
    contentResults,
  );
  for (const {work, plans} of planned)
    await finishFiles(s, work.kind, batch, plans, contentResults, work.context.manual, work.context.ready);
  return batch.complete;
}

async function seedPersonalFiles(s: SyncSession, batch: SongBatch, entries: SongLink[], publishedIds: Set<string>) {
  // First-join conflicts need concrete remote personal revisions. Establish
  // these defaults in a batch rather than one upload per discovered match.
  const seeds: UploadIntent[] = [];
  await s.parallel(entries, async entry => {
    if (publishedIds.has(entry.id) || s.state.held?.[songKind.itemKey(entry.id)]) return;
    if (
      !s.snapshot.songs.some(song => song.id === entry.id) ||
      !Object.values(s.state.bindings?.songs ?? {}).includes(entry.id)
    )
      return;
    try {
      const content = await s.read(entry.fileId ?? entry.path);
      if (!content || (await s.read(personalPath(entry.id)))) return;
      const personal: PersonalFile = {
        version: 1,
        songId: entry.id,
        original: {rev: content.rev, hash: await hash(content.text)},
        data: {songId: entry.id, version: 3, chorus: {}},
      };
      seeds.push({
        key: `seed:${entry.id}`,
        field: 'songs',
        songId: entry.id,
        kind: 'seed',
        path: personalPath(entry.id),
        text: JSON.stringify(personal),
        rev: null,
        base: {original: content.text, personal},
      });
    } catch (error) {
      if (fatal(error)) throw error;
      batch.fail('songs', entry.id, error);
    }
  });
  await batch.send(seeds);
}

/** Planlegger hver fil som er endret lokalt eller i Dropbox. Uendrede filer blir klare med en gang. */
async function planFiles(
  s: SyncSession,
  kind: FileKind,
  batch: SongBatch,
  entries: FileLink[],
  {remote, merged, publishedIds, manual, resolution, ready}: SyncContext,
) {
  const plans: FilePlan[] = [];
  await s.parallel(entries, async entry => {
    const current = kind.items(s.snapshot).find(item => item.id === entry.id);
    if (s.state.held?.[kind.itemKey(entry.id)] || batch.failed(kind.field, entry.id)) return;
    if (!manual && !current) return;
    // A file this device has as another item's file is that item's (#174), unless that item is deleted.
    if (
      Object.values(kind.reservations(s.state)).some(
        other =>
          entry.fileId &&
          other.fileId === entry.fileId &&
          other.id !== entry.id &&
          !merged[kind.deletedField]?.[other.id],
      )
    )
      return;
    const base = kind.bases(s.state)[entry.id] as never,
      prior = kind.links(s.state.manifest)[entry.id];
    const desired = `${destination(s, kind, entry, merged.books)}/${entry.path.split('/').at(-1)}`;
    const localSame = Boolean(
      current &&
      base &&
      prior &&
      kind.plan.unchanged(s, current, entry, base) &&
      current.songbookId === entry.songbookId &&
      entry.path === desired &&
      // Synkroniser brings the file to the device again when its links have changed (#131).
      (!manual || (kind.plan.linked?.(s, current) ?? true)),
    );
    const remoteSame = Boolean(
      base &&
      s.index.unchangedFile(entry.fileId, kind.plan.rev(base), entry.path) &&
      (kind.plan.settled?.(s, entry, base) ?? true),
    );
    const unfinished = Object.values(s.state.uploads ?? {}).some(
      job => job.field === kind.field && job.songId === entry.id && job.status !== 'done',
    );
    const chosen = resolution && kind.conflict(resolution.conflict) === entry.id ? resolution : undefined;
    if (localSame && !unfinished && !chosen) {
      if (remoteSame) {
        ready[entry.id] = entry;
        return;
      }
      if (!manual) {
        // Changed only in Dropbox: Synkroniser fetches it.
        s.state.awaitingDownload = true;
        ready[entry.id] = entry;
        return;
      }
    }
    try {
      const plan = await prepareFile(
        s,
        kind,
        entry,
        publishedIds.has(entry.id) && Boolean(kind.links(remote)[entry.id]),
        manual,
        chosen,
      );
      if (plan) plans.push(plan);
      else batch.complete = false;
    } catch (error) {
      if (fatal(error)) throw error;
      batch.fail(kind.field, entry.id, error);
      await s.save();
    }
  });
  return plans;
}

/**
 * Flytteren, for alle filtyper (#178): flytter filene etter opplastingen av innholdet til mappen
 * filtypen har i sangboken koblingen peker på, i én flyttejobb gjennom køen, med Dropbox-ID, mål
 * relativt til mappens ID, kildebokens mappe-ID og koblingen som fullmakt. Et navn som er tatt, gir
 * ` (2)`, ` (3)` osv.; ingen fil overskrives. En fil som alt ligger der den skal, står. Planen får
 * stien fra kvitteringen.
 */
async function moveFiles(
  s: SyncSession,
  batch: SongBatch,
  work: {kind: FileKind; plans: FilePlan[]; books: Manifest['books']}[],
  contentResults: UploadResults,
) {
  const transfers: MoveEntry[] = [];
  const targets = new Set<string>();
  for (const {kind, plans, books} of work)
    for (const plan of plans) {
      if (batch.failed(kind.field, plan.link.id)) continue;
      // The plan has the uploaded file already (syncFiles); a file whose upload failed is not moved.
      const result = plan.contentIntent && contentResults.get(plan.contentIntent.key);
      if (plan.contentIntent && (!result || !('value' in result))) continue;
      if (!plan.content) continue;
      if (plan.contentIntent?.rev === null) plan.link.path = plan.content.path;
      const file = plan.content,
        parent = destination(s, kind, plan.link, books),
        baseTarget = parent + '/' + file.path.split('/').at(-1);
      let target = baseTarget,
        n = 1;
      while (targets.has(pathKey(target)) || (s.index.find(target) && s.index.find(target)!.id !== file.id))
        target = numberedPath(baseTarget, ++n);
      targets.add(pathKey(target));
      if (file.path === target) continue;
      const source = kind.locate(file.path),
        sourceBookFolderId = source && s.index.find(source.bookPath)?.id;
      if (!source || (s.state.remote && !sourceBookFolderId)) throw new RetrySync();
      const folder = await s.folder(parent);
      transfers.push({
        key: `${kind.moveKey}:${plan.link.id}`,
        from: file.id,
        to: target,
        toReference: folder.id + '/' + target.split('/').at(-1),
        fileId: file.id,
        link: {...plan.link, path: target} as MoveEntry['link'],
        ...(sourceBookFolderId ? {sourceBookFolderId} : {}),
      });
    }
  if (!transfers.length) return;
  await s.namespace.move(transfers);
  for (const {kind, plans} of work)
    for (const plan of plans) {
      const receipt = s.state[kind.movedField]?.[plan.link.id];
      if (receipt && plan.content) {
        // The file takes the rev Dropbox's own answer to this move gave it only when the answer shows the
        // content the plan has; otherwise it keeps its rev and is read as a change (#158). A kind with a
        // personal layer writes the new rev in its personal file when it finishes (F1 c).
        const moved = s.moved.get(plan.content.id),
          same = moved?.hash && moved.hash === plan.content.hash;
        plan.content = {...plan.content, path: receipt.path, rev: same ? moved.rev : plan.content.rev};
        plan.link.path = receipt.path;
      }
    }
}

/**
 * Lagrer filen og det sanger laster opp etterpå (persondata og originaler), lagrer nytt grunnlag og
 * tar valgt versjon inn lokalt, med sangbøkene ved Synkroniser: bokvalget følger koblingen.
 */
async function finishFiles(
  s: SyncSession,
  kind: FileKind,
  batch: SongBatch,
  plans: FilePlan[],
  contentResults: UploadResults,
  manual: boolean,
  ready: Record<string, FileLink>,
) {
  const finishing: Awaited<ReturnType<typeof finishFile>>[] = [];
  await s.parallel(plans, async plan => {
    if (batch.failed(kind.field, plan.link.id)) return;
    if (plan.contentIntent) {
      const result = contentResults.get(plan.contentIntent.key);
      if (!result || !('value' in result)) return;
    }
    try {
      finishing.push(await finishFile(s, kind, plan));
    } catch (error) {
      if (fatal(error)) throw error;
      batch.fail(kind.field, plan.link.id, error);
      await s.save();
    }
  });
  const finalResults = await batch.send(finishing.flatMap(plan => plan.intents));
  for (const plan of finishing) {
    const {link, local} = plan;
    if (batch.failed(kind.field, link.id) || plan.intents.some(intent => !finalResults.has(intent.key))) continue;
    const item = {...plan.chosen, songbookId: manual ? link.songbookId : (local?.songbookId ?? link.songbookId)};
    if (!kind.plan.store(s.state, plan, finalResults, item)) {
      batch.complete = false;
      continue;
    }
    for (const key of kind.decisions(link.id)) delete s.state.decisions[key];
    if (plan.apply)
      await s.save({
        ...(manual
          ? {
              books: Object.values(s.state.folders)
                .filter(b => !b.deleted)
                .map(({id, name}) => ({id, name})),
            }
          : {}),
        [kind.field]: [item],
        ...kind.plan.saved?.(plan),
      });
    else await s.save();
    if (!plan.waitingRemote) ready[link.id] = link;
    else batch.complete = false;
  }
}

/**
 * Holder igjen sangbøker som ikke kan publiseres ennå: en slettet sangbok med filer av en filtype som
 * ikke er flyttet til målboken, og en sangbok med samme navn som en annen. En sangbok slettet uten
 * gjeldende målbok publiseres som slettet; innholdet venter i en post (#173). Svarer false hvis noe
 * ble holdt igjen.
 */
function settleBooks(
  merged: Manifest,
  remote: Manifest,
  ready: Record<FileKind['field'], Record<string, FileLink>>,
  pendingNames: Set<string>,
) {
  let complete = true;
  const links = Object.values(ready).flatMap(links => Object.values(links));
  for (const [id, book] of Object.entries(merged.books))
    if (book.deleted && !awaitsChoice(merged, id) && links.some(link => link.songbookId === id)) {
      if (!remote.books[id])
        throw new SyncFailure(
          {code: failureCodes.bookChanges, stage: 'sync.book-state'},
          'Flytting av sangene er ikke fullført.',
        );
      merged.books[id] = remote.books[id];
      complete = false;
    }
  // A conflict can postpone retiring the old book. Do not publish a second
  // active book under that name; the owner retains the staged identity.
  for (const id of pendingNames) {
    const book = merged.books[id];
    if (!book) continue;
    const duplicate = Object.values(merged.books).some(
      other => other.id !== id && !other.deleted && pathKey(other.name) === pathKey(book.name),
    );
    if (duplicate) {
      complete = false;
      if (remote.books[id]) book.name = remote.books[id].name;
      else {
        delete merged.books[id];
        for (const kind of fileKinds) {
          const links = kind.links(merged);
          for (const [fileId, link] of Object.entries(links)) if (link.songbookId === id) delete links[fileId];
        }
      }
    }
  }
  return complete;
}

async function writeLibrary(s: SyncSession, manifestFile: FileValue | null, merged: Manifest) {
  const finalText = JSON.stringify(merged);
  // Validate invariants before publishing, including IDs learned during uploads.
  parseManifest(finalText);
  // Conditional whole-manifest write preserves independent remote changes or stops for retry.
  if (!manifestFile || !same(parseManifest(manifestFile.text), merged))
    await s.write(libraryPath, finalText, manifestFile?.rev ?? null);
}

/**
 * Lagrer koblingene biblioteket bekrefter, for alle filtyper: koblingen til et element på enheten, i
 * sangboken elementet står i her.
 */
function acknowledgeLinks(s: SyncSession, merged: Manifest) {
  const manifest = s.state.manifest as unknown as Record<FileKind['field'], Record<string, FileLink> | undefined>;
  for (const kind of fileKinds) {
    const links = kind.links(merged);
    for (const item of kind.items(s.snapshot)) {
      const link = links[item.id];
      if (link?.songbookId === item.songbookId && same(kind.extra(link), kind.extra(item)))
        (manifest[kind.field] ??= {})[item.id] = link;
    }
  }
}

/** Lagrer i synktilstanden hva det skrevne biblioteket bekrefter. */
function acknowledgeLibrary(s: SyncSession, merged: Manifest, local: Manifest) {
  // Only acknowledge the local identities actually represented in this manifest.
  for (const [id, book] of Object.entries(local.books))
    if (
      merged.books[id] &&
      book.name === merged.books[id].name &&
      Boolean(book.deleted) === Boolean(merged.books[id].deleted)
    )
      s.state.manifest.books[id] = merged.books[id];
  acknowledgeLinks(s, merged);
  for (const kind of fileKinds)
    if (merged[kind.deletedField]) s.state.manifest[kind.deletedField] = {...merged[kind.deletedField]};
  for (const book of Object.values(merged.books).filter(b => b.deleted)) s.state.manifest.books[book.id] = {...book};
  for (const [key, copy] of Object.entries(s.state.reservations))
    if (
      key.startsWith('copy:') &&
      !s.state.decisions[`${key.slice(5)}:content`] &&
      (merged.songs[copy.id] || merged.deletedSongs?.[copy.id])
    )
      delete s.state.reservations[key];
}

/**
 * En sangbok med to navn (#171 2) beholder navnet enheten og Dropbox sist var enige om i det bekreftede
 * biblioteket til brukeren har valgt: det er grunnlaget neste fletting sammenligner med, så spørsmålet
 * kommer igjen, og navnet på enheten lastes ikke opp som en vanlig navneendring.
 */
function keepAgreedNames(s: SyncSession) {
  for (const conflict of s.state.conflicts)
    if (conflict.kind === 'book-name' && s.state.manifest.books[conflict.songbookId])
      s.state.manifest.books[conflict.songbookId] = {
        ...s.state.manifest.books[conflict.songbookId],
        name: conflict.name,
      };
}

/** Manuell synkronisering: tar sangbøker og slettinger inn lokalt og rydder persondata. */
async function applyLibrary(s: SyncSession, merged: Manifest, local: Manifest) {
  const books = Object.values(merged.books)
    .filter(b => !b.deleted && !local.books[b.id]?.deleted)
    .map(({id, name}) => ({
      ...s.snapshot.songbooks.find(b => b.id === id),
      id,
      // A name being changed here, or waiting for the user's choice (#171 2), stays on the device.
      name:
        s.state.renames?.[id] || s.state.conflicts.some(c => c.kind === 'book-name' && c.songbookId === id)
          ? (s.snapshot.songbooks.find(b => b.id === id)?.name ?? name)
          : name,
    }));
  const deleted = s.snapshot.songbooks
    .filter(b => merged.books[b.id]?.deleted || (!local.books[b.id] && !merged.books[b.id]))
    .map(b => b.id);
  s.state.manifest = structuredClone(merged);
  keepAgreedNames(s);
  const removed = removeDeleted(s, merged),
    retired = Object.values(merged.books)
      .filter(b => b.deleted)
      .map(b => b.id);
  // A songbook with content waiting for the user's choice stays on the device (#173).
  const waiting = new Set(
    s.state.conflicts.flatMap(conflict => (conflict.kind === 'deleted-book' ? [conflict.songbookId] : [])),
  );
  await s.save({
    books,
    deleteBooks: [...new Set([...deleted, ...retired])].filter(id => !waiting.has(id)),
    ...removed,
  });
}

/**
 * Sletter den personlige filen til en slettet fil i hver kjøring, også den automatiske opplastingen av en
 * sletting gjort her: bare sanger har et personlig lag (F1 c), og det arkiveres ikke (D25, #200 6).
 */
async function removePersonalFiles(s: SyncSession, merged: Manifest) {
  const cleanup = fileKinds
    .filter(kind => kind.plan.personal)
    .flatMap(kind => Object.keys(merged[kind.deletedField] ?? {}))
    .flatMap(id => {
      const sourcePath = personalPath(id),
        entry = s.index.find(sourcePath);
      return entry?.id && entry.rev
        ? [
            {
              key: 'personal:' + id,
              path: entry.id,
              fileId: entry.id,
              rev: entry.rev,
              sourcePath,
              category: 'personal' as const,
            },
          ]
        : [];
    });
  await s.namespace.remove(cleanup);
}

/**
 * Arkiverer slettede sangbøker og fullfører navneendringer, og skriver kvitteringene for filene som er
 * flyttet til Deleted (`trashed`) sammen med dem, i samme skriving når det er en. Skrivingen bekrefter
 * koblingene og slettemerkene for alle filtyper. Svarer false hvis en navneendring må vente på en senere
 * kjøring.
 */
async function settleNamespace(s: SyncSession, merged: Manifest, trashed: boolean, manual: boolean) {
  let unwritten = trashed;
  const publish = async (value: Manifest) => {
    const text = JSON.stringify(value);
    parseManifest(text);
    await s.write(libraryPath, text, s.state.library?.rev ?? null);
    unwritten = false;
    for (const book of Object.values(value.books))
      if (book.deleted || s.state.manifest.books[book.id]) s.state.manifest.books[book.id] = structuredClone(book);
    keepAgreedNames(s);
    for (const kind of fileKinds) {
      const confirmed = kind.links(s.state.manifest);
      for (const link of Object.values(kind.links(value))) {
        const previous = confirmed[link.id];
        if (previous?.fileId === link.fileId && previous?.songbookId === link.songbookId)
          confirmed[link.id] = structuredClone(link);
      }
      if (value[kind.deletedField]) s.state.manifest[kind.deletedField] = structuredClone(value[kind.deletedField]);
    }
    await s.save();
  };
  const archived = await archiveBooks(
    merged,
    s.files,
    s.state,
    {
      check: () => s.check(),
      save: () => s.save(),
      find: s.index.find,
      move: s.namespace.move,
      publish,
      answered: link => answered(s, link),
    },
    !manual,
  );
  const names = await finishBookNames(s, merged);
  if (names.changed || unwritten) await publish(merged);
  s.state.archivePending = names.waiting || !archived;
  return !names.waiting && archived;
}

/** Fjerner kvitteringer for flyttinger og nye sangbøker som biblioteket nå bekrefter. */
async function clearReceipts(s: SyncSession, merged: Manifest) {
  await s.uploads.clearClaims(merged);
  // A move receipt goes when the library confirms the link in its songbook, for every file kind (#178).
  for (const kind of fileKinds) {
    const receipts = s.state[kind.movedField] ?? {},
      confirmed = kind.links(s.state.manifest),
      links = kind.links(merged);
    for (const id of Object.keys(receipts))
      if (
        (confirmed[id] && links[id] && confirmed[id].songbookId === links[id].songbookId) ||
        merged[kind.deletedField]?.[id]
      )
        delete receipts[id];
  }
  for (const [key, receipt] of Object.entries(s.state.movedPublications ?? {})) {
    const kind = keyedKind(key, receipt.id);
    if (kind && (kind.links(merged)[receipt.id]?.fileId === receipt.fileId || merged[kind.deletedField]?.[receipt.id]))
      delete s.state.movedPublications![key];
  }
  for (const id of Object.keys(s.state.movedBooks ?? {}))
    if (s.state.manifest.books[id] && merged.books[id] && s.state.manifest.books[id].name === merged.books[id].name)
      delete s.state.movedBooks![id];
  for (const id of Object.keys(s.state.createdBooks ?? {}))
    if (s.state.manifest.books[id] && merged.books[id] && s.state.manifest.books[id].name === merged.books[id].name)
      delete s.state.createdBooks![id];
}

async function recordFailure(s: SyncSession, error: unknown) {
  // The run has ended: it renews no more, and recording its outcome waits for no renewal (#171 4).
  s.fence.stop();
  delete s.state.error;
  s.state.pending = true;
  if (error instanceof DeferredSync) {
    delete s.state.failure;
    if (error.reason === 'remote') s.state.awaitingDownload = true;
  } else {
    s.state.failure = failureInfo(error, 'sync.run');
    s.hooks.failed?.(error);
  }
  // A stale run must not acknowledge work or overwrite state belonging to a newer session.
  try {
    await s.save();
  } catch {
    /* The next safe run starts from durable progress. */
  }
  // Keep the fence for known staging jobs and unconfirmed namespace work.
  // With no staging job ID, the shared upload index and unique source
  // paths already protect recovery while other devices sync.
  if (!s.state.placement?.jobId && !hasUnconfirmedNamespaceChanges(s))
    try {
      await s.fence.release();
    } catch {
      /* Same owner resumes; never expire an unknown release. */
    }
}
