import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {RetrySync} from '../src/core/failure.ts';
import {libraryPath, mutationPath, stagingFolder, uploadIndexPath} from '../src/core/paths.ts';

// #263: en bestilt jobb hos Dropbox (plassering av nye filer, flytting, sletting og mapper) får opptil
// omtrent to minutter i samme kjøring, med økende mellomrom, og låsen fornyes imens. En kjøring som
// avbrytes av en lokal endring uten uavklart arbeid i Dropbox, frigir låsen. Klokken er styrt.

const second = 1000;

const lock = f => JSON.parse(f.entries.get(mutationPath).text);
const claims = f => Object.keys(JSON.parse(f.entries.get(uploadIndexPath)?.text ?? '{"entries":{}}').entries);
const settle = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve));
};
/** Runs the promise to its end while the controlled clock moves on in steps of 100 ms. */
async function drive(t, promise) {
  let done = false;
  const result = promise.then(
    value => ({value}),
    error => ({error}),
  );
  result.then(() => (done = true));
  while (!done) {
    await settle();
    if (!done) t.mock.timers.tick(100);
  }
  return result;
}
/** One Synkroniser, as the app runs it: a run that must plan again is run again, at most twice more. */
async function sync(t, f) {
  for (let attempt = 0; ; attempt++) {
    const {value, error} = await drive(t, f.run());
    if (!error) return value;
    if (!(error instanceof RetrySync) || attempt === 2) throw error;
  }
}
/** A device with `count` imported songs not yet synchronised. */
function imported(count) {
  const f = fixture();
  f.change(d => {
    d.songs = Array.from({length: count}, (_, i) => ({
      ...song('song-' + i, 'standard', `{t: Sang ${i}}\n[C]Hei ${i}`),
      origin: {kind: 'local', filename: `Sang ${i}.cho`, importedAt: '2026-12-14'},
    }));
    d.personal = d.songs.map(s => ({songId: s.id, version: 3, chorus: {}, capo: 0}));
  });
  return f;
}
/**
 * Dropbox answers the batch with a job, and the job stays in progress for `duration` after it was ordered.
 * `kind` is the batch: moveBatch, deleteBatch or createFoldersBatch. Answers the times of the checks.
 */
function slow(f, kind, duration, select = () => true) {
  const check = {
      moveBatch: 'checkMoveBatch',
      deleteBatch: 'checkDeleteBatch',
      createFoldersBatch: 'checkCreateFoldersBatch',
    }[kind],
    real = f.files[kind],
    jobs = new Map(),
    log = {ordered: [], checks: [], renewals: []};
  f.files[kind] = async (entries, ...rest) => {
    if (!select(entries)) return real(entries, ...rest);
    const id = 'job-' + jobs.size;
    jobs.set(id, {entries: structuredClone(entries), done: Date.now() + duration});
    log.ordered.push(Date.now());
    return {asyncJobId: id};
  };
  f.files[check] = async id => {
    const job = jobs.get(id);
    log.checks.push(Date.now());
    if (Date.now() < job.done) return {inProgress: true};
    return job.reply ?? (job.reply = await real(job.entries));
  };
  const write = f.files.write;
  f.files.write = async (path, ...rest) => {
    if (path === mutationPath && log.ordered.length) log.renewals.push(Date.now());
    return write(path, ...rest);
  };
  return log;
}
/** The intervals between the checks grow, and the checks span about two minutes from the order. */
function patient(log) {
  const gaps = log.checks.slice(1).map((at, i) => at - log.checks[i]);
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] >= gaps[i - 1], `growing intervals: ${gaps}`);
  assert.ok(gaps.at(-1) > gaps[0], `growing intervals: ${gaps}`);
  const span = log.checks.at(-1) - log.ordered[0];
  assert.ok(span >= 110 * second && span <= 130 * second, `about two minutes: ${span} ms`);
}
/** The lock is written again while the run waits for the job. */
function renewed(log, from, to) {
  assert.ok(
    log.renewals.some(at => at > from && at < to),
    `renewed while waiting: ${log.renewals} between ${from} and ${to}`,
  );
}

test('#263: placing about 50 imported songs, which Dropbox takes almost two minutes to move, finishes in the same Synkroniser with the lock released and no first uploads left', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const f = imported(50),
    log = slow(f, 'moveBatch', 110 * second, entries => entries.some(entry => entry.to.includes('/Private/')));
  const state = await sync(t, f);
  assert.equal(log.ordered.length, 1, 'one placement job');
  assert.equal(state.pending, false);
  assert.equal(state.placement, undefined);
  assert.equal(lock(f).owner, null, 'lock released');
  assert.deepEqual(claims(f), [], 'no first uploads left');
  assert.equal([...f.entries.values()].filter(e => !e.folder && e.path.includes('/Private/')).length, 50);
  assert.ok(log.checks.at(-1) - log.ordered[0] >= 110 * second);
  renewed(log, log.ordered[0], log.checks.at(-1));
});

test('#263: a placement still in progress is asked about with growing intervals for about two minutes, with the lock renewed, before the run stops', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const f = imported(3),
    log = slow(f, 'moveBatch', 10 * 60 * second, entries => entries.some(entry => entry.to.includes('/Private/')));
  const {error} = await drive(t, f.run());
  assert.equal(error?.reason, 'connection', String(error));
  patient(log);
  renewed(log, log.ordered[0], log.checks.at(-1));
  assert.ok(lock(f).owner, 'the job is known: the lock is kept');
});

for (const [kind, name, prepare] of [
  [
    'moveBatch',
    'move',
    // A song moved to another songbook.
    f =>
      f.change(d => {
        d.songs[0].songbookId = 'band';
      }),
  ],
  [
    'deleteBatch',
    'delete',
    // The songbook was deleted in Dropbox: its personal files are cleaned up.
    f => {
      const book = JSON.parse(f.entries.get('/.app/library.json').text).books.standard;
      for (const [key, e] of [...f.entries])
        if (e.path === book.path || e.path.startsWith(book.path + '/')) f.entries.delete(key);
    },
  ],
  ['createFoldersBatch', 'folders', f => f.change(d => d.songbooks.push({id: 'new', name: 'Ny'}))],
])
  for (const [finishes, duration] of [
    [true, 100 * second],
    [false, 10 * 60 * second],
  ])
    test(`#263: a ${name} job Dropbox ${finishes ? 'takes almost two minutes to finish completes the run' : 'has not finished after two minutes was asked about with growing intervals'}, with the lock renewed meanwhile`, async t => {
      t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
      const f = fixture();
      f.change(d => d.songbooks.push({id: 'band', name: 'Band'}));
      await sync(t, f);
      prepare(f);
      const log = slow(f, kind, duration);
      const {value, error} = await drive(t, f.run());
      assert.ok(log.ordered.length >= 1, 'a job was ordered');
      renewed(log, log.ordered[0], log.checks.at(-1));
      if (finishes) {
        assert.equal(error, undefined, String(error));
        assert.equal(value.pending, false);
        assert.equal(lock(f).owner, null);
        assert.ok(log.checks.at(-1) - log.ordered[0] >= 100 * second);
      } else {
        assert.equal(error?.reason, 'connection', String(error));
        patient(log);
      }
    });

test('#263: a run stopped by a local change after a slow placement, with nothing unconfirmed in Dropbox, releases the lock, and the next run uploads nothing again', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const f = imported(5),
    log = slow(f, 'moveBatch', 30 * second, entries => entries.some(entry => entry.to.includes('/Private/')));
  // The user changes something on the device after Dropbox has placed the new files, as the run writes the
  // library.
  const write = f.files.write;
  let changed = false;
  f.files.write = async (path, ...rest) => {
    const result = await write(path, ...rest);
    if (!changed && path === libraryPath && log.checks.length) {
      changed = true;
      f.change(d => {
        d.personal[0].capo = 5;
      });
    }
    return result;
  };
  const {error} = await drive(t, f.run());
  assert.ok(changed, 'the local change came during the run');
  assert.equal(error?.reason, 'changed', String(error));
  assert.equal(f.data.state.placement?.jobId, undefined, 'no job left unconfirmed');
  assert.equal(lock(f).owner, null, 'lock released');
  const start = f.calls.length;
  const state = await sync(t, f);
  const staged = f.calls
    .slice(start)
    .filter(([name, path]) => name === 'write' && path.startsWith(stagingFolder + '/'));
  assert.deepEqual(staged, [], 'nothing uploaded again');
  assert.equal(state.pending, false);
  assert.equal(lock(f).owner, null);
  assert.deepEqual(claims(f), []);
  assert.equal(log.ordered.length, 1, 'nothing placed again');
  assert.equal([...f.entries.values()].filter(e => !e.folder && e.path.includes('/Private/')).length, 5);
});

test('#263: a run stopped by a local change after the upload, before the placement is ordered, releases the lock, and the next run places the same files without uploading them again', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const f = imported(5),
    log = slow(f, 'moveBatch', 30 * second, entries => entries.some(entry => entry.to.includes('/Private/')));
  const commit = f.files.commitBatch;
  let changed = false;
  f.files.commitBatch = async jobs => {
    const result = await commit(jobs);
    if (!changed) {
      changed = true;
      f.change(d => {
        d.personal[0].capo = 5;
      });
    }
    return result;
  };
  const {error} = await drive(t, f.run());
  assert.ok(changed, 'the local change came during the run');
  assert.equal(error?.reason, 'changed', String(error));
  assert.equal(log.ordered.length, 0, 'no placement ordered yet');
  assert.equal(lock(f).owner, null, 'lock released');
  const start = f.calls.length;
  const state = await sync(t, f);
  const staged = f.calls
    .slice(start)
    .filter(([name, path]) => name === 'write' && path.startsWith(stagingFolder + '/'));
  assert.deepEqual(staged, [], 'nothing uploaded again');
  assert.equal(state.pending, false);
  assert.equal(lock(f).owner, null);
  assert.deepEqual(claims(f), []);
  assert.equal([...f.entries.values()].filter(e => !e.folder && e.path.includes('/Private/')).length, 5);
});
