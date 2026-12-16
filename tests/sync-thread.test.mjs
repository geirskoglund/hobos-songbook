import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sentError, receivedError} from '../src/sync/thread-errors.ts';
import {engineThread} from '../src/sync/engine-thread.ts';
import {DropboxError} from '../src/adapters/dropbox.ts';
import {
  DeferredSync,
  failureInfo,
  ForeignLock,
  JobPending,
  PublicationInProgress,
  RetrySync,
  SyncFailure,
} from '../src/core/failure.ts';

// #282: the sync engine runs in a worker. Errors and messages cross as plain data.
const crossed = error => receivedError(structuredClone(sentError(error)));

test('a deferred run keeps its kind, reason and words across the thread', () => {
  for (const error of [
    new DeferredSync('connection', 'Venter på nett.'),
    new JobPending('remote', 'Dropbox-jobben er ikke ferdig.'),
    new PublicationInProgress(),
    new RetrySync(),
    new ForeignLock(1234),
  ]) {
    const received = crossed(error);
    assert.equal(received.constructor, error.constructor);
    assert.equal(received.reason, error.reason);
    assert.equal(received.message, error.message);
    assert.equal(received.after, error.after);
  }
});

test('a failure keeps its code, details, type, cause and positions for the report', () => {
  const error = new SyncFailure({code: 'SYNC-002', stage: 'dropbox.request', status: 0}, 'Feil', new TypeError('x')),
    received = crossed(error);
  assert.ok(received instanceof SyncFailure);
  assert.deepEqual(received.info, error.info);
  assert.equal(received.name, 'SyncFailure');
  assert.equal(received.cause.name, 'TypeError');
  assert.ok(received.cause instanceof Error);
  assert.equal(received.stack, error.stack);
  const rejected = crossed(new DropboxError(409, 'path/not_found/'));
  assert.equal(rejected.name, 'DropboxError');
  assert.deepEqual(failureInfo(rejected), {code: 'SYNC-006', stage: 'dropbox.request', status: 409});
  const unexpected = crossed(new RangeError('uventet'));
  assert.ok(unexpected instanceof Error && !(unexpected instanceof SyncFailure));
  assert.equal(unexpected.name, 'RangeError');
  assert.equal(failureInfo(unexpected).code, 'SYNC-001');
  assert.ok(!(crossed('not an error') instanceof Error));
});

/** A stand-in for the worker: what it was sent, and a way to answer. */
function standIn() {
  const workers = [];
  return {
    workers,
    open() {
      const worker = {
        sent: [],
        ended: false,
        postMessage: message => worker.sent.push(structuredClone(message)),
        terminate: () => (worker.ended = true),
        answer: message => worker.onmessage({data: structuredClone(message)}),
      };
      workers.push(worker);
      return worker;
    },
  };
}
const hooks = (log, busy = () => false) => ({
  request: event => log.push(['request', event.operation]),
  saved: async name => void log.push(['saved', name]),
  busy,
});
const request = {operation: 'sync', accountId: 'a', manual: true, first: true};

test('a run is sent with what the screen knows, and its answers reach the caller', async () => {
  const log = [],
    {workers, open} = standIn(),
    thread = engineThread(hooks(log), open),
    running = thread.run(request, {
      valid: () => true,
      changed: () => log.push(['changed']),
      failed: error => log.push(['failed', error]),
      idle: () => log.push(['idle']),
      received: () => log.push(['received']),
    });
  const [worker] = workers;
  assert.deepEqual(worker.sent, [{type: 'run', run: 1, ...request, stopped: false, busy: false}]);
  const failure = {...sentError(new SyncFailure({code: 'SYNC-006', stage: 'sync.song'}, 'Feil')), id: 1};
  worker.answer({type: 'request', event: {operation: 'files/upload', durationMs: 1}, ended: 1});
  worker.answer({type: 'saved', name: 'auth'});
  worker.answer({type: 'changed', run: 1});
  worker.answer({type: 'failed', run: 1, error: failure});
  worker.answer({type: 'ended', run: 1, received: true, idle: false, error: failure});
  const thrown = await running.then(
    () => null,
    error => error,
  );
  assert.deepEqual(
    log.map(([name]) => name),
    ['request', 'saved', 'changed', 'failed', 'received'],
  );
  // The failure told during the run and the one that ended it are the same, so it is reported once.
  assert.equal(log[3][1], thrown);
});

test('stop, cancel and busy reach the run under way', () => {
  let busy = false;
  const {workers, open} = standIn(),
    thread = engineThread(
      hooks([], () => busy),
      open,
    );
  thread.stop();
  void thread.run(request, {valid: () => true, changed() {}, failed() {}, idle() {}, received() {}});
  busy = true;
  thread.busyChanged();
  thread.cancel();
  thread.stop();
  assert.deepEqual(workers[0].sent.slice(1), [{type: 'busy', busy: true}, {type: 'cancel'}, {type: 'stop'}]);
});

test('a worker that fails ends the run with a failure, and the next run gets a new worker', async () => {
  const {workers, open} = standIn(),
    thread = engineThread(hooks([]), open),
    callbacks = {valid: () => true, changed() {}, failed() {}, idle() {}, received() {}},
    running = thread.run(request, callbacks);
  workers[0].onerror({});
  await assert.rejects(running, error => failureInfo(error).code === 'SYNC-001');
  assert.equal(workers[0].ended, true);
  const next = thread.run(request, callbacks);
  assert.equal(workers.length, 2);
  workers[1].answer({type: 'ended', run: 2, received: false, idle: false, result: {accountId: 'a'}});
  assert.deepEqual(await next, {accountId: 'a'});
});

test('#283: publishing and sharing get their result, and the screen hears that Dropbox took away the access', async () => {
  const {workers, open} = standIn(),
    thread = engineThread(hooks([]), open),
    lost = [],
    callbacks = {valid: () => true, lost: failure => lost.push(failure)};
  const choices = [{id: 'one', published: true}],
    publish = {operation: 'publish', accountId: 'a', first: true, choices, canRetry: true},
    publishing = thread.run(publish, callbacks),
    result = {view: {songs: [], setlists: [], books: []}, completed: ['one'], moved: ['one']};
  assert.deepEqual(workers[0].sent[0], {type: 'run', run: 1, ...publish, stopped: false, busy: false});
  workers[0].answer({type: 'changed', run: 1});
  workers[0].answer({type: 'ended', run: 1, received: true, idle: false, result});
  assert.deepEqual(await publishing, result);
  assert.deepEqual(lost, []);
  const failure = {
      ...sentError(new SyncFailure({code: 'SYNC-004', stage: 'dropbox.token', signal: 'reconnect'}, 'Avvist')),
      id: 1,
    },
    sharing = thread.run({operation: 'share', accountId: 'a', first: true, bookId: 'standard'}, callbacks);
  workers[0].answer({type: 'ended', run: 2, received: false, idle: false, error: failure, lost: failure});
  const thrown = await sharing.then(
    () => null,
    error => error,
  );
  assert.equal(thrown.info.signal, 'reconnect');
  assert.equal(lost.length, 1);
  assert.equal(lost[0], thrown);
});
