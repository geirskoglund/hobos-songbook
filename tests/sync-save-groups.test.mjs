import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {emptyJournal} from '../src/core/sync-model.ts';
import {newSyncState} from '../src/sync/state.ts';
import {RetrySync, SyncFailure, failureCodes} from '../src/core/failure.ts';

// #268: the sync state is saved once per group of files, not once per file, so what is written to local
// storage grows with the number of songs and not with its square.

/** Puts `count` songs of its own on the device, each with its personal data. */
function many(d, count) {
  d.songs = Array.from({length: count}, (_, i) => ({
    ...song('many-' + i, 'standard', `{t: Song ${i}}\n[C]Words ${i}`),
    origin: {kind: 'local', filename: `song-${i}.cho`, importedAt: '2026-01-01'},
  }));
  d.personal = d.songs.map(s => ({songId: s.id, version: 3, chorus: {}, capo: 3}));
}
function songsFixture(count) {
  const f = fixture();
  f.change(d => many(d, count));
  // As the Dropbox adapter, the upload sessions of a group are started in one call.
  const begin = f.files.beginUpload;
  f.files.beginUploadBatch = texts => Promise.all(texts.map(async text => ({session: await begin(text)})));
  return f;
}
const commits = new WeakMap();
/** Counts the saves and the bytes each writes to local storage: the whole sync state and the changes. */
function measured(f) {
  if (!commits.has(f.storage)) commits.set(f.storage, f.storage.commit);
  const commit = commits.get(f.storage),
    count = {saves: 0, bytes: 0};
  f.storage.commit = async (generation, state, changes) => {
    count.saves++;
    count.bytes += JSON.stringify(state).length + JSON.stringify(changes ?? {}).length;
    return commit(generation, state, changes);
  };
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
const newDevice = () => ({
  songs: [],
  songbooks: [{id: 'standard', name: 'Standard'}],
  personal: [],
  setlists: [],
  journal: emptyJournal(),
  state: newSyncState('account'),
});
async function measure(count) {
  const f = songsFixture(count),
    upload = measured(f);
  await retry(f);
  assert.equal(f.data.state.pending, false);
  // Another device with no songs takes them all in with Synkroniser.
  f.data = newDevice();
  const download = measured(f);
  await retry(f);
  assert.equal(f.data.songs.length, count);
  return {upload, download};
}

test('#268: saves and bytes written locally grow about in step with the number of songs', async t => {
  const small = await measure(51),
    large = await measure(200);
  t.diagnostic(`51 songs: ${JSON.stringify(small)}`);
  t.diagnostic(`200 songs: ${JSON.stringify(large)}`);
  const songs = 200 / 51;
  for (const scenario of ['upload', 'download']) {
    const ratio = large[scenario].bytes / small[scenario].bytes;
    // A save once per file made the bytes grow with the square of the songs: about 14× here.
    assert.ok(ratio < 2 * songs, `${scenario}: bytes grow ${ratio.toFixed(1)}×, songs ${songs.toFixed(1)}×`);
    assert.ok(
      large[scenario].saves < 2 * small[scenario].saves,
      `${scenario}: ${small[scenario].saves} saves for 51 songs, ${large[scenario].saves} for 200`,
    );
  }
});

/** Every call to Dropbox and every save, so a test can stop the run at any one of them. */
function interruptible(f) {
  const at = {call: 0, save: 0, stopCall: -1, stopSave: -1};
  for (const [name, inner] of Object.entries(f.files))
    if (typeof inner === 'function')
      f.files[name] = async (...args) => {
        // Dropbox has done what was asked, but the answer never reaches the app.
        const result = await inner(...args);
        if (at.call++ === at.stopCall) throw new SyncFailure({code: failureCodes.network, stage: 'test'}, 'Avbrutt');
        return result;
      };
  const commit = f.storage.commit;
  f.storage.commit = async (...args) => {
    // The app is closed before the save is written: nothing of it is kept.
    if (at.save++ === at.stopSave) throw new SyncFailure({code: failureCodes.network, stage: 'test'}, 'Avbrutt');
    return commit(...args);
  };
  return at;
}
async function complete(f) {
  for (let n = 0; n < 6; n++) {
    try {
      await f.run();
    } catch {
      continue;
    }
    if (!f.data.state.pending) return;
  }
  assert.fail('The sync did not complete');
}
const count = 5;
/** No song is lost or doubled, here, in the library or among the files in Dropbox. */
function intact(f) {
  const ids = Array.from({length: count}, (_, i) => 'many-' + i),
    manifest = JSON.parse(f.entries.get('/.app/library.json').text),
    texts = [...f.entries.values()].filter(e => !e.path.startsWith('/.app/') && e.text?.startsWith('{t: Song'));
  assert.deepEqual(f.data.songs.map(s => s.id).sort(), ids);
  assert.deepEqual(Object.keys(manifest.songs).sort(), ids);
  assert.equal(new Set(Object.values(manifest.songs).map(link => link.path.toLowerCase())).size, count);
  for (const link of Object.values(manifest.songs)) assert.ok(f.entries.get(link.path.toLowerCase()));
  assert.equal(texts.filter(e => !e.path.startsWith('/.staging')).length, count, 'one song file per song');
  for (const id of ids) assert.ok(f.entries.get(`/.app/songs/${id}.json`));
}
async function interrupted(stop, which) {
  // One song is synced already, so the folders are there: the run that is stopped has only the songs to do.
  const f = songsFixture(1);
  await retry(f);
  f.change(d => many(d, count));
  if (which === 'download') {
    await retry(f);
    f.data = newDevice();
  }
  const at = interruptible(f);
  Object.assign(at, stop);
  await f.run().catch(() => {});
  at.stopCall = at.stopSave = -1;
  await complete(f);
  intact(f);
  return at;
}
for (const which of ['upload', 'download'])
  test(`#268: a ${which} stopped at any call to Dropbox or any save completes at the next sync, with no song lost or doubled`, async () => {
    const all = await interrupted({}, which);
    assert.ok(all.call > 10 && all.save > 3);
    for (let stopCall = 0; stopCall < all.call; stopCall++) await interrupted({stopCall}, which);
    for (let stopSave = 0; stopSave < all.save; stopSave++) await interrupted({stopSave}, which);
  });

test('#268: what is sent to Dropbox is saved here before the call', async () => {
  const f = songsFixture(1);
  await retry(f);
  f.change(d => many(d, 8));
  const sent = {commits: 0, writes: 0, moves: 0},
    {commitBatch, write, moveBatch} = f.files,
    uploads = () => Object.values(f.data.state.uploads ?? {});
  // An upload is sent only when its job, with the text's fingerprint, is saved as on its way.
  const saved = (job, path) => {
    const stored = uploads().find(stored => (job ? stored.key === job.key : stored.path === path));
    assert.equal(stored?.status, 'committing', `${job?.key ?? path} is saved before it is sent`);
    if (job) assert.equal(stored.hash, job.hash);
    if (stored.kind === 'content') assert.ok(f.data.state.reservations[stored.songId]?.path);
  };
  f.files.commitBatch = async jobs => {
    for (const job of jobs) saved(job);
    sent.commits += jobs.length;
    return commitBatch(jobs);
  };
  f.files.write = async (path, ...rest) => {
    if (path.startsWith('/.app/songs/')) {
      saved(undefined, path);
      sent.writes++;
    }
    return write(path, ...rest);
  };
  // A move is sent only when the job that names it is saved.
  f.files.moveBatch = async (entries, ...rest) => {
    const jobs = [f.data.state.placement, f.data.state.namespaceJob];
    for (const entry of entries)
      assert.ok(
        jobs.some(job => job?.entries.some(stored => stored.key === entry.key)),
        `${entry.key} is saved before it is moved`,
      );
    sent.moves += entries.length;
    return moveBatch(entries, ...rest);
  };
  await retry(f);
  // The song files and their personal files, each once.
  assert.deepEqual(sent, {commits: 14, writes: 7, moves: 7});
  assert.equal(f.data.state.pending, false);
});
