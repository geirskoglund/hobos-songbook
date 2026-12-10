import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {parseUploadIndex} from '../src/sync/bridge.ts';
import {DeferredSync, RetrySync, SyncFailure, failureCodes} from '../src/core/failure.ts';
import {libraryPath, mutationPath, uploadIndexPath} from '../src/core/paths.ts';

// #171 4: en enhet som ikke kommer tilbake. En synkronisering som pågår, fornyer låsen omtrent hvert
// minutt; står en annen enhets lås uendret i 3 minutter, tilbyr Synkroniser å ta over. Likt for sang og
// setliste, gjennom samme synkløp. Klokken er styrt: ingen ekte venting.

const minute = 60_000;
const other = '00000000-0000-4000-8000-0000000000aa';

const kinds = {
  song: {
    ext: '.cho',
    field: 'songs',
    add(d, id, book = 'standard') {
      d.songs.push({
        ...song(id, book, `{t: Sang ${id}}\n[C]Hei ${id}`),
        title: `Sang ${id}`,
        origin: {kind: 'local', filename: `Sang ${id}.cho`, importedAt: ''},
      });
      d.personal.push({songId: id, version: 3, chorus: {}, capo: 1});
    },
    /** The device's items with this content, whatever ID they got. */
    items: (d, id) => d.songs.filter(item => item.original.includes(`Hei ${id}`)),
    holds: (text, id) => text.includes(`Hei ${id}`),
  },
  setlist: {
    ext: '.setlist',
    field: 'setlists',
    add(d, id, book = 'standard') {
      d.setlists.push({id, name: `Liste ${id}`, createdAt: 1, songbookId: book, items: []});
    },
    items: (d, id) => d.setlists.filter(item => item.name === `Liste ${id}`),
    holds: (text, id) => {
      try {
        return JSON.parse(text).name === `Liste ${id}`;
      } catch {
        return false;
      }
    },
  },
};

const engine = (device, files) => syncEngine(device.storage, files, 'account', {valid: () => true, changed() {}});
/** One Synkroniser, as the app runs it: a run that must plan again is run again, at most twice more. */
async function sync(device, files, {manual = true, takeover} = {}) {
  for (let attempt = 0; ; attempt++)
    try {
      return await engine(device, files).run(manual, undefined, takeover);
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
}
const outcome = promise =>
  promise.then(
    value => ({value}),
    error => ({error}),
  );
const settle = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve));
};
const lock = cloud => JSON.parse(cloud.entries.get(mutationPath).text);
const library = cloud => JSON.parse(cloud.entries.get(libraryPath).text);
const claims = cloud => Object.values(JSON.parse(cloud.entries.get(uploadIndexPath)?.text ?? '{"entries":{}}').entries);
/** The other device's lock is to be offered over: a deferral that names the lock's revision. */
const offered = error => error instanceof DeferredSync && typeof error.rev === 'string';
/** A Synkroniser that waits for the other device: a deferral, no dialog, no failure. */
async function waits(device, cloud) {
  const {error} = await outcome(sync(device, cloud.files));
  assert.ok(error instanceof DeferredSync, String(error));
  assert.ok(!(error instanceof RetrySync));
  assert.equal(offered(error), false, 'no takeover offered');
  assert.equal(device.data.state.failure, undefined);
}
async function offer(device, cloud) {
  const {error} = await outcome(sync(device, cloud.files));
  assert.ok(offered(error), String(error));
  assert.equal(device.data.state.failure, undefined);
  return error.rev;
}

/** Device A with the Standard and Band books synchronised, and device B joined to it. A's Dropbox is the cloud. */
async function devices(prepare = () => {}) {
  const a = fixture();
  a.change(d => {
    d.songs = [];
    d.personal = [];
    d.songbooks.push({id: 'band', name: 'Band'});
    prepare(d);
  });
  await sync(a, a.files);
  const b = fixture();
  b.change(d => {
    d.songs = [];
    d.personal = [];
  });
  await sync(b, a.files);
  return {a, b};
}
/** The item is once in Dropbox, in `book`'s Private, linked once in the library, and once on each device. */
function once(cloud, kind, id, devices, book = 'Standard') {
  const files = [...cloud.entries.values()].filter(
    entry =>
      !entry.folder && entry.path.includes('/Private/') && entry.path.endsWith(kind.ext) && kind.holds(entry.text, id),
  );
  assert.equal(files.length, 1, `one ${kind.ext} file for ${id}: ${files.map(file => file.path)}`);
  assert.ok(files[0].path.startsWith(`/Songbooks/${book}/Private/`), files[0].path);
  const links = Object.values(library(cloud)[kind.field] ?? {}).filter(link => link.fileId === files[0].id);
  assert.equal(links.length, 1, 'one link');
  for (const device of devices) assert.equal(kind.items(device.data, id).length, 1, `once on the device: ${id}`);
  assert.equal(Object.values(cloud.entries).length, 0);
  return links[0];
}

/**
 * Device files that record each call. `sleepAt(name)` puts the device to sleep at its first call to
 * `name`: that call and every later one wait until `wake()`, as a device whose network stops. `wake()`
 * lets the lock writes through first, then the rest in order. `wake({answers})` lets them through last
 * instead, as when the answer to the renewal comes late: the device's other calls go through first, and
 * the lock writes when `answers` calls made after waking are answered, or when nothing more happens.
 */
const changing = [
  'write',
  'commitBatch',
  'beginUpload',
  'moveBatch',
  'move',
  'deleteBatch',
  'deleteFile',
  'createFoldersBatch',
  'folder',
  'removeEmpty',
];
function wrap(base) {
  const log = [],
    queue = [];
  let asleep = false,
    sleepName = '',
    slept,
    sleeping = new Promise(resolve => (slept = resolve)),
    renewalFailed = -1,
    wokeAt = -1,
    late,
    answered = 0;
  const holds = new Map(),
    lockQueue = [];
  const letLocks = () => {
    late = undefined;
    for (const resolve of lockQueue.splice(0)) resolve();
  };
  const files = new Proxy(base, {
    get(target, name) {
      const value = target[name];
      if (typeof value !== 'function') return value;
      return async (...args) => {
        const entry = {name, path: typeof args[0] === 'string' ? args[0] : undefined};
        log.push(entry);
        if (name === sleepName && !asleep) {
          asleep = true;
          slept();
        }
        if (asleep) await new Promise(resolve => queue.push({resolve, lock: entry.path === mutationPath}));
        else if (late !== undefined && entry.path === mutationPath)
          await new Promise(resolve => lockQueue.push(resolve));
        else if (late !== undefined)
          return value.apply(target, args).finally(() => {
            if (late !== undefined && ++answered >= late) letLocks();
          });
        const hold = holds.get(name);
        if (hold) {
          holds.delete(name);
          hold.reached();
          await hold.gate;
        }
        try {
          return await value.apply(target, args);
        } catch (error) {
          if (name === 'write' && entry.path === mutationPath && renewalFailed < 0) renewalFailed = log.length;
          throw error;
        }
      };
    },
  });
  return {
    files,
    log,
    sleepAt(name) {
      sleepName = name;
      return sleeping;
    },
    async wake({answers} = {}) {
      asleep = false;
      wokeAt = log.length;
      if (answers === undefined) {
        for (const item of queue.filter(item => item.lock)) item.resolve();
        await settle();
        for (const item of queue.filter(item => !item.lock)) item.resolve();
        queue.length = 0;
        return;
      }
      late = answers;
      for (const item of queue.splice(0)) {
        if (item.lock) lockQueue.push(item.resolve);
        else item.resolve();
      }
      await settle(60);
      letLocks();
    },
    /** The calls that change Dropbox, made after the device woke. Its lock writes are conditional. */
    changesAfterWake() {
      return log.slice(wokeAt).filter(entry => entry.path !== mutationPath && changing.includes(entry.name));
    },
    /** Holds the next call to `name` until `release()`; `reached` resolves when it is made. */
    hold(name) {
      let reached, release;
      const hold = {gate: new Promise(resolve => (release = resolve))};
      const reaching = new Promise(resolve => (hold.reached = reached = resolve));
      void reached;
      holds.set(name, hold);
      return {reaching, release};
    },
    /** The calls that change Dropbox, made after the device learnt that its lock renewal failed. */
    changesAfterRenewalFailed() {
      if (renewalFailed < 0) return null;
      return log.slice(renewalFailed).filter(entry => changing.includes(entry.name));
    },
  };
}
/** Another device's lock, as one that never came back leaves it. */
async function abandonedLock(cloud) {
  const current = cloud.entries.get(mutationPath);
  await cloud.files.write(
    mutationPath,
    JSON.stringify({version: 1, owner: other, libraryRev: library(cloud) && cloud.entries.get(libraryPath).rev}),
    current?.rev ?? null,
  );
}

for (const [name, kind] of Object.entries(kinds)) {
  test(`#171 18/19: Synkroniser with a new ${name} waits without a dialog for 3 minutes, then offers the takeover, and «Ta over» finishes`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    await abandonedLock(a);
    b.change(d => kind.add(d, 'b2'));
    await waits(b, a);
    t.mock.timers.tick(3 * minute - 1);
    await waits(b, a);
    t.mock.timers.tick(1);
    const rev = await offer(b, a);
    assert.equal(rev, a.entries.get(mutationPath).rev);
    // An automatic run waits too; the dialog is the controller's, at Synkroniser only.
    const state = await sync(b, a.files, {takeover: rev});
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    assert.equal(lock(a).owner, null);
    once(a, kind, 'b2', [b]);
  });

  test(`#171 20: a run with a ${name} that lasts more than 3 minutes renews the lock and is never offered over`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    const w = wrap(a.files),
      slow = w.hold('commitBatch');
    a.change(d => kind.add(d, 'a2'));
    const running = outcome(sync(a, w.files));
    await slow.reaching;
    b.change(d => kind.add(d, 'b2'));
    for (let i = 0; i < 7; i++) {
      await waits(b, a);
      t.mock.timers.tick(minute);
      await settle();
    }
    assert.ok(w.log.filter(entry => entry.name === 'write' && entry.path === mutationPath).length >= 7, 'renewed');
    slow.release();
    const {value, error} = await running;
    assert.equal(error, undefined);
    assert.equal(value.pending, false);
    assert.equal(lock(a).owner, null);
    await sync(b, a.files);
    await sync(a, a.files);
    once(a, kind, 'a2', [a, b]);
    once(a, kind, 'b2', [a, b]);
  });

  test(`#171 21: when the device with a ${name} renews before «Ta over», the takeover does not happen and no dialog follows`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    const w = wrap(a.files),
      asleep = w.sleepAt('commitBatch');
    a.change(d => kind.add(d, 'a2'));
    const running = outcome(sync(a, w.files));
    await asleep;
    b.change(d => kind.add(d, 'b2'));
    await waits(b, a);
    t.mock.timers.tick(3 * minute);
    await settle();
    const rev = await offer(b, a);
    // A was only away: its renewal goes through before B answers, and its run goes on.
    const busy = w.hold('moveBatch');
    await w.wake();
    await busy.reaching;
    assert.notEqual(a.entries.get(mutationPath).rev, rev);
    const {error} = await outcome(sync(b, a.files, {takeover: rev}));
    assert.ok(error instanceof DeferredSync && !offered(error) && !(error instanceof RetrySync), String(error));
    assert.equal(b.data.state.failure, undefined);
    await waits(b, a);
    busy.release();
    const {value, error: failed} = await running;
    assert.equal(failed, undefined);
    assert.equal(value.pending, false);
    await sync(b, a.files);
    await sync(a, a.files);
    once(a, kind, 'a2', [a, b]);
    once(a, kind, 'b2', [a, b]);
  });

  test(`#171 21: two devices with a ${name} that take over at the same time: only one succeeds, the other gets no dialog and no failure`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    const c = fixture();
    c.change(d => {
      d.songs = [];
      d.personal = [];
    });
    await sync(c, a.files);
    await abandonedLock(a);
    b.change(d => kind.add(d, 'b2'));
    c.change(d => kind.add(d, 'c2'));
    await waits(b, a);
    await waits(c, a);
    t.mock.timers.tick(3 * minute);
    const rev = await offer(b, a);
    assert.equal(await offer(c, a), rev);
    // C read the lock before B's takeover reached Dropbox.
    const stale = structuredClone(a.entries.get(mutationPath));
    await sync(b, a.files, {takeover: rev});
    const late = {
      ...a.files,
      read: async path => (path === mutationPath ? structuredClone(stale) : a.files.read(path)),
    };
    const {error} = await outcome(sync(c, late, {takeover: rev}));
    assert.ok(error instanceof DeferredSync && !offered(error) && !(error instanceof RetrySync), String(error));
    assert.equal(c.data.state.failure, undefined);
    assert.notEqual(lock(a).owner, other);
    const state = await sync(c, a.files);
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    await sync(b, a.files);
    once(a, kind, 'b2', [b, c]);
    once(a, kind, 'c2', [b, c]);
  });

  test(`#171 22/23: a device that wakes after the takeover of its first upload of a ${name} makes no more changes, and both devices end with the ${name} once`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    const w = wrap(a.files),
      asleep = w.sleepAt('moveBatch');
    a.change(d => kind.add(d, 'a2'));
    const running = outcome(engine(a, w.files).run(true));
    await asleep;
    // The first upload waits in staging, with a claim that names its owner.
    const owned = claims(a);
    assert.equal(owned.length, 1);
    assert.equal(owned[0].owner, a.data.state.mutationOwner);
    b.change(d => kind.add(d, 'b2'));
    await waits(b, a);
    t.mock.timers.tick(3 * minute);
    await settle();
    const rev = await offer(b, a);
    const taken = await sync(b, a.files, {takeover: rev});
    // #171 23: the abandoned first upload no longer keeps B waiting: it is placed and taken in.
    assert.equal(taken.failure, undefined);
    assert.equal(taken.pending, false);
    assert.deepEqual(claims(a), []);
    assert.equal(lock(a).owner, null);
    once(a, kind, 'a2', [a, b]);
    // A wakes: its renewal fails and it changes nothing more in Dropbox.
    await w.wake();
    const {error} = await running;
    assert.ok(error instanceof DeferredSync, String(error));
    assert.equal(a.data.state.failure, undefined);
    assert.deepEqual(w.changesAfterRenewalFailed(), []);
    // A comes back: at most two Synkroniser on each device and an answer to each dialog, without a failure.
    // B took the song in without A's personal settings, so A is asked which ones apply.
    for (const device of [a, b, a]) {
      const state = await sync(device, a.files);
      assert.equal(state.failure, undefined);
    }
    for (const conflict of a.data.state.conflicts) {
      assert.equal(conflict.kind, 'personal');
      assert.equal((await engine(a, a.files).run(true, {conflict, choice: 'local'})).failure, undefined);
    }
    assert.equal((await sync(b, a.files)).failure, undefined);
    assert.equal(a.data.state.pending, false);
    assert.equal(b.data.state.pending, false);
    if (kind.field === 'songs')
      for (const device of [a, b])
        assert.equal(device.data.personal.find(p => kinds.song.items(device.data, 'a2')[0].id === p.songId).capo, 1);
    once(a, kind, 'a2', [a, b]);
    once(a, kind, 'b2', [a, b]);
    assert.deepEqual(claims(a), []);
  });

  test(`#171 22/23: an abandoned first upload of a ${name} that is gone from staging is discarded, and the device that comes back uploads it again`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    const w = wrap(a.files),
      asleep = w.sleepAt('moveBatch');
    a.change(d => kind.add(d, 'a2'));
    const running = outcome(engine(a, w.files).run(true));
    await asleep;
    const [claim] = claims(a);
    a.entries.delete(claim.stagePath.toLowerCase());
    b.change(d => kind.add(d, 'b2'));
    await waits(b, a);
    t.mock.timers.tick(3 * minute);
    await settle();
    const taken = await sync(b, a.files, {takeover: await offer(b, a)});
    assert.equal(taken.failure, undefined);
    assert.equal(taken.pending, false);
    assert.deepEqual(claims(a), []);
    await w.wake();
    await running;
    for (const device of [a, b, a, b]) assert.equal((await sync(device, a.files)).failure, undefined);
    once(a, kind, 'a2', [a, b]);
    once(a, kind, 'b2', [a, b]);
  });

  test(`#171 22: a move of a ${name} that the abandoned device had sent arrives late, and two Synkroniser put it right`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices(d => kind.add(d, 'm1'));
    once(a, kind, 'm1', [a, b]);
    const w = wrap(a.files),
      asleep = w.sleepAt('moveBatch');
    a.change(d => (kind.items(d, 'm1')[0].songbookId = 'band'));
    const running = outcome(engine(a, w.files).run(true));
    await asleep;
    b.change(d => kind.add(d, 'b2'));
    await waits(b, a);
    t.mock.timers.tick(3 * minute);
    await settle();
    const taken = await sync(b, a.files, {takeover: await offer(b, a)});
    assert.equal(taken.failure, undefined);
    // The move A sent before it went away reaches Dropbox after the takeover.
    await w.wake();
    const {error} = await running;
    assert.ok(error instanceof DeferredSync, String(error));
    assert.deepEqual(w.changesAfterRenewalFailed(), []);
    for (const device of [b, a, b, a]) assert.equal((await sync(device, a.files)).failure, undefined);
    once(a, kind, 'm1', [a, b], 'Band');
    for (const device of [a, b]) assert.equal(kind.items(device.data, 'm1')[0].songbookId, 'band');
    once(a, kind, 'b2', [a, b]);
  });

  for (const [change, at, edit] of [
    ['renamed a songbook', 'moveBatch', d => (d.songbooks.find(book => book.id === 'band').name = 'Band X')],
    [
      `made a new songbook with a new ${name}`,
      'createFoldersBatch',
      d => {
        d.songbooks.push({id: 'ny', name: 'Ny'});
        kind.add(d, 'a2', 'ny');
      },
    ],
  ])
    for (const answers of [1, 2, 3, 8])
      for (const fired of [true, false])
        test(`#171 3/22: a device that ${change} and wakes after the takeover, with ${answers} answers before the one to its renewal${fired ? '' : ', whose timer has not fired yet'}, changes nothing more in Dropbox and has the other device's new ${name} once when it comes back`, async t => {
          t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
          const {a, b} = await devices(d => kind.add(d, 'm1'));
          const w = wrap(a.files),
            asleep = w.sleepAt(at);
          a.change(edit);
          const running = outcome(engine(a, w.files).run(true));
          await asleep;
          b.change(d => kind.add(d, 'b2'));
          await waits(b, a);
          // A device that sleeps runs no timers: on waking, its renewal may be due without being sent.
          if (fired) t.mock.timers.tick(3 * minute);
          else t.mock.timers.setTime(Date.now() + 3 * minute);
          await settle();
          const taken = await sync(b, a.files, {takeover: await offer(b, a)});
          assert.equal(taken.failure, undefined);
          assert.equal(taken.pending, false);
          // A wakes, and the answer to its renewal comes after the answers to what it does next.
          await w.wake({answers});
          const {error} = await running;
          assert.ok(error instanceof DeferredSync, String(error));
          assert.deepEqual(w.changesAfterWake(), []);
          for (const device of [a, b, a, b]) assert.equal((await sync(device, a.files)).failure, undefined);
          for (const device of [a, b]) {
            assert.equal(device.data.state.pending, false);
            assert.deepEqual(device.data.state.conflicts, []);
          }
          once(a, kind, 'b2', [a, b]);
          once(a, kind, 'm1', [a, b]);
          if (at === 'moveBatch')
            for (const device of [a, b]) assert.ok(device.data.songbooks.some(book => book.name === 'Band X'));
          else once(a, kind, 'a2', [a, b], 'Ny');
          assert.deepEqual(claims(a), []);
          assert.equal(lock(a).owner, null);
        });

  test(`#171 4: a renewal under way when a run with a moved ${name} ends holding the lock writes nothing more, and another device is offered the takeover`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices(d => kind.add(d, 'm1'));
    let reached,
      release,
      answer,
      lockWrites = 0;
    const moving = new Promise(resolve => (reached = resolve)),
      gate = new Promise(resolve => (release = resolve)),
      late = new Promise(resolve => (answer = resolve));
    const files = {
      ...a.files,
      // The move is sent, and the network falls before the answer: the move is unconfirmed, and the run
      // ends holding the lock.
      async moveBatch() {
        reached();
        await gate;
        throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.move-batch'}, 'Nettet falt.');
      },
      async write(path, ...rest) {
        const result = await a.files.write(path, ...rest);
        // The renewal, the second lock write, is written, but its answer comes after the run has ended.
        if (path === mutationPath && ++lockWrites === 2) await late;
        return result;
      },
    };
    a.change(d => (kind.items(d, 'm1')[0].songbookId = 'band'));
    const running = outcome(engine(a, files).run(true));
    await moving;
    t.mock.timers.tick(minute);
    await settle();
    assert.equal(lockWrites, 2, 'renewed');
    release();
    const {error} = await running;
    assert.ok(error instanceof SyncFailure && error.info.code === failureCodes.network, String(error));
    assert.equal(lock(a).owner, a.data.state.mutationOwner);
    answer();
    await settle();
    const rev = a.entries.get(mutationPath).rev;
    for (let i = 0; i < 5; i++) {
      t.mock.timers.tick(minute);
      await settle();
    }
    // No renewal is scheduled or written once the run has ended.
    assert.equal(lockWrites, 2);
    assert.equal(a.entries.get(mutationPath).rev, rev);
    // Another device sees the lock stand still and is offered the takeover.
    b.change(d => kind.add(d, 'b2'));
    await waits(b, a);
    t.mock.timers.tick(3 * minute);
    assert.equal(await offer(b, a), rev);
    // The device's next Synkroniser is not stopped as taken over, and at most two finish the move.
    for (let i = 0; i < 2; i++) assert.equal((await sync(a, a.files)).failure, undefined);
    assert.equal(a.data.state.pending, false);
    assert.equal(lock(a).owner, null);
    await sync(b, a.files);
    await sync(a, a.files);
    once(a, kind, 'm1', [a, b], 'Band');
    once(a, kind, 'b2', [a, b]);
  });

  for (const [variant, how] of [
    ['', {}],
    [' with a claim without an owner, as older code wrote it,', {ownerless: true}],
    [' whose move Dropbox made before the answer was lost', {sent: true}],
  ])
    test(`#171 18/19/23: a first upload of a ${name}${variant} that failed after the lock was released waits without a dialog for 3 minutes, then «Ta over» finishes, and the device that comes back has it once`, async t => {
      t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
      const {a, b} = await devices();
      await failedFirstUpload(a, kind, 'a2', how);
      b.change(d => kind.add(d, 'b2'));
      await unfinished(b, a);
      t.mock.timers.tick(3 * minute - 1);
      await unfinished(b, a);
      t.mock.timers.tick(1);
      // An automatic run offers nothing; the dialog is the controller's, at Synkroniser only.
      await unfinished(b, a, {manual: false});
      const rev = await offer(b, a);
      const taken = await sync(b, a.files, {takeover: rev});
      // #171 23: the abandoned first upload no longer keeps B waiting: it is placed and taken in.
      assert.equal(taken.failure, undefined);
      assert.equal(taken.pending, false);
      assert.deepEqual(claims(a), []);
      assert.equal(lock(a).owner, null);
      once(a, kind, 'a2', [b]);
      once(a, kind, 'b2', [b]);
      await comesBack(a, b, kind);
      once(a, kind, 'a2', [a, b]);
      once(a, kind, 'b2', [a, b]);
    });

  test(`#171 19: a Synkroniser that offers a failed first upload of a ${name} over has finished everything else and says so; one that offers a stalled lock over has not`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    await failedFirstUpload(a, kind, 'a2');
    b.change(d => kind.add(d, 'b2'));
    await unfinished(b, a);
    t.mock.timers.tick(3 * minute);
    const {error} = await outcome(sync(b, a.files));
    assert.ok(offered(error), String(error));
    // The run went through: it is reported as finished, with the state it ended in.
    assert.ok(error.finished, 'finished');
    assert.equal(error.finished.failure, undefined);
    assert.equal(error.finished.pending, true);
    once(a, kind, 'b2', [b]);
    assert.equal(lock(a).owner, null);
    // A stalled lock defers the run itself: nothing is finished.
    const c = fixture();
    c.change(d => {
      d.songs = [];
      d.personal = [];
    });
    await sync(c, a.files);
    await abandonedLock(a);
    c.change(d => kind.add(d, 'c2'));
    await waits(c, a);
    t.mock.timers.tick(3 * minute);
    const stalled = await outcome(sync(c, a.files));
    assert.ok(offered(stalled.error), String(stalled.error));
    assert.equal(stalled.error.finished, undefined);
  });

  test(`#171 21: when the device with a failed first upload of a ${name} comes back before «Ta over», the takeover does not happen and no dialog follows`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    await failedFirstUpload(a, kind, 'a2');
    b.change(d => kind.add(d, 'b2'));
    await unfinished(b, a);
    t.mock.timers.tick(3 * minute);
    const rev = await offer(b, a);
    // A was only away: it places its first upload before B answers.
    const back = await sync(a, a.files);
    assert.equal(back.failure, undefined);
    assert.equal(back.pending, false);
    const state = await sync(b, a.files, {takeover: rev});
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    await sync(a, a.files);
    once(a, kind, 'a2', [a, b]);
    once(a, kind, 'b2', [a, b]);
    assert.equal(a.data.state.conflicts.length, 0);
  });

  test(`#171 21: two devices that take over a failed first upload of a ${name} at the same time: only one places it, the other gets no dialog and no failure`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    const c = fixture();
    c.change(d => {
      d.songs = [];
      d.personal = [];
    });
    await sync(c, a.files);
    await failedFirstUpload(a, kind, 'a2');
    b.change(d => kind.add(d, 'b2'));
    c.change(d => kind.add(d, 'c2'));
    await unfinished(b, a);
    await unfinished(c, a);
    t.mock.timers.tick(3 * minute);
    const rev = await offer(b, a);
    assert.equal(await offer(c, a), rev);
    assert.equal((await sync(b, a.files, {takeover: rev})).pending, false);
    const state = await sync(c, a.files, {takeover: rev});
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    await sync(b, a.files);
    once(a, kind, 'a2', [b, c]);
    once(a, kind, 'b2', [b, c]);
    once(a, kind, 'c2', [b, c]);
  });
}

/**
 * The device adds an item and synchronises; its first upload waits in staging, and the move to the
 * songbook fails with a network failure before Dropbox has a job for it. The device releases the lock and
 * never comes back. `ownerless`: the claim has no owner, as older code wrote it. `sent`: Dropbox made the
 * move, and only its answer was lost.
 */
async function failedFirstUpload(device, kind, id, {ownerless = false, sent = false, book} = {}) {
  device.change(d => kind.add(d, id, book));
  const files = {
    ...device.files,
    async moveBatch(...args) {
      if (sent) await device.files.moveBatch(...args);
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.move-batch'}, 'Nettet falt.');
    },
  };
  const {error} = await outcome(engine(device, files).run(true));
  assert.ok(error instanceof SyncFailure && error.info.code === failureCodes.network, String(error));
  assert.equal(lock(device).owner, null);
  const [claim, ...more] = claims(device);
  assert.deepEqual(more, []);
  assert.equal(claim.owner, device.data.state.mutationOwner);
  if (ownerless) {
    const index = JSON.parse(device.entries.get(uploadIndexPath).text);
    delete Object.values(index.entries)[0].owner;
    await device.files.write(uploadIndexPath, JSON.stringify(index), device.entries.get(uploadIndexPath).rev);
  }
}
/** A Synkroniser that waits for another device's first upload: unfinished, without a dialog or a failure. */
async function unfinished(device, cloud, {manual = true} = {}) {
  const state = await sync(device, cloud.files, {manual});
  assert.equal(state.pending, true);
  assert.equal(state.failure, undefined);
}
/**
 * The device that was taken over comes back: at most two Synkroniser on each device and an answer to each
 * dialog, without a failure. The other device took the item in without the personal settings, so the device
 * that comes back is asked which ones apply.
 */
async function comesBack(a, b, kind) {
  for (const device of [a, b, a]) assert.equal((await sync(device, a.files)).failure, undefined);
  for (const conflict of a.data.state.conflicts) {
    assert.equal(conflict.kind, 'personal');
    assert.equal((await engine(a, a.files).run(true, {conflict, choice: 'local'})).failure, undefined);
  }
  assert.equal((await sync(b, a.files)).failure, undefined);
  assert.equal(a.data.state.pending, false);
  assert.equal(b.data.state.pending, false);
  if (kind.field === 'songs')
    for (const device of [a, b])
      assert.equal(device.data.personal.find(p => kinds.song.items(device.data, 'a2')[0].id === p.songId).capo, 1);
  assert.deepEqual(claims(a), []);
}

test('#171 4: a renewal under way when the run releases the lock is waited for, and the lock is released', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const {a} = await devices();
  const w = wrap(a.files),
    slow = w.hold('commitBatch');
  a.change(d => kinds.song.add(d, 'a2'));
  // One run, without the app's retry: the release must not lose to the renewal.
  const running = outcome(engine(a, w.files).run(true));
  await slow.reaching;
  // The renewal is written, but its answer is late: the run reaches its release meanwhile.
  let answer;
  const late = new Promise(resolve => (answer = resolve));
  const write = a.files.write;
  a.files.write = async (...args) => {
    const result = await write(...args);
    if (args[0] === mutationPath) {
      a.files.write = write;
      await late;
    }
    return result;
  };
  t.mock.timers.tick(minute);
  await settle();
  assert.equal(w.log.filter(entry => entry.name === 'write' && entry.path === mutationPath).length, 2, 'renewed');
  slow.release();
  await settle();
  answer();
  const {value, error} = await running;
  assert.equal(error, undefined);
  assert.equal(value.failure, undefined);
  assert.equal(value.pending, false);
  assert.equal(lock(a).owner, null);
});

test('#171 4: a lock file that is replaced is never taken over', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const {a, b} = await devices();
  b.change(d => kinds.song.add(d, 'b2'));
  a.entries.delete(mutationPath);
  await a.files.write(mutationPath, JSON.stringify({version: 1, owner: other, libraryRev: null}), null);
  const {error} = await outcome(sync(b, a.files, {takeover: a.entries.get(mutationPath).rev}));
  assert.ok(error instanceof SyncFailure && error.info.code === failureCodes.manifest, String(error));
  assert.equal(lock(a).owner, other);
});

for (const field of ['songs', 'setlists']) {
  const ext = field === 'songs' ? '.cho' : '.setlist';
  const index = owner => {
    const id = '11111111-1111-4111-8111-111111111111';
    return JSON.stringify({
      version: 1,
      entries: {
        [id]: {
          operationId: id,
          field,
          role: 'content',
          song:
            field === 'songs'
              ? {
                  id: 's1',
                  songbookId: 'b1',
                  path: `/Songbooks/Band/Private/Sang${ext}`,
                  origin: {kind: 'local', filename: `Sang${ext}`, importedAt: ''},
                  fileId: 'id:9',
                }
              : {id: 's1', songbookId: 'b1', path: `/Songbooks/Band/Private/Liste${ext}`, fileId: 'id:9'},
          book: {id: 'b1', name: 'Band', path: '/Songbooks/Band', folderId: 'id:1'},
          stagePath: `/.app/uploads/${id}.cho`,
          target: `/Songbooks/Band/Private/${field === 'songs' ? 'Sang' : 'Liste'}${ext}`,
          fileId: 'id:9',
          rev: '9',
          ...(owner === undefined ? {} : {owner}),
        },
      },
    });
  };
  test(`#171 4: the upload index accepts a ${field} claim without an owner, as older code wrote it, and one with an owner`, () => {
    assert.equal(Object.values(parseUploadIndex(index(undefined)).entries)[0].owner, undefined);
    assert.equal(Object.values(parseUploadIndex(index(other)).entries)[0].owner, other);
    assert.throws(() => parseUploadIndex(index('not an owner')), SyncFailure);
  });
}

const networkFailure = () => new SyncFailure({code: failureCodes.network, stage: 'dropbox.move-batch'}, 'Nettet falt.');
/**
 * The device goes away at its first call to `name`: Dropbox carries the request out, but no answer comes,
 * and no later call is made, until `wake()`. `wake()` lets the lock writes through first, then the rest.
 */
function vanishAt(base, name) {
  let gone = false,
    vanished;
  const sleeping = new Promise(resolve => (vanished = resolve)),
    queue = [];
  const files = new Proxy(base, {
    get(target, prop) {
      const value = target[prop];
      if (typeof value !== 'function') return value;
      return async (...args) => {
        if (!gone && prop === name) {
          gone = true;
          const result = value.apply(target, args);
          result.catch(() => {});
          vanished();
          await new Promise(resolve => queue.push({resolve, lock: false}));
          return result;
        }
        if (gone) await new Promise(resolve => queue.push({resolve, lock: args[0] === mutationPath}));
        return value.apply(target, args);
      };
    },
  });
  return {
    files,
    sleeping,
    async wake() {
      for (const item of queue.filter(item => item.lock)) item.resolve();
      await settle();
      for (const item of queue.filter(item => !item.lock)) item.resolve();
      queue.length = 0;
    },
  };
}

for (const [name, kind] of Object.entries(kinds)) {
  for (const [situation, how] of [
    ['a lock that stood still', 'lock'],
    ['a first upload that failed after the lock was released', 'uploads'],
  ])
    for (const sent of [false, true])
      test(`#171 2/19/23: «Ta over» of ${situation}, with a ${name}, whose placement the network breaks${sent ? ' after Dropbox made the move' : ''}, is finished by the next Synkroniser, and the device that comes back has it once`, async t => {
        t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
        const {a, b} = await devices();
        let w, running;
        if (how === 'uploads') await failedFirstUpload(a, kind, 'a2');
        else {
          w = wrap(a.files);
          const asleep = w.sleepAt('moveBatch');
          a.change(d => kind.add(d, 'a2'));
          running = outcome(engine(a, w.files).run(true));
          await asleep;
        }
        b.change(d => kind.add(d, 'b2'));
        if (how === 'uploads') await unfinished(b, a);
        else await waits(b, a);
        t.mock.timers.tick(3 * minute);
        await settle();
        const rev = await offer(b, a);
        let broken = true;
        const flaky = {
          ...a.files,
          async moveBatch(...args) {
            if (!broken) return a.files.moveBatch(...args);
            broken = false;
            if (sent) await a.files.moveBatch(...args);
            throw networkFailure();
          },
        };
        const {error} = await outcome(sync(b, flaky, {takeover: rev}));
        assert.ok(error instanceof SyncFailure && error.info.code === failureCodes.network, String(error));
        // The next Synkroniser finishes the takeover, without a dialog and without a failure.
        const state = await sync(b, a.files);
        assert.equal(state.failure, undefined);
        assert.equal(state.pending, false);
        assert.deepEqual(claims(a), []);
        once(a, kind, 'a2', [b]);
        once(a, kind, 'b2', [b]);
        if (w) {
          await w.wake();
          await running;
        }
        await comesBack(a, b, kind);
        once(a, kind, 'a2', [a, b]);
        once(a, kind, 'b2', [a, b]);
      });

  for (const at of ['createFoldersBatch', 'commitBatch'])
    test(`#171 2/22: a device taken over after it went away at ${at} with a new songbook and a new ${name} finishes within two Synkroniser when it comes back, and both devices have the songbook and the ${name} once`, async t => {
      t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
      const {a, b} = await devices();
      const w = vanishAt(a.files, at);
      a.change(d => {
        d.songbooks.push({id: 'ny', name: 'Ny'});
        kind.add(d, 'a2', 'ny');
      });
      const running = outcome(engine(a, w.files).run(true));
      await w.sleeping;
      await waits(b, a);
      t.mock.timers.tick(3 * minute);
      await settle();
      const taken = await sync(b, a.files, {takeover: await offer(b, a)});
      assert.equal(taken.failure, undefined);
      assert.equal(taken.pending, false);
      await w.wake();
      const {error} = await running;
      assert.ok(error instanceof DeferredSync, String(error));
      for (let i = 0; i < 2; i++) assert.equal((await sync(a, a.files)).failure, undefined);
      assert.equal(a.data.state.pending, false);
      assert.equal((await sync(b, a.files)).failure, undefined);
      assert.equal(b.data.state.pending, false);
      once(a, kind, 'a2', [a, b], 'Ny');
      for (const device of [a, b]) {
        const books = device.data.songbooks.filter(book => book.name === 'Ny');
        assert.equal(books.length, 1);
        assert.equal(kind.items(device.data, 'a2')[0].songbookId, books[0].id);
      }
    });
}

/** Before «Ta over»: the device's new item waits, by `how`, for a device that is gone. */
async function abandon(t, a, b, kind, how) {
  let w, running;
  if (how === 'uploads') await failedFirstUpload(a, kind, 'a2');
  else {
    w = wrap(a.files);
    const asleep = w.sleepAt('moveBatch');
    a.change(d => kind.add(d, 'a2'));
    running = outcome(engine(a, w.files).run(true));
    await asleep;
  }
  b.change(d => kind.add(d, 'b2'));
  if (how === 'uploads') await unfinished(b, a);
  else await waits(b, a);
  t.mock.timers.tick(3 * minute);
  await settle();
  return {
    rev: await offer(b, a),
    async wake() {
      if (!w) return;
      await w.wake();
      await running;
    },
  };
}
const takeovers = [
  ['its lock', 'lock'],
  ['its first upload after the lock was released', 'uploads'],
];

for (const [name, kind] of Object.entries(kinds)) {
  for (const [situation, how] of takeovers)
    test(`#171 2/3/23: «Ta over» of ${situation}, with a ${name} that Dropbox refuses to place, keeps the claim: the run stops with a failure, and the next Synkroniser places the ${name}`, async t => {
      t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
      const {a, b} = await devices();
      const gone = await abandon(t, a, b, kind, how);
      let refused = 0;
      const throttled = {
        ...a.files,
        async moveBatch(entries) {
          refused++;
          return {
            entries: entries.map(() => ({
              failure: {
                code: failureCodes.throttled,
                stage: 'dropbox.move-batch',
                status: 200,
                limitReason: 'too_many_write_operations',
              },
            })),
          };
        },
      };
      const {error} = await outcome(sync(b, throttled, {takeover: gone.rev}));
      assert.ok(refused > 0, 'placement tried');
      assert.ok(error instanceof SyncFailure && error.info.code === failureCodes.throttled, String(error));
      // Nothing is lost: the claim and the staged file are still there.
      assert.equal(claims(a).length, 1);
      assert.ok(a.entries.get(claims(a)[0].stagePath.toLowerCase()));
      assert.equal(lock(a).owner, null);
      // The next Synkroniser places it, without a dialog and without a failure.
      const state = await sync(b, a.files);
      assert.equal(state.failure, undefined);
      assert.equal(state.pending, false);
      assert.deepEqual(claims(a), []);
      once(a, kind, 'a2', [b]);
      once(a, kind, 'b2', [b]);
      await gone.wake();
      await comesBack(a, b, kind);
      once(a, kind, 'a2', [a, b]);
      once(a, kind, 'b2', [a, b]);
    });

  for (const [situation, how] of takeovers)
    test(`#171 2/22: a device whose new ${name} another device took over with ${situation}, and that moves it to another songbook before it comes back, finishes within two Synkroniser, with the ${name} once in the songbook it moved it to`, async t => {
      t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
      const {a, b} = await devices();
      const gone = await abandon(t, a, b, kind, how);
      const taken = await sync(b, a.files, {takeover: gone.rev});
      assert.equal(taken.failure, undefined);
      assert.equal(taken.pending, false);
      await gone.wake();
      // Only this device moves it: its move applies, by the usual rule for concurrent changes.
      a.change(d => (kind.items(d, 'a2')[0].songbookId = 'band'));
      for (let i = 0; i < 2; i++) {
        assert.equal((await sync(a, a.files)).failure, undefined);
        // The other device took it in without the personal settings: the device is asked which ones apply.
        for (const conflict of a.data.state.conflicts) {
          assert.equal(conflict.kind, 'personal');
          assert.equal((await engine(a, a.files).run(true, {conflict, choice: 'local'})).failure, undefined);
        }
      }
      assert.equal(a.data.state.pending, false);
      assert.equal((await sync(b, a.files)).failure, undefined);
      assert.equal(b.data.state.pending, false);
      once(a, kind, 'a2', [a, b], 'Band');
      for (const device of [a, b]) assert.equal(kind.items(device.data, 'a2')[0].songbookId, 'band');
      once(a, kind, 'b2', [a, b]);
      assert.deepEqual(claims(a), []);
    });

  /** Device A goes away in a run with a new item, holding the lock, and B is offered the takeover. */
  async function killed(t) {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    const w = wrap(a.files),
      asleep = w.sleepAt('commitBatch');
    a.change(d => kind.add(d, 'a2'));
    // The app is closed: this run never answers.
    void outcome(engine(a, w.files).run(true));
    await asleep;
    b.change(d => kind.add(d, 'b2'));
    await waits(b, a);
    t.mock.timers.tick(3 * minute);
    await settle();
    return {a, b, rev: await offer(b, a)};
  }

  test(`#171 21: a device opened again with its own lock and a new ${name} writes the lock before anything else, so a «Ta over» from an older observation does not happen and no dialog follows`, async t => {
    const {a, b, rev} = await killed(t);
    const again = wrap(a.files),
      busy = again.hold('commitBatch');
    const running = outcome(engine(a, again.files).run(true));
    await busy.reaching;
    assert.equal(lock(a).owner, a.data.state.mutationOwner);
    assert.notEqual(a.entries.get(mutationPath).rev, rev);
    const {error} = await outcome(sync(b, a.files, {takeover: rev}));
    assert.ok(error instanceof DeferredSync && !offered(error) && !(error instanceof RetrySync), String(error));
    assert.equal(b.data.state.failure, undefined);
    assert.equal(lock(a).owner, a.data.state.mutationOwner);
    busy.release();
    const {value, error: failed} = await running;
    assert.equal(failed, undefined);
    assert.equal(value.pending, false);
    for (const device of [b, a]) assert.equal((await sync(device, a.files)).failure, undefined);
    once(a, kind, 'a2', [a, b]);
    once(a, kind, 'b2', [a, b]);
  });

  test(`#171 22: a device opened again with its own lock and a new ${name}, whose lock write loses to a «Ta over», is taken over and changes nothing in Dropbox`, async t => {
    const {a, b, rev} = await killed(t);
    // The device read its own lock before the takeover reached Dropbox.
    const stale = structuredClone(a.entries.get(mutationPath));
    assert.equal((await sync(b, a.files, {takeover: rev})).failure, undefined);
    let first = true;
    const again = wrap({
      ...a.files,
      async read(path) {
        if (path !== mutationPath || !first) return a.files.read(path);
        first = false;
        return structuredClone(stale);
      },
    });
    const {error} = await outcome(engine(a, again.files).run(true));
    assert.ok(error instanceof DeferredSync && !offered(error) && !(error instanceof RetrySync), String(error));
    assert.equal(a.data.state.failure, undefined);
    assert.deepEqual(again.changesAfterRenewalFailed(), []);
    assert.deepEqual(
      again.log.filter(entry => entry.path !== mutationPath && changing.includes(entry.name)),
      [],
      'no change in Dropbox',
    );
    await comesBack(a, b, kind);
    once(a, kind, 'a2', [a, b]);
    once(a, kind, 'b2', [a, b]);
  });
}

/** The user deletes Band with Standard as its target, as the app does: the device's items in it move to Standard. */
function deleteBand(device) {
  device.change(d => {
    const inBand = items => items.filter(item => item.songbookId === 'band').map(item => item.id);
    const moved = {songs: inBand(d.songs), setlists: inBand(d.setlists)};
    d.songbooks = d.songbooks.filter(book => book.id !== 'band');
    for (const item of [...d.songs, ...d.setlists]) if (item.songbookId === 'band') item.songbookId = 'standard';
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true, target: 'standard', moved};
  });
}
const inDeleted = (cloud, kind, id) =>
  [...cloud.entries.values()].filter(
    entry =>
      !entry.folder &&
      entry.path.startsWith('/Deleted/') &&
      entry.path.endsWith(kind.ext) &&
      kind.holds(entry.text, id),
  );
for (const [name, kind] of Object.entries(kinds)) {
  // «Ta over» places the abandoned first upload where the content of its songbook goes when the device that
  // takes over has deleted that songbook with a target: in the target, as the content of a deleted songbook
  // goes, never in the folder that is archived (#171 4).
  for (const [variant, abandon] of [
    [
      'whose device is gone holding the lock',
      async (a, b, t) => {
        const w = wrap(a.files),
          asleep = w.sleepAt('moveBatch');
        a.change(d => kind.add(d, 'a2', 'band'));
        const running = outcome(engine(a, w.files).run(true));
        await asleep;
        deleteBand(b);
        await waits(b, a);
        t.mock.timers.tick(3 * minute);
        await settle();
        const rev = await offer(b, a);
        return {rev, back: async () => (await w.wake(), await running)};
      },
    ],
    [
      'that failed after the lock was released',
      async (a, b, t) => {
        await failedFirstUpload(a, kind, 'a2', {book: 'band'});
        await unfinished(b, a);
        t.mock.timers.tick(3 * minute);
        const rev = await offer(b, a);
        deleteBand(b);
        return {rev, back: async () => {}};
      },
    ],
  ])
    test(`#171 2/3/23: «Ta over» of a first upload of a ${name} in Band ${variant}, on a device that has deleted Band with Standard as its target, puts the ${name} in Standard once, on both devices`, async t => {
      t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
      const {a, b} = await devices();
      const {rev, back} = await abandon(a, b, t);
      const taken = await sync(b, a.files, {takeover: rev});
      assert.equal(taken.failure, undefined);
      assert.equal(taken.pending, false);
      assert.deepEqual(claims(a), []);
      once(a, kind, 'a2', [b]);
      assert.deepEqual(inDeleted(a, kind, 'a2'), []);
      assert.equal(library(a).books.band.deleted, true);
      await back();
      await comesBack(a, b, kind);
      once(a, kind, 'a2', [a, b]);
      assert.deepEqual(inDeleted(a, kind, 'a2'), []);
      for (const device of [a, b])
        assert.equal(
          device.data.songbooks.some(book => book.id === 'band'),
          false,
        );
    });

  // Without a takeover, as before #171: a device that failed its first upload into Band, deleted with
  // Standard as its target by another device, puts the file in Band when it comes back, and the deletion
  // archives it. Unchanged on purpose.
  test(`#171 4: without «Ta over», a failed first upload of a ${name} into Band that another device deletes ends in the archived Band, as before`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices();
    await failedFirstUpload(a, kind, 'a2', {book: 'band'});
    deleteBand(b);
    const deleted = await sync(b, a.files);
    assert.equal(deleted.failure, undefined);
    assert.equal(deleted.pending, false);
    for (const device of [a, b, a, b, a, b]) assert.equal((await sync(device, a.files)).failure, undefined);
    for (const device of [a, b]) {
      assert.equal(device.data.state.pending, false);
      assert.deepEqual(kind.items(device.data, 'a2'), []);
    }
    const [file, ...more] = inDeleted(a, kind, 'a2');
    assert.deepEqual(more, []);
    assert.match(file.path, /^\/Deleted\/Band [^/]+\/Private\//);
    assert.equal(
      Object.values(library(a)[kind.field] ?? {}).some(link => link.fileId === file.id),
      false,
    );
    assert.equal(
      Object.values(library(a)[kind.field === 'songs' ? 'deletedSongs' : 'deletedSetlists']).some(
        mark => mark.fileId === file.id && mark.trashed,
      ),
      true,
    );
  });
}

for (const [name, kind] of Object.entries(kinds))
  test(`#171 21/22: a Synkroniser that moves a ${name} and must plan again, holding the lock, while its lock renewal is under way is not stopped as taken over, and finishes`, async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
    const {a, b} = await devices(d => kind.add(d, 'm1'));
    let reached,
      lands,
      landed = false,
      lockWrites = 0,
      libraryWrites = 0;
    const writing = new Promise(resolve => (reached = resolve)),
      renewal = new Promise(resolve => (lands = resolve)),
      land = async () => {
        if (landed) return;
        landed = true;
        lands();
        await settle();
      };
    const files = {
      ...a.files,
      async write(path, ...rest) {
        // The library write is under way when the renewal is sent, and Dropbox answers that the library has
        // changed: the run must plan again, as the app does, with the renewal still under way. The move is
        // done and not yet in the library, so the run ends holding the lock.
        if (path === libraryPath && ++libraryWrites === 1) {
          reached();
          await new Promise(resolve => setTimeout(resolve, minute));
          throw new SyncFailure({code: failureCodes.changed, stage: 'dropbox.write'}, 'Endret.');
        }
        // The renewal, the second lock write, lands late: after the next run has read the lock, if it does.
        if (path === mutationPath && ++lockWrites === 2) await renewal;
        return a.files.write(path, ...rest);
      },
      async read(path, ...rest) {
        const value = await a.files.read(path, ...rest);
        if (path === mutationPath && lockWrites === 2) await land();
        return value;
      },
    };
    a.change(d => (kind.items(d, 'm1')[0].songbookId = 'band'));
    const running = outcome(sync(a, files));
    await writing;
    t.mock.timers.tick(minute);
    await settle();
    assert.equal(lockWrites, 2, 'renewed while the library write was under way');
    await land();
    const {value, error} = await running;
    assert.equal(error, undefined, String(error));
    assert.equal(value.failure, undefined);
    assert.equal(value.pending, false);
    assert.equal(libraryWrites, 2, 'planned again');
    assert.equal(lock(a).owner, null);
    await sync(b, a.files);
    once(a, kind, 'm1', [a, b], 'Band');
  });
