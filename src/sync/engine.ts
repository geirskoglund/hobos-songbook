import type {syncStorage} from './store.ts';
import type {RemoteFiles} from '../core/sync-model.ts';
import type {Resolution} from './state.ts';
import type {PublicationChoice} from './model.ts';
import {PausedSync, SyncSession, type SyncHooks} from './session.ts';
import {run} from './run.ts';
import {executePublication, refreshPublication, withSharedFolder} from './publication-flow.ts';

export {PausedSync};

/**
 * Synkmotoren for én Dropbox-konto. Hver operasjon starter en ny økt fra lagret tilstand:
 * - `run`: vanlig synkronisering (session.ts, run.ts og modulene den bruker)
 * - `refreshPublication`, `executePublication`, `withSharedFolder`: publisering (publication-flow.ts)
 */
export function syncEngine(
  storage: ReturnType<typeof syncStorage>,
  files: RemoteFiles,
  accountId: string,
  hooks: SyncHooks,
) {
  const s = new SyncSession(storage, files, accountId, hooks);
  // The lock is renewed only while an operation runs; one that ends holding it leaves it as it is (#171 4).
  const renewing = <T>(operation: Promise<T>) => operation.finally(() => s.fence?.stop());
  return {
    /** `takeover`: the revision of another device's lock the user chose to take over (#171 4). */
    run: (manual: boolean, resolution?: Resolution, takeover?: string) =>
      renewing(run(s, manual, resolution, takeover)),
    refreshPublication: () => renewing(refreshPublication(s)),
    executePublication: (choices: PublicationChoice[], retryConflicts?: boolean, confirmedMoves?: Set<string>) =>
      renewing(executePublication(s, choices, retryConflicts, confirmedMoves)),
    withSharedFolder: (
      localBookId: string,
      link: (folder: {id: string; path: string}, verifyTarget: () => Promise<void>) => Promise<string>,
    ) => renewing(withSharedFolder(s, localBookId, link)),
  };
}
