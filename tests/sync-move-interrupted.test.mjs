import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {RetrySync, SyncFailure, failureCodes} from '../src/core/failure.ts';
import {libraryPath, mutationPath} from '../src/core/paths.ts';

// #171 1: en flytting der nettet faller før svaret kommer. Står filen fortsatt i kildeboken, sendes
// flyttingen på nytt; står den på målet, er flyttingen gjort. Likt for sang og setliste.

const kinds = {
  song: {
    ext: '.cho',
    field: 'songs',
    id: 'one',
    add(d) {
      d.songs = [{...song('one', 'a'), origin: {kind: 'local', filename: 'Sang.cho', importedAt: ''}}];
    },
    item: d => d.songs.find(item => item.id === 'one'),
    items: d => d.songs,
  },
  setlist: {
    ext: '.setlist',
    field: 'setlists',
    id: 'sl',
    add(d) {
      d.setlists.push({id: 'sl', name: 'Øving', createdAt: 1, songbookId: 'a', items: []});
    },
    item: d => d.setlists.find(item => item.id === 'sl'),
    items: d => d.setlists,
  },
};

/** One Synkroniser, as the app runs it: a run that must plan again is run again, at most twice more. */
async function sync(device, cloud = device) {
  for (let attempt = 0; ; attempt++)
    try {
      return await syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(true);
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
}
const library = f => JSON.parse(f.entries.get(libraryPath).text);
const lock = f => JSON.parse(f.entries.get(mutationPath).text);
const folderId = (f, path) => f.entries.get(path.toLowerCase()).id;
/** The kind's files the app reads, in a Private folder. */
const filesOf = (f, kind) =>
  [...f.entries.values()].filter(
    entry => !entry.folder && entry.path.includes('/Private/') && entry.path.endsWith(kind.ext),
  );

async function connected(kind) {
  const f = fixture();
  f.change(d => {
    d.songbooks = [
      {id: 'standard', name: 'Standard'},
      {id: 'a', name: 'A'},
      {id: 'b', name: 'B'},
    ];
    kind.add(d);
  });
  await sync(f);
  assert.equal(filesOf(f, kind).length, 1);
  return f;
}
const toB = kind => entry => entry.to.startsWith('/Songbooks/B/Private/') && entry.to.endsWith(kind.ext);
const lost = () => new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'svaret uteble');
/**
 * The first move of the file to B is sent, and the answer never comes. With `moved`, Dropbox has moved
 * the file; otherwise the move waits in `late` and Dropbox carries it out when it is called.
 */
function interrupt(f, kind, {moved = false, before} = {}) {
  const move = f.files.moveBatch,
    sent = [];
  let delayed;
  f.files.moveBatch = async entries => {
    if (entries.some(toB(kind))) {
      sent.push(structuredClone(entries));
      if (sent.length === 1) {
        if (moved) await move(entries);
        else delayed = structuredClone(entries);
        throw lost();
      }
      if (sent.length === 2 && before) await move(delayed);
    }
    return move(entries);
  };
  return {sent, late: () => move(delayed)};
}
/** The file is once in Dropbox, in B, and the library and the device both point there (#171 3 and 4). */
function once(f, kind) {
  const files = filesOf(f, kind);
  assert.equal(files.length, 1, 'one file');
  assert.ok(files[0].path.startsWith('/Songbooks/B/Private/'), files[0].path);
  const link = library(f)[kind.field][kind.id];
  assert.equal(link.songbookId, 'b');
  assert.equal(link.fileId, files[0].id);
  assert.equal(link.path, files[0].path);
  assert.equal(kind.items(f.data).length, 1);
  assert.equal(kind.item(f.data).songbookId, 'b');
  if (kind.field === 'songs') assert.ok(f.data.personal.some(item => item.songId === kind.id));
}
/**
 * Synchronisation is done within two Synkroniser after the situation (#171 2): a moved song waits for the
 * second one, as every song move does (#158).
 */
async function done(device, cloud = device) {
  const state = await sync(device, cloud);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
}
const moveTo =
  (book = 'b') =>
  kind =>
  f =>
    f.change(d => (kind.item(d).songbookId = book));

for (const [name, kind] of Object.entries(kinds)) {
  test(`#171 4: a ${name} move whose answer is lost and that Dropbox did not carry out is sent again at the next Synkroniser, which finishes`, async () => {
    const f = await connected(kind),
      move = interrupt(f, kind);
    moveTo()(kind)(f);
    await assert.rejects(f.run(), /svaret uteble/);
    const state = await sync(f);
    assert.equal(state.failure, undefined);
    await done(f);
    assert.equal(move.sent.length, 2);
    once(f, kind);
  });

  test(`#171 5: a ${name} move whose answer is lost but that Dropbox carried out is not sent again, and the run finishes`, async () => {
    const f = await connected(kind),
      move = interrupt(f, kind, {moved: true});
    moveTo()(kind)(f);
    await assert.rejects(f.run(), /svaret uteble/);
    const state = await sync(f);
    assert.equal(state.failure, undefined);
    await done(f);
    assert.equal(move.sent.length, 1);
    once(f, kind);
  });

  for (const when of ['after', 'before'])
    test(`#171 6: Dropbox carrying out the first ${name} move late, ${when} the new one is sent, leaves one file and no failure at the next Synkroniser`, async () => {
      const f = await connected(kind),
        move = interrupt(f, kind, {before: when === 'before'});
      moveTo()(kind)(f);
      await assert.rejects(f.run(), /svaret uteble/);
      assert.equal((await sync(f)).failure, undefined);
      if (when === 'after') await move.late();
      const state = await sync(f);
      assert.equal(state.failure, undefined);
      await done(f);
      once(f, kind);
    });

  test(`#171 7: after a ${name} move sent again, another device can synchronise at once: the lock is released`, async () => {
    const a = await connected(kind),
      b = fixture();
    b.data = a.data;
    delete b.data.state.mutationOwner;
    delete b.data.state.mutationPending;
    delete b.data.state.mutationRelease;
    b.change(d => (d.personal.find(item => item.songId === 'one').capo = 7));
    interrupt(a, kind);
    moveTo()(kind)(a);
    await assert.rejects(a.run(), /svaret uteble/);
    // While the move is unknown, the other device waits.
    await assert.rejects(sync(b, a), error => error.reason === 'remote');
    assert.equal((await sync(a)).failure, undefined);
    assert.equal(lock(a).owner, null);
    assert.equal((await sync(b, a)).failure, undefined);
    await done(b, a);
    assert.equal(kind.item(b.data).songbookId, 'b');
    assert.equal(JSON.parse(a.entries.get('/.app/songs/one.json').text).data.capo, 7);
    once(a, kind);
  });

  test(`#171 8: a ${name} move job that was never sent and is not authorised is dropped, and the next run finishes`, async () => {
    const f = await connected(kind),
      link = library(f)[kind.field][kind.id],
      sent = [],
      move = f.files.moveBatch;
    f.files.moveBatch = async entries => {
      sent.push(structuredClone(entries));
      return move(entries);
    };
    const target = `/Songbooks/B/Private/Annet${kind.ext}`;
    f.data.state.namespaceJob = {
      id: crypto.randomUUID(),
      kind: 'move',
      attempt: 0,
      entries: [
        {
          key: `x:${kind.id}`,
          from: 'id:bogus',
          fileId: 'id:bogus',
          to: target,
          toReference: `${folderId(f, '/Songbooks/B/Private')}/Annet${kind.ext}`,
          link: {...link, songbookId: 'b', fileId: 'id:bogus', path: target},
          sourceBookFolderId: folderId(f, '/Songbooks/A'),
        },
      ],
    };
    const state = await sync(f);
    assert.equal(state.failure, undefined);
    await done(f);
    assert.equal(f.data.state.namespaceJob, undefined);
    assert.deepEqual(sent, []);
    assert.equal(filesOf(f, kind).length, 1);
    assert.equal(library(f)[kind.field][kind.id].songbookId, 'a');
  });

  test(`#171 1: a ${name} move whose job ID Dropbox has lost, and that it did not carry out, is sent again and finishes in the same Synkroniser`, async () => {
    const f = await connected(kind),
      move = f.files.moveBatch;
    let sent = 0;
    f.files.moveBatch = async entries => {
      if (entries.some(toB(kind)) && ++sent === 1) return {asyncJobId: 'tapt'};
      return move(entries);
    };
    f.files.checkMoveBatch = async () => ({jobExpired: true});
    moveTo()(kind)(f);
    const state = await sync(f);
    assert.equal(state.failure, undefined);
    await done(f);
    assert.equal(sent, 2);
    once(f, kind);
  });

  for (const [change, edit] of [
    [
      'renamed',
      d => {
        d.songbooks.find(book => book.id === 'a').name = 'A2';
      },
    ],
    [
      'deleted',
      d => {
        d.songbooks = d.songbooks.filter(book => book.id !== 'a');
        d.journal.deletedBooks.a = {id: 'a', name: 'A', deleted: true};
      },
    ],
  ])
    test(`#171 1: a ${name} move from a source book ${change} in the same run is sent again, and the next Synkroniser finishes`, async () => {
      const f = await connected(kind),
        move = interrupt(f, kind);
      f.change(d => {
        kind.item(d).songbookId = 'b';
        edit(d);
      });
      await assert.rejects(f.run(), /svaret uteble/);
      const state = await sync(f);
      assert.equal(state.failure, undefined);
      await done(f);
      assert.equal(move.sent.length, 2);
      once(f, kind);
      if (change === 'deleted') assert.equal(library(f).books.a.archive?.done, true);
    });

  test(`#171 1: an archive move of a deleted songbook whose ${name} went to B is sent again when Dropbox did not carry it out`, async () => {
    const f = await connected(kind),
      move = f.files.moveBatch;
    let sent = 0;
    f.files.moveBatch = async entries => {
      if (entries.some(entry => entry.archive) && ++sent === 1) throw lost();
      return move(entries);
    };
    f.change(d => {
      kind.item(d).songbookId = 'b';
      d.songbooks = d.songbooks.filter(book => book.id !== 'a');
      d.journal.deletedBooks.a = {id: 'a', name: 'A', deleted: true};
    });
    await assert.rejects(sync(f), /svaret uteble/);
    const state = await sync(f);
    assert.equal(state.failure, undefined);
    await done(f);
    assert.equal(sent, 2);
    assert.equal(library(f).books.a.archive.done, true);
    assert.ok(f.entries.get(library(f).books.a.archive.path.toLowerCase())?.folder);
    once(f, kind);
  });
}
