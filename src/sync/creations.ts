import {
  DeferredSync,
  JobPending,
  RetrySync,
  SyncFailure,
  BatchStatusUnconfirmed,
  failureCodes,
  type FailureInfo,
} from '../core/failure.ts';
import {numberedPath} from './filenames.ts';
import {contentHash} from './model.ts';
import {metadataView, pathKey} from './remote.ts';
import {stagingFolder, stagingPath} from '../core/paths.ts';
import type {
  FileReceipt,
  FileValue,
  MoveReply,
  MoveResult,
  RemoteEntry,
  RemoteFiles,
  UploadJob,
  DeleteEntry,
} from '../core/sync-model.ts';
import type {SyncState, UploadClaim} from './state.ts';
import {fileKind, fileKinds} from './kinds.ts';
import {awaitJob, jobDelays} from './job-wait.ts';

/**
 * A placement of another device's first upload (#171 4) is no upload of this device's own: its job has a key
 * of its own, kept until the placement is done, also by a later run.
 */
const adoptKey = (operationId: string) => `adopt:${operationId}`;
export const adoptedKey = (key: string) => key.startsWith(adoptKey(''));
/** A placed file's receipt, or why Dropbox refused the placement. */
type PlaceResult = {value: FileReceipt} | {failure: FailureInfo};
/** The fingerprint Dropbox gives the file, or the one of its text when the answer has none (#267). */
export const fingerprint = async (value: FileValue) => value.hash ?? (await contentHash(value.text));
/** What is kept of a file Dropbox confirmed: ID, rev, path and fingerprint, never its text (#267). */
export function receiptOf(value: FileReceipt, hash?: string): FileReceipt {
  const fingerprint = value.hash ?? hash;
  return {id: value.id, rev: value.rev, path: value.path, ...(fingerprint ? {hash: fingerprint} : {})};
}
/** New user-visible files commit first to an app-owned, never-reused path.
 * A readable destination and matching bytes alone cannot prove ownership. */
export function creationQueue(
  files: RemoteFiles,
  state: SyncState,
  hooks: {
    check(): Promise<void>;
    save(): Promise<void>;
    record(job: UploadJob, value: FileReceipt): void;
    beforePlace(jobs: UploadJob[]): Promise<void>;
    receipt?(job: NonNullable<SyncState['placement']>): Promise<void>;
  },
) {
  const jobs = (state.uploads ??= {});
  const inspect = (path: string) => (files.inspectFile ?? files.read)(path);
  const adopted = (job: UploadJob) => adoptedKey(job.key);
  const record = (job: UploadJob, value: FileReceipt) => {
    if (!adopted(job)) hooks.record(job, value);
  };
  /** The upload is finished: its receipt is kept, its text is not (#267). A finished upload stays as it is. */
  function finish(job: UploadJob, value: FileReceipt) {
    if (job.status === 'done') return;
    job.value = receiptOf(value, job.hash);
    job.status = 'done';
    record(job, value);
    delete job.text;
  }
  async function metadata(): Promise<(path: string) => Promise<RemoteEntry | null>> {
    await hooks.check();
    if (files.metadataSnapshot) {
      const view = metadataView(await files.metadataSnapshot());
      await hooks.check();
      return async (path: string) => view.find(path) ?? null;
    }
    return files.metadata ?? inspect;
  }
  async function recordLocation(job: UploadJob, entry: RemoteEntry) {
    // Only a file that escaped its nonce needs content recovery. Ordinary staging
    // cleanup uses ID/path/rev alone, independent of file size or decodability.
    const receipt = job.creation?.file ?? (await inspect(entry.id!));
    await hooks.check();
    if (receipt) record(job, {...receipt, path: entry.path});
  }
  // Files whose place this run's move answer confirmed: recovery needs no download of them (#266).
  const confirmed = new Set<string>();
  const isNew = (job: UploadJob) => job.rev === null && (job.kind === 'content' || job.kind === 'original');
  // The reservation of the file's own kind follows the path (#177).
  const retarget = (job: UploadJob, path: string) => {
    job.path = path;
    const reservation = job.kind === 'content' ? fileKind(job.field).reservations(state)[job.songId] : undefined;
    if (reservation) reservation.path = path;
  };
  // A path is taken by a file in Dropbox, a file of any kind this device has, or another new file.
  function available(job: UploadJob, path: string) {
    if (state.remote?.entries[pathKey(path)]) return false;
    if (
      fileKinds.some(kind =>
        Object.values(kind.reservations(state)).some(
          link =>
            (kind.field !== job.field || link.id !== job.songId) && link.fileId && pathKey(link.path) === pathKey(path),
        ),
      )
    )
      return false;
    return !Object.values(jobs).some(other => other !== job && other.creation && pathKey(other.path) === pathKey(path));
  }
  function choose(job: UploadJob, afterCollision = false) {
    const creation = job.creation!;
    let n = afterCollision ? creation.number + 1 : creation.number;
    while (!available(job, numberedPath(creation.basePath, n))) n++;
    creation.number = n;
    creation.collision = false;
    retarget(job, numberedPath(creation.basePath, n));
  }
  async function prepare(job: UploadJob) {
    if (!isNew(job)) return;
    if (!files.beginUpload || !files.commitBatch)
      throw new SyncFailure(
        {code: failureCodes.response, stage: 'dropbox.upload'},
        'Ny fil krever idempotent opplastingsøkt.',
      );
    if (!job.creation) {
      job.creation = {path: stagingPath(crypto.randomUUID()), basePath: job.path, number: 1};
      choose(job);
    } else if (job.creation.collision) choose(job, true);
    // The songbook is the one the plan's link names, for every file kind (#177).
    const source = job.link ?? fileKind(job.field).links(state.manifest)[job.songId],
      book = source && state.folders[source.songbookId];
    if (!job.creation.attempted && book?.path) {
      const folder = book.path + (job.kind === 'content' ? '/Private' : '/Originals');
      if (job.path.slice(0, job.path.lastIndexOf('/')) !== folder) {
        job.creation.basePath = folder + '/' + job.creation.basePath.split('/').at(-1);
        retarget(job, folder + '/' + job.path.split('/').at(-1));
        delete job.creation.folderId;
      }
      job.creation.book = {...book};
    }
    delete job.creation.failure;
    await hooks.check();
    await files.folder(stagingFolder);
    await hooks.check();
    const parent = job.path.slice(0, job.path.lastIndexOf('/'));
    job.creation.folderId ??= (await files.folder(parent)).id;
    await hooks.check();
  }
  /** What is sent for a job that is not finished, and so has its text. */
  function request(job: UploadJob): UploadJob & {text: string} {
    const c = job.creation,
      sent = {...job, text: job.text!};
    if (!c) return sent;
    return {...sent, path: c.path, rev: c.file?.rev ?? null, ...(c.file ? {fileId: c.file.id} : {})};
  }
  // The staged file is the job's text when their fingerprints are the same (#267).
  const ready = (job: UploadJob) => Boolean(job.hash && job.creation?.file?.hash === job.hash);
  function accept(job: UploadJob, value: FileValue) {
    const c = job.creation;
    if (!c) return;
    if (c.file && c.file.id !== value.id)
      throw new SyncFailure(
        {code: failureCodes.response, stage: 'dropbox.upload'},
        'Mellomlagringen bekreftet feil filidentitet.',
      );
    // A staged file with another fingerprint than the job's text would never be placed (#267).
    if (value.hash && value.hash !== job.hash)
      throw new SyncFailure(
        {code: failureCodes.response, stage: 'dropbox.upload'},
        'Mellomlagringen bekreftet et annet innhold.',
      );
    // The queue saves the group's receipts at once, before anything is placed (#268).
    c.file = receiptOf(value, job.hash);
  }
  async function recover(job: UploadJob): Promise<FileReceipt | null> {
    const c = job.creation;
    if (!c) return null;
    if (c.discarded) return null;
    if (c.file && confirmed.has(job.key) && pathKey(c.file.path) !== pathKey(c.path)) return c.file;
    await hooks.check();
    const actual = await inspect(c.file?.id ?? c.path);
    await hooks.check();
    if (!actual) {
      if (c.file && pathKey(c.file.path) !== pathKey(c.path)) return c.file;
      if (c.file)
        throw new SyncFailure(
          {code: failureCodes.missingFile, stage: 'sync.file'},
          'En bekreftet fil under opprettelse mangler.',
        );
      return null;
    }
    const actualHash = await fingerprint(actual);
    if (!c.file) {
      if (actualHash !== job.hash)
        throw new SyncFailure({code: failureCodes.changed, stage: 'sync.file'}, 'Mellomlagringen har ukjent innhold.');
      c.file = receiptOf(actual, actualHash);
      await hooks.save();
    }
    if (actual.id !== c.file.id)
      throw new SyncFailure({code: failureCodes.response, stage: 'sync.file'}, 'Mellomlagringen har feil identitet.');
    if (pathKey(actual.path) === pathKey(c.path)) {
      if (actualHash !== job.hash && actualHash !== c.file.hash)
        throw new SyncFailure({code: failureCodes.changed, stage: 'sync.file'}, 'Mellomlagringen er endret.');
      c.file = receiptOf(actual, actualHash);
      await hooks.save();
      return null;
    }
    // The file may have been moved/edited after the old upload succeeded. This
    // receipt only advances the old submitted bytes/rev; fresh metadata stays fresh.
    return {...c.file, path: actual.path};
  }
  async function apply(reply: MoveReply) {
    const pending = state.placement!;
    delete pending.reply;
    if ('jobExpired' in reply) {
      delete pending.jobId;
      await hooks.save();
      return false;
    }
    if ('asyncJobId' in reply) {
      pending.jobId = reply.asyncJobId;
      await hooks.save();
      return false;
    }
    if ('inProgress' in reply) return false;
    if (reply.entries.length !== pending.entries.length)
      throw new SyncFailure({code: failureCodes.response, stage: 'dropbox.move-batch'}, 'Ufullstendig flytteresultat.');
    const inspectMeta = reply.entries.some(
      (result, i) => 'value' in result && !result.value.path && pending.entries[i].toReference,
    )
      ? await metadata()
      : undefined;
    let changed = false;
    for (let i = 0; i < reply.entries.length; i++) {
      const entry = pending.entries[i],
        job = jobs[entry.key],
        result = reply.entries[i];
      if (!job?.creation) continue;
      if ('value' in result) {
        if (!result.value.path && entry.toReference) {
          const actual = await inspectMeta!(entry.fileId);
          await hooks.check();
          if (!actual) throw new RetrySync();
          result.value.path = actual.path;
        }
        const path = result.value.path || entry.to;
        const matches = entry.toReference
          ? pathKey(path.split('/').at(-1)!) === pathKey(entry.to.split('/').at(-1)!)
          : pathKey(path) === pathKey(entry.to);
        if (result.value.id !== entry.fileId || !matches)
          throw new SyncFailure(
            {code: failureCodes.response, stage: 'dropbox.move-batch'},
            'Flytting bekreftet feil filidentitet eller mål.',
          );
        job.creation.file = {...job.creation.file!, path};
        retarget(job, path);
        if (pathKey(path) !== pathKey(entry.to)) {
          finish(job, job.creation.file);
          changed = true;
        }
        const uploaded = job.creation.file,
          upload = Boolean(job.hash && uploaded.hash === job.hash);
        if (result.value.rev && result.value.rev !== uploaded.rev) {
          // The answer's content_hash equal to the uploaded file's shows the moved file is that upload (#266).
          if (result.value.hash && result.value.hash === uploaded.hash && upload) {
            job.creation.file = {...uploaded, rev: result.value.rev};
            confirmed.add(job.key);
            continue;
          }
          const current = await inspect(entry.fileId);
          await hooks.check();
          if (current && (await fingerprint(current)) === job.hash && pathKey(current.path) === pathKey(path)) {
            job.creation.file = receiptOf(current, job.hash);
            confirmed.add(job.key);
          } else {
            finish(job, {...job.creation.file, ...(current ? {path: current.path} : {})});
            changed = true;
          }
        } else if (result.value.rev && upload)
          // An unchanged rev shows the same: the moved file is that upload (#266).
          confirmed.add(job.key);
      } else if (result.collision) job.creation.collision = true;
      else if (result.missing) {
        const receipt = await recover(job);
        if (receipt) {
          job.creation.file = receipt;
          retarget(job, receipt.path);
          if (pathKey(receipt.path) !== pathKey(entry.to)) {
            finish(job, receipt);
            changed = true;
          }
        } else job.creation.failure = result.failure;
      } else job.creation.failure = result.failure;
    }
    delete state.placement;
    await hooks.save();
    if (changed) throw new RetrySync();
    return true;
  }
  async function resume() {
    const pending = state.placement;
    if (!pending) return;
    // Never relaunch a plan for a song that was removed or rejoined elsewhere.
    if (pending.entries.every(entry => !jobs[entry.key]?.creation)) {
      delete state.placement;
      await hooks.save();
      return;
    }
    await hooks.check();
    if (!pending.id) {
      pending.id = crypto.randomUUID();
      await hooks.save();
    }
    if (pending.reply && (await apply(pending.reply))) return;
    const receive = async (reply: MoveReply) => {
      pending.reply = reply;
      if ('asyncJobId' in reply) pending.jobId = reply.asyncJobId;
      if (hooks.receipt) await hooks.receipt(pending);
      else await hooks.save();
      await hooks.check();
      return apply(reply);
    };
    const checkStatus = async (id: string): Promise<MoveReply> => {
      if (!files.checkMoveBatch) throw new Error('Missing batch status support');
      try {
        return await files.checkMoveBatch(id, pending.retryAttempt);
      } catch (error) {
        if (!(error instanceof BatchStatusUnconfirmed)) throw error;
        const inspectMeta = await metadata(),
          entries: MoveResult[] = [];
        for (const entry of pending.entries) {
          const reference = entry.toReference?.split('/')[0];
          const parent = reference ? await inspectMeta(reference) : null;
          const actual = await inspectMeta(entry.fileId);
          const target = parent ? `${parent.path}/${entry.to.split('/').at(-1)}` : entry.to;
          if (
            (reference && (!parent?.folder || parent.id !== reference)) ||
            actual?.id !== entry.fileId ||
            actual.folder ||
            pathKey(actual.path) !== pathKey(target)
          )
            throw error;
          entries.push({value: {id: actual.id, path: actual.path, rev: actual.rev}});
        }
        return {entries};
      }
    };
    let reply: MoveReply;
    if (pending.jobId) reply = await checkStatus(pending.jobId);
    else {
      // A lost launch response replays the exact literal source paths. An older
      // server job can never fetch the file again from its final name or a new ID.
      reply = files.moveBatch
        ? await files.moveBatch(pending.entries, pending.retryAttempt)
        : {entries: await serial(pending.entries)};
    }
    if (await receive(reply)) return;
    // Only check the already requested mutation, for about two minutes of the active run (#263).
    // Waiting never schedules another sync or polls the library.
    for (const delay of jobDelays) {
      if (!pending.jobId) break;
      await awaitJob(delay, hooks.check);
      reply = await checkStatus(pending.jobId);
      if (await receive(reply)) return;
    }
    throw new JobPending('connection', 'Flytting pågår hos Dropbox.');
  }
  async function serial(entries: NonNullable<SyncState['placement']>['entries']): Promise<MoveResult[]> {
    const results: MoveResult[] = [];
    for (const entry of entries) {
      await hooks.check();
      try {
        results.push({value: await files.move(entry.from, entry.toReference ?? entry.to)});
      } catch (error) {
        if (!(error instanceof SyncFailure)) throw error;
        results.push({
          failure: error.info,
          collision: error.info.code === failureCodes.changed,
          missing: error.info.code === failureCodes.missingFile,
        });
      }
    }
    return results;
  }
  async function place(group: UploadJob[]): Promise<Map<string, PlaceResult>> {
    const results = new Map<string, PlaceResult>();
    await resume();
    for (let attempt = 0; attempt < 3; attempt++) {
      const pending = group.filter(
        job =>
          job.creation?.file &&
          !job.creation.collision &&
          !job.creation.failure &&
          pathKey(job.creation.file.path) === pathKey(job.creation.path),
      );
      if (!pending.length) break;
      await hooks.beforePlace(pending);
      // Persist the immutable plan before launch. The source path is never reused
      // for another physical file, even if a launch response is lost.
      const entries = pending.map(job => {
        job.creation!.attempted = true;
        return {
          key: job.key,
          from: job.creation!.path,
          to: job.path,
          toReference: `${job.creation!.folderId}/${job.path.split('/').at(-1)}`,
          fileId: job.creation!.file!.id,
        };
      });
      state.placement = {id: crypto.randomUUID(), entries, retryAttempt: attempt};
      await hooks.save();
      await resume();
      if (attempt < 2)
        for (const job of pending)
          if (job.creation?.failure?.code === failureCodes.throttled) delete job.creation.failure;
    }
    for (const job of group) {
      const c = job.creation;
      if (!c?.file) continue;
      if (c.collision) throw new RetrySync(); // Re-evaluate F65 before choosing (2).
      if (c.failure) {
        results.set(job.key, {failure: c.failure});
        continue;
      }
      if (pathKey(c.file.path) === pathKey(c.path)) throw new DeferredSync('connection', 'Filen venter på plassering.');
      results.set(job.key, {value: c.file});
    }
    return results;
  }
  async function replace(old: UploadJob) {
    if (!old.creation?.attempted) return;
    await prepare(old);
    const result = (await place([old])).get(old.key);
    if (result && 'value' in result) {
      finish(old, result.value);
      await hooks.save();
    }
    throw new RetrySync();
  }
  /** Forkaster de uferdige første opplastingene for elementene `songIds` av filtypen `field` (#177). */
  async function discardMany(field: UploadJob['field'], songIds: string[]) {
    const allowed = new Set(songIds),
      blocked = new Set<string>(),
      deletions: DeleteEntry[] = [],
      observed = new Map<string, RemoteEntry>();
    const group = Object.values(jobs).filter(job => job.field === field && allowed.has(job.songId) && job.creation);
    if (!group.some(job => !job.creation!.discarded)) return new Set(songIds);
    const inspectMeta = await metadata();
    for (const job of group) {
      const c = job.creation!;
      if (c.discarded) continue;
      await hooks.check();
      const actual = await inspectMeta(c.file?.id ?? c.path);
      await hooks.check();
      if (actual && pathKey(actual.path) !== pathKey(c.path)) {
        await recordLocation(job, actual);
        blocked.add(job.songId);
        continue;
      }
      if (actual) {
        if (!actual.id || !actual.rev || actual.folder)
          throw new SyncFailure({code: failureCodes.response, stage: 'sync.file'}, 'Ugyldig mellomlagringsmetadata.');
        observed.set(job.key, actual);
        deletions.push({key: job.key, path: c.path, fileId: actual.id, rev: actual.rev, category: 'staging'});
      } else (state.abandoned ??= []).push({path: c.path});
    }
    await hooks.save();
    if (deletions.length) {
      if (files.deleteFiles) await files.deleteFiles(deletions);
      else
        for (const entry of deletions) {
          if (!files.deleteFile) return new Set<string>();
          await files.deleteFile(entry.path, entry.rev!);
        }
      await hooks.check();
    }
    const inspectRemaining = observed.size ? await metadata() : inspectMeta;
    for (const job of group) {
      const c = job.creation!;
      if (c.discarded || blocked.has(job.songId)) continue;
      const old = observed.get(job.key);
      if (old) {
        const remaining = await inspectRemaining(old.id!);
        await hooks.check();
        if (remaining) {
          await recordLocation(job, remaining);
          blocked.add(job.songId);
          continue;
        }
      }
      c.discarded = true;
    }
    await hooks.save();
    return new Set(songIds.filter(id => !blocked.has(id)));
  }
  /**
   * Places the first uploads of a device whose lock this device took over (#171 4). A file still in
   * staging is moved where its claim says, in the songbook folder with the claim's folder ID, as this
   * device's own placement: moved, never copied, so a late move by its owner finds nothing to move. A file
   * elsewhere or gone is left. The answer is the staging paths that are settled: the placements done and
   * the claims whose file is no longer in staging or has no songbook folder. A placement Dropbox refuses is
   * kept for the next run, and its failure is in the answer.
   */
  async function adopt(claims: UploadClaim[]) {
    const group = Object.values(jobs).filter(adopted),
      settled: string[] = [];
    const inspectMeta = claims.length ? await metadata() : undefined;
    for (const claim of claims) {
      if (jobs[adoptKey(claim.operationId)]) continue;
      await hooks.check();
      const staged = await files.read(claim.stagePath);
      await hooks.check();
      if (staged?.id !== claim.fileId) {
        settled.push(claim.stagePath);
        continue;
      }
      const root = await inspectMeta!(claim.book.folderId!),
        parent = root?.folder
          ? await inspectMeta!(`${root.path}/${claim.role === 'content' ? 'Private' : 'Originals'}`)
          : null;
      if (!parent?.folder || !parent.id) {
        settled.push(claim.stagePath);
        continue;
      }
      const path = `${parent.path}/${claim.target.split('/').at(-1)}`,
        hash = await fingerprint(staged);
      // Another device's file is placed, not uploaded: its job keeps the receipt, not the text (#267).
      const job: UploadJob = (jobs[adoptKey(claim.operationId)] = {
        key: adoptKey(claim.operationId),
        field: claim.field,
        kind: claim.role,
        songId: claim.song.id,
        path,
        hash,
        rev: null,
        status: 'planned',
        link: claim.song,
        creation: {
          path: claim.stagePath,
          basePath: path,
          number: 1,
          file: receiptOf(staged, hash),
          folderId: parent.id,
          book: {...claim.book, path: root!.path},
        },
      });
      choose(job);
      group.push(job);
    }
    for (const job of group) if (job.creation?.collision) choose(job, true);
    await hooks.save();
    const results = group.length ? await place(group) : new Map<string, PlaceResult>();
    let failure: FailureInfo | undefined;
    for (const job of group) {
      const result = results.get(job.key);
      if (result && 'failure' in result) {
        // Tried again by the next run, from staging, with its claim kept.
        failure ??= result.failure;
        delete job.creation!.failure;
        continue;
      }
      settled.push(job.creation!.path);
      delete jobs[job.key];
    }
    await hooks.save();
    return {settled, failure};
  }
  async function sweep() {
    if (!state.abandoned?.length) return;
    const inspectMeta = await metadata();
    const keep: NonNullable<SyncState['abandoned']> = [],
      deletions: DeleteEntry[] = [];
    for (const item of state.abandoned ?? []) {
      await hooks.check();
      const current = await inspectMeta(item.fileId ?? item.path);
      await hooks.check();
      if (!current) {
        keep.push(item);
        continue;
      }
      if (current.id && current.rev && !current.folder && pathKey(current.path) === pathKey(item.path))
        deletions.push({key: item.path, path: item.path, fileId: current.id, rev: current.rev, category: 'staging'});
    }
    if (deletions.length) {
      if (files.deleteFiles) await files.deleteFiles(deletions);
      else for (const entry of deletions) await files.deleteFile?.(entry.path, entry.rev!);
      await hooks.check();
    }
    state.abandoned = keep;
  }
  return {
    prepare,
    request,
    ready,
    accept,
    recover,
    resume,
    place,
    replace,
    discardMany,
    sweep,
    isNew,
    adopt,
    finish,
  };
}
