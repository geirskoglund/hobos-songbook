import {awaitsChoice, hash, mergeManifest, ownSong, parseManifest, same, songLocation} from './model.ts';
import type {FileValue, MoveEntry, PersonalFile, SetlistLink, SongLink, UploadIntent} from '../core/sync-model.ts';
import {emptyManifest, type DeletedBookConflict, type Manifest, type Resolution} from './state.ts';
import {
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
import {answerChoice, awaitChoices, inspectRemovals, removedChanges} from './removals.ts';
import {discover, ensureBooks, finishBookNames, followStoredTargets, refreshBookNames} from './books.ts';
import {finishFile, prepareFile, songDestination} from './song-plan.ts';
import {
  followMovedFiles,
  confirmTrashed,
  markDeletedSetlists,
  removeDeletedSetlists,
  holdSetlistUploads,
  setlistMoves,
  trashFiles,
} from './setlists.ts';
import {
  fileKinds,
  setlistKind,
  songKind,
  type FileDecision,
  type FileKind,
  type FileLink,
  type FilePlan,
} from './kinds.ts';
import {fetchImports, finishRemovals, importsPending, removeImports} from './shared-imports.ts';
import {deletedFolder, isBookPath, libraryPath, mutationPath, personalPath, syncErrorsPath} from '../core/paths.ts';

type BookResolution = Extract<Resolution, {conflict: DeletedBookConflict}>;
type UploadResults = Awaited<ReturnType<SyncSession['uploads']['write']>>;

/**
 * Vanlig synkronisering. Fasene i rekkefølge:
 * 1. Ingen lokalt arbeid, eller manuell kontroll uten endringer i Dropbox: avslutt tidlig.
 * 2. Les biblioteket og flettegrunnlaget fra Dropbox under den delte låsen (readRemoteLibrary), og
 *    la plasseringen av sang- og setlistefilene avgjøre koblinger og slettemerker (inspectRemovals).
 *    Setlister slettet her får slettemerke (markDeletedSetlists), og en fil funnet i Deleted gir
 *    kvittering.
 * 3. Flett lokalt og fjernt bibliotek, opprett sangbokmapper, ta inn nye sang- og setlistefiler
 *    (discover) og reserver nye stier (mergeLibrary). Innhold i en sangbok slettet uten gjeldende
 *    målbok venter i én post per sangbok (awaitChoices).
 * 4. Synkroniser hver fil i biblioteket med planen og lagringen alle filtyper har (syncFiles): innhold,
 *    for sanger også persondata, flytting og originaler. Manuelt hentes koblede filer enheten ikke har,
 *    med fil-ID-en i koblingen (#176). En ny fil, av alle filtyper, skrives først til mellomlageret og
 *    plasseres derfra (#177).
 * 5. Skriv biblioteket én gang, med koblingene fra planen, og bekreft det lokalt. Manuelt tas
 *    sangbøker og slettinger inn lokalt.
 * 6. Manuelt fjernes setlister med slettemerke (removeDeletedSetlists). Flytt filene til setlister med
 *    slettemerke til sangbokens Deleted (trashFiles), og setlistefilene i slettede sangbøker til
 *    sangboken koblingen peker på, med sangenes flytter (moveSetlists): biblioteket er skrevet og
 *    godkjenner flyttingen. Midlertidig etter skrivingen, med en skriving til når noe er flyttet
 *    (#178, #179).
 * 7. Fullfør arkivering og navneendringer.
 */
export async function run(s: SyncSession, manual: boolean, resolution?: Resolution) {
  // The answer about content in a deleted songbook (#170), or a song conflict choice. The answer is
  // given at Synkroniser and is processed as Synkroniser.
  const answer = resolution?.conflict.kind === 'deleted-book' ? (resolution as BookResolution) : undefined,
    fileResolution = answer ? undefined : (resolution as FileDecision | undefined);
  if (answer) manual = true;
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
    !s.snapshot.songs.some(song => s.state.manifest.deletedSongs?.[song.id]) &&
    !s.snapshot.songbooks.some(book => s.state.manifest.books[book.id]?.deleted);
  delete s.state.error;
  delete s.state.failure;
  s.state.pending = true;
  s.state.awaitingDownload = false;
  try {
    // A cursor-only check has no namespace effects and needs no shared fence.
    // Ignore only our mutex and diagnostic log; library/provenance changes
    // still require fenced, fresh processing. No stale snapshot is published.
    if (
      cleanState &&
      manual &&
      !resolution &&
      !hasLocalWork(s) &&
      s.state.remote &&
      !s.state.conflicts.length &&
      s.state.localGeneration === s.generation &&
      (await confirmUnchanged(s, library))
    )
      return s.state;
    const {manifestFile, remote, base, publishedIds} = await readRemoteLibrary(s, manual);
    holdFirstJoinMatches(s);
    // The answer sees where the files lie now: inspectRemovals has run.
    if (answer) await answerChoice(s, remote, answer);
    await markDeletedSetlists(s, remote);
    confirmTrashed(s, remote);
    await followStoredTargets(s, remote, manual);
    const {local, merged, pendingNames} = await mergeLibrary(s, remote, base, publishedIds, manual);
    awaitChoices(s, merged);
    await reservePaths(s, merged);
    const songs = await syncSongs(s, remote, merged, publishedIds, manual, fileResolution);
    // As for songs, a published link stays as Dropbox has it until the plan finishes the file.
    // Temporarily until the setlist files move in the plan (#178): a link to a deleted songbook gets the
    // target the merge gave it, so the library written authorizes the move after the write.
    const readySongs = songs.readySongs,
      readySetlists: Record<string, SetlistLink> = {
        ...Object.fromEntries(
          Object.entries(remote.setlists ?? {}).map(([id, link]) => [
            id,
            remote.books[link.songbookId]?.deleted && merged.setlists?.[id] ? merged.setlists[id] : link,
          ]),
        ),
      };
    // Temporarily moved after the library is written (#178): an upload to a file that is to be moved
    // waits for the move.
    const waiting = new Set<string>(),
      setlistContext: SyncContext = {
        remote,
        merged,
        publishedIds: new Set(Object.keys(remote.setlists ?? {})),
        manual,
        resolution: fileResolution,
        ready: readySetlists,
      },
      setlistSteps = {
        hold: (batch: SongBatch, plans: FilePlan[]) => holdSetlistUploads(s, batch, plans, merged.books, waiting),
      };
    let setlists = await syncFiles(s, setlistKind, setlistContext, setlistSteps);
    let complete = songs.complete;
    // The library gets the links the plan has finished, for every file kind, in one write.
    merged.songs = readySongs;
    if (Object.keys(readySetlists).length) merged.setlists = readySetlists;
    else delete merged.setlists;
    complete = settleBooks(merged, remote, readySongs, pendingNames) && complete;
    await writeLibrary(s, manifestFile, merged);
    if (manual) await finishRemovals(s);
    acknowledgeLibrary(s, merged, local);
    if (manual) await applyLibrary(s, merged, local, removeDeletedSetlists(s, merged));
    const trashed = await trashFiles(s, merged);
    const moved = await moveSetlists(s, merged);
    // Temporarily until the setlist files move in the plan (#178): an upload that waited for the move
    // goes through the plan once more, in the same run.
    if (moved && waiting.size) {
      const moving = Object.fromEntries(Object.entries(merged.setlists ?? {}).filter(([id]) => waiting.has(id)));
      waiting.clear();
      setlists =
        (await syncFiles(s, setlistKind, {...setlistContext, merged: {...merged, setlists: moving}}, setlistSteps)) &&
        setlists;
    }
    complete &&= setlists && !waiting.size;
    if (trashed || moved) await writeMoves(s, merged);
    complete = (await settleNamespace(s, merged)) && complete;
    await clearReceipts(s, merged);
    // Every item on the device, of every file kind, has its link ready: a file held back waits (#176).
    const ready: Record<FileKind['field'], Record<string, FileLink>> = {songs: readySongs, setlists: readySetlists};
    complete &&=
      !s.state.conflicts.length &&
      !fileKinds.some(kind =>
        kind
          .items(s.snapshot)
          .some(item => kind.own(item) && !merged[kind.deletedField]?.[item.id] && !ready[kind.field][item.id]),
      );
    complete &&= !Object.values(s.state.uploadIndex?.value.entries ?? {}).some(claim => !claimReady(claim, merged));
    // A file changed only in Dropbox waits for Synkroniser, for every file kind (#176).
    if (
      fileKinds.some(kind =>
        Object.values(ready[kind.field]).some(
          link => kind.items(s.snapshot).some(item => item.id === link.id) && unprocessed(s, kind, link),
        ),
      )
    ) {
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
    return s.state;
  } catch (error) {
    await recordFailure(s, error);
    throw error;
  }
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
async function readRemoteLibrary(s: SyncSession, manual: boolean) {
  // Taken straight from our own release, the lock proves no device has changed the namespace
  // since this run's index refresh: the index is still current and needs no second listing.
  if (!((await s.fence.acquire()) && s.indexFresh)) await s.step(() => s.index.refresh());
  // A current index names the library's rev; the stored copy at that rev needs no download.
  const manifestFile = await s.read(libraryPath);
  if (manifestFile)
    s.state.library = {id: manifestFile.id, rev: manifestFile.rev, value: parseManifest(manifestFile.text)};
  if (!manifestFile && s.state.library)
    throw new SyncFailure({code: failureCodes.manifest, stage: 'sync.manifest'}, 'Kjent bibliotekmetadata mangler.');
  await s.namespace.recover();
  const remote = manifestFile ? parseManifest(manifestFile.text) : emptyManifest();
  const published = structuredClone(remote);
  s.uploads.observeManifest(published);
  s.claims = Object.values((await s.uploads.claims()).entries).filter(claim => !claimReady(claim, published));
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
  // Song moves not yet confirmed by the library (#178).
  Object.assign(base.songs, structuredClone(s.state.movedSongs));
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
  if (s.identities.reconcile(remote)) {
    s.snapshot = s.identities.project();
    await s.save();
  }
  const publishedIds = new Set([...Object.keys(s.state.manifest.songs), ...Object.keys(remote.songs)]);
  await inspectRemovals(s, remote);
  s.removedIds = new Set(Object.keys(remote.deletedSongs ?? {}));
  await s.uploads.recover();
  for (const kind of fileKinds)
    for (const [id, link] of Object.entries(s.confirmedLinks[kind.field] ?? {}))
      ((base[kind.field] ??= {}) as Record<string, FileLink>)[id] ??= structuredClone(link);
  if (s.identities.reconcile(remote)) {
    s.snapshot = s.identities.project();
    await s.save();
  }
  await inspectRemovals(s, remote);
  s.state.skipped = {};
  if (manual) await refreshBookNames(s, remote);
  const joinedBooks = s.identities.books(remote),
    joinedSongs = await s.identities.songs(remote, ownSong, s.uploads.discard, s.uploads.discardMany);
  if (joinedBooks || joinedSongs) {
    s.snapshot = s.identities.project();
    await s.save();
  }
  return {manifestFile, remote, base, publishedIds};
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
        s.state.held[item.id] = true;
        s.state.awaitingDownload = true;
      }
    }
  }
}

/** Fletter lokalt og fjernt bibliotek og oppretter sangbokmappene. Manuelt også nye filer i Private. */
async function mergeLibrary(
  s: SyncSession,
  remote: Manifest,
  base: Manifest,
  publishedIds: Set<string>,
  manual: boolean,
) {
  // A deleted import's songs are removed from the remote library before it is merged.
  if (manual) await removeImports(s, remote);
  let local = localManifest(s);
  // The automatically seeded Standard book is not a conflicting user edit on a new device.
  if (s.identities.emptySeed() && Object.keys(remote.books).length) local.books = {};
  let merged = mergeManifest(base, local, remote);
  const pendingNames = await ensureBooks(s, merged);
  if (manual) {
    await discover(s, merged, publishedIds);
    if (await s.identities.songs(merged, ownSong, s.uploads.discard, s.uploads.discardMany)) {
      const previous = local;
      s.snapshot = s.identities.project();
      local = localManifest(s);
      for (const id of Object.keys(previous.songs)) if (!local.songs[id] && !remote.songs[id]) delete merged.songs[id];
      await s.save();
    }
    // New imported songs have no personal file yet, so they are not treated as published.
    for (const id of await fetchImports(s, merged)) publishedIds.delete(id);
    merged = mergeManifest(base, local, merged);
  }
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

/** Felles bokføring for sangene i én kjøring: hvilke som feilet, og om kjøringen er komplett. */
function songBatch(s: SyncSession) {
  const batch = {
    complete: true,
    failed: new Set<string>(),
    fail(id: string, error: unknown) {
      batch.complete = false;
      batch.failed.add(id);
      if (error instanceof SkippedFile) {
        (s.state.skipped ??= {})[id] = true;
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
            batch.fail(intent.songId, new SyncFailure(result.failure, 'En fil ble ikke overført.'));
        }
        return results;
      } catch (error) {
        if (fatal(error)) throw error;
        for (const intent of intents) batch.fail(intent.songId, error);
        await s.save();
        return new Map() as UploadResults;
      }
    },
  };
  return batch;
}
type SongBatch = ReturnType<typeof songBatch>;

/** Synkroniserer sangene i det flettede biblioteket. Svarer med sangene som er klare til publisering. */
async function syncSongs(
  s: SyncSession,
  remote: Manifest,
  merged: Manifest,
  publishedIds: Set<string>,
  manual: boolean,
  resolution?: FileDecision,
) {
  const readySongs: Manifest['songs'] = Object.fromEntries(
    Object.entries(remote.songs).filter(([id]) => publishedIds.has(id)),
  );
  const complete = await syncFiles(
    s,
    songKind,
    {remote, merged, publishedIds, manual, resolution, ready: readySongs},
    {
      before: (batch, entries) => seedPersonalFiles(s, batch, entries as SongLink[], publishedIds),
      move: (batch, plans, contentResults) => moveSongs(s, batch, plans, contentResults, merged),
    },
  );
  return {complete, readySongs};
}

interface SyncContext {
  remote: Manifest;
  merged: Manifest;
  publishedIds: Set<string>;
  manual: boolean;
  resolution?: FileDecision;
  /** Koblingene som er klare til publisering. */
  ready: Record<string, FileLink>;
}

/**
 * Synkroniserer filene av én filtype i det flettede biblioteket, med samme plan, opplasting og lagring
 * for alle filtyper (#176, #177): planlegg, last opp innholdet gjennom sangenes kø, flytt, og lagre.
 * Svarer om alle er ferdige.
 */
async function syncFiles(
  s: SyncSession,
  kind: FileKind,
  context: SyncContext,
  steps: {
    before?(batch: SongBatch, entries: FileLink[]): Promise<void>;
    /** Midlertidig til #178: setlistene holder tilbake en opplasting som venter på flytting. */
    hold?(batch: SongBatch, plans: FilePlan[]): void;
    move?(batch: SongBatch, plans: FilePlan[], contentResults: UploadResults): Promise<void>;
  },
) {
  const batch = songBatch(s);
  // Content in a songbook deleted without a current target waits for the user's choice (#173), and
  // content in a songbook the library does not have waits for it.
  const entries = Object.values(kind.links(context.merged)).filter(
    link => context.merged.books[link.songbookId] && !awaitsChoice(context.merged, link.songbookId),
  );
  await steps.before?.(batch, entries);
  const plans = await planFiles(s, kind, batch, entries, context);
  steps.hold?.(batch, plans);
  const contentResults = await batch.send(
    plans.flatMap(plan => (plan.contentIntent && !batch.failed.has(plan.link.id) ? [plan.contentIntent] : [])),
  );
  for (const plan of plans) {
    const result = plan.contentIntent && contentResults.get(plan.contentIntent.key);
    if (result && 'value' in result) plan.content = result.value;
  }
  await steps.move?.(batch, plans, contentResults);
  await finishFiles(s, kind, batch, plans, contentResults, context.manual, context.ready);
  return batch.complete;
}

async function seedPersonalFiles(s: SyncSession, batch: SongBatch, entries: SongLink[], publishedIds: Set<string>) {
  // First-join conflicts need concrete remote personal revisions. Establish
  // these defaults in a batch rather than one upload per discovered match.
  const seeds: UploadIntent[] = [];
  await s.parallel(entries, async entry => {
    if (publishedIds.has(entry.id) || s.state.held?.[entry.id]) return;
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
      batch.fail(entry.id, error);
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
    if (s.state.held?.[entry.id] || batch.failed.has(entry.id)) return;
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
    const desired = `${kind.plan.destination(s, entry, merged.books)}/${entry.path.split('/').at(-1)}`;
    const localSame = Boolean(
      current &&
      base &&
      prior &&
      kind.plan.unchanged(s, current, entry, base) &&
      current.songbookId === entry.songbookId &&
      entry.path === desired,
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
      batch.fail(entry.id, error);
      await s.save();
    }
  });
  return plans;
}

/** En fil som skal ligge direkte i `parent`, i sangboken koblingen peker på. */
interface FileMove {
  key: string;
  link: SongLink | SetlistLink;
  file: {id: string; path: string};
  parent: string;
}

/**
 * Sangenes flytter: flytter filene gjennom køen med Dropbox-ID og mål relativt til mappens ID, med
 * koblingen som fullmakt. Et navn som er tatt, gir ` (2)`, ` (3)` osv.; ingen fil overskrives. En fil
 * som alt ligger der den skal, står. `source` gir kildebokens mappe-ID for en fil som flyttes. Svarer
 * om noe ble flyttet.
 */
async function moveFiles(s: SyncSession, moves: FileMove[], source?: (move: FileMove) => string | undefined) {
  const transfers: MoveEntry[] = [];
  const targets = new Set<string>();
  for (const move of moves) {
    const baseTarget = move.parent + '/' + move.file.path.split('/').at(-1);
    let target = baseTarget,
      n = 1;
    while (targets.has(pathKey(target)) || (s.index.find(target) && s.index.find(target)!.id !== move.file.id))
      target = numberedPath(baseTarget, ++n);
    targets.add(pathKey(target));
    if (move.file.path === target) continue;
    const sourceBookFolderId = source?.(move),
      destination = await s.folder(move.parent);
    transfers.push({
      key: move.key,
      from: move.file.id,
      to: target,
      toReference: destination.id + '/' + target.split('/').at(-1),
      fileId: move.file.id,
      link: {...move.link, path: target},
      ...(sourceBookFolderId ? {sourceBookFolderId} : {}),
    });
  }
  if (transfers.length) await s.namespace.move(transfers);
  return Boolean(transfers.length);
}

/** Flytter sangfiler til riktig sangbok og område etter opplastingen av innholdet. */
async function moveSongs(
  s: SyncSession,
  batch: SongBatch,
  plans: FilePlan[],
  contentResults: UploadResults,
  merged: Manifest,
) {
  const moves: FileMove[] = [];
  for (const plan of plans) {
    if (batch.failed.has(plan.link.id)) continue;
    // The plan has the uploaded file already (syncFiles); a file whose upload failed is not moved.
    const result = plan.contentIntent && contentResults.get(plan.contentIntent.key);
    if (plan.contentIntent && (!result || !('value' in result))) continue;
    if (!plan.content) continue;
    if (plan.contentIntent?.rev === null) plan.link.path = plan.content.path;
    moves.push({
      key: 'song:' + plan.link.id,
      link: plan.link as SongLink,
      file: plan.content,
      parent: songDestination(s, plan.link, merged.books),
    });
  }
  const moved = await moveFiles(s, moves, move => {
    const source = songLocation(move.file.path),
      sourceBookFolderId = source && s.index.find(source.bookPath)?.id;
    if (!source || (s.state.remote && !sourceBookFolderId)) throw new RetrySync();
    return sourceBookFolderId;
  });
  if (moved)
    for (const plan of plans) {
      const receipt = s.state.movedSongs?.[plan.link.id];
      if (receipt && plan.content) {
        plan.content = {...plan.content, path: receipt.path};
        plan.link.path = receipt.path;
      }
    }
}

/**
 * Flytter setlistefilene i slettede sangbøker til Private i sangboken koblingen peker på, med
 * sangenes flytter (#168). Kommer etter skrivingen av biblioteket: koblingen der er fullmakten.
 * Koblingen får den nye stien. Svarer om noe ble flyttet.
 */
async function moveSetlists(s: SyncSession, merged: Manifest) {
  const moves = await setlistMoves(s, merged);
  // The queue checks that the file still lies directly in Private of the deleted book.
  const source = (move: FileMove) => s.index.find(move.file.path.split('/').slice(0, 3).join('/'))?.id;
  if (!(await moveFiles(s, moves, source))) return false;
  followMovedFiles(s, merged);
  return true;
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
    if (batch.failed.has(plan.link.id)) return;
    if (plan.contentIntent) {
      const result = contentResults.get(plan.contentIntent.key);
      if (!result || !('value' in result)) return;
    }
    try {
      finishing.push(await finishFile(s, kind, plan));
    } catch (error) {
      if (fatal(error)) throw error;
      batch.fail(plan.link.id, error);
      await s.save();
    }
  });
  const finalResults = await batch.send(finishing.flatMap(plan => plan.intents));
  for (const plan of finishing) {
    const {link, local} = plan;
    if (batch.failed.has(link.id) || plan.intents.some(intent => !finalResults.has(intent.key))) continue;
    const item = {...plan.chosen, songbookId: manual ? link.songbookId : (local?.songbookId ?? link.songbookId)};
    if (!kind.plan.store(s, plan, finalResults, item)) {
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
 * Holder igjen sangbøker som ikke kan publiseres ennå: en slettet sangbok med sanger som
 * ikke er flyttet til målboken, og en sangbok med samme navn som en annen. En sangbok slettet uten
 * gjeldende målbok publiseres som slettet; innholdet venter i en post (#173). Svarer false hvis noe
 * ble holdt igjen.
 */
function settleBooks(merged: Manifest, remote: Manifest, readySongs: Manifest['songs'], pendingNames: Set<string>) {
  let complete = true;
  for (const [id, book] of Object.entries(merged.books))
    if (book.deleted && !awaitsChoice(merged, id) && Object.values(readySongs).some(song => song.songbookId === id)) {
      if (!remote.books[id])
        throw new SyncFailure(
          {code: failureCodes.bookChanges, stage: 'sync.book-state'},
          'Flytting av sangene er ikke fullført.',
        );
      merged.books[id] = remote.books[id];
      // The setlists in the book wait with it: the merge gave their links the target.
      for (const link of Object.values(remote.setlists ?? {}))
        if (link.songbookId === id && merged.setlists?.[link.id]) merged.setlists[link.id] = link;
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
        for (const [songId, link] of Object.entries(merged.songs))
          if (link.songbookId === id) delete merged.songs[songId];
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
 * Midlertidig til #178 og #179: skriver biblioteket en gang til når filer er flyttet etter den første
 * skrivingen (setlistefiler fra slettede sangbøker, og filer til Deleted), og bekrefter det.
 */
async function writeMoves(s: SyncSession, merged: Manifest) {
  const text = JSON.stringify(merged);
  parseManifest(text);
  await s.write(libraryPath, text, s.state.library?.rev ?? null);
  acknowledgeLinks(s, merged);
  if (merged.deletedSetlists) s.state.manifest.deletedSetlists = {...merged.deletedSetlists};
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
  if (merged.deletedSongs) s.state.manifest.deletedSongs = {...merged.deletedSongs};
  if (merged.deletedSetlists) s.state.manifest.deletedSetlists = {...merged.deletedSetlists};
  for (const book of Object.values(merged.books).filter(b => b.deleted)) s.state.manifest.books[book.id] = {...book};
  for (const [key, copy] of Object.entries(s.state.reservations))
    if (
      key.startsWith('copy:') &&
      !s.state.decisions[`${key.slice(5)}:content`] &&
      (merged.songs[copy.id] || merged.deletedSongs?.[copy.id])
    )
      delete s.state.reservations[key];
}

/** Manuell synkronisering: tar sangbøker og slettinger inn lokalt og rydder persondata. */
async function applyLibrary(
  s: SyncSession,
  merged: Manifest,
  local: Manifest,
  setlists: ReturnType<typeof removeDeletedSetlists>,
) {
  const books = Object.values(merged.books)
    .filter(b => !b.deleted && !local.books[b.id]?.deleted)
    .map(({id, name}) => ({
      ...s.snapshot.songbooks.find(b => b.id === id),
      id,
      name: s.state.renames?.[id] ? (s.snapshot.songbooks.find(b => b.id === id)?.name ?? name) : name,
    }));
  const deleted = s.snapshot.songbooks
    .filter(b => merged.books[b.id]?.deleted || (!local.books[b.id] && !merged.books[b.id]))
    .map(b => b.id);
  const cleanup = Object.keys(merged.deletedSongs ?? {}).flatMap(id => {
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
  s.state.manifest = structuredClone(merged);
  const removed = removedChanges(s, merged);
  // A songbook with content waiting for the user's choice stays on the device (#173).
  const waiting = new Set(
    s.state.conflicts.flatMap(conflict => (conflict.kind === 'deleted-book' ? [conflict.songbookId] : [])),
  );
  await s.save({
    books,
    deleteBooks: [...new Set([...deleted, ...removed.deleteBooks])].filter(id => !waiting.has(id)),
    deleteSongs: removed.deleteSongs,
    ...setlists,
  });
  await s.namespace.remove(cleanup);
}

/**
 * Arkiverer slettede sangbøker og fullfører navneendringer. Svarer false hvis en navneendring må vente
 * på en senere kjøring.
 */
async function settleNamespace(s: SyncSession, merged: Manifest) {
  const publish = async (value: Manifest) => {
    const text = JSON.stringify(value);
    parseManifest(text);
    await s.write(libraryPath, text, s.state.library?.rev ?? null);
    for (const book of Object.values(value.books))
      if (book.deleted || s.state.manifest.books[book.id]) s.state.manifest.books[book.id] = structuredClone(book);
    for (const link of Object.values(value.songs)) {
      const previous = s.state.manifest.songs[link.id];
      if (previous?.fileId === link.fileId && previous?.songbookId === link.songbookId)
        s.state.manifest.songs[link.id] = structuredClone(link);
    }
    await s.save();
  };
  await archiveBooks(merged, s.files, s.state, {
    check: () => s.check(),
    save: () => s.save(),
    find: s.index.find,
    move: s.namespace.move,
    publish,
  });
  const names = await finishBookNames(s, merged);
  if (names.changed) await publish(merged);
  s.state.archivePending = names.waiting;
  return !names.waiting;
}

/** Fjerner kvitteringer for flyttinger og nye sangbøker som biblioteket nå bekrefter. */
async function clearReceipts(s: SyncSession, merged: Manifest) {
  await s.uploads.clearClaims(merged);
  for (const id of Object.keys(s.state.movedSongs ?? {}))
    if (
      (s.state.manifest.songs[id] &&
        merged.songs[id] &&
        s.state.manifest.songs[id].songbookId === merged.songs[id].songbookId) ||
      merged.deletedSongs?.[id]
    )
      delete s.state.movedSongs![id];
  for (const [id, receipt] of Object.entries(s.state.movedPublications ?? {}))
    if (merged.songs[id]?.fileId === receipt.fileId || merged.deletedSongs?.[id]) delete s.state.movedPublications![id];
  for (const id of Object.keys(s.state.movedBooks ?? {}))
    if (s.state.manifest.books[id] && merged.books[id] && s.state.manifest.books[id].name === merged.books[id].name)
      delete s.state.movedBooks![id];
  for (const id of Object.keys(s.state.createdBooks ?? {}))
    if (s.state.manifest.books[id] && merged.books[id] && s.state.manifest.books[id].name === merged.books[id].name)
      delete s.state.createdBooks![id];
}

async function recordFailure(s: SyncSession, error: unknown) {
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
