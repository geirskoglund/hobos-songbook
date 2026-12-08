import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {RetrySync, SyncFailure, failureCodes} from '../src/core/failure.ts';

const syncOn = (device, cloud, manual = true) =>
  syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(manual);
async function settle(device, cloud = device, manual = true) {
  for (let i = 0; ; i++)
    try {
      return await syncOn(device, cloud, manual);
    } catch (error) {
      if (!(error instanceof RetrySync) || i === 4) throw error;
    }
}
const library = async f => JSON.parse((await f.files.read('/.app/library.json')).text);

// Sangenes motstykke til #174 1: bibliotekets ID for filen vinner, og sangen beholder ID-en på enheten.
test('F1 trinn 4: a song another device linked first, while this device was interrupted, keeps its ID here and uses the linked file', async () => {
  const a = fixture();
  await settle(a);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  await settle(b, a);
  // B uploads a new song, and the run stops before the library with its link is written.
  b.change(d => {
    d.songs.push({...song('mine'), origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'}});
    d.personal.push({songId: 'mine', version: 3, chorus: {}});
  });
  const write = a.files.write;
  a.files.write = async (path, ...rest) => {
    if (path === '/.app/library.json')
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost');
    return write(path, ...rest);
  };
  await assert.rejects(syncOn(b, a, false));
  a.files.write = write;
  const path = '/Songbooks/Standard/Private/min.cho',
    file = await a.files.read(path);
  // Another device links the file first, with an ID of its own, and writes its personal file.
  const before = await a.files.read('/.app/library.json'),
    value = JSON.parse(before.text);
  value.songs.theirs = {
    id: 'theirs',
    songbookId: 'standard',
    origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'},
    path,
    fileId: file.id,
  };
  const personal = JSON.parse((await a.files.read('/.app/songs/mine.json')).text);
  await a.files.write(
    '/.app/songs/theirs.json',
    JSON.stringify({...personal, songId: 'theirs', data: {...personal.data, songId: 'theirs'}}),
    null,
  );
  await a.files.write('/.app/library.json', JSON.stringify(value), before.rev);
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(b.data.songs.map(x => x.id).sort(), ['b-one', 'mine']);
  assert.deepEqual(
    Object.values((await library(a)).songs)
      .filter(link => link.fileId === file.id)
      .map(link => link.id),
    ['theirs'],
  );
  // A change made here afterwards goes to the same file.
  b.change(d => (d.songs.find(x => x.id === 'mine').original += '\nNy linje'));
  const after = await settle(b, a);
  assert.equal(after.failure, undefined);
  assert.match((await a.files.read(path)).text, /Ny linje$/);
  assert.equal([...a.entries.values()].filter(entry => entry.path.endsWith('.cho')).length, 2);
  assert.deepEqual(b.data.songs.map(x => x.id).sort(), ['b-one', 'mine']);
});
