import {RetrySync, SyncFailure, failureCodes} from '../core/failure.ts';
import {same} from './model.ts';
import {isBookPath, libraryPath, stagingPath, uploadIndexPath} from '../core/paths.ts';
import type {RemoteFiles, UploadJob} from '../core/sync-model.ts';
import type {Manifest, SyncState, UploadClaim, UploadIndex} from './state.ts';
import {fileKind, namedKind} from './kinds.ts';

export function parseUploadIndex(text: string): UploadIndex {
  try {
    const value = JSON.parse(text);
    if (
      value?.version !== 1 ||
      !value.entries ||
      typeof value.entries !== 'object' ||
      Array.isArray(value.entries) ||
      (value.libraryRev !== undefined &&
        value.libraryRev !== null &&
        (typeof value.libraryRev !== 'string' || !value.libraryRev))
    )
      throw Error();
    const ids = new Set<string>();
    const owners = new Map<string, string>();
    const validId = (id: unknown) =>
      typeof id === 'string' &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(id) &&
      !['__proto__', 'constructor', 'prototype'].includes(id);
    for (const [id, row] of Object.entries(value.entries) as [string, UploadClaim][]) {
      // The claim names the file kind (#177); the link has the form that kind requires. A claim without
      // a kind, as older code wrote it, is of the kind the descriptions name for it.
      const kind = namedKind(row?.field);
      if (kind && row.field === undefined) row.field = kind.field;
      if (
        !/^[a-f0-9-]{36}$/.test(id) ||
        row.operationId !== id ||
        !kind ||
        !['content', 'original'].includes(row.role) ||
        !validId(row.song?.id) ||
        !kind.claimable(row.song, row.role) ||
        !validId(row.book?.id) ||
        row.book.id !== row.song.songbookId ||
        typeof row.book.name !== 'string' ||
        !row.book.name ||
        typeof row.book.folderId !== 'string' ||
        !row.book.folderId ||
        !isBookPath(row.book.path ?? '') ||
        row.stagePath !== stagingPath(id) ||
        typeof row.fileId !== 'string' ||
        !row.fileId ||
        typeof row.rev !== 'string' ||
        !row.rev ||
        (row.owner !== undefined && (typeof row.owner !== 'string' || !/^[a-f0-9-]{36}$/.test(row.owner))) ||
        ids.has(row.fileId) ||
        (owners.has(row.book.folderId) && owners.get(row.book.folderId) !== row.book.id)
      )
        throw Error();
      owners.set(row.book.folderId, row.book.id);
      // New content is placed directly in the book's Private, as a file of the claim's kind.
      const folder = row.role === 'content' ? 'Private' : 'Originals',
        place = kind.locate(row.target);
      if (
        typeof row.target !== 'string' ||
        !row.target.startsWith(row.book.path + '/' + folder + '/') ||
        row.target.slice((row.book.path + '/' + folder + '/').length).includes('/') ||
        (row.role === 'content' && place?.area !== 'Private')
      )
        throw Error();
      ids.add(row.fileId);
    }
    return value;
  } catch (cause) {
    throw new SyncFailure(
      {code: failureCodes.manifest, stage: 'sync.upload-index'},
      'Ugyldig metadata for uferdige opplastinger.',
      cause,
    );
  }
}
/** Kravet er innfridd: biblioteket har koblingen til filen, i filtypen kravet navngir (#177). */
export function claimReady(claim: UploadClaim, manifest: Manifest) {
  const kind = fileKind(claim.field);
  if (manifest[kind.deletedField]?.[claim.song.id] || manifest.books[claim.book.id]?.deleted) return true;
  return Object.values(kind.links(manifest)).some(link =>
    claim.role === 'content'
      ? link.fileId === claim.fileId
      : (link as {originalFile?: {fileId: string}}).originalFile?.fileId === claim.fileId,
  );
}
/** Provenance bridge only: entries are never a ready-song acknowledgement. */
export function uploadBridge(
  files: RemoteFiles,
  state: SyncState,
  hooks: {check(): Promise<void>; save(): Promise<void>},
) {
  let loaded = false;
  async function load() {
    if (!loaded) {
      await hooks.check();
      const file = await files.read(uploadIndexPath);
      await hooks.check();
      state.uploadIndex = file ? {id: file.id, rev: file.rev, value: parseUploadIndex(file.text)} : undefined;
      const anchor = state.uploadIndex?.value.libraryRev;
      if (anchor !== undefined && anchor !== (state.library?.rev ?? null)) {
        // Listing, library and index are separate Dropbox reads. A newer index
        // may have already cleared the claims that our older library still needs.
        // Revisions are opaque: the index anchor can also be older, so verify the
        // actual library once rather than blindly retrying unequal revisions.
        await hooks.check();
        const actual = await (files.inspectFile ?? files.read)(libraryPath);
        await hooks.check();
        if ((actual?.rev ?? null) !== (state.library?.rev ?? null)) throw new RetrySync();
      }
      loaded = true;
    }
    return state.uploadIndex?.value ?? {version: 1 as const, entries: {}};
  }
  async function store(value: UploadIndex) {
    value = {...value, libraryRev: state.library?.rev ?? null};
    const previous = state.uploadIndex;
    await hooks.check();
    let file;
    try {
      file = await files.write(uploadIndexPath, JSON.stringify(value), previous?.rev ?? null);
    } catch (error) {
      if (error instanceof SyncFailure && error.info.code === failureCodes.changed) throw new RetrySync();
      throw error;
    }
    await hooks.check();
    state.uploadIndex = {id: file.id, rev: file.rev, value};
    await hooks.save();
  }
  async function publish(jobs: UploadJob[], manifest: Manifest) {
    const current = await load(),
      value: UploadIndex = {
        version: 1,
        entries: Object.fromEntries(
          Object.entries(current.entries).filter(([, claim]) => !claimReady(claim, manifest)),
        ),
      };
    for (const job of jobs) {
      const c = job.creation!;
      if (!c?.file) continue;
      const song = job.link ?? fileKind(job.field).links(state.manifest)[job.songId],
        book = c.book ?? (song && state.folders[song.songbookId]);
      if (!song || !book?.folderId)
        throw new SyncFailure(
          {code: failureCodes.manifest, stage: 'sync.upload-index'},
          'Opplastingen mangler bekreftet sangbokidentitet.',
        );
      if (
        Object.values(value.entries).some(claim => claim.book.folderId === book.folderId && claim.book.id !== book.id)
      )
        throw new RetrySync();
      if (
        job.kind === 'original' &&
        Object.values(value.entries).some(
          claim => claim.role === 'original' && claim.song.id === job.songId && claim.fileId !== c.file!.id,
        )
      )
        throw new RetrySync();
      const operationId = c.path.split('/').at(-1)!.slice(0, -4);
      value.entries[operationId] = {
        operationId,
        field: job.field,
        role: job.kind === 'original' ? 'original' : 'content',
        song: {...song, ...(job.kind === 'content' ? {fileId: c.file.id, path: job.path} : {})} as UploadClaim['song'],
        book: {...book},
        stagePath: c.path,
        target: job.path,
        fileId: c.file.id,
        rev: c.file.rev,
        ...(state.mutationOwner ? {owner: state.mutationOwner} : {}),
      };
    }
    // CAS precedes every move plan, including replays and alternate destinations.
    // A stale snapshot retries before making files visible in the user's folders.
    await store(value);
  }
  async function clearReady(manifest: Manifest) {
    const current = await load(),
      entries = Object.fromEntries(Object.entries(current.entries).filter(([, claim]) => !claimReady(claim, manifest)));
    if (!same(entries, current.entries) || (state.uploadIndex && current.libraryRev !== (state.library?.rev ?? null)))
      await store({version: 1, entries});
  }
  async function release(jobs: UploadJob[]) {
    await forget(new Set(jobs.flatMap(job => (job.creation ? [job.creation.path] : []))));
  }
  /** Removes the claims for the files with these staging paths. */
  async function forget(stagePaths: Set<string>) {
    const current = await load();
    const entries = Object.fromEntries(
      Object.entries(current.entries).filter(([, claim]) => !stagePaths.has(claim.stagePath)),
    );
    if (!same(entries, current.entries)) await store({version: 1, entries});
  }
  return {load, publish, clearReady, release, forget};
}
