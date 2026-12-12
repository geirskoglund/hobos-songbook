import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {RetrySync} from '../src/core/failure.ts';
import {copySong} from '../src/domain/song.ts';

// #202: Kopier til sangbok følger løpet for ny sang: en ny sang med ny ID i målsangboken, som lastes opp
// til Private ved neste synk, med sitt eget personlige lag.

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
/** The copy as Kopier til sangbok stores it: a new song in the book, with the personal layer copied. */
const copy = (f, id, book, copyId = 'two') =>
  f.change(d => {
    const made = copySong(
      d.songs.find(item => item.id === id),
      d.personal.find(item => item.songId === id),
      copyId,
      book,
    );
    d.songs.push(made.song);
    if (made.personal) d.personal.push(made.personal);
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

test('#202 7: with Dropbox connected the copy is uploaded to Private in the target songbook with its own personal layer, so there are two equal song files; the original stays', async () => {
  const f = await connected();
  const file = await f.files.read(f.data.state.reservations.one.fileId);
  copy(f, 'one', 'band');
  const state = await retried(() => f.run(false));
  assert.equal(state.pending, false);
  const name = file.path.split('/').at(-1);
  const copied = f.entries.get(`/songbooks/band/private/${name}`.toLowerCase());
  assert.ok(copied);
  assert.notEqual(copied.id, file.id);
  assert.equal(copied.text, file.text);
  assert.equal(f.entries.get(file.path.toLowerCase())?.id, file.id);
  assert.equal(songFiles(f).length, 2);
  const value = await library(f);
  assert.equal(value.songs.one.path, file.path);
  assert.equal(value.songs.two.path, `/Songbooks/Band/Private/${name}`);
  const personal = JSON.parse((await f.files.read('/.app/songs/two.json')).text);
  assert.equal(personal.data.capo, 2);
  assert.equal(personal.data.songId, 'two');
  assert.equal(JSON.parse((await f.files.read('/.app/songs/one.json')).text).data.capo, 2);
  // 6: the setlist still points at the original.
  assert.deepEqual(
    f.data.setlists[0].items.map(item => item.songId),
    ['one'],
  );
  // The original came from en.txt and has its copy in Originals; the copy has no source file and gets none.
  assert.ok([...f.entries.values()].some(entry => /^\/Songbooks\/Standard\/Originals\/en\.txt$/i.test(entry.path)));
  assert.ok(![...f.entries.values()].some(entry => /^\/Songbooks\/Band\/Originals\/./i.test(entry.path)));
});

test('#202 7: a file with the same name in the target folder is never overwritten; the new file gets a number', async () => {
  const f = await connected();
  const file = await f.files.read(f.data.state.reservations.one.fileId);
  const name = file.path.split('/').at(-1);
  const other = await f.files.write(`/Songbooks/Band/Private/${name}`, '{t: Annen}\n[G]Annen', null);
  copy(f, 'one', 'band');
  const state = await retried(() => f.run(false));
  assert.equal(state.pending, false);
  const kept = f.entries.get(`/songbooks/band/private/${name}`.toLowerCase());
  assert.equal(kept.id, other.id);
  assert.equal(kept.text, '{t: Annen}\n[G]Annen');
  const numbered = `/Songbooks/Band/Private/${name.replace(/\.cho$/, ' (2).cho')}`;
  assert.equal(f.entries.get(numbered.toLowerCase())?.text, file.text);
  assert.equal((await library(f)).songs.two.path, numbered);
});

test('#202 6: a change in the copy does not reach the original, and a change in the original does not reach the copy', async () => {
  const f = await connected();
  const file = await f.files.read(f.data.state.reservations.one.fileId);
  copy(f, 'one', 'band');
  await retried(() => f.run(false));
  f.change(d => {
    d.songs.find(item => item.id === 'two').original = '{t: En sang}\n[D]Kopi';
    d.personal.find(item => item.songId === 'two').capo = 5;
    d.songs.find(item => item.id === 'one').original = '{t: En sang}\n[E]Original';
  });
  const state = await retried(() => f.run(false));
  assert.equal(state.pending, false);
  const value = await library(f);
  assert.equal(f.entries.get(value.songs.two.path.toLowerCase()).text, '{t: En sang}\n[D]Kopi');
  assert.equal(f.entries.get(file.path.toLowerCase()).text, '{t: En sang}\n[E]Original');
  assert.equal(JSON.parse((await f.files.read('/.app/songs/one.json')).text).data.capo, 2);
  assert.equal(JSON.parse((await f.files.read('/.app/songs/two.json')).text).data.capo, 5);
});

test('#202 8: another device shows the copy after Synkroniser, with its personal layer, and keeps the original', async () => {
  const a = await connected();
  const b = fixture();
  b.change(d => {
    d.songs = [];
    d.personal = [];
  });
  await syncOn(b, a);
  assert.equal(b.data.songs.length, 1);
  copy(a, 'one', 'band');
  await retried(() => a.run(false));
  const state = await syncOn(b, a);
  assert.equal(state.pending, false);
  assert.equal(b.data.songs.length, 2);
  const copied = b.data.songs.find(item => item.songbookId === 'band');
  assert.equal(copied.title, 'En sang');
  assert.equal(b.data.personal.find(item => item.songId === copied.id)?.capo, 2);
  assert.ok(b.data.songs.some(item => item.songbookId === 'standard'));
});

test('#202 9: without a Dropbox connection the copy is made on the device and uploaded on the next sync', async () => {
  const f = await connected();
  const file = await f.files.read(f.data.state.reservations.one.fileId);
  // No connection: every call to Dropbox fails.
  const online = {...f.files};
  for (const name of Object.keys(f.files))
    if (typeof f.files[name] === 'function')
      f.files[name] = async () => {
        throw new TypeError('Failed to fetch');
      };
  copy(f, 'one', 'band');
  await assert.rejects(f.run(false));
  assert.equal(f.data.songs.length, 2);
  assert.equal(songFiles(f).length, 1);
  Object.assign(f.files, online);
  const state = await retried(() => f.run(true));
  assert.equal(state.pending, false);
  assert.ok(f.entries.get(`/songbooks/band/private/${file.path.split('/').at(-1)}`.toLowerCase()));
  assert.equal(songFiles(f).length, 2);
});
