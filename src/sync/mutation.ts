import {AbandonedSync, DeferredSync, RetrySync, SyncFailure, TakenOver, failureCodes} from '../core/failure.ts';
import type {RemoteFiles} from '../core/sync-model.ts';
import type {SyncState} from './state.ts';
import {appFolder, mutationPath} from '../core/paths.ts';

type Lock = {version: 1; owner: string | null; libraryRev: string | null; renewal?: number};
/** A run renews its lock this often, whatever step it is at (#171 4). */
export const renewInterval = 60_000;
/** Another device's lock unchanged this long, by this device's own clock, means its owner is gone. */
export const abandonedAfter = 3 * 60_000;
function parse(text: string): Lock {
  try {
    const value = JSON.parse(text);
    if (
      value?.version !== 1 ||
      (value.owner !== null && (typeof value.owner !== 'string' || !/^[a-f0-9-]{36}$/.test(value.owner))) ||
      (value.libraryRev !== null && (typeof value.libraryRev !== 'string' || !value.libraryRev))
    )
      throw Error();
    return value;
  } catch (cause) {
    throw new SyncFailure({code: failureCodes.manifest, stage: 'sync.namespace'}, 'Ugyldig mutasjonsvern.', cause);
  }
}
/** All cooperating devices acquire this CAS fence before reading their working
 * library and mutating its namespace. The same durable owner resumes after interruption,
 * through manifest commit. A run renews the lock about every minute, conditional on its own
 * revision; a failed renewal means another device has taken over, and the run stops at once
 * without changing Dropbox again (#171 4). Another device notes the lock's revision and when it
 * first saw it; unchanged for 3 minutes, Synkroniser offers to take it over, conditional on that
 * revision. Clocks on different devices are never compared, and nothing is taken over by itself.
 * Dropbox cannot cancel a delayed ID-based move or folder creation the abandoned owner had sent:
 * the next Synkroniser puts it right. A device that finds its lock taken discards its own
 * unfinished jobs and claims and plans again. */
export function mutationFence(
  files: RemoteFiles,
  state: SyncState,
  hooks: {check(): Promise<void>; save(): Promise<void>; interrupt(error: unknown): void},
) {
  let held = false,
    revision: string | undefined,
    value: Lock | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    renewing: Promise<void> | undefined;
  /** Holds the lock with this revision and content, and renews it from now on. */
  function hold(rev: string, lock: Lock) {
    held = true;
    revision = rev;
    value = lock;
    state.mutationHeld = true;
    schedule();
  }
  function schedule() {
    stop();
    timer = setTimeout(() => {
      timer = undefined;
      renewing = renew().finally(() => {
        renewing = undefined;
      });
    }, renewInterval);
  }
  /** Stops renewing; the lock stays as it is. */
  function stop() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }
  /** Writes the lock anew, conditional on its own revision. A failure stops the run without a retry. */
  async function renew() {
    if (!held) return;
    const next: Lock = {...value!, renewal: (value!.renewal ?? 0) + 1};
    try {
      const result = await files.write(mutationPath, JSON.stringify(next), revision!);
      if (!held) return;
      revision = result.rev;
      value = next;
      schedule();
    } catch (error) {
      held = false;
      hooks.interrupt(
        error instanceof SyncFailure && error.info.code === failureCodes.changed ? new TakenOver() : error,
      );
    }
  }
  /** Answers true when the lock was taken straight from this device's own release: nobody has held it since. */
  async function acquire(takeover?: string) {
    state.mutationOwner ??= crypto.randomUUID();
    state.mutationPending = true;
    await hooks.save();
    await hooks.check();
    const released = state.mutationRelease;
    // Tried only when the index shows our release as the latest lock: otherwise it would be refused.
    if (released && state.mutationFileId && state.remote?.entries[mutationPath]?.rev === released.rev) {
      // A conditional write against our own release proves the file still says owner null,
      // so it needs no read first. Any other write since makes Dropbox refuse it.
      delete state.mutationRelease;
      let result;
      try {
        result = await files.write(mutationPath, JSON.stringify(own(released.libraryRev)), released.rev);
      } catch (error) {
        if (!(error instanceof SyncFailure && error.info.code === failureCodes.changed)) throw error;
      }
      await hooks.check();
      if (result) {
        hold(result.rev, own(released.libraryRev));
        delete state.mutationSeen;
        state.mutationFileId = result.id;
        await hooks.save();
        return true;
      }
    }
    const current = await files.read(mutationPath);
    await hooks.check();
    const lock = current ? parse(current.text) : null;
    if ((state.mutationFileId && !current) || (current && state.mutationFileId && current.id !== state.mutationFileId))
      throw new SyncFailure(
        {code: failureCodes.manifest, stage: 'sync.namespace', action: 'mutation-state'},
        'Kjent mutasjonsvern er erstattet eller fjernet.',
      );
    // The lock was held here and has another owner now, or none: another device took it over.
    if (state.mutationHeld && lock?.owner !== state.mutationOwner) {
      delete state.mutationHeld;
      state.mutationLost = true;
      await hooks.save();
    }
    // Only a takeover whose write went through, with the lock ours now, completes the abandoned owner's uploads.
    if (lock?.owner !== state.mutationOwner) delete state.mutationTakenFrom;
    if (lock?.owner && lock.owner !== state.mutationOwner) {
      if (takeover && takeover === current!.rev) return take(lock, current!.rev);
      if (state.mutationSeen?.rev !== current!.rev) {
        state.mutationSeen = {rev: current!.rev, since: Date.now()};
        await hooks.save();
      }
      if (Date.now() - state.mutationSeen.since >= abandonedAfter) throw new AbandonedSync(current!.rev);
      throw new DeferredSync('remote', 'En annen enhet har et uferdig mutasjonsløp.');
    }
    delete state.mutationSeen;
    if (lock?.owner === state.mutationOwner) {
      hold(current!.rev, lock);
      state.mutationFileId = current!.id;
      await hooks.save();
      return false;
    }
    // Infrastructure bootstrap only. No user folder can be created before the
    // fence. Repeating this fixed app-owned root cannot move or rename anything.
    if (!current) {
      if (files.createFoldersBatch) await files.createFoldersBatch([{key: appFolder, path: appFolder}]);
      else await files.folder(appFolder);
      await hooks.check();
    }
    let result;
    try {
      result = await files.write(mutationPath, JSON.stringify(own(lock?.libraryRev ?? null)), current?.rev ?? null);
    } catch (error) {
      if (error instanceof SyncFailure && error.info.code === failureCodes.changed) throw new RetrySync();
      throw error;
    }
    hold(result.rev, own(lock?.libraryRev ?? null));
    state.mutationFileId = result.id;
    await hooks.save();
    return false;
  }
  function own(libraryRev: string | null): Lock {
    return {version: 1, owner: state.mutationOwner!, libraryRev};
  }
  /**
   * «Ta over»: writes the lock conditional on the revision the user was offered. Lost to the owner's
   * renewal or to a third device, it waits as before, without a dialog or a retry.
   */
  async function take(lock: Lock, rev: string) {
    // Noted before the write: a lost answer to a write that went through leaves the lock ours, and the
    // next run still completes or discards the abandoned owner's first uploads.
    state.mutationTakenFrom = lock.owner!;
    await hooks.save();
    let result;
    try {
      result = await files.write(mutationPath, JSON.stringify(own(lock.libraryRev)), rev);
    } catch (error) {
      if (!(error instanceof SyncFailure && error.info.code === failureCodes.changed)) throw error;
    }
    delete state.mutationSeen;
    if (!result) {
      delete state.mutationTakenFrom;
      await hooks.save();
      throw new DeferredSync('remote', 'En annen enhet har et uferdig mutasjonsløp.');
    }
    hold(result.rev, own(lock.libraryRev));
    state.mutationFileId = result.id;
    await hooks.save();
    return false;
  }
  async function release() {
    stop();
    // A renewal under way gives the revision the release is conditional on.
    if (renewing) await renewing;
    if (!held) return;
    // The exact revision is the ownership proof, including when an older release
    // response was lost. A fresh acquire always precedes any subsequent write.
    await hooks.check();
    const libraryRev = state.library?.rev ?? null,
      text = JSON.stringify({version: 1, owner: null, libraryRev});
    let result;
    try {
      result = files.releaseMutation
        ? await files.releaseMutation(text, revision!)
        : await files.write(mutationPath, text, revision!);
    } catch (error) {
      if (error instanceof SyncFailure && error.info.code === failureCodes.changed) throw new RetrySync();
      throw error;
    }
    held = false;
    state.mutationPending = false;
    delete state.mutationHeld;
    if (result?.id === state.mutationFileId && result.rev) state.mutationRelease = {rev: result.rev, libraryRev};
    await hooks.save();
  }
  return {acquire, release, stop};
}
