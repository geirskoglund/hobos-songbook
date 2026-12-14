import type {syncStorage, SyncSnapshot} from './store.ts';
import {parseManifest, same} from './model.ts';
import {
  type BookLink,
  type FileReceipt,
  type FileValue,
  type FolderEntry,
  type RemoteFiles,
  type SharedListing,
  type UploadJob,
} from '../core/sync-model.ts';
import {emptyManifest, type NamespaceJob, type SyncState, type UploadClaim} from './state.ts';
import {DeferredSync, failureCodes, SyncFailure, RetrySync} from '../core/failure.ts';
import {libraryPath, stagingFolder} from '../core/paths.ts';
import {indexedFiles, pathKey} from './remote.ts';
import {syncIdentities} from './identities.ts';
import {uploadQueue} from './uploads.ts';
import {namespaceQueue} from './namespace.ts';
import {mutationFence} from './mutation.ts';
import {fileKind, fileKinds, type FileKind, type FileLink} from './kinds.ts';

/** The calls that change something in Dropbox, each with the control right before it (#269). */
const changingCalls = [
  'write',
  'beginUpload',
  'beginUploadBatch',
  'commitBatch',
  'moveBatch',
  'deleteBatch',
  'createFoldersBatch',
  'folder',
  'move',
  'removeEmpty',
  'deleteFile',
  'deleteFiles',
] as const satisfies (keyof RemoteFiles)[];

export class PausedSync extends DeferredSync {
  constructor() {
    super('session', 'Synkronisering er pauset mens en sang er åpen.');
  }
}
export interface SyncHooks {
  valid(): boolean;
  changed(): void;
  failed?(error: unknown): void;
  idle?(): void;
}
type SyncStorage = ReturnType<typeof syncStorage>;
type CommitChanges = Parameters<SyncStorage['commit']>[2];

/**
 * Tilstanden til én synkronisering og operasjonene alle delene av motoren bruker.
 * `start()` leser lokal tilstand på nytt og bygger køene for hver kjøring.
 */
export class SyncSession {
  readonly rawFiles: RemoteFiles;
  files: RemoteFiles;
  index!: ReturnType<typeof indexedFiles>;
  identities!: ReturnType<typeof syncIdentities>;
  uploads!: ReturnType<typeof uploadQueue>;
  namespace!: ReturnType<typeof namespaceQueue>;
  fence!: ReturnType<typeof mutationFence>;
  interruption: unknown;
  removedIds = new Set<string>();
  /** Koblingene køen har bekreftet i denne kjøringen, etter filtype. */
  confirmedLinks: Partial<Record<FileKind['field'], Record<string, FileLink>>> = {};
  publicationMoves: Set<string> | undefined;
  claims: UploadClaim[] = [];
  /** Shared-folder listings already received in this run, so a probe is not listed twice. */
  importListings = new Map<string, SharedListing>();
  /** The imports that answer for the files in their import folders in this run (#183). */
  answering = new Set<string>();
  /** The index was refreshed in this run, before the lock was taken. */
  indexFresh = false;
  /** Files read when they were found in this run, by file ID, so the plan reads each file once (#176). */
  found = new Map<string, FileValue>();
  /**
   * The rev and content_hash Dropbox's own answer to a move gave each file this run, by file ID (#178,
   * #158).
   */
  moved = new Map<string, {rev: string; hash?: string}>();
  /** The folders this run moved, where they lie now: the files in them have new revs no answer gave (#158). */
  movedFolders: string[] = [];
  snapshot!: SyncSnapshot;
  state!: SyncState;
  generation = 0;
  manualRecovery = false;

  readonly storage: SyncStorage;
  readonly accountId: string;
  readonly hooks: SyncHooks;

  constructor(storage: SyncStorage, files: RemoteFiles, accountId: string, hooks: SyncHooks) {
    this.storage = storage;
    this.rawFiles = files;
    this.files = files;
    this.accountId = accountId;
    this.hooks = hooks;
  }

  valid() {
    return this.hooks.valid();
  }
  /**
   * Before each call and while the run waits: whether the run may go on, by what it knows in memory, with
   * a lock renewal under way or due answered first. The local storage is not read (#269).
   */
  async check() {
    if (this.interruption) throw this.interruption;
    // A renewal under way or due is answered before the run goes on: a failed one stops it here (#171 4).
    await this.fence?.fresh();
    if (this.interruption) throw this.interruption;
    if (!this.valid()) throw new PausedSync();
  }
  /**
   * The control once before each step that changes something in Dropbox: no song is open, also in another
   * tab, and nothing has changed locally since the run read its state (#269).
   */
  async control() {
    await this.check();
    const latest = this.storage.status ? await this.storage.status() : await this.storage.snapshot(this.accountId);
    if (latest.journal.recoveryRequired && !this.manualRecovery)
      throw new DeferredSync('recovery', 'Lagrede endringer etter avbrudd venter på Synkroniser.');
    if (Object.keys(latest.journal.sessions).length) throw new PausedSync();
    if (latest.journal.generation !== this.generation)
      throw new DeferredSync(
        'changed',
        'Nyere lokale endringer venter. Synkroniseringen må fortsette fra nyeste versjon.',
      );
    if (!this.valid()) throw new PausedSync();
  }
  /** The files in Dropbox with the control before each call that changes something there (#269). */
  controlled(files: RemoteFiles): RemoteFiles {
    const controlled = {...files};
    for (const name of changingCalls) {
      const call = files[name] as ((...args: unknown[]) => Promise<unknown>) | undefined;
      if (call)
        (controlled as Record<string, unknown>)[name] = async (...args: unknown[]) => {
          await this.control();
          return call.apply(files, args);
        };
    }
    return controlled;
  }
  async step<T>(operation: () => Promise<T>): Promise<T> {
    await this.check();
    try {
      return await operation();
    } catch (error) {
      if (
        error instanceof SyncFailure &&
        [failureCodes.changed, failureCodes.missingFolder, failureCodes.missingFile].some(
          code => code === error.info.code,
        )
      )
        throw new RetrySync();
      throw error;
    }
  }
  async parallel<T>(entries: T[], operation: (entry: T) => Promise<void>) {
    let next = 0;
    await Promise.all(
      Array.from({length: Math.min(4, entries.length)}, async () => {
        while (next < entries.length && !this.interruption) {
          const entry = entries[next++];
          try {
            await operation(entry);
          } catch (error) {
            this.interruption = error;
          }
        }
      }),
    );
    if (this.interruption) throw this.interruption;
  }
  /** The save itself refuses a run that is older than the local changes, so no newer change is acknowledged. */
  async save(changes: CommitChanges = {}) {
    await this.check();
    await this.storage.commit(this.generation, this.state, this.identities.restore(changes), () => this.valid());
    this.hooks.changed();
  }
  async start() {
    const {storage, rawFiles, accountId} = this;
    const check = () => this.check(),
      control = () => this.control(),
      save = (changes?: CommitChanges) => this.save(changes);
    this.confirmedLinks = {};
    this.importListings = new Map();
    this.answering = new Set();
    this.indexFresh = false;
    this.found = new Map();
    this.moved = new Map();
    this.movedFolders = [];
    this.interruption = undefined;
    this.snapshot = await storage.snapshot(accountId);
    this.state = this.snapshot.state;
    this.generation = this.snapshot.journal.generation;
    this.identities = syncIdentities(this.snapshot);
    this.snapshot = this.identities.project();
    this.index = indexedFiles(this.controlled(rawFiles), this.state);
    this.namespace = namespaceQueue(this.index.files, this.state, {
      check,
      save,
      retireTemporary: job => this.retireTemporary(job),
      freshList: rawFiles.list,
      find: this.index.find,
      removed: entry => {
        const current = this.index.find(entry.fileId);
        if (entry.category !== 'staging' || (current && pathKey(current.path) === pathKey(entry.path)))
          this.index.forget(entry.fileId);
      },
      receipt: async job => {
        if (storage.transport) await storage.transport(accountId, job);
        else await save();
      },
      moved: (entry, value) => {
        const {state} = this;
        // The moved file's link is the receipt of its own kind, for every file kind (#178), and updates
        // the reservation the device has; it never makes a new one, so a file the device does not have
        // is not taken for one deleted here. The kind is the one of the target.
        const kind = entry.link && fileKinds.find(kind => kind.locate(entry.to));
        if (entry.link && kind) {
          const link = {...entry.link, fileId: value.id, path: value.path},
            reservations = kind.reservations(state);
          if (value.rev) this.moved.set(value.id, {rev: value.rev, ...(value.hash ? {hash: value.hash} : {})});
          if (reservations[link.id]) reservations[link.id] = kind.plan.reserve(link);
          if (entry.publication) {
            (state.movedPublications ??= {})[kind.itemKey(link.id)] = link;
            this.publicationMoves?.add(kind.itemKey(this.identities.localId(kind.field, link.id)));
            // The file is the one the stored content was read from: a move leaves the content as it was
            // (#159). Only Dropbox's own answer to the move gives the new rev.
            const known = state.publicationContent?.[value.id];
            if (value.rev && known?.rev === entry.publication.rev) known.rev = value.rev;
          } else ((state[kind.movedField] ??= {}) as Record<string, FileLink>)[link.id] = link;
        }
        if (entry.folder) this.movedFolders.push(value.path);
        if (entry.book) {
          const book = {...entry.book, folderId: value.id, path: value.path};
          state.folders[book.id] = book;
          (state.movedBooks ??= {})[book.id] = book;
        }
      },
    });
    this.files = {
      ...this.index.files,
      folder: this.namespace.folder,
      deleteFiles: this.namespace.remove,
      deleteFile: async (path, rev) => {
        const entry = (await this.index.files.metadata?.(path)) ?? this.index.find(path);
        if (!entry?.id) return;
        await this.namespace.remove([
          {
            key: path,
            path,
            fileId: entry.id,
            rev,
            category: path.startsWith(stagingFolder + '/') ? 'staging' : 'personal',
          },
        ]);
      },
    };
    this.fence?.stop();
    this.fence = mutationFence(rawFiles, this.state, {
      check,
      control,
      save,
      // A failed renewal stops the run at its next step (#171 4).
      interrupt: error => {
        this.interruption ??= error;
      },
      released: async () => {
        const {mutationOwner, mutationRelease} = this.state;
        if (storage.releaseReceipt && mutationOwner)
          await storage.releaseReceipt(accountId, mutationOwner, mutationRelease);
      },
    });
    this.uploads = uploadQueue(this.files, this.state, {
      check,
      save,
      record: (job, value) => this.recordUpload(job, value),
      receipt: async job => {
        if (storage.placementReceipt) await storage.placementReceipt(accountId, job);
        else await save();
      },
    });
    await control();
  }
  async read(path: string) {
    return this.step(() => this.files.read(path));
  }
  async write(path: string, text: string, rev: string | null) {
    return this.step(() => this.files.write(path, text, rev));
  }
  async folder(path: string, expectedId?: string) {
    return this.step(() => this.files.folder(path, expectedId));
  }
  async retireTemporary(job: NamespaceJob) {
    const {state} = this;
    const remote = structuredClone(state.library?.value ?? emptyManifest());
    for (const [i, entry] of (job.entries as FolderEntry[]).entries()) {
      const marker: BookLink = {id: `retired-${job.id}-${i}`, name: entry.book!.name, path: entry.path, deleted: true},
        known = remote.books[marker.id];
      if (known && !same(known, marker))
        throw new SyncFailure(
          {code: failureCodes.manifest, stage: 'sync.namespace'},
          'Reservasjonen av den midlertidige stien er endret.',
        );
      remote.books[marker.id] = marker;
    }
    // No physical folder is adopted, moved or removed. A late create can make
    // this retired path and missing parents, never move an existing identity.
    const text = JSON.stringify(remote);
    parseManifest(text);
    if (!same(remote, state.library?.value)) await this.write(libraryPath, text, state.library?.rev ?? null);
    await this.save();
  }
  recordUpload(job: UploadJob, value: FileReceipt) {
    const {state} = this;
    if (job.kind === 'seed') return;
    if (job.kind === 'original') {
      const link = state.reservations[job.songId] ?? state.manifest.songs[job.songId];
      if (link && !link.originalFile)
        state.reservations[job.songId] = {...link, originalFile: {fileId: value.id, path: value.path}};
      return;
    }
    if (job.kind === 'personal') {
      // The job has the song text only when the base did not have it already (#267).
      const original = job.base!.original ?? state.bases[job.songId]?.original;
      if (original === undefined) return;
      state.bases[job.songId] = {
        original,
        contentRev: job.base!.personal.original.rev,
        personal: job.base!.personal,
        personalRev: value.rev,
      };
      return;
    }
    // The file's own kind keeps its reservation and its base (#177).
    const kind = fileKind(job.field),
      reservations = kind.reservations(state),
      reservation = reservations[job.songId],
      known = kind.links(state.manifest)[job.songId],
      link = reservation ? kind.linkOf(reservation, known?.songbookId ?? '') : known;
    if (link) {
      const confirmed = {...link, ...job.link, fileId: value.id, path: value.path};
      reservations[job.songId] = kind.plan.reserve(confirmed);
      if (confirmed.songbookId) (this.confirmedLinks[kind.field] ??= {})[job.songId] = confirmed;
    }
    kind.plan.uploaded(state, job, value);
  }
}
