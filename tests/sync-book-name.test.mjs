import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {RetrySync, failureCodes} from '../src/core/failure.ts';
import {offeredConflict} from '../src/sync/state.ts';
import {libraryPath, mutationPath} from '../src/core/paths.ts';

// #171 2: to enheter gir samme sangbok hvert sitt navn før de synkroniserer. Synkroniser på den andre
// enheten gir konfliktdialogen i stedet for en feil. Likt for sang og setliste i boken.

const kinds = {
  song: {
    ext: '.cho',
    field: 'songs',
    id: 's1',
    add(d) {
      d.songs.push({...song('s1', 'band'), origin: {kind: 'local', filename: 'Sang.cho', importedAt: ''}});
    },
    edit(d) {
      d.songs.find(item => item.id === 's1').original = '{t: Endret}\n[C]Ny tekst';
    },
    edited: text => text.includes('Ny tekst'),
    item: d => d.songs.find(item => item.id === 's1'),
    items: d => d.songs.filter(item => item.id === 's1'),
  },
  setlist: {
    ext: '.setlist',
    field: 'setlists',
    id: 'sl',
    add(d) {
      d.setlists.push({id: 'sl', name: 'Øving', createdAt: 1, songbookId: 'band', items: []});
    },
    edit(d) {
      d.setlists.find(item => item.id === 'sl').name = 'Endret';
    },
    edited: text => JSON.parse(text).name === 'Endret',
    item: d => d.setlists.find(item => item.id === 'sl'),
    items: d => d.setlists.filter(item => item.id === 'sl'),
  },
};

/** One run, as the app runs it: a run that must plan again is run again, at most twice more. */
async function sync(device, cloud = device, {manual = true, resolution} = {}) {
  for (let attempt = 0; ; attempt++)
    try {
      return await syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(
        manual,
        resolution,
      );
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
}
const library = f => JSON.parse(f.entries.get(libraryPath).text);
const lock = f => JSON.parse(f.entries.get(mutationPath).text);
const bookName = (f, id = 'band') => f.data.songbooks.find(book => book.id === id)?.name;
const rename = (f, name, id = 'band') => f.change(d => (d.songbooks.find(book => book.id === id).name = name));
const posts = f => f.data.state.conflicts.filter(conflict => conflict.kind === 'book-name');
/** The kind's files the app reads, in a Private folder. */
const filesOf = (f, kind) =>
  [...f.entries.values()].filter(
    entry => !entry.folder && entry.path.includes('/Private/') && entry.path.endsWith(kind.ext),
  );

/** Device A with the item in Band, uploaded, and device B with it fetched. */
async function devices(kind) {
  const a = fixture();
  a.change(d => {
    d.songs = [];
    d.personal = [];
    d.songbooks.push({id: 'band', name: 'Band'});
    kind.add(d);
  });
  await sync(a);
  const b = fixture();
  b.change(d => {
    d.songs = [];
    d.personal = [];
  });
  await sync(b, a);
  assert.equal(bookName(b), 'Band');
  assert.equal(kind.items(b.data).length, 1);
  return {a, b};
}
/** A names Band «Band A» and synchronises; B names it «Band B» before it synchronises (#171 9). */
async function twoNames(kind, {here = 'Band B', there = 'Band A'} = {}) {
  const {a, b} = await devices(kind);
  rename(a, there);
  await sync(a);
  assert.equal(library(a).books.band.name, there);
  rename(b, here);
  return {a, b};
}
/** The item is once in Dropbox, in the book's folder with `name`, and the device has it once (#171 3). */
function once(f, device, kind, name) {
  const files = filesOf(f, kind);
  assert.equal(files.length, 1, 'one file');
  assert.ok(files[0].path.startsWith(`/Songbooks/${name}/Private/`), files[0].path);
  const link = library(f)[kind.field][kind.id];
  assert.equal(link.songbookId, 'band');
  assert.equal(link.fileId, files[0].id);
  assert.equal(link.path, files[0].path);
  assert.equal(kind.items(device.data).length, 1);
  assert.equal(kind.item(device.data).songbookId, 'band');
  if (kind.field === 'songs') assert.ok(device.data.personal.some(item => item.songId === kind.id));
}
const folder = (f, name) => f.entries.get(`/songbooks/${name.toLowerCase()}`);
/** Synkroniser on B shows the conflict without a failure, and answers it with `choice`. */
async function answer(b, a, choice) {
  const state = await sync(b, a);
  assert.equal(state.failure, undefined);
  const conflict = offeredConflict(state.conflicts, true);
  assert.equal(conflict?.kind, 'book-name');
  return sync(b, a, {resolution: {conflict, choice}});
}

for (const [name, kind] of Object.entries(kinds)) {
  test(`#171 9: Synkroniser on B, with a ${name} in the book, gives the book name conflict and no failure`, async () => {
    const {a, b} = await twoNames(kind);
    const state = await sync(b, a);
    assert.equal(state.failure, undefined);
    assert.equal(state.error, undefined);
    assert.equal(state.pending, true);
    const conflict = offeredConflict(state.conflicts, true);
    assert.deepEqual(
      {kind: conflict.kind, name: conflict.name, local: conflict.local, remote: conflict.remote},
      {kind: 'book-name', name: 'Band', local: 'Band B', remote: 'Band A'},
    );
    // Until it is decided, the local name stands and Dropbox keeps its name.
    assert.equal(bookName(b), 'Band B');
    assert.equal(library(a).books.band.name, 'Band A');
    assert.ok(folder(a, 'Band A'));
    assert.equal(folder(a, 'Band B'), undefined);
    once(a, b, kind, 'Band A');
    assert.equal(lock(a).owner, null);
  });

  test(`#171 10: «Dropbox» gives the book the Dropbox name on B, with a ${name} in it, and the run finishes`, async () => {
    const {a, b} = await twoNames(kind);
    const state = await answer(b, a, 'dropbox');
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    assert.deepEqual(posts(b), []);
    assert.equal(bookName(b), 'Band A');
    assert.equal(library(a).books.band.name, 'Band A');
    once(a, b, kind, 'Band A');
    assert.equal((await sync(b, a)).pending, false);
    assert.equal(bookName(b), 'Band A');
  });

  test(`#171 11: «Lokal versjon» names the Dropbox folder as here, with a ${name} in it, and A gets the name at its next Synkroniser`, async () => {
    const {a, b} = await twoNames(kind);
    let state = await answer(b, a, 'local');
    assert.equal(state.failure, undefined);
    if (state.pending) state = await sync(b, a);
    assert.equal(state.pending, false);
    assert.deepEqual(posts(b), []);
    assert.equal(bookName(b), 'Band B');
    assert.equal(library(a).books.band.name, 'Band B');
    assert.ok(folder(a, 'Band B'));
    assert.equal(folder(a, 'Band A'), undefined);
    once(a, b, kind, 'Band B');
    state = await sync(a);
    assert.equal(state.failure, undefined);
    assert.equal(bookName(a), 'Band B');
    assert.deepEqual(posts(a), []);
    once(a, a, kind, 'Band B');
  });

  test(`#171 12: a postponed book name conflict lets a ${name} in the book synchronise, and comes back at the next Synkroniser`, async () => {
    const {a, b} = await twoNames(kind);
    await sync(b, a);
    // The dialog is closed without a choice; the item is changed here.
    b.change(kind.edit);
    let state = await sync(b, a);
    assert.equal(state.failure, undefined);
    assert.ok(kind.edited(filesOf(a, kind)[0].text));
    once(a, b, kind, 'Band A');
    assert.equal(offeredConflict(state.conflicts, true)?.kind, 'book-name');
    assert.equal(bookName(b), 'Band B');
    state = await sync(b, a);
    assert.equal(offeredConflict(state.conflicts, true)?.kind, 'book-name');
    // A synchronises meanwhile, without a conflict of its own.
    state = await sync(a);
    assert.equal(state.failure, undefined);
    assert.equal(bookName(a), 'Band A');
    assert.ok(kind.edited(filesOf(a, kind)[0].text));
  });

  test(`#171 13: an automatic run on B, with a ${name} in the book, shows no dialog, gives no failure and releases the lock`, async () => {
    const {a, b} = await twoNames(kind);
    for (let i = 0; i < 2; i++) {
      const state = await sync(b, a, {manual: false});
      assert.equal(state.failure, undefined);
      assert.equal(offeredConflict(state.conflicts, false), undefined);
      assert.equal(bookName(b), 'Band B');
      assert.equal(lock(a).owner, null);
    }
    assert.equal(library(a).books.band.name, 'Band A');
    // The other device is not held up.
    const state = await sync(a);
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    // Synkroniser on B still asks.
    assert.equal(offeredConflict((await sync(b, a)).conflicts, true)?.kind, 'book-name');
  });

  test(`#171 2: a chosen name that another songbook has stops with guidance and loses no ${name}`, async () => {
    const {a, b} = await twoNames(kind);
    // A also gives another songbook the name B chose.
    a.change(d => d.songbooks.push({id: 'other', name: 'Band B'}));
    await sync(a);
    const state = await sync(b, a);
    assert.equal(state.failure, undefined);
    const conflict = offeredConflict(state.conflicts, true);
    await assert.rejects(
      sync(b, a, {resolution: {conflict, choice: 'local'}}),
      error => error.info?.code === failureCodes.bookName && error.info.action === 'book-names',
    );
    assert.equal(library(a).books.band.name, 'Band A');
    once(a, b, kind, 'Band A');
    // The user gives the book another name here, and the question is asked again with it.
    rename(b, 'Band C');
    let next = await answer(b, a, 'local');
    if (next.pending) next = await sync(b, a);
    assert.equal(next.failure, undefined);
    assert.equal(next.pending, false);
    assert.equal(library(a).books.band.name, 'Band C');
    once(a, b, kind, 'Band C');
  });

  test(`#171 2: a book deleted in Dropbox while the name conflict waits takes the ${name} to its target, without a question`, async () => {
    const {a, b} = await twoNames(kind);
    const first = await sync(b, a);
    const conflict = offeredConflict(first.conflicts, true);
    // A deletes the book with Standard as target.
    a.change(d => {
      d.songbooks = d.songbooks.filter(book => book.id !== 'band');
      kind.item(d).songbookId = 'standard';
      d.journal.deletedBooks.band = {
        id: 'band',
        name: 'Band A',
        deleted: true,
        target: 'standard',
        moved: {songs: [], setlists: [], [kind.field]: [kind.id]},
      };
    });
    await sync(a);
    await sync(a);
    assert.equal(library(a).books.band.deleted, true);
    // The late answer changes nothing; the deletion stands.
    let state = await sync(b, a, {resolution: {conflict, choice: 'local'}});
    assert.equal(state.failure, undefined);
    if (state.pending) state = await sync(b, a);
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    assert.deepEqual(posts(b), []);
    assert.equal(bookName(b), undefined);
    assert.equal(kind.items(b.data).length, 1);
    assert.equal(kind.item(b.data).songbookId, 'standard');
    assert.equal(filesOf(a, kind).length, 1);
    assert.ok(filesOf(a, kind)[0].path.startsWith('/Songbooks/Standard/Private/'));
    assert.equal(folder(a, 'Band B'), undefined);
  });

  test(`#171 2: names that differ only in upper and lower case give the conflict, and «Lokal versjon» renames the folder, with a ${name} in it`, async () => {
    const {a, b} = await twoNames(kind, {there: 'BAND', here: 'band'});
    let state = await sync(b, a);
    assert.equal(state.failure, undefined);
    const conflict = offeredConflict(state.conflicts, true);
    assert.deepEqual([conflict.name, conflict.local, conflict.remote], ['Band', 'band', 'BAND']);
    state = await sync(b, a, {resolution: {conflict, choice: 'local'}});
    if (state.pending) state = await sync(b, a);
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    assert.equal(library(a).books.band.name, 'band');
    assert.equal(folder(a, 'band').path, '/Songbooks/band');
    once(a, b, kind, 'band');
    await sync(a);
    assert.equal(bookName(a), 'band');
  });
}
