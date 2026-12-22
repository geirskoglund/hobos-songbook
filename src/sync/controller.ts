import {dropboxAdapter, type SharingConsent} from '../adapters/dropbox.ts';
import type {SavedConnection} from '../adapters/dropbox-saved.ts';
import type {songStorage} from '../storage/songs.ts';
import {PausedSync} from './session.ts';
import EngineWorkerCode from './engine-worker.ts?worker&inline';
import {
  engineThread,
  type EngineWorker,
  type EngineRequest,
  type EngineResults,
  type EngineWork,
} from './engine-thread.ts';
import {syncStorage} from './store.ts';
import type {ApiEvent} from '../core/sync-model.ts';
import {offeredConflict, type Conflict, type Resolution, type SyncState} from './state.ts';
import type {PublicationChoice, PublicationResult} from './model.ts';
import {choicesField, publicationError, publicationView} from './publication.ts';
import {
  DeferredSync,
  failureCodes,
  failureInfo,
  failureText,
  ForeignLock,
  JobPending,
  PublicationInProgress,
  SyncFailure,
  RetrySync,
  type FailureInfo,
} from '../core/failure.ts';
import {syncDiagnostics, type SyncLog} from './diagnostics.ts';
import {syncTiming} from './timing.ts';
import {addImport, readImports, removeImport, removed} from './imports.ts';
import {pathKey} from './remote.ts';
import {importsPath} from '../core/paths.ts';
import type {ImportStatus, ImportTest, SharedImport} from '../domain/shared-import.ts';
export function syncController(
  storage: ReturnType<typeof songStorage>,
  hooks: {
    busy(): boolean;
    downloaded(): Promise<unknown>;
    notify(): void;
    connected(): void;
    accessLost(): void;
    sharing(consent: SharingConsent): Promise<void>;
  },
  saved: SavedConnection,
) {
  const env = __APP_ENV__,
    owner = crypto.randomUUID(),
    syncStore = syncStorage(storage.database, storage.done);
  const events: ApiEvent[] = [],
    operationTotals: Record<string, number> = {},
    diagnostics = syncDiagnostics(env, () => hooks.notify()),
    timing = syncTiming(env);
  let logging = false;
  let requestEpoch = -1,
    requestAccount: string | null = null,
    requestManual = false;
  let requestGeneration: number | null = null;
  let captureAccessLoss: ((failure: SyncFailure) => void) | undefined;
  const adapter = dropboxAdapter(
    env,
    saved,
    fetch,
    async () => {
      if (navigator.onLine === false) throw new DeferredSync('connection', 'Venter på nett.');
      const allowed = () => !paused && !hooks.busy() && requestEpoch === epoch && requestAccount === account()?.id;
      if (!allowed() || !requestAccount) throw new PausedSync();
      const snapshot = await syncStore.status();
      if (!allowed() || Object.keys(snapshot.journal.sessions).length) throw new PausedSync();
      if (requestGeneration !== null && snapshot.journal.generation !== requestGeneration)
        throw new DeferredSync('changed', 'Nyere lokale endringer venter.');
      if (snapshot.journal.recoveryRequired && !requestManual)
        throw new DeferredSync('recovery', 'Lagrede endringer etter avbrudd venter på Synkroniser.');
    },
    event => requested(event),
    failure => captureAccessLoss?.(failure),
  );
  function requested(event: ApiEvent, ended?: number) {
    timing.request(event, ended);
    if (!logging) {
      operationTotals[event.operation] = (operationTotals[event.operation] ?? 0) + 1;
      events.push(event);
      if (events.length > 30) events.shift();
    }
  }
  /**
   * The worker the sync engine runs in (#282, #283). Its code is part of the app's own script: only a worker
   * started that way, and not from an address, is bound by the page's Content Security Policy (#314).
   */
  const thread = engineThread(
    {
      request: (event, ended) => requested(event, ended - performance.timeOrigin),
      saved: name => saved.told(name),
      busy: hooks.busy,
    },
    () => new EngineWorkerCode() as EngineWorker,
  );
  async function inThread<Request extends EngineRequest>(
    request: Request,
    callbacks: Parameters<typeof thread.run>[1],
  ): Promise<EngineResults[Request['operation']]> {
    try {
      return await thread.run(request, callbacks);
    } finally {
      // What the worker saved of the connection is known here before the outcome is handled.
      await Promise.allSettled([saved.read('auth'), saved.read('rate')]);
    }
  }
  /** Stops the run under way for good: a song is opened, or the connection has changed. */
  function invalidate() {
    epoch++;
    thread.stop();
  }
  function cancelPending() {
    adapter.cancelPending();
    thread.cancel();
  }
  let paused = false,
    epoch = 0,
    running = false,
    started = false,
    requestedManual = false,
    immediate = false,
    localPending = false;
  let changedDuringRun = false,
    changedDuringPopup = false,
    recoveryRequired = false,
    workingWithDropbox = false,
    syncingPublication = false;
  let activeManual = false,
    activeEpoch = -1;
  /**
   * What tried to start a run while one was under way. A run that was paused ends a moment after the pause,
   * since it runs in the worker: what ended the pause meanwhile starts the next run (#282).
   */
  let missed: string | undefined;
  /**
   * The network went away, or came back, during the run under way. If the run then fails, or the lost
   * network cut it short, the network being back starts one new run when it has ended (#289).
   */
  let networkLost = false,
    networkBack = false;
  /**
   * A Synkroniser was not completed, and the network being back started a new run: the conflict dialog is
   * shown when the new runs are done, however many they are (#289).
   */
  let dialogDue = false;
  /** The new run after the network came back has not started: a Dropbox action under way starts it when done (#289). */
  let retryDue = false;
  /**
   * The last run stopped while this device holds the lock and waits for a job at Dropbox (#264). Only then
   * does a timer start a run, about a minute later, and so does the app becoming visible again.
   */
  let waiting = false,
    retry: ReturnType<typeof setTimeout> | undefined;
  function awaitDropbox() {
    if (!waiting || retry) return;
    retry = setTimeout(() => {
      retry = undefined;
      if (!waiting) return;
      void execute('venter på Dropbox');
      // A run that could not start, as without network, is tried again a minute later.
      if (!running) awaitDropbox();
    }, 60_000);
  }
  /**
   * The last run waited for another device's lock: the device looks at it again by itself when the lock
   * has stood unchanged for 3 minutes by its own clock, while the app is open, and then takes it over (#265).
   */
  let lookAgain: ReturnType<typeof setTimeout> | undefined;
  function watchLock(after: number | undefined) {
    if (lookAgain !== undefined) clearTimeout(lookAgain);
    lookAgain =
      after === undefined
        ? undefined
        : setTimeout(() => {
            lookAgain = undefined;
            void execute('ser på låsen igjen');
          }, after);
  }
  let errorEntry: SyncLog | null = diagnostics.active();
  let state: SyncState | undefined,
    error: FailureInfo | null = errorEntry?.failure ?? null,
    popup = false,
    opening = Promise.resolve();
  let offer: (conflict: Conflict) => Promise<Resolution['choice'] | null> = async () => null;
  const channel = new BroadcastChannel(`${env.namespace}:private-sync`);
  const notify = () => {
    hooks.notify();
  };
  let ready: Promise<void>;
  if (navigator.locks) {
    thread.start();
    let acquired!: () => void;
    ready = new Promise<void>(resolve => {
      acquired = resolve;
    });
    void navigator.locks.request(`${env.namespace}:song-owner:${owner}`, async () => {
      acquired();
      await new Promise(() => {});
    });
  } else
    ready = Promise.reject(
      new SyncFailure(
        {code: failureCodes.browser, stage: 'app.capability', action: 'update-browser'},
        'Nettleseren mangler Web Locks.',
      ),
    );
  // Observe a rejection immediately; the message is reported when startup runs.
  void ready.catch(() => {});
  function report(cause: unknown, stage: string, manual = false, accountId?: string) {
    if (cause instanceof DeferredSync) return;
    if (!accountId) {
      try {
        accountId = adapter.account()?.id;
      } catch {
        /* No account identity is copied into a report. */
      }
    }
    const result = diagnostics.record(cause, stage, manual, events, accountId, operationTotals);
    error = result.info;
    errorEntry = result.entry;
  }
  function clearFailure() {
    error = null;
    if (errorEntry) diagnostics.clear(errorEntry.id);
    errorEntry = null;
  }
  function account() {
    try {
      return adapter.account();
    } catch (cause) {
      const info = failureInfo(cause, 'app.start');
      if (error?.code !== info.code || error.stage !== info.stage) report(cause, 'app.start');
      return null;
    }
  }
  function uploadLog(accountId: string, ticket: number, manual: boolean) {
    if (!navigator.locks || navigator.onLine === false) return;
    // Do not repeat a failed connection/refresh or ignore Dropbox's rate limit
    // merely to upload diagnostics. The local report stays queued for a healthy run.
    if (
      error &&
      [failureCodes.network, failureCodes.authentication, failureCodes.permission, failureCodes.throttled].some(
        code => code === error!.code,
      )
    )
      return;
    void navigator.locks
      .request(`${env.namespace}:dropbox-sync`, async () => {
        if (ticket !== epoch || paused || hooks.busy() || account()?.id !== accountId) return;
        requestEpoch = ticket;
        requestAccount = accountId;
        requestManual = manual;
        requestGeneration = null;
        adapter.beginRun(false);
        logging = true;
        try {
          await diagnostics.flush(adapter.files, accountId);
        } finally {
          logging = false;
        }
      })
      .catch(() => {
        /* Diagnostics cannot block or change sync results. */
      });
  }
  async function refresh() {
    const user = account();
    if (user) {
      const snapshot = await syncStore.status(user.id);
      state = snapshot.state!;
      recoveryRequired = Boolean(snapshot.journal.recoveryRequired);
      localPending =
        snapshot.journal.generation !== state.localGeneration || (state.pending && !state.awaitingDownload);
    } else state = undefined;
    notify();
  }
  /**
   * `trigger`: what started the run, in the timing log's words (#260). The run holds one connection to the
   * local storage, let go when it ends or when a new version of the app asks for the storage (#269).
   */
  function execute(trigger: string, manual = false, resolution?: Resolution): Promise<void> {
    return storage.hold(() => synchronize(trigger, manual, resolution));
  }
  async function synchronize(trigger: string, manual: boolean, resolution?: Resolution) {
    if (manual && navigator.onLine === false) {
      notify();
      return;
    }
    if (manual) requestedManual = true;
    if (
      !started ||
      running ||
      workingWithDropbox ||
      paused ||
      hooks.busy() ||
      !account() ||
      navigator.onLine === false
    ) {
      if (running && !paused && !hooks.busy()) missed = trigger;
      notify();
      return;
    }
    const user = account()!,
      ticket = epoch,
      wasManual = requestedManual;
    const previousFailure = error,
      previousEntry = errorEntry;
    let completed = false,
      /** The run stopped because a song was open or the user was leaving a page. */
      pausedRun = false,
      /** The run stopped while Dropbox has not finished a job (#264). */
      jobPending = false,
      /** Why the run was deferred, for the timing log. */
      deferred: string | undefined,
      /** The run waits for another device's lock: milliseconds until the device looks again (#265). */
      foreign: number | undefined,
      /** The network went away during the run and cut it short without a failure (#289). */
      cutShort = false;
    /** Kjøringen har tatt inn noe fra Dropbox, også en automatisk kjøring med et valg i konfliktdialogen. */
    let fetched = false;
    activeManual = wasManual;
    activeEpoch = ticket;
    requestedManual = false;
    running = true;
    missed = undefined;
    networkLost = networkBack = retryDue = false;
    changedDuringRun = false;
    changedDuringPopup = false;
    error = null;
    events.length = 0;
    for (const operation of Object.keys(operationTotals)) delete operationTotals[operation];
    timing.begin(wasManual, trigger);
    notify();
    const reported = new Set<unknown>();
    const failed = (cause: unknown) => {
      if (!reported.has(cause)) {
        reported.add(cause);
        report(cause, 'sync.run', wasManual, user.id);
      }
    };
    try {
      timing.phase('venter');
      await opening;
      await ready;
      await navigator.locks.request(`${env.namespace}:dropbox-sync`, async () => {
        timing.phase('venter');
        if (ticket !== epoch || paused || hooks.busy() || account()?.id !== user.id) throw new PausedSync();
        timing.phase('gjenoppretting');
        await recover();
        timing.phase('gjenoppretting');
        const latest = await syncStore.status();
        recoveryRequired = Boolean(latest.journal.recoveryRequired);
        if (recoveryRequired && !wasManual) {
          deferred = 'Lagrede endringer etter avbrudd venter på Synkroniser.';
          return;
        }
        requestEpoch = ticket;
        requestAccount = user.id;
        requestManual = wasManual;
        requestGeneration = latest.journal.generation;
        adapter.beginRun();
        for (let attempt = 0; attempt < 3; attempt++) {
          let idle = false;
          timing.phase('synk');
          try {
            state = await inThread(
              {operation: 'sync', accountId: user.id, manual: wasManual, resolution, first: attempt === 0},
              {
                valid: () => ticket === epoch && !paused && account()?.id === user.id,
                changed: notify,
                failed,
                idle: () => {
                  idle = true;
                },
                received: () => {
                  fetched = true;
                },
              },
            );
            completed = !idle;
            if (idle) deferred = 'Ingen lokale endringer å sende.';
            break;
          } catch (cause) {
            if (!(cause instanceof RetrySync)) throw cause;
            if (attempt === 2)
              throw new SyncFailure(
                {code: failureCodes.changed, stage: 'sync.run'},
                'Dropbox-versjonen endres fortsatt.',
                cause,
              );
          } finally {
            timing.phase('synk');
          }
        }
      });
      localPending = Boolean(state?.pending && !state?.awaitingDownload);
      if (wasManual && completed) {
        timing.phase('importliste');
        await refreshImports(user.id, ticket);
        timing.phase('importliste');
      }
      // Sanger og setlister vises slik de er lagret etter hver kjøring som har hentet noe (K13).
      if (wasManual || fetched) {
        timing.phase('visning');
        await hooks.downloaded();
        await refresh();
        timing.phase('visning');
      }
      channel.postMessage('changed');
    } catch (cause) {
      if (cause instanceof DeferredSync) {
        deferred = cause.message;
        pausedRun = cause.reason === 'session' || ticket !== epoch;
        cutShort =
          networkLost &&
          !(cause instanceof JobPending) &&
          (cause.reason === 'connection' || cause.reason === 'changed');
      }
      if (cause instanceof JobPending) jobPending = true;
      if (cause instanceof ForeignLock) foreign = cause.after;
      if (cause instanceof DeferredSync) {
        if (wasManual && ticket === epoch && account()?.id === user.id) requestedManual = true;
        if (
          cause instanceof PublicationInProgress &&
          previousFailure?.code === failureCodes.changed &&
          previousFailure.signal === 'check-move'
        )
          clearFailure();
      } else failed(cause);
      try {
        if (fetched) await hooks.downloaded();
        await refresh();
      } catch {
        /* Keep the actual failure visible. */
      }
    } finally {
      if (!error && account()?.id === user.id && errorEntry?.id === previousEntry?.id) {
        if (completed) clearFailure();
        else error = previousFailure;
      }
      running = false;
      activeManual = false;
      // A run that completed or failed ends the waiting, as does a lock this device no longer holds.
      if (jobPending) waiting = Boolean(state?.mutationHeld);
      else if (completed || reported.size || !state?.mutationHeld) waiting = false;
      awaitDropbox();
      // A run that completed or failed ends the looking again; one that waited for the lock starts it anew.
      if (foreign !== undefined) watchLock(foreign);
      else if (completed || reported.size) watchLock(undefined);
      // A failure kept from an earlier run does not make this run a failure in the timing log.
      timing.end(
        reported.size ? 'failed' : completed ? 'ok' : 'deferred',
        reported.size || completed ? undefined : deferred,
      );
      notify();
      uploadLog(user.id, ticket, wasManual);
    }
    const pendingCopy =
      state &&
      Object.entries(state.reservations).some(
        ([key, link]) => key.startsWith('copy:') && !state!.manifest.songs[link.id],
      );
    if (resolution && state?.pending && pendingCopy) {
      changedDuringRun = true;
      if (wasManual) requestedManual = true;
      else if (state.conflicts.length) immediate = true;
    }
    const afterNetwork = networkBack && (reported.size > 0 || cutShort);
    if (afterNetwork) {
      retryDue = true;
      // The new run does what the user asked for: a Synkroniser both sends and fetches (#289).
      if (wasManual && account()?.id === user.id) requestedManual = true;
    }
    const after = afterNetwork
        ? 'nett tilbake'
        : changedDuringRun
          ? 'lokal endring under forrige kjøring'
          : pausedRun
            ? missed
            : undefined,
      rerun = after !== undefined && !paused && !hooks.busy(),
      // The user asked for this run, or for the one it follows after the network came back.
      byUser = wasManual || dialogDue,
      // An interrupted automatic run leaves the conflict dialog to the new run that takes up the change,
      // also when it carried a choice from the dialog (#198). After the network came back, every run
      // does, also a Synkroniser: a choice made during a run is not taken up (#289).
      handedOn = rerun && (afterNetwork || (byUser ? dialogDue : !completed));
    if (rerun) {
      changedDuringRun = false;
      if (handedOn && resolution) immediate = true;
      if (handedOn && byUser) dialogDue = true;
      queueMicrotask(() => {
        void execute(after);
      });
    }
    if (!handedOn && (byUser || immediate || resolution) && (!recoveryRequired || byUser) && !paused && !hooks.busy()) {
      immediate = false;
      dialogDue = false;
      await conflicts(byUser);
    }
  }
  async function conflicts(manualIntent = false) {
    if (popup || paused || hooks.busy() || running) return;
    popup = true;
    try {
      await refresh();
      const user = account();
      if (!user || Object.keys((await syncStore.status()).journal.sessions).length) return;
      const conflict = state && offeredConflict(state.conflicts, manualIntent);
      if (!conflict) return;
      // The dialog shows the local songbooks: the deleted songbook is given by its local ID (#170).
      const bindings = state!.bindings?.books ?? {},
        local = (id: string) => Object.keys(bindings).find(key => bindings[key] === id) ?? id;
      const choice = await offer(
        conflict.kind === 'deleted-book' ? {...conflict, songbookId: local(conflict.songbookId)} : conflict,
      );
      if (choice) {
        popup = false;
        await execute('valg i konfliktdialogen', manualIntent, {conflict, choice} as Resolution);
      }
      // Closing defers the conflict until a later explicit Synkroniser action.
    } finally {
      popup = false;
      notify();
      // execute() clears the flag only when a run actually starts; a busy Dropbox action retries afterwards.
      if (changedDuringPopup && !paused && !hooks.busy()) void execute('lokal endring under dialog');
    }
  }
  async function manual(trigger = 'Synkroniser') {
    await execute(trigger, true);
  }
  async function withDropbox<T>(
    work: (
      engine: <Work extends EngineWork>(work: Work) => Promise<EngineResults[Work['operation']]>,
      canRetry: boolean,
    ) => Promise<T>,
    publication = false,
  ) {
    const user = account(),
      ticket = epoch;
    if (!user || navigator.onLine === false) throw new DeferredSync('connection', 'Dropbox er utilgjengelig.');
    if (workingWithDropbox) throw new DeferredSync('changed', 'En Dropbox-handling pågår.');
    workingWithDropbox = true;
    syncingPublication = publication;
    if (publication) notify();
    let lost: SyncFailure | undefined;
    const valid = () => ticket === epoch && !paused && !hooks.busy() && account()?.id === user.id;
    try {
      await opening;
      await ready;
      return await navigator.locks.request(`${env.namespace}:dropbox-sync`, async () => {
        if (!valid()) throw new PausedSync();
        await recover();
        const latest = await syncStore.status();
        requestEpoch = ticket;
        requestAccount = user.id;
        requestManual = true;
        requestGeneration = latest.journal.generation;
        events.length = 0;
        for (const operation of Object.keys(operationTotals)) delete operationTotals[operation];
        adapter.beginRun();
        captureAccessLoss = failure => {
          lost = failure;
        };
        try {
          for (let attempt = 0; ; attempt++) {
            try {
              const result = await work(
                <Work extends EngineWork>(work: Work) =>
                  inThread(
                    {...work, accountId: user.id, first: attempt === 0},
                    {
                      valid,
                      lost: failure => {
                        lost = failure as SyncFailure;
                      },
                    },
                  ) as Promise<EngineResults[Work['operation']]>,
                attempt < 2,
              );
              if (!valid()) throw new PausedSync();
              return result;
            } catch (error) {
              if (!(error instanceof RetrySync) || attempt === 2) throw error;
            }
          }
        } finally {
          captureAccessLoss = undefined;
        }
      });
    } finally {
      workingWithDropbox = false;
      syncingPublication = false;
      if (lost && ticket === epoch && !account()) {
        report(lost, 'sync.run', true, user.id);
        hooks.accessLost();
      }
      if (publication) notify();
      await refresh().catch(() => {});
      if (retryDue || requestedManual || changedDuringRun || (changedDuringPopup && !popup))
        queueMicrotask(() => {
          void execute(retryDue ? 'nett tilbake' : 'etter Dropbox-handling');
        });
    }
  }
  async function cachedPublication() {
    const user = account();
    return user ? publicationView(await syncStore.snapshot(user.id)) : {books: [], songs: [], setlists: []};
  }
  async function readPublication() {
    const ticket = epoch;
    try {
      return {view: await withDropbox(engine => engine({operation: 'publication'}), true)};
    } catch (error) {
      return {
        view: await cachedPublication(),
        message: publicationError(error),
        /** Lesingen er avbrutt fordi en sang eller setliste er åpnet, ikke mislykket. */
        paused: ticket !== epoch || (error instanceof DeferredSync && error.reason === 'session'),
      };
    }
  }
  async function publish(choices: PublicationChoice[]): Promise<PublicationResult> {
    try {
      const result = await withDropbox((engine, canRetry) => engine({operation: 'publish', choices, canRetry}), true);
      channel.postMessage('changed');
      return result;
    } catch (error) {
      return {
        view: await cachedPublication(),
        completed: [],
        moved: [],
        message: publicationError(error, choicesField(choices)),
        unavailable: true,
      };
    }
  }
  async function shareBook(bookId: string) {
    if (!account() || navigator.onLine === false)
      throw new DeferredSync('connection', 'Koble til Dropbox for å kopiere delingslenken.');
    if (!adapter.sharingAllowed()) {
      await adapter.connect(bookId);
      return undefined;
    }
    return withDropbox(engine => engine({operation: 'share', bookId}));
  }
  // Imports are stored with cloud book IDs; the app shows and chooses local ones.
  const localBook = (id: string) =>
    Object.entries(state?.bindings?.books ?? {}).find(([, wire]) => wire === id)?.[0] ?? id;
  const wireBook = (id: string) => state?.bindings?.books[id] ?? id;
  /** The import list from the last Synkroniser or registration, with local songbook IDs. */
  async function imports(): Promise<SharedImport[]> {
    const user = account();
    if (!user) return [];
    const saved = await syncStore.imports(user.id);
    return (saved?.imports ?? []).map(item => ({...item, songbookId: localBook(item.songbookId)}));
  }
  /**
   * After a completed manual sync, downloads the account's imports only when the sync's fresh
   * metadata index shows another rev than the saved list. The list never fails the sync.
   */
  async function refreshImports(accountId: string, ticket: number) {
    try {
      const saved = await syncStore.imports(accountId),
        index = state?.remote?.entries,
        rev = index ? (index[pathKey(importsPath)]?.rev ?? null) : undefined;
      if (rev !== undefined && saved?.removals && rev === saved.rev) return;
      // The index shows no list in Dropbox, so there is nothing to download.
      if (rev === null) {
        await syncStore.saveImports(accountId, {rev: null, imports: [], removals: []});
        return;
      }
      await navigator.locks.request(`${env.namespace}:dropbox-sync`, async () => {
        if (ticket !== epoch || paused || hooks.busy() || account()?.id !== accountId) return;
        requestEpoch = ticket;
        requestAccount = accountId;
        requestManual = true;
        requestGeneration = null;
        const current = await readImports(adapter.files);
        await syncStore.saveImports(accountId, current);
      });
    } catch {
      /* The previous list stays until the next Synkroniser. */
    }
  }
  /** #101 F15: how the last Synkroniser on this device went for one import. */
  /**
   * #106: opening Synkronisering shows the list that is in Dropbox. One metadata call shows whether
   * it changed; only a changed list is downloaded. A running sync reads the list itself, so this
   * steps aside, and a failure keeps the last known list without a message.
   */
  async function checkImports() {
    const user = account(),
      ticket = epoch;
    if (!user || navigator.onLine === false || running || workingWithDropbox || !adapter.files.metadata) return;
    try {
      await navigator.locks.request(`${env.namespace}:dropbox-sync`, {ifAvailable: true}, async lock => {
        if (!lock || ticket !== epoch || paused || hooks.busy() || account()?.id !== user.id) return;
        requestEpoch = ticket;
        requestAccount = user.id;
        requestManual = true;
        requestGeneration = null;
        const saved = await syncStore.imports(user.id),
          rev = (await adapter.files.metadata!(importsPath))?.rev ?? null;
        if (saved?.removals && rev === saved.rev) return;
        const current = rev === null ? {rev: null, imports: [], removals: []} : await readImports(adapter.files);
        await syncStore.saveImports(user.id, current);
      });
    } catch {
      /* The last known list stays; the next Synkroniser reads it again. */
    }
  }
  function importStatus(id: string): ImportStatus | undefined {
    return state?.sharedImports?.status[id];
  }
  /** #101 F05. Without sharing consent the user is first sent to Dropbox to give it. */
  async function testImport(folder: string): Promise<ImportTest | 'consent'> {
    const user = account();
    if (!user || navigator.onLine === false) return 'unavailable';
    if (!adapter.sharingAllowed()) {
      await adapter.connect('');
      return 'consent';
    }
    try {
      return await withDropbox(async () => {
        const saved = await syncStore.status(user.id),
          own = new Set<string>();
        for (const book of Object.values(saved.state?.manifest.books ?? {})) if (book.folderId) own.add(book.folderId);
        return adapter.testSharedFolder(folder, own);
      });
    } catch {
      return 'unavailable';
    }
  }
  /** Saves a tested import in Dropbox; `check` repeats the field rules against the freshest list. */
  async function saveImport(entry: SharedImport, check: (current: SharedImport[]) => void) {
    const user = account();
    if (!user || navigator.onLine === false) throw new DeferredSync('connection', 'Dropbox er utilgjengelig.');
    const saved = await withDropbox(() =>
      addImport(adapter.files, {...entry, songbookId: wireBook(entry.songbookId)}, current =>
        check(current.map(item => ({...item, songbookId: localBook(item.songbookId)}))),
      ),
    );
    await syncStore.saveImports(user.id, saved);
  }
  /**
   * #101 F17: deletes an import from the list in Dropbox, so no device fetches it again. With
   * `content`, a Synkroniser starts at once and removes the import folder and its songs; an
   * interrupted removal is completed by the next Synkroniser on any device.
   */
  async function deleteImport(item: SharedImport, content: boolean) {
    const user = account();
    if (!user || navigator.onLine === false) throw new DeferredSync('connection', 'Dropbox er utilgjengelig.');
    const entry = {...item, songbookId: wireBook(item.songbookId)};
    let saved;
    try {
      saved = await withDropbox(() => removeImport(adapter.files, entry, content));
    } catch (error) {
      // A lost answer can hide a write that went through: the list in Dropbox decides.
      const current = await withDropbox(() => readImports(adapter.files)).catch(() => null);
      if (!current || !removed(current, item.id, content)) throw error;
      saved = current;
    }
    await syncStore.saveImports(user.id, saved);
    channel.postMessage('changed');
    if (content) void manual('sletting av import');
  }
  function localChanged() {
    cancelPending();
    if (running || workingWithDropbox) changedDuringRun = true;
    localPending = true;
    notify();
    // A change during the conflict check or dialog is synchronized when it closes.
    if (popup) changedDuringPopup = true;
    else void execute('lokal endring');
  }
  function online() {
    networkBack = true;
    void execute('nett tilbake');
  }
  function offline() {
    networkLost = true;
    cancelPending();
    notify();
  }
  /** Another tab or worker changed the saved Dropbox connection. */
  saved.changed(name => {
    if (name === 'auth') {
      invalidate();
      waiting = false;
      cancelPending();
      requestedManual = false;
      dialogDue = retryDue = false;
      clearFailure();
      void refresh();
    }
  });
  channel.onmessage = event => {
    if (event.data === 'session-started') {
      // A song opened in another tab stops the run here at once, as one opened in this tab does (#269).
      if (running && activeManual && activeEpoch === epoch) requestedManual = true;
      invalidate();
      cancelPending();
    }
    void refresh();
    if (event.data === 'session-ended' && requestedManual) void execute('sang lukket i annen fane');
  };
  async function recover(restoredSongId: string | null = null) {
    const locks = await navigator.locks.query();
    await syncStore.recoverSessions(
      (locks.held ?? [])
        .map(lock => lock.name ?? '')
        .filter(name => name.startsWith(`${env.namespace}:song-owner:`))
        .map(name => name.split(':').at(-1)!),
      restoredSongId,
    );
  }
  async function start(restoredSongId: string | null = null) {
    try {
      await ready;
      await recover(restoredSongId);
      const user = account();
      // Older builds saved OAuth returns as the active sync error. Keep the
      // technical entry while restoring the status of the connected account.
      if (
        user &&
        errorEntry &&
        (errorEntry.failure.code === failureCodes.oauthReturn ||
          (errorEntry.failure.code === failureCodes.authentication &&
            (errorEntry.operationTotals?.['users/get_current_account'] ||
              errorEntry.operations.some(event => event.operation === 'users/get_current_account'))))
      )
        clearFailure();
      let first: boolean | SharingConsent;
      try {
        first = await adapter.callback();
      } catch (cause) {
        const connected = account();
        if (!connected || cause instanceof DeferredSync) throw cause;
        diagnostics.record(cause, 'dropbox.oauth', false, events, connected.id, operationTotals, false);
        started = true;
        await refresh();
        return;
      }
      started = true;
      await refresh();
      if (first === true) {
        hooks.connected();
        await execute('tilkobling til Dropbox', true);
      } else {
        if (first) {
          if (first.failure)
            diagnostics.record(first.failure, 'dropbox.oauth', false, events, account()?.id, operationTotals, false);
          await hooks.sharing(first);
          if (first.failure) return;
        }
        await execute('oppstart');
      }
    } catch (cause) {
      started = true;
      report(cause, 'app.start');
      notify();
    }
  }
  function begin(songId: string, edited = false) {
    if (running && activeManual && activeEpoch === epoch) requestedManual = true;
    paused = true;
    invalidate();
    cancelPending();
    notify();
    if (!navigator.locks) return Promise.resolve();
    opening = opening
      .catch(() => {})
      .then(async () => {
        await ready;
        await syncStore.session(owner, songId, edited);
        // The other tabs stop their run at once, without reading the local storage for it (#269).
        channel.postMessage('session-started');
      });
    return opening;
  }
  async function end(edited: boolean) {
    if (!paused) return;
    await opening;
    if (navigator.locks) await syncStore.session(owner, null);
    paused = false;
    invalidate();
    immediate = edited;
    notify();
    channel.postMessage('session-ended');
    // Defers until navigation has actually completed and the existing leave guard has released.
    queueMicrotask(() => {
      void execute('sang lukket');
    });
  }
  /** Disconnecting never shows a message; the saved connection is always removed locally. */
  async function disconnect() {
    invalidate();
    waiting = false;
    requestedManual = false;
    dialogDue = retryDue = false;
    clearFailure();
    try {
      await adapter.disconnect();
    } catch {
      /* Offline or a rejected revocation still leaves the app disconnected. */
    }
    state = undefined;
    notify();
    channel.postMessage('changed');
  }
  function status() {
    const pieces: string[] = [];
    const user = account();
    if (error) return failureText(error);
    if (!user) return '';
    if (waiting) return 'Synkroniserer… Venter på Dropbox';
    if (running) pieces.push('Synkroniserer…');
    if (pieces.length) return pieces[0];
    return state?.lastManual
      ? `Sist synkronisert: ${new Date(state.lastManual).toLocaleString('nb-NO')}`
      : 'Ikke synkronisert';
  }
  function reportText() {
    const entry = errorEntry && (diagnostics.entry(errorEntry.id) ?? errorEntry);
    return error && entry ? `${failureText(error)}\n\n${diagnostics.text(entry)}` : null;
  }
  /** The timing of recent runs, also after a successful sync. */
  function timingText() {
    return timing.has() ? timing.text() : null;
  }
  return {
    start,
    begin,
    end,
    /** Hendelsene fra nettleseren, som ui/ kobler til. */
    localChanged,
    online,
    offline,
    /** The app or tab became visible: a device that waits for a job at Dropbox runs again (#264). */
    visible: () => {
      if (waiting) void execute('app synlig');
    },
    /** The user has begun an import: the sync waits until `resume`. */
    busyChanged: thread.busyChanged,
    /** `trigger`: what the user finished, for the timing log. */
    resume: (trigger = 'navigering') => {
      thread.busyChanged();
      if (localPending || requestedManual || immediate || running) void execute(trigger);
    },
    manual,
    disconnect,
    account,
    status,
    reportText,
    timingText,
    readPublication,
    cachedPublication,
    publish,
    shareBook,
    imports,
    checkImports,
    importStatus,
    testImport,
    saveImport,
    deleteImport,
    running: () => running,
    /** This device waits for a job at Dropbox (#264). */
    waiting: () => waiting,
    syncing: () => running || syncingPublication,
    connect: async () => {
      try {
        await ready;
        clearFailure();
        await adapter.connect();
      } catch (cause) {
        report(cause, 'app.connect');
        notify();
      }
    },
    conflictHandler: (handler: typeof offer) => {
      offer = handler;
    },
  };
}
