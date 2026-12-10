import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {RetrySync} from '../src/core/failure.ts';
import {libraryPath} from '../src/core/paths.ts';

// #171 3: innhold flyttet videre etter sletting av en sangbok. Enheten har slettet Band med målbok Rock
// og deretter Rock med målbok Standard, mens en annen enhet alt har lagret Band slettet med målbok Jazz.
// Den først lagrede målboken gjelder, uten spørsmål. Likt for sang og setliste.

const kinds = {
  song: {
    ext: '.cho',
    field: 'songs',
    id: 's1',
    add(d, book) {
      d.songs.push({...song('s1', book), origin: {kind: 'local', filename: 'Sang.cho', importedAt: ''}});
    },
    items: d => d.songs.filter(item => item.id === 's1'),
  },
  setlist: {
    ext: '.setlist',
    field: 'setlists',
    id: 'sl',
    add(d, book) {
      d.setlists.push({id: 'sl', name: 'Øving', createdAt: 1, songbookId: book, items: []});
    },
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
const bookId = (f, name) => f.data.songbooks.find(book => book.name === name)?.id;
const libraryId = (f, name) => Object.values(library(f).books).find(book => book.name === name && !book.deleted)?.id;
/**
 * Sletter sangboken på enheten slik dialogen gjør: sanger og setlister i boken går til målboken, som
 * journalføres med det slettingen flyttet. Uten `target` journalføres slettingen uten målbok, og
 * innholdet blir stående.
 */
function deleteBook(f, name, target) {
  f.change(d => {
    const book = d.songbooks.find(b => b.name === name),
      to = d.songbooks.find(b => b.name === target);
    const inBook = items => items.filter(item => item.songbookId === book.id).map(item => item.id);
    const moved = {songs: inBook(d.songs), setlists: inBook(d.setlists)};
    d.songbooks = d.songbooks.filter(b => b.id !== book.id);
    if (to) for (const item of [...d.songs, ...d.setlists]) if (item.songbookId === book.id) item.songbookId = to.id;
    d.journal.deletedBooks[book.id] = {id: book.id, name, deleted: true, ...(to ? {target: to.id, moved} : {})};
  });
}
/** Device A with the books Band, Rock and Jazz, and device B connected to the same Dropbox. */
async function devices() {
  const a = fixture();
  a.change(d => {
    d.songs = [];
    d.personal = [];
    d.songbooks.push(
      {id: 'band', name: 'Band'},
      {id: 'rock', name: 'Rock'},
      {id: 'jazz', name: 'Jazz'},
      {id: 'pop', name: 'Pop'},
      {id: 'folk', name: 'Folk'},
    );
  });
  await sync(a);
  const b = fixture();
  b.change(d => {
    d.songs = [];
    d.personal = [];
  });
  await sync(b, a);
  return {a, b};
}
/** As `devices`, with the item in Band, uploaded by A and fetched by B. */
async function inBand(kind) {
  const {a, b} = await devices();
  a.change(d => kind.add(d, 'band'));
  await sync(a);
  await sync(b, a);
  assert.equal(kind.items(b.data)[0]?.songbookId, bookId(b, 'Band'));
  return {a, b};
}
/** A deletes Band with Jazz as target and synchronises: Jazz is the target stored first in Dropbox. */
async function deletedOnA(a) {
  deleteBook(a, 'Band', 'Jazz');
  await sync(a);
  const state = await sync(a);
  assert.equal(state.failure, undefined);
  assert.equal(library(a).books.band.target, 'jazz');
}
/** At most two Synkroniser on the device finish the sync without failure and without a question. */
async function finishes(device, cloud) {
  let state;
  for (let i = 0; i < 2; i++) {
    state = await sync(device, cloud);
    assert.equal(state.failure, undefined);
    assert.equal(state.error, undefined);
    assert.deepEqual(state.conflicts, []);
  }
  assert.equal(state.pending, false);
}
/** The item is once in Dropbox, in the book's folder, and both devices have it once, in that book (#171 3). */
function onceIn(a, b, kind, name) {
  const files = [...a.entries.values()].filter(
    entry => !entry.folder && entry.path.includes('/Private/') && entry.path.endsWith(kind.ext),
  );
  assert.equal(files.length, 1, 'one file');
  assert.ok(files[0].path.startsWith(`/Songbooks/${name}/Private/`), files[0].path);
  const value = library(a),
    link = value[kind.field][kind.id];
  assert.equal(link.songbookId, libraryId(a, name));
  assert.equal(link.fileId, files[0].id);
  assert.equal(value[kind.field === 'songs' ? 'deletedSongs' : 'deletedSetlists']?.[kind.id], undefined);
  for (const device of [a, b]) {
    assert.equal(kind.items(device.data).length, 1);
    assert.equal(kind.items(device.data)[0].songbookId, bookId(device, name));
  }
  if (kind.field === 'songs') for (const device of [a, b]) assert.ok(device.data.personal.some(p => p.songId === 's1'));
}

/** The user moves the item to the book by hand. */
const moveTo = (f, kind, name) => f.change(d => kind.items(d).forEach(item => (item.songbookId = bookId(f, name))));

for (const [name, kind] of Object.entries(kinds)) {
  test(`#171 14: a ${name} B moved on through its own deletions of Band and Rock follows the target A stored first`, async () => {
    const {a, b} = await inBand(kind);
    await deletedOnA(a);
    // B deletes Band with Rock as target, and then Rock with Standard as target.
    deleteBook(b, 'Band', 'Rock');
    deleteBook(b, 'Rock', 'Standard');
    assert.equal(kind.items(b.data)[0].songbookId, bookId(b, 'Standard'));
    await finishes(b, a);
    await finishes(a);
    onceIn(a, b, kind, 'Jazz');
    // Rock is deleted with Standard as target, and Band keeps the target stored first.
    const value = library(a);
    assert.equal(value.books.band.target, 'jazz');
    assert.equal(value.books.rock.deleted, true);
    assert.equal(bookId(b, 'Rock'), undefined);
  });

  test(`#171 14: an automatic run on B, with a ${name} moved on through two deletions, gives no failure or question`, async () => {
    const {a, b} = await inBand(kind);
    await deletedOnA(a);
    deleteBook(b, 'Band', 'Rock');
    deleteBook(b, 'Rock', 'Standard');
    const automatic = await sync(b, a, {manual: false});
    assert.equal(automatic.failure, undefined);
    assert.deepEqual(automatic.conflicts, []);
    await finishes(b, a);
    await finishes(a);
    onceIn(a, b, kind, 'Jazz');
  });

  test(`#171 14: a ${name} B moved on through Rock follows Band's target also when A has deleted Rock too`, async () => {
    const {a, b} = await inBand(kind);
    deleteBook(a, 'Rock', 'Pop');
    await deletedOnA(a);
    deleteBook(b, 'Band', 'Rock');
    deleteBook(b, 'Rock', 'Standard');
    await finishes(b, a);
    await finishes(a);
    onceIn(a, b, kind, 'Jazz');
  });

  test(`#171 14: a ${name} each device moved by hand to Pop between its own deletions follows the target stored first for Pop`, async () => {
    const {a, b} = await inBand(kind);
    const toPop = f => moveTo(f, kind, 'Pop');
    // A deletes Band with Jazz as target, moves the item to Pop by hand, and deletes Pop with Rock as target.
    deleteBook(a, 'Band', 'Jazz');
    toPop(a);
    deleteBook(a, 'Pop', 'Rock');
    await sync(a);
    await sync(a);
    // B does the same with Rock and Standard as targets: its last deletion moved the item, and decides.
    deleteBook(b, 'Band', 'Rock');
    toPop(b);
    deleteBook(b, 'Pop', 'Standard');
    await finishes(b, a);
    await finishes(a);
    onceIn(a, b, kind, 'Rock');
  });

  for (const [order, steps] of [
    ['before', ['hand', 'Rock', 'Band']],
    ['after', ['Band', 'hand', 'Rock']],
  ])
    test(`#171 14: a ${name} A moved by hand to Rock ${order} deleting Band, and then deleted Rock with Pop as target, stays in Pop where Dropbox has it`, async () => {
      const {a, b} = await inBand(kind);
      for (const step of steps)
        if (step === 'hand') moveTo(a, kind, 'Rock');
        else if (step === 'Rock') deleteBook(a, 'Rock', 'Pop');
        else deleteBook(a, 'Band', 'Jazz');
      await sync(a);
      await sync(a);
      deleteBook(b, 'Band', 'Rock');
      deleteBook(b, 'Rock', 'Standard');
      await finishes(b, a);
      await finishes(a);
      onceIn(a, b, kind, 'Pop');
    });

  for (const uploaded of [true, false])
    test(`#171 14: a ${name} ${uploaded ? 'uploaded' : 'never uploaded'} that B moved by hand to Pop after two deletions, and then deleted Pop, ${uploaded ? 'stays where Dropbox has it' : 'follows the target stored first for Pop'}`, async () => {
      const {a, b} = uploaded ? await inBand(kind) : await devices();
      if (!uploaded) b.change(d => kind.add(d, bookId(b, 'Band')));
      deleteBook(a, 'Band', 'Jazz');
      deleteBook(a, 'Pop', 'Folk');
      await sync(a);
      await sync(a);
      deleteBook(b, 'Band', 'Rock');
      deleteBook(b, 'Rock', 'Standard');
      moveTo(b, kind, 'Pop');
      deleteBook(b, 'Pop', 'Standard');
      await finishes(b, a);
      await finishes(a);
      onceIn(a, b, kind, uploaded ? 'Jazz' : 'Folk');
    });

  for (const [variant, steps] of [
    ['deleted Pop with Rock as target', ['Pop>Rock']],
    ['deleted Pop with Folk as target and moved it back to Rock by hand', ['Pop>Folk', 'hand>Rock']],
  ])
    test(`#171 2, 14: a ${name} B moved by hand from Rock to Pop after deleting Band, and then ${variant}, follows the target A stored first for Band`, async () => {
      const {a, b} = await inBand(kind);
      await deletedOnA(a);
      deleteBook(b, 'Band', 'Rock');
      moveTo(b, kind, 'Pop');
      for (const step of steps)
        if (step === 'hand>Rock') moveTo(b, kind, 'Rock');
        else deleteBook(b, ...step.split('>'));
      assert.equal(kind.items(b.data)[0].songbookId, bookId(b, 'Rock'));
      await finishes(b, a);
      await finishes(a);
      onceIn(a, b, kind, 'Jazz');
    });

  test(`#171 14: a ${name} the user moved by hand after B's deletion of Band was followed, stays where B's later deletion moves it`, async () => {
    const {a, b} = await inBand(kind);
    await deletedOnA(a);
    deleteBook(b, 'Band', 'Rock');
    await finishes(b, a);
    assert.equal(kind.items(b.data)[0].songbookId, bookId(b, 'Jazz'));
    await finishes(a);
    // The user moves the item from Jazz to Rock by hand, and both devices synchronise.
    moveTo(b, kind, 'Rock');
    await finishes(b, a);
    await finishes(a);
    deleteBook(b, 'Rock', 'Folk');
    await finishes(b, a);
    await finishes(a);
    onceIn(a, b, kind, 'Folk');
  });

  test(`#171 15: two devices deleting Band with different targets, with a ${name} in it, keep the target stored first`, async () => {
    const {a, b} = await inBand(kind);
    await deletedOnA(a);
    deleteBook(b, 'Band', 'Rock');
    await finishes(b, a);
    await finishes(a);
    onceIn(a, b, kind, 'Jazz');
    assert.ok(bookId(b, 'Rock'));
  });

  test(`#171 16: when the devices answer differently for a ${name} in Band deleted without a target, the first answer applies`, async () => {
    const {a, b} = await devices();
    // B uploads the item in Band; A has not fetched it when it deletes Band without a target.
    b.change(d => kind.add(d, bookId(b, 'Band')));
    await sync(b, a, {manual: false});
    assert.ok(library(a)[kind.field][kind.id]?.fileId);
    deleteBook(a, 'Band');
    const post = state => state.conflicts.find(conflict => conflict.kind === 'deleted-book');
    const onA = post(await sync(a)),
      onB = post(await sync(b, a));
    assert.deepEqual(onA[kind.field], [kind.id]);
    assert.deepEqual(onB[kind.field], [kind.id]);
    await sync(a, a, {resolution: {conflict: onA, choice: {songbookId: bookId(a, 'Jazz')}}});
    await sync(a);
    const answered = await sync(b, a, {resolution: {conflict: onB, choice: {songbookId: bookId(b, 'Rock')}}});
    assert.equal(answered.failure, undefined);
    await finishes(b, a);
    await finishes(a);
    assert.equal(library(a).books.band.target, 'jazz');
    onceIn(a, b, kind, 'Jazz');
  });
}
