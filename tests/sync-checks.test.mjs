import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {DeferredSync, RetrySync} from '../src/core/failure.ts';
import {syncStorage} from '../src/sync/store.ts';
import {sharedConnection} from '../src/storage/connection.ts';
import {AsyncLocalStorage} from 'node:async_hooks';

// #269: synken kontrollerer én gang før hvert steg som endrer noe i Dropbox, ikke flere ganger rundt hvert
// kall. Den stopper fortsatt straks en sang åpnes, også i en annen fane, og en eldre kjøring kvitterer
// aldri nyere lokale endringer.

/** The calls that change something in Dropbox. */
const changing = [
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
  'releaseMutation',
];
/** Puts `count` songs of its own on the device, each with its personal data. */
function songs(count) {
  const f = fixture();
  f.change(d => {
    d.songs = Array.from({length: count}, (_, i) => ({
      ...song('many-' + i, 'standard', `{t: Song ${i}}\n[C]Words ${i}`),
      origin: {kind: 'local', filename: `song-${i}.cho`, importedAt: '2026-01-01'},
    }));
    d.personal = d.songs.map(s => ({songId: s.id, version: 3, chorus: {}, capo: 3}));
  });
  const begin = f.files.beginUpload;
  f.files.beginUploadBatch = texts => Promise.all(texts.map(async text => ({session: await begin(text)})));
  return f;
}
/**
 * Counts the controls (reads of the local state that decide whether the run may go on) and the calls that
 * change Dropbox; `after(name)` runs after each such call. Answers the counts and the order of both.
 */
function counted(f, after = () => {}) {
  const count = {checks: 0, changing: 0, order: []};
  const status = f.storage.status;
  f.storage.status = async (...args) => {
    count.checks++;
    count.order.push('check');
    return status(...args);
  };
  // The simulated Dropbox makes some of its calls by its other calls: only the call the sync makes counts.
  const inner = new AsyncLocalStorage();
  for (const name of changing) {
    const call = f.files[name];
    if (!call) continue;
    f.files[name] = async (...args) => {
      if (inner.getStore()) return call.apply(f.files, args);
      count.changing++;
      count.order.push(name);
      const result = await inner.run(true, () => call.apply(f.files, args));
      await after(name);
      return result;
    };
  }
  return count;
}
async function retry(f) {
  for (let n = 0; n < 3; n++)
    try {
      return await f.run();
    } catch (error) {
      if (!(error instanceof RetrySync) || n === 2) throw error;
    }
}

test('#269: a sync of 51 songs controls once before each call that changes Dropbox', async t => {
  const f = songs(51),
    count = counted(f);
  await retry(f);
  assert.equal(f.data.state.pending, false);
  t.diagnostic(`51 songs: ${count.checks} controls, ${count.changing} calls that change Dropbox`);
  // One control when the run starts, and at most one before each call that changes Dropbox.
  assert.ok(count.checks <= count.changing + 1, `${count.checks} controls for ${count.changing} calls`);
  // No two controls follow each other without a call between them, but for the one when the run starts.
  const repeated = count.order.filter((entry, i) => i > 1 && entry === 'check' && count.order[i - 1] === 'check');
  assert.equal(repeated.length, 0, count.order.join(' '));
  // Each call that changes Dropbox has a control right before it.
  const unchecked = count.order.filter((entry, i) => entry !== 'check' && count.order[i - 1] !== 'check');
  assert.deepEqual(unchecked, []);
});

test('#269: a song opened in another tab during the run stops it before anything more changes in Dropbox', async () => {
  for (const at of [1, 3, 6]) {
    const f = songs(5);
    let seen = 0,
      opened = -1;
    const count = counted(f, () => {
      if (++seen !== at) return;
      // The other tab writes its open song to the local storage, as storage.session does.
      f.data.journal.sessions.other = {songId: 'many-0', edited: false};
      f.data.journal.generation++;
      opened = count.order.length;
    });
    await assert.rejects(f.run(), error => error instanceof DeferredSync);
    assert.ok(opened > 0, `the song was opened after call ${at}`);
    assert.deepEqual(
      count.order.slice(opened).filter(entry => entry !== 'check'),
      [],
      `after call ${at}: ${count.order.slice(opened).join(' ')}`,
    );
  }
});

test('#269: an older run never acknowledges newer local changes', async () => {
  for (const at of [1, 3, 6]) {
    const f = songs(5);
    let seen = 0,
      changed = false,
      accepted = 0;
    counted(f, () => {
      if (++seen !== at) return;
      // A newer local change on the device, as the song storage counts it.
      f.data.journal.generation++;
      changed = true;
    });
    const commit = f.storage.commit;
    f.storage.commit = async (...args) => {
      // The local storage refuses a save from an older run in the save itself.
      await commit(...args);
      if (changed) accepted++;
    };
    await assert.rejects(f.run(), error => error instanceof DeferredSync);
    assert.ok(changed, `the local change came after call ${at}`);
    // No save of the run is taken after the change, so the run acknowledges nothing of it. The receipts
    // of Dropbox's own answers and of the released lock are kept, as #263 has them.
    assert.equal(accepted, 0);
    assert.notEqual(f.data.state.localGeneration, f.data.journal.generation);
  }
});

/** A local storage in memory with the parts the sync store uses, counting how often it is opened. */
function memoryDatabase() {
  const stores = new Map(),
    count = {opens: 0, open: 0};
  const store = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const data = stores.get(name);
    return {
      get: key => request(() => data.get(key)),
      getAll: () => request(() => [...data.values()]),
      put: value => request(() => data.set(value.id ?? value.songId, structuredClone(value))),
      delete: key => request(() => data.delete(key)),
    };
  };
  let pending = [];
  const request = run => {
    const r = {};
    pending.push(() => {
      r.result = run();
      r.onsuccess?.();
    });
    return r;
  };
  function open() {
    count.opens++;
    count.open++;
    let closed = false;
    const listeners = [];
    const db = {
      transaction() {
        if (closed) throw new Error('InvalidStateError: the connection is closed');
        const tx = {objectStore: store, abort: () => (tx.aborted = true)};
        setTimeout(() => {
          while (pending.length) pending.shift()();
          if (tx.aborted) tx.onabort?.();
          else tx.oncomplete?.();
        });
        return tx;
      },
      close() {
        if (!closed) count.open--;
        closed = true;
      },
      addEventListener(type, listener) {
        if (type === 'versionchange') listeners.push(listener);
      },
      /** As a new version of the app asks for the storage: the app's own handler closes the connection. */
      versionchange() {
        for (const listener of listeners) listener();
        db.close();
      },
    };
    count.last = db;
    return Promise.resolve(db);
  }
  return {open, count};
}

test('#269: the local storage is opened once while it is held and let go when the app is to be updated', async () => {
  const memory = memoryDatabase(),
    connection = sharedConnection(memory.open),
    storage = syncStorage(connection.database, connection.done);
  await storage.status();
  await storage.status();
  // Not held: each use opens and closes the storage, as before.
  assert.equal(memory.count.opens, 2);
  assert.equal(memory.count.open, 0);
  await connection.hold(async () => {
    await storage.status();
    await storage.snapshot('account');
    await storage.status('account');
    assert.equal(memory.count.open, 1);
  });
  assert.equal(memory.count.opens, 3);
  assert.equal(memory.count.open, 0, 'let go when the run ends');
  // A new version of the app asks for the storage while it is held: it is let go at once, and opened
  // again only when the run uses it next.
  await connection.hold(async () => {
    await storage.status();
    memory.count.last.versionchange();
    assert.equal(memory.count.open, 0);
    await storage.status();
    assert.equal(memory.count.open, 1);
  });
  assert.equal(memory.count.opens, 5);
  assert.equal(memory.count.open, 0);
});

test('#269: a use that got the held storage just as the run ended, still reads it', async () => {
  const memory = memoryDatabase(),
    connection = sharedConnection(memory.open),
    storage = syncStorage(connection.database, connection.done);
  let reading;
  await connection.hold(async () => {
    await storage.status();
    // Another part of the app reads the storage while the run ends.
    reading = storage.status();
  });
  await assert.doesNotReject(reading);
  assert.equal(memory.count.open, 0, 'closed after the last use');
});
