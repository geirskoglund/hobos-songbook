import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {RetrySync} from '../src/core/failure.ts';

// #201: Flytt til sangbok bytter sangbok på sangen, som sletting av sangbok, og synken flytter filen til
// Private i den nye sangboken.

/** Runs again when the run starts over (RetrySync), as the controller does. */
async function retried(run) {
  for (let n = 0; ; n++)
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof RetrySync) || n === 2) throw error;
    }
}
const syncOn = (device, cloud, manual = true) =>
  retried(() => syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(manual));
const library = async f => JSON.parse((await f.files.read('/.app/library.json')).text);
/** The song files in the songbook folders. */
const songFiles = f => [...f.entries.values()].filter(entry => /^\/Songbooks\/.*\.cho$/i.test(entry.path));
const setlist = () => ({
  id: 'sl',
  name: 'Øving',
  createdAt: 1,
  songbookId: 'standard',
  items: [{id: 'i1', type: 'song', songId: 'one', title: 'En sang', key: null}],
});
/** The move as Flytt til sangbok stores it: the song gets the new songbook. */
const move = (f, id, book) =>
  f.change(d => {
    d.songs.find(item => item.id === id).songbookId = book;
  });

/** Device A connected, with the books Standard and Band, song one with capo 2, and a setlist with it. */
async function connected() {
  const f = fixture();
  f.change(d => {
    d.songbooks.push({id: 'band', name: 'Band'});
    d.setlists.push(setlist());
  });
  await retried(() => f.run(true));
  return f;
}
/** Song one is published: its file is in Shared in Standard. */
async function published(f) {
  const file = await f.files.read(f.data.state.reservations.one.fileId);
  await f.files.move(file.id, '/Songbooks/Standard/Shared/en.cho');
  await retried(() => f.run(true));
  assert.equal((await library(f)).songs.one.path, '/Songbooks/Standard/Shared/en.cho');
  return file;
}

test('#201 6: a published song moved to another songbook goes from Shared to Private in the new songbook on the next upload, and its personal layer follows', async () => {
  const f = await connected();
  const file = await published(f);
  move(f, 'one', 'band');
  const state = await retried(() => f.run(false));
  assert.equal(state.pending, false);
  const moved = f.entries.get('/songbooks/band/private/en.cho');
  assert.equal(moved?.id, file.id);
  assert.ok(!songFiles(f).some(entry => entry.path.includes('/Shared/')));
  const value = await library(f);
  assert.equal(value.songs.one.path, '/Songbooks/Band/Private/en.cho');
  assert.equal(value.songs.one.fileId, file.id);
  // The personal layer belongs to the song's ID and follows without a move of its own.
  const personal = JSON.parse((await f.files.read('/.app/songs/one.json')).text);
  assert.equal(personal.data.capo, 2);
  assert.equal(personal.original.rev, moved.rev);
  assert.equal(f.data.songs[0].songbookId, 'band');
  assert.equal(f.data.personal[0].capo, 2);
  // Nothing left to do.
  f.calls.length = 0;
  await f.run(false);
  assert.equal(f.calls.filter(([name]) => ['write', 'move', 'moveBatch'].includes(name)).length, 0);
});

test('#201 6: a file with the same name in the new songbook is never overwritten; the moved file gets a number', async () => {
  const f = await connected();
  const file = await f.files.read(f.data.state.reservations.one.fileId);
  const name = file.path.split('/').at(-1);
  const other = await f.files.write(`/Songbooks/Band/Private/${name}`, '{t: Annen}\n[G]Annen', null);
  move(f, 'one', 'band');
  const state = await retried(() => f.run(false));
  assert.equal(state.pending, false);
  const kept = f.entries.get(`/songbooks/band/private/${name}`.toLowerCase());
  assert.equal(kept.id, other.id);
  assert.equal(kept.text, '{t: Annen}\n[G]Annen');
  const numbered = `/Songbooks/Band/Private/${name.replace(/\.cho$/, ' (2).cho')}`;
  assert.equal(f.entries.get(numbered.toLowerCase())?.id, file.id);
  assert.equal((await library(f)).songs.one.path, numbered);
});

test('#201 7: another device shows the song in the new songbook after Synkroniser, with its personal layer and the setlist finding it', async () => {
  const a = await connected();
  const b = fixture();
  b.change(d => {
    d.songs = [];
    d.personal = [];
  });
  await syncOn(b, a);
  assert.equal(b.data.songs.length, 1);
  const id = b.data.songs[0].id;
  move(a, 'one', 'band');
  await retried(() => a.run(false));
  const state = await syncOn(b, a);
  assert.equal(state.pending, false);
  assert.equal(b.data.songs.length, 1);
  assert.equal(b.data.songs[0].id, id);
  assert.equal(b.data.songs[0].songbookId, 'band');
  assert.equal(b.data.personal.find(item => item.songId === id)?.capo, 2);
  assert.deepEqual(
    b.data.setlists.find(item => item.name === 'Øving').items.map(item => item.songId),
    [id],
  );
});

test('#201 9: without a Dropbox connection the song moves on the device, and the file moves on the next sync', async () => {
  const f = await connected();
  const file = await f.files.read(f.data.state.reservations.one.fileId);
  // No connection: every call to Dropbox fails.
  const online = {...f.files};
  for (const name of Object.keys(f.files))
    if (typeof f.files[name] === 'function')
      f.files[name] = async () => {
        throw new TypeError('Failed to fetch');
      };
  move(f, 'one', 'band');
  await assert.rejects(f.run(false));
  assert.equal(f.data.songs[0].songbookId, 'band');
  assert.ok(f.entries.get(file.path.toLowerCase()));
  Object.assign(f.files, online);
  const state = await retried(() => f.run(true));
  assert.equal(state.pending, false);
  assert.equal(f.entries.get(`/songbooks/band/private/${file.path.split('/').at(-1)}`.toLowerCase())?.id, file.id);
  assert.equal(songFiles(f).length, 1);
});

test('#201: the song moved before Dropbox is connected is uploaded to Private in the new songbook', async () => {
  const f = fixture();
  f.change(d => {
    d.songbooks.push({id: 'band', name: 'Band'});
    d.songs = [song('one', 'standard')];
  });
  move(f, 'one', 'band');
  const state = await retried(() => f.run(true));
  assert.equal(state.pending, false);
  assert.equal(songFiles(f).length, 1);
  assert.ok(songFiles(f)[0].path.startsWith('/Songbooks/Band/Private/'));
});
