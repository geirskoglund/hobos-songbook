import test from 'node:test';
import assert from 'node:assert/strict';
import {namespaceQueue} from '../src/sync/namespace.ts';
import {RetrySync} from '../src/core/failure.ts';

// #155: setlistefiler flyttes gjennom køen, med egne kontroller. #167: en fil med slettemerke flyttes til Deleted.

const folder = (id, path) => ({id, path, folder: true});
function world() {
  const entries = [
    folder('id:songbooks', '/Songbooks'),
    folder('id:band', '/Songbooks/Band'),
    folder('id:band-private', '/Songbooks/Band/Private'),
    folder('id:band-shared', '/Songbooks/Band/Shared'),
    folder('id:band-old', '/Songbooks/Band/Private/gammelt'),
    folder('id:std', '/Songbooks/Standard'),
    folder('id:std-private', '/Songbooks/Standard/Private'),
    folder('id:std-shared', '/Songbooks/Standard/Shared'),
    folder('id:std-originals', '/Songbooks/Standard/Originals'),
    folder('id:std-deleted', '/Songbooks/Standard/Deleted'),
    folder('id:std-bin', '/Songbooks/Standard/Papirkurv'),
    folder('id:root-deleted', '/Deleted'),
    folder('id:alfa-deleted', '/Songbooks/Alfa/Deleted'),
    folder('id:alfa', '/Songbooks/Alfa'),
    folder('id:alfa-private', '/Songbooks/Alfa/Private'),
    {id: 'id:moving', path: '/Songbooks/Band/Private/Øving.setlist', rev: 'r1'},
    {id: 'id:song', path: '/Songbooks/Band/Private/Sang.cho', rev: 'r2'},
    {id: 'id:deep', path: '/Songbooks/Band/Private/gammelt/Gammel.setlist', rev: 'r3'},
    {id: 'id:sl', path: '/Songbooks/Standard/Private/Konsert.setlist', rev: 'r4'},
    {id: 'id:own-song', path: '/Songbooks/Standard/Private/Egen.cho', rev: 'r5'},
    {id: 'id:original', path: '/Songbooks/Standard/Originals/Konsert.setlist', rev: 'r6'},
  ];
  const books = {
    band: {id: 'band', name: 'Band', path: '/Songbooks/Band', folderId: 'id:band', deleted: true},
    standard: {id: 'standard', name: 'Standard', path: '/Songbooks/Standard', folderId: 'id:std'},
    alfa: {id: 'alfa', name: 'Alfa', path: '/Songbooks/Alfa', folderId: 'id:alfa'},
  };
  const manifest = {books, songs: {}, deletedSetlists: {sl: {id: 'sl', fileId: 'id:sl', songbookId: 'standard'}}};
  const state = {
    manifest: structuredClone(manifest),
    library: {value: manifest},
    folders: {},
    reservations: {},
    setlistTargets: {band: {bookId: 'standard'}},
    setlists: {
      sl: {path: '/Songbooks/Standard/Private/Konsert.setlist', fileId: 'id:sl', rev: 'r4'},
    },
  };
  const sent = [],
    moved = [];
  const byId = id => entries.find(entry => entry.id === id);
  const files = {
    metadataSnapshot: async () => structuredClone(entries),
    async moveBatch(batch) {
      sent.push(['move', structuredClone(batch)]);
      return {
        entries: batch.map(entry => {
          const file = byId(entry.fileId),
            [parentId, name] = entry.toReference.split('/');
          file.path = `${byId(parentId).path}/${name}`;
          file.rev = 'moved-' + file.rev;
          return {value: {id: file.id, path: file.path, rev: file.rev}};
        }),
      };
    },
  };
  const noop = () => {};
  const queue = namespaceQueue(files, state, {
    check: noop,
    save: noop,
    receipt: noop,
    freshList: async () => [],
    find: noop,
    removed: noop,
    moved: (entry, value) => moved.push([entry.key, value]),
  });
  return {entries, books, state, sent, moved, queue, byId};
}

const move = (file, {name = file.path.split('/').at(-1), parent = 'id:std-private', ...extra} = {}) => ({
  key: 'setlist:' + file.id,
  from: file.id,
  fileId: file.id,
  to: `/Songbooks/Standard/${parent === 'id:std-shared' ? 'Shared' : 'Private'}/${name}`,
  toReference: `${parent}/${name}`,
  setlist: {bookId: 'band', targetBookId: 'standard', sourcePath: file.path, rev: file.rev},
  ...extra,
});
const invalid = /Ugyldig fullmakt/;
/** #167: a file with a deletion mark, to Deleted in the songbook it lies in. */
const trash = (
  file,
  {
    name = file.path.split('/').at(-1),
    parent = 'id:std-deleted',
    folderPath = '/Songbooks/Standard/Deleted',
    ...extra
  } = {},
) => ({
  key: 'trash:' + file.id,
  from: file.id,
  fileId: file.id,
  to: `${folderPath}/${name}`,
  toReference: `${parent}/${name}`,
  trash: true,
  ...extra,
});

test('#167: a file with a deletion mark moves by ID to Deleted in the songbook it lies in', async () => {
  const w = world(),
    file = w.byId('id:sl');
  await w.queue.move([trash(file)]);
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0][1][0].toReference, 'id:std-deleted/Konsert.setlist');
  assert.equal(file.id, 'id:sl');
  assert.equal(file.path, '/Songbooks/Standard/Deleted/Konsert.setlist');
});

test('#167: the check does not ask what kind of file it is: a song file with a deletion mark moves the same way', async () => {
  const w = world(),
    file = w.byId('id:own-song');
  w.state.library.value.deletedSongs = {song: {id: 'song', fileId: 'id:own-song', songbookId: 'standard'}};
  // The device's setlist records are not asked.
  delete w.state.setlists;
  await w.queue.move([trash(file)]);
  assert.equal(w.sent.length, 1);
  assert.equal(file.path, '/Songbooks/Standard/Deleted/Egen.cho');
});

test('#167: the song move check still refuses a move to Deleted', async () => {
  const w = world(),
    file = w.byId('id:own-song'),
    link = {id: 'song', songbookId: 'standard', fileId: file.id, path: file.path};
  w.state.manifest.songs.song = link;
  w.state.library.value.songs.song = link;
  w.state.library.value.deletedSongs = {song: {id: 'song', fileId: file.id, songbookId: 'standard'}};
  const {trash: _, ...entry} = trash(file, {link});
  await assert.rejects(w.queue.move([entry]), invalid);
  assert.deepEqual(w.sent, []);
});

test('#167: a move to Deleted is refused without a deletion mark, to another songbook, to the root Deleted, to another folder, and for a folder', async () => {
  const cases = [
    ['a file without a deletion mark', w => trash(w.byId('id:own-song'))],
    [
      'Deleted in another songbook',
      w => trash(w.byId('id:sl'), {parent: 'id:alfa-deleted', folderPath: '/Songbooks/Alfa/Deleted'}),
    ],
    ['the root Deleted', w => trash(w.byId('id:sl'), {parent: 'id:root-deleted'})],
    ['a folder with another name', w => trash(w.byId('id:sl'), {parent: 'id:std-bin'})],
    [
      'a folder entry',
      w => {
        w.state.library.value.deletedSetlists.band = {id: 'band', fileId: 'id:std-private'};
        return trash(w.byId('id:std-private'), {name: 'Private', folder: true});
      },
    ],
  ];
  for (const [name, entry] of cases) {
    const w = world();
    await assert.rejects(w.queue.move([entry(w)]), name);
    assert.deepEqual(w.sent, [], name);
  }
});

test('#155: a setlist file in a deleted songbook moves by ID to the target book Private, and the new rev is passed on', async () => {
  const w = world(),
    file = w.byId('id:moving');
  await w.queue.move([move(file)]);
  assert.equal(w.sent.length, 1);
  const [[kind, [entry]]] = w.sent;
  assert.equal(kind, 'move');
  assert.equal(entry.from, 'id:moving');
  assert.equal(entry.toReference, 'id:std-private/Øving.setlist');
  assert.deepEqual(w.moved, [
    ['setlist:id:moving', {id: 'id:moving', path: '/Songbooks/Standard/Private/Øving.setlist', rev: 'moved-r1'}],
  ]);
});

test('#155: the setlist move check refuses anything but a setlist file from a deleted book to an active book Private', async () => {
  const cases = [
    ['a song file', w => move(w.byId('id:song'))],
    ['a target in Shared', w => move(w.byId('id:moving'), {parent: 'id:std-shared'})],
    ['a target that is not a setlist name', w => move(w.byId('id:moving'), {name: 'Øving.cho'})],
    ['a song link as well', w => move(w.byId('id:moving'), {link: {id: 's', songbookId: 'standard'}})],
    ['a folder', w => move(w.byId('id:moving'), {folder: true})],
    [
      'a source book that is not deleted',
      w => {
        delete w.books.band.deleted;
        return move(w.byId('id:moving'));
      },
    ],
    [
      // An array would name the book 'standard' as an object key.
      'a target book ID that is not a string',
      w => move(w.byId('id:moving'), {setlist: {...move(w.byId('id:moving')).setlist, targetBookId: ['standard']}}),
    ],
    [
      'a source outside Private',
      w => move(w.byId('id:moving'), {setlist: {...move(w.byId('id:moving')).setlist, sourcePath: '/x.setlist'}}),
    ],
  ];
  for (const [name, entry] of cases) {
    const w = world();
    await assert.rejects(w.queue.move([entry(w)]), invalid, name);
    assert.deepEqual(w.sent, [], name);
  }
});

test('#155: the song move check refuses a setlist file', async () => {
  const w = world(),
    file = w.byId('id:moving'),
    link = {id: 'song', songbookId: 'standard', fileId: file.id, path: file.path};
  w.state.manifest.songs.song = link;
  w.state.library.value.songs.song = link;
  const {setlist: _, ...entry} = move(file, {link});
  await assert.rejects(w.queue.move([entry]), invalid);
  assert.deepEqual(w.sent, []);
});

test('#155: a setlist file moved or changed, or a target book or folder changed, since the move was planned is left, and the job dropped', async () => {
  for (const change of [
    w => (w.byId('id:moving').path = '/Songbooks/Band/Private/gammelt/Øving.setlist'),
    w => (w.byId('id:moving').rev = 'r9'),
    w => (w.books.standard.deleted = true),
    w => (w.byId('id:std-private').path = '/Songbooks/Standard/Privat-gammel'),
  ]) {
    const w = world(),
      entry = move(w.byId('id:moving'));
    change(w);
    await assert.rejects(w.queue.move([entry]), RetrySync);
    assert.deepEqual(w.sent, []);
    assert.equal(w.state.namespaceJob, undefined);
  }
});

test('#156: a setlist move to another book than the journaled target is left, and the job dropped', async () => {
  for (const change of [
    w => delete w.state.setlistTargets,
    w => (w.state.setlistTargets.band = {bookId: 'alfa', fallback: true}),
  ]) {
    const w = world(),
      entry = move(w.byId('id:moving'));
    change(w);
    await assert.rejects(w.queue.move([entry]), RetrySync);
    assert.deepEqual(w.sent, []);
    assert.equal(w.state.namespaceJob, undefined);
  }
  // A move to Alfa while the journal names Standard.
  const w = world(),
    file = w.byId('id:moving');
  const entry = {
    ...move(file),
    to: '/Songbooks/Alfa/Private/Øving.setlist',
    toReference: 'id:alfa-private/Øving.setlist',
    setlist: {...move(file).setlist, targetBookId: 'alfa'},
  };
  await assert.rejects(w.queue.move([entry]), RetrySync);
  assert.deepEqual(w.sent, []);
});
