import {AbandonedSync, DeferredSync, RetrySync, SyncFailure, TakenOver, failureCodes} from '../core/failure.ts';
import type {RemoteFiles} from '../core/sync-model.ts';
import type {SyncState, UploadClaim} from './state.ts';
import {appFolder, mutationPath} from '../core/paths.ts';

type Lock = {version: 1; owner: string | null; libraryRev: string | null; renewal?: number};
/** A run renews its lock this often, whatever step it is at (#171 4). */
const renewInterval = 60_000;
/** Another device's lock unchanged this long, by this device's own clock, means its owner is gone. */
const abandonedAfter = 3 * 60_000;
/** A newer local change on the device stopped the run. */
const localChange = (error: unknown) => error instanceof DeferredSync && error.reason === 'changed';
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
 * through manifest commit, and renews its own lock at once when it takes it again, also after a late renewal of an
 * earlier run on this device. A run renews the
 * lock about every minute, conditional on its own revision; a failed renewal means another device has taken over, and the run stops at once
 * without changing Dropbox again (#171 4). Every step of the run first waits for a renewal under way,
 * and sends one that is due, so a device that wakes acts on nothing it read after it was taken over.
 * Another device notes the lock's revision and when it first saw it; unchanged for 3 minutes,
 * Synkroniser offers to take it over, conditional on that revision. The same holds for another device's unfinished first uploads seen with the lock free: unchanged
 * for 3 minutes, Synkroniser offers to place them, conditional on the lock held here and the claims as they
 * were offered. A run stops renewing when it ends, whenever a renewal's answer comes. Clocks on different
 * devices are never compared, and nothing is taken over by itself. Dropbox cannot cancel a delayed
 * ID-based move or folder creation the abandoned owner had sent: the next Synkroniser puts it right. A
 * device that finds its lock taken discards its own unfinished jobs and claims and plans again; one whose
 * first upload was placed by another device finds the file where it was placed. */
export function mutationFence(
  files: RemoteFiles,
  state: SyncState,
  hooks: {
    check(): Promise<void>;
    save(): Promise<void>;
    interrupt(error: unknown): void;
    /** Records the release on the device also when a newer local change keeps the run from saving (#263). */
    released?(): Promise<void>;
  },
) {
  let held = false,
    revision: string | undefined,
    value: Lock | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    /** When the next renewal is due, by this device's clock. */
    due = 0,
    renewing: Promise<void> | undefined,
    /** The lock is renewed while an operation runs, and never after it has ended. */
    renewal = false;
  /** Holds the lock with this revision and content, and renews it from now on. */
  function hold(rev: string, lock: Lock) {
    held = true;
    revision = rev;
    value = lock;
    state.mutationHeld = true;
    renewal = true;
    schedule();
  }
  function schedule() {
    if (timer !== undefined) clearTimeout(timer);
    due = Date.now() + renewInterval;
    timer = setTimeout(send, renewInterval);
  }
  function send() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    renewing = renew().finally(() => {
      renewing = undefined;
    });
  }
  /**
   * Before each new step of the run: a renewal under way is answered first, and one that is due is sent
   * now, also when its timer has not fired yet, as on a device that wakes. Nothing read or decided after
   * the device was taken over is acted on (#171 4).
   */
  async function fresh() {
    if (!held || !renewal) return;
    if (!renewing && Date.now() >= due) send();
    if (renewing) await renewing;
  }
  /**
   * Stops renewing when the operation ends; the lock stays as it is. A renewal already sent is not
   * followed by another, whenever its answer comes.
   */
  function stop() {
    renewal = false;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }
  /**
   * Writes the lock anew, conditional on its own revision. A failure stops the run without a retry.
   * `own`: the lock was just read, as when a run takes this device's own lock again. A renewal an earlier
   * run on this device sent may land after the read, whenever its answer comes; the lock then still names
   * this device, which only this device writes, and the write is made again on that revision (#171 4).
   */
  async function renew(own = false) {
    if (!held || !renewal) return;
    const next: Lock = {...value!, renewal: (value!.renewal ?? 0) + 1};
    try {
      const result = await files.write(mutationPath, JSON.stringify(next), revision!);
      if (!held) return;
      revision = result.rev;
      value = next;
      if (renewal) schedule();
    } catch (error) {
      if (own && error instanceof SyncFailure && error.info.code === failureCodes.changed) {
        const current = await files.read(mutationPath);
        const lock = current && current.id === state.mutationFileId ? parse(current.text) : undefined;
        if (current && lock && lock.owner === state.mutationOwner && current.rev !== revision) {
          revision = current.rev;
          value = lock;
          return renew(true);
        }
      }
      held = false;
      if (renewal)
        hooks.interrupt(
          error instanceof SyncFailure && error.info.code === failureCodes.changed ? new TakenOver() : error,
        );
    }
  }
  /** Answers true when the lock was taken straight from this device's own release: nobody has held it since. */
  async function acquire(takeover?: string) {
    // A renewal sent before the last operation ended has the lock's revision.
    if (renewing) await renewing;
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
        {code: failureCodes.manifest, stage: 'sync.namespace'},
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
      if (await stood('mutationSeen', current!.rev)) throw new AbandonedSync(current!.rev);
      throw new DeferredSync('remote', 'En annen enhet har et uferdig mutasjonsløp.');
    }
    delete state.mutationSeen;
    if (lock?.owner === state.mutationOwner) {
      // Our own lock from a run that never ended, as when the app was closed: it is renewed before
      // anything else, so a «Ta over» based on an older observation loses. Lost, this device is taken
      // over and the run stops without changing Dropbox.
      hold(current!.rev, lock);
      state.mutationFileId = current!.id;
      await renew(true);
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
  /**
   * Notes what this device sees of another device's unfinished work, by its own clock. Answers whether it
   * has stood unchanged for 3 minutes: then its device is regarded as gone.
   */
  async function stood(field: 'mutationSeen' | 'uploadsSeen', rev: string) {
    if (state[field]?.rev !== rev) {
      state[field] = {rev, since: Date.now()};
      await hooks.save();
    }
    return Date.now() - state[field].since >= abandonedAfter;
  }
  /**
   * Other devices' unfinished first uploads, seen while this device holds the lock (#171 4): their device
   * released the lock without finishing them. With the lock held here, nobody else changes them. Answers
   * the claims to take over: all of them when the user chose «Ta over» for them just as they are now;
   * otherwise none, and the revision to offer when they have stood unchanged for 3 minutes.
   */
  async function uploads(claims: UploadClaim[], takeover?: string) {
    const rev = claims.length
      ? 'uploads:' +
        claims
          .map(claim => `${claim.stagePath}@${claim.rev}`)
          .sort()
          .join(',')
      : undefined;
    if (!rev || rev === takeover) {
      if (state.uploadsSeen) {
        delete state.uploadsSeen;
        await hooks.save();
      }
      return {taken: claims};
    }
    return {taken: [], offer: (await stood('uploadsSeen', rev)) ? rev : undefined};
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
    // A newer local change concerns no file in Dropbox: the lock is released all the same (#263).
    try {
      await hooks.check();
    } catch (error) {
      if (!localChange(error)) throw error;
    }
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
    try {
      await hooks.save();
    } catch (error) {
      // The run still stops for the newer local change, as it would have.
      if (localChange(error) && hooks.released) await hooks.released();
      throw error;
    }
  }
  return {acquire, fresh, release, stop, uploads};
}
