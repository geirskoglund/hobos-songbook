import {dropboxAdapter} from '../adapters/dropbox.ts';
import {openSavedConnection} from '../adapters/dropbox-saved.ts';
import {DeferredSync} from '../core/failure.ts';
import {songStorage} from '../storage/songs.ts';
import {PausedSync, syncEngine} from './engine.ts';
import type {EngineRequest, FromEngine, NumberedError, ToEngine} from './engine-thread.ts';
import {syncStorage} from './store.ts';
import {sentError} from './thread-errors.ts';

/** Arbeidstråden synkmotoren kjører i (#282, #283). Skjermens side er engine-thread.ts. */
type Adapter = ReturnType<typeof dropboxAdapter>;
const env = __APP_ENV__,
  post = (message: FromEngine) => postMessage(message);
const storage = songStorage(env.namespace),
  store = syncStorage(storage.database, storage.done);
let accountId: string | undefined,
  /** Skjermen har stoppet kjøringen. */
  stopped = false,
  /** En import pågår. */
  busy = false,
  /** Dropbox har avvist den lagrede tilgangen i denne kjøringen. */
  lost: unknown,
  /** Det publiseringen har flyttet, også i tidligere forsøk. */
  moved = new Set<string>();
let cancelPending = () => {};
const connection = openSavedConnection(env.namespace, name => post({type: 'saved', name})).then(saved => {
  const adapter = dropboxAdapter(
    env,
    saved,
    (...request) => fetch(...request),
    () => {
      if (navigator.onLine === false) throw new DeferredSync('connection', 'Venter på nett.');
      // Motoren kontrollerer den lokale lagringen selv, før hvert steg som endrer noe i Dropbox (#269).
      if (!valid()) throw new PausedSync();
    },
    event => post({type: 'request', event, ended: performance.timeOrigin + performance.now()}),
    failure => {
      lost = failure;
    },
  );
  const valid = () => !stopped && !busy && accountId !== undefined && adapter.account()?.id === accountId;
  cancelPending = adapter.cancelPending;
  return {saved, adapter, valid};
});

async function perform(engine: ReturnType<typeof syncEngine>, request: EngineRequest, adapter: Adapter) {
  switch (request.operation) {
    case 'sync':
      return engine.run(request.manual, request.resolution);
    case 'publication':
      return engine.refreshPublication();
    case 'publish':
      return engine.executePublication(request.choices, request.canRetry, moved);
    case 'share':
      return engine.withSharedFolder(request.bookId, adapter.sharedLink);
  }
}

async function execute(run: number, request: EngineRequest) {
  const received = store.received(),
    ids = new Map<unknown, number>();
  const numbered = (error: unknown): NumberedError => {
    if (!ids.has(error)) ids.set(error, ids.size + 1);
    return {...sentError(error), id: ids.get(error)!};
  };
  let idle = false,
    outcome: Pick<Extract<FromEngine, {type: 'ended'}>, 'result' | 'error'>;
  lost = undefined;
  try {
    const {saved, adapter, valid} = await connection;
    // Det skjermen eller en annen fane sist lagret, før meldingen om det er kommet hit.
    await saved.read('auth');
    await saved.read('rate');
    if (request.first) {
      adapter.beginRun();
      moved = new Set();
    }
    const engine = syncEngine(store, adapter.files, accountId!, {
      valid,
      changed: () => post({type: 'changed', run}),
      failed: error => post({type: 'failed', run, error: numbered(error)}),
      idle: () => {
        idle = true;
      },
    });
    outcome = {result: await storage.hold(() => perform(engine, request, adapter))};
  } catch (error) {
    outcome = {error: numbered(error)};
  }
  // Skjermen leser tilkoblingen når kjøringen er over: fjerningen av den er lagret først.
  if (lost) await connection.then(({saved}) => saved.read('auth')).catch(() => {});
  post({
    type: 'ended',
    run,
    received: store.received() !== received,
    idle,
    ...outcome,
    ...(lost ? {lost: numbered(lost)} : {}),
  });
}

addEventListener('message', (event: MessageEvent<ToEngine>) => {
  const message = event.data;
  switch (message.type) {
    case 'run':
      ({accountId, stopped, busy} = message);
      void execute(message.run, message);
      break;
    case 'stop':
      stopped = true;
      break;
    case 'cancel':
      cancelPending();
      break;
    case 'busy':
      busy = message.busy;
      break;
  }
});
