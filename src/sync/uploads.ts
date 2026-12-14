import {RetrySync, SyncFailure, failureCodes} from '../core/failure.ts';
import {checkSize, maxBatchAppendBytes, textBytes, SkippedFile} from '../core/limits.ts';
import {contentHash, same} from './model.ts';
import type {FileReceipt, FileValue, RemoteFiles, UploadIntent, UploadJob, UploadResult} from '../core/sync-model.ts';
import {type SyncState, emptyManifest, type Manifest, type UploadClaim} from './state.ts';
import {adoptedKey, creationQueue, fingerprint, receiptOf} from './creations.ts';
import {uploadBridge} from './bridge.ts';
import {fileKind, fileKinds, namedKind, type FileKind} from './kinds.ts';

const batchSize = 100,
  sessionLifetime = 7 * 24 * 60 * 60 * 1000;
/** Durable intents precede namespace commits. A lost result is reconciled by exact
 * bytes before any replay, including after a newer local generation. */
export function uploadQueue(
  files: RemoteFiles,
  state: SyncState,
  hooks: {
    check(): Promise<void>;
    save(): Promise<void>;
    record(job: UploadJob, value: FileReceipt): void;
    receipt?(job: NonNullable<SyncState['placement']>): Promise<void>;
  },
) {
  const journal = (state.uploads ??= {});
  // A job stored without a file kind, as older code stored it, is of the kind the descriptions name for
  // it, with the link older code kept in its base (avgjørelse 7 i #152). A job stored under another key
  // than its kind gives it is moved to that key, with the placement that names it (#177). A placement of
  // another device's first upload keeps its own key (#171 4).
  for (const [key, job] of Object.entries(journal) as [string, UploadJob & {base?: {link?: UploadJob['link']}}][]) {
    if (adoptedKey(key)) continue;
    job.field ??= namedKind(undefined)!.field;
    if (job.base?.link) {
      job.link ??= job.base.link;
      delete job.base.link;
    }
    const kindKey = fileKind(job.field).jobKey(job.kind, job.songId);
    if (key === kindKey || journal[kindKey]) continue;
    delete journal[key];
    journal[kindKey] = job;
    job.key = kindKey;
    for (const entry of state.placement?.entries ?? []) if (entry.key === key) entry.key = kindKey;
  }
  let published = emptyManifest();
  const bridge = uploadBridge(files, state, hooks);
  const creations = creationQueue(files, state, {...hooks, beforePlace: jobs => bridge.publish(jobs, published)});
  const used = new Set<string>();
  /**
   * A job stored by older code has its text in its receipts and in a finished upload, and no fingerprint
   * (#267): the fingerprints are added and the texts removed. A song's own job keeps no copy of its text in
   * its base; a personal file's job keeps its own.
   */
  async function upgrade() {
    for (const job of Object.values(journal)) {
      if (job.text !== undefined && !job.hash) job.hash = await contentHash(job.text);
      const value = job.value as FileValue | undefined,
        c = job.creation,
        file = c?.file as FileValue | undefined;
      if (value && 'text' in value) job.value = receiptOf(value, await fingerprint(value));
      if (c && file && 'text' in file) c.file = receiptOf(file, await fingerprint(file));
      if (job.kind !== 'personal' && job.base) delete job.base.original;
      if (job.status === 'done') delete job.text;
    }
  }
  async function recover() {
    await upgrade();
    await creations.resume();
    await creations.sweep();
    for (const job of Object.values(journal)) {
      if (job.status !== 'committing') continue;
      await hooks.check();
      if (job.creation) {
        const value = await creations.recover(job);
        if (value) creations.finish(job, value);
        else job.status = 'planned';
        continue;
      }
      // Paths can be reused after a remote move. Equal bytes at the old name
      // are not proof that this request wrote the file. Older journals can
      // recover their known content ID from the persisted link of the file's kind.
      const kind = fileKind(job.field),
        expectedId =
          job.fileId ??
          (job.rev && job.kind === 'content'
            ? (kind.reservations(state)[job.songId] ?? kind.links(state.manifest)[job.songId])?.fileId
            : undefined);
      if (job.rev && !expectedId) {
        job.status = 'planned';
        continue;
      }
      let current: FileValue | null;
      try {
        current = await (files.inspectFile ?? files.read)(expectedId ?? job.path);
      } catch (error) {
        if (!(error instanceof SkippedFile)) throw error;
        job.status = 'planned';
        delete job.session;
        continue;
      }
      await hooks.check();
      // The file is this upload when Dropbox's fingerprint is the one of the job's text (#267).
      if (current && (!expectedId || current.id === expectedId) && (await fingerprint(current)) === job.hash)
        creations.finish(job, current);
      else job.status = 'planned';
    }
    await hooks.save();
  }
  async function beginSessions(jobs: UploadJob[], results: Map<string, UploadResult>) {
    if (!files.beginUploadBatch || jobs.length < 2) {
      let next = 0,
        interrupted: unknown;
      await Promise.all(
        Array.from({length: Math.min(4, jobs.length)}, async () => {
          while (next < jobs.length && !interrupted) {
            const job = jobs[next++];
            try {
              await hooks.check();
              job.session = await files.beginUpload!(job.text!);
              await hooks.check();
              await hooks.save();
            } catch (error) {
              interrupted = error;
            }
          }
        }),
      );
      if (interrupted) throw interrupted;
      return;
    }
    let group: UploadJob[] = [],
      bytes = 0;
    async function sendGroup() {
      await hooks.check();
      if (group.length === 1) group[0].session = await files.beginUpload!(group[0].text!);
      else {
        const started = await files.beginUploadBatch!(group.map(job => job.text!));
        if (started.length !== group.length)
          throw new SyncFailure(
            {code: failureCodes.response, stage: 'dropbox.upload'},
            'Ufullstendig svar for opplastingsøktene.',
          );
        started.forEach((value, i) => {
          if ('session' in value) group[i].session = value.session;
          else results.set(group[i].key, value);
        });
      }
      await hooks.check();
      await hooks.save();
      group = [];
      bytes = 0;
    }
    for (const job of jobs) {
      const size = textBytes(job.text!);
      if (bytes + size > maxBatchAppendBytes) await sendGroup();
      group.push(job);
      bytes += size;
    }
    if (group.length) await sendGroup();
  }
  async function write(intents: UploadIntent[]): Promise<Map<string, UploadResult>> {
    const results = new Map<string, UploadResult>();
    for (const intent of intents) checkSize(textBytes(intent.text));
    for (const intent of intents) used.add(intent.key);
    await upgrade();
    for (let offset = 0; offset < intents.length; offset += batchSize) {
      const group = intents.slice(offset, offset + batchSize),
        jobs: UploadJob[] = [];
      for (const intent of group) {
        const old = journal[intent.key],
          hash = await contentHash(intent.text);
        // The same upload has the same fingerprint: a finished one has no text to compare (#267).
        const identical =
          old &&
          same(
            {path: old.path, hash: old.hash, rev: old.rev, fileId: old.fileId},
            {path: intent.path, hash, rev: intent.rev, fileId: intent.fileId},
          );
        if (old && !identical && old.status !== 'done') await creations.replace(old);
        const job = identical
          ? old
          : (journal[intent.key] = {
              ...intent,
              hash,
              status: 'planned',
              ...(intent.rev === null && old?.creation && !old.creation.attempted ? {creation: old.creation} : {}),
            });
        if (job.status === 'done' && job.value) {
          results.set(job.key, {value: {...job.value, text: intent.text}});
          continue;
        }
        if (job.session && Date.now() - job.session.created >= sessionLifetime) delete job.session;
        if (job.creation?.discarded) {
          await bridge.release([job]);
          delete job.creation;
          delete job.session;
        }
        await creations.prepare(job);
        jobs.push(job);
      }
      await hooks.save();
      if (!jobs.length) continue;
      let needed = jobs.filter(job => !creations.ready(job));
      const bulk =
        (needed.length > 1 || needed.some(job => job.session || job.creation)) &&
        files.beginUpload &&
        files.commitBatch;
      if (bulk) {
        await beginSessions(
          needed.filter(job => !job.session),
          results,
        );
        needed = needed.filter(job => job.session);
      }
      // Persist exact bytes, revisions and session IDs before any commit request.
      for (const job of jobs) if (!results.has(job.key)) job.status = 'committing';
      await hooks.save();
      await hooks.check();
      let values: UploadResult[];
      if (bulk) values = needed.length ? await files.commitBatch!(needed.map(creations.request)) : [];
      else {
        values = [];
        for (const job of needed) {
          await hooks.check();
          try {
            const request = creations.request(job);
            values.push({value: await files.write(request.path, request.text, request.rev)});
          } catch (error) {
            if (
              !(error instanceof SyncFailure) ||
              [failureCodes.network, failureCodes.authentication, failureCodes.permission, failureCodes.throttled].some(
                code => code === error.info.code,
              )
            )
              throw error;
            values.push({failure: error.info});
          }
        }
      }
      await hooks.check();
      let retry = false;
      for (let i = 0; i < needed.length; i++) {
        const job = needed[i],
          result = values[i];
        if (!result) throw new Error('Incomplete upload result');
        results.set(job.key, result);
        if ('value' in result) {
          if (job.creation) {
            await creations.accept(job, result.value);
            results.delete(job.key);
          } else {
            if (job.fileId && job.fileId !== result.value.id)
              throw new SyncFailure(
                {code: failureCodes.response, stage: 'dropbox.upload'},
                'Opplastingen bekreftet en annen filidentitet.',
              );
            creations.finish(job, result.value);
          }
        } else {
          job.status = 'planned';
          if (result.resetSession) delete job.session;
          retry ||= result.resetSession === true || result.failure.code === 'SYNC-006';
        }
      }
      await hooks.save();
      if (retry) throw new RetrySync();
      const placed = await creations.place(
        jobs.filter(job => job.creation && creations.ready(job) && !results.has(job.key)),
      );
      for (const job of jobs) {
        const result = placed.get(job.key);
        if (!result) continue;
        // The answer has the text the job uploaded; the job keeps only the receipt (#267).
        results.set(job.key, 'value' in result ? {value: {...result.value, text: job.text!}} : result);
        if ('value' in result) creations.finish(job, result.value);
        else job.status = 'planned';
      }
      await hooks.save();
    }
    return results;
  }
  function clearDone() {
    for (const [key, job] of Object.entries(journal))
      if (job.status === 'done' || (!used.has(key) && !job.creation)) delete journal[key];
  }
  async function clearClaims(manifest: Manifest) {
    published = manifest;
    await bridge.clearReady(manifest);
  }
  /** Forkaster de uferdige første opplastingene for elementene `ids` av filtypen `field` (#177). */
  async function discardMany(field: FileKind['field'], ids: string[]) {
    const released = await creations.discardMany(field, ids);
    await bridge.release(Object.values(journal).filter(job => job.field === field && released.has(job.songId)));
    return released;
  }
  /**
   * Another device took over this device's lock (#171 4): its own unfinished first uploads, of every file
   * kind, are discarded with their staged files and claims rather than continued, as when a song is joined
   * elsewhere. A file already placed is kept as its receipt.
   */
  async function forsake() {
    for (const kind of fileKinds) {
      const ids = new Set(
        Object.values(journal)
          .filter(job => job.field === kind.field && job.creation && !job.creation.discarded)
          .map(job => job.songId),
      );
      if (ids.size) await discardMany(kind.field, [...ids]);
    }
  }
  /**
   * The first uploads of a device whose lock this device took over (#171 4), and any such placement an
   * earlier run left: a file still in staging is placed where its claim says. A claim is removed when its
   * file is placed or no longer in staging; the answer is their staging paths. A placement Dropbox refuses
   * keeps its claim, is tried again by the next run, and stops this one with its failure.
   */
  async function adopt(claims: UploadClaim[]) {
    const {settled, failure} = await creations.adopt(claims),
      paths = new Set(settled);
    if (paths.size) await bridge.forget(paths);
    if (failure) throw new SyncFailure(failure, 'En fil ble ikke overført.');
    return paths;
  }
  /**
   * The claims of other devices' first uploads (#171 4) that this device is not placing. A claim without an
   * owner, as older code wrote it, is another device's unless this device stages that file as its own first
   * upload. A file whose placement this device has begun for another device is finished by `adopt`, whoever
   * the claim names now.
   */
  function others(claims: UploadClaim[]) {
    const own = new Set(Object.values(journal).flatMap(job => (job.creation ? [job.creation.path] : [])));
    return claims.filter(claim => claim.owner !== state.mutationOwner && !own.has(claim.stagePath));
  }
  async function discard(field: FileKind['field'], id: string) {
    return (await discardMany(field, [id])).has(id);
  }
  return {
    recover,
    write,
    clearDone,
    discard,
    discardMany,
    forsake,
    adopt,
    others,
    claims: bridge.load,
    observeManifest: (manifest: Manifest) => {
      published = manifest;
    },
    clearClaims,
  };
}
