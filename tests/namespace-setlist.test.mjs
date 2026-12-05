import test from 'node:test';
import assert from 'node:assert/strict';
import {namespaceQueue} from '../src/sync/namespace.ts';
import {RetrySync} from '../src/core/failure.ts';

// #155: setlistefiler flyttes og slettes gjennom køen, med egne kontroller.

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
  const manifest = {books, songs: {}};
  const state = {
    manifest: structuredClone(manifest),
    library: {value: manifest},
    folders: {},
    reservations: {},
    setlistTargets: {band: {bookId: 'standard'}},
    setlists: {
      sl: {path: '/Songbooks/Standard/Private/Konsert.setlist', fileId: 'id:sl', rev: 'r4'},
      local: {path: '/Songbooks/Standard/Private/Lokal.setlist', fileId: 'id:own-song', rev: 'r5'},
    },
  };
  const sent = [],
    moved = [],
    local = new Set(['local']);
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
    async deleteBatch(batch) {
      sent.push(['delete', structuredClone(batch)]);
      return {
        entries: batch.map(entry => {
          const file = byId(entry.fileId);
          entries.splice(entries.indexOf(file), 1);
          return {value: {id: file.id, path: file.path}};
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
    localSetlist: id => local.has(id),
  });
  return {entries, books, state, sent, moved, local, queue, byId};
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
const remove = (file, {id = 'sl', ...extra} = {}) => ({
  key: 'setlist:' + id,
  path: file.id,
  fileId: file.id,
  rev: file.rev,
  sourcePath: file.path,
  category: 'setlist',
  ...extra,
});
const invalid = /Ugyldig fullmakt/;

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

test('#155: the file of a setlist deleted on this device is deleted by ID with its rev', async () => {
  const w = world();
  await w.queue.remove([remove(w.byId('id:sl'))]);
  assert.deepEqual(w.sent, [
    [
      'delete',
      [
        {
          key: 'setlist:sl',
          path: 'id:sl',
          fileId: 'id:sl',
          rev: 'r4',
          sourcePath: '/Songbooks/Standard/Private/Konsert.setlist',
          category: 'setlist',
        },
      ],
    ],
  ]);
});

test('#155: the setlist delete check refuses anything but the own file of a setlist deleted on this device', async () => {
  const cases = [
    ['a file that is not the setlist’s', w => remove(w.byId('id:moving'))],
    ['an unknown setlist', w => remove(w.byId('id:sl'), {id: 'other'})],
    [
      'a song file',
      w => {
        w.state.setlists.sl.fileId = 'id:own-song';
        return remove(w.byId('id:own-song'));
      },
    ],
    [
      'a file in a subfolder of Private',
      w => {
        w.state.setlists.sl.fileId = 'id:deep';
        return remove(w.byId('id:deep'));
      },
    ],
    [
      'a file in Originals',
      w => {
        w.state.setlists.sl.fileId = 'id:original';
        return remove(w.byId('id:original'));
      },
    ],
    ['no rev', w => remove(w.byId('id:sl'), {rev: undefined})],
    ['a folder', w => remove(w.byId('id:sl'), {folder: true})],
  ];
  for (const [name, entry] of cases) {
    const w = world();
    await assert.rejects(w.queue.remove([entry(w)]), invalid, name);
    assert.deepEqual(w.sent, [], name);
  }
});

test('#155: the song delete checks refuse a setlist file', async () => {
  const w = world(),
    file = w.byId('id:sl');
  for (const category of ['personal', 'staging'])
    await assert.rejects(w.queue.remove([{...remove(file), key: 'personal:sl', category}]), invalid, category);
  assert.deepEqual(w.sent, []);
});

for (const [name, change] of [
  ['a setlist file moved by hand', w => (w.byId('id:sl').path = '/Songbooks/Standard/Originals/Konsert.setlist')],
  ['a setlist that exists on this device again', w => w.local.add('sl')],
])
  test(`#155: ${name} since the deletion was planned is left, and the job dropped`, async () => {
    const w = world(),
      entry = remove(w.byId('id:sl'));
    change(w);
    await assert.rejects(w.queue.remove([entry]), RetrySync);
    assert.deepEqual(w.sent, []);
    assert.equal(w.state.namespaceJob, undefined);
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
