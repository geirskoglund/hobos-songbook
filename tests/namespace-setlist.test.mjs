import test from 'node:test';
import assert from 'node:assert/strict';
import {namespaceQueue} from '../src/sync/namespace.ts';
import {RetrySync} from '../src/core/failure.ts';

// #167: en fil med slettemerke flyttes til Deleted. #168: en setlistefil flyttes av sanggrenen, med koblingen i biblioteket.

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
    setlistReservations: {
      sl: {id: 'sl', path: '/Songbooks/Standard/Private/Konsert.setlist', fileId: 'id:sl'},
    },
    setlistBases: {sl: {rev: 'r4'}},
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
  delete w.state.setlistReservations;
  delete w.state.setlistBases;
  await w.queue.move([trash(file)]);
  assert.equal(w.sent.length, 1);
  assert.equal(file.path, '/Songbooks/Standard/Deleted/Egen.cho');
});

test('#167: the song move check still refuses a move to Deleted', async () => {
  const w = world(),
    file = w.byId('id:own-song'),
    link = {id: 'song', songbookId: 'standard', origin: {kind: 'local'}, fileId: file.id, path: file.path};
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

/** #168: a setlist link in the library moves its file with the song move check. */
const linked = (w, file = w.byId('id:moving'), fields = {}) => {
  const link = {id: 'moving', songbookId: 'standard', fileId: file.id, path: file.path, ...fields};
  (w.state.library.value.setlists ??= {})[link.id] = link;
  return link;
};
const linkMove = (
  file,
  link,
  {name = file.path.split('/').at(-1), parent = 'id:std-private', folderPath, source = 'id:band'} = {},
) => ({
  key: 'setlist:' + link.id,
  from: file.id,
  fileId: file.id,
  to: `${folderPath ?? '/Songbooks/Standard/Private'}/${name}`,
  toReference: `${parent}/${name}`,
  link,
  ...(source ? {sourceBookFolderId: source} : {}),
});

test('#168 1: a setlist link in the library moves its file to Private in the songbook it points to, by folder ID', async () => {
  const w = world(),
    file = w.byId('id:moving'),
    link = linked(w);
  await w.queue.move([linkMove(file, link)]);
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0][1][0].toReference, 'id:std-private/Øving.setlist');
  assert.equal(file.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.deepEqual(w.moved, [
    ['setlist:moving', {id: 'id:moving', path: '/Songbooks/Standard/Private/Øving.setlist', rev: 'moved-r1'}],
  ]);
});

test('#168 1: the song move check refuses a setlist file without a setlist link, and a song file with one', async () => {
  const cases = [
    [
      'a song link moving a setlist file',
      w => {
        const file = w.byId('id:moving'),
          link = {id: 'song', songbookId: 'standard', origin: {kind: 'local'}, fileId: file.id, path: file.path};
        w.state.manifest.songs.song = link;
        w.state.library.value.songs.song = link;
        return linkMove(file, link);
      },
    ],
    [
      'a song link moving a setlist file to a song name',
      w => {
        const file = w.byId('id:moving'),
          link = {id: 'song', songbookId: 'standard', origin: {kind: 'local'}, fileId: file.id, path: file.path};
        w.state.manifest.songs.song = link;
        w.state.library.value.songs.song = link;
        return linkMove(file, link, {name: 'Øving.cho'});
      },
    ],
    ['a setlist link moving to a song name', w => linkMove(w.byId('id:moving'), linked(w), {name: 'Øving.cho'})],
    [
      'a setlist link moving a song file',
      w => {
        const file = w.byId('id:song');
        return linkMove(file, linked(w, file, {path: '/Songbooks/Band/Private/Sang.setlist'}), {name: 'Sang.cho'});
      },
    ],
    [
      'a setlist link not in the library',
      w => {
        const link = linked(w);
        delete w.state.library.value.setlists.moving;
        return linkMove(w.byId('id:moving'), link);
      },
    ],
    [
      'a setlist link in the library with another file',
      w => linkMove(w.byId('id:moving'), {...linked(w, w.byId('id:moving'), {fileId: 'id:sl'}), fileId: 'id:moving'}),
    ],
    [
      'Private in another songbook than the link points to',
      w => linkMove(w.byId('id:moving'), linked(w), {parent: 'id:alfa-private', folderPath: '/Songbooks/Alfa/Private'}),
    ],
    [
      'an entry link with another songbook than the library',
      w => linkMove(w.byId('id:moving'), {...linked(w), songbookId: 'alfa'}),
    ],
    ['a target in Shared', w => linkMove(w.byId('id:moving'), linked(w), {parent: 'id:std-shared'})],
    ['a target in Deleted', w => linkMove(w.byId('id:moving'), linked(w), {parent: 'id:std-deleted'})],
    ['a setlist move without its source book folder', w => linkMove(w.byId('id:moving'), linked(w), {source: null})],
    [
      'a target given by path, not folder ID',
      w => ({...linkMove(w.byId('id:moving'), linked(w)), toReference: undefined}),
    ],
  ];
  for (const [name, entry] of cases) {
    const w = world();
    await assert.rejects(w.queue.move([entry(w)]), invalid, name);
    assert.deepEqual(w.sent, [], name);
  }
});

/** #168 9: the archive move of the deleted Band folder. */
function archiveEntry(w) {
  const path = '/Deleted/Band 2026-12-07 1200';
  w.books.band.archive = {at: '2026-12-07T12:00:00.000Z', basePath: path, path, parentId: 'id:root-deleted'};
  return {
    key: 'archive:band',
    from: 'id:band',
    fileId: 'id:band',
    to: path,
    toReference: 'id:root-deleted/' + path.split('/').at(-1),
    folder: true,
    archive: {bookId: 'band', sourcePath: '/Songbooks/Band'},
  };
}

test('#168 9: the archive check refuses a book folder while a setlist link points to the book or has its file in it', async () => {
  for (const songbookId of ['band', 'standard']) {
    const w = world(),
      entry = archiveEntry(w),
      file = w.byId('id:moving');
    w.state.library.value.setlists = {
      moving: {id: 'moving', songbookId, fileId: file.id, path: file.path},
    };
    await assert.rejects(w.queue.move([entry]), invalid, songbookId);
    assert.deepEqual(w.sent, [], songbookId);
  }
  // Without the link, the folder moves with the setlist file in it.
  const w = world();
  await w.queue.move([archiveEntry(w)]);
  assert.equal(w.sent.length, 1);
});

test('#168 funn 4: a setlist file no longer directly in Private of its source book since the move was planned is left, and the job dropped', async () => {
  for (const [name, path] of [
    ['Originals', '/Songbooks/Standard/Originals/Øving.setlist'],
    ['Private in another active book', '/Songbooks/Alfa/Private/Øving.setlist'],
    ['a subfolder of Private', '/Songbooks/Band/Private/gammelt/Øving.setlist'],
    ['outside the songbooks', '/Øving.setlist'],
  ]) {
    const w = world(),
      file = w.byId('id:moving'),
      entry = linkMove(file, linked(w));
    file.path = path;
    await assert.rejects(w.queue.move([entry]), RetrySync, name);
    assert.deepEqual(w.sent, [], name);
    assert.equal(w.state.namespaceJob, undefined, name);
  }
});

test('#167 2: a move to Deleted is refused with a link, with a source book folder, and with another name by folder ID than by path', async () => {
  const cases = [
    [
      'an entry with a link',
      w => {
        const file = w.byId('id:sl');
        return trash(file, {link: {id: 'sl', songbookId: 'standard', fileId: file.id, path: file.path}});
      },
    ],
    ['an entry with a source book folder', w => trash(w.byId('id:sl'), {sourceBookFolderId: 'id:std'})],
    [
      'another name by folder ID than by path',
      w => ({...trash(w.byId('id:sl')), toReference: 'id:std-deleted/Annet.setlist'}),
    ],
  ];
  for (const [name, entry] of cases) {
    const w = world();
    await assert.rejects(w.queue.move([entry(w)]), invalid, name);
    assert.deepEqual(w.sent, [], name);
  }
});

test('#168 1: the song move check refuses an entry link with another songbook than the library, and another name by folder ID than by path', async () => {
  const cases = [
    [
      'a setlist file with another name by folder ID than by path',
      w => ({...linkMove(w.byId('id:moving'), linked(w)), toReference: 'id:std-private/Annet.setlist'}),
    ],
    [
      'a song file with another name by folder ID than by path',
      w => {
        const file = w.byId('id:song'),
          link = {id: 'song', songbookId: 'standard', origin: {kind: 'local'}, fileId: file.id, path: file.path};
        w.state.manifest.songs.song = link;
        w.state.library.value.songs.song = link;
        return {...linkMove(file, link, {source: null}), toReference: 'id:std-private/Annet.cho'};
      },
    ],
  ];
  for (const [name, entry] of cases) {
    const w = world();
    await assert.rejects(w.queue.move([entry(w)]), invalid, name);
    assert.deepEqual(w.sent, [], name);
  }
});

/**
 * #178 5: the move of a song file and of a setlist file, each with the device's own link (its
 * reservation) and not yet a link in the library.
 */
const ownMoves = {
  song(w, {fileId = 'id:song', other = false, shaped = false} = {}) {
    const file = w.byId('id:song'),
      link = {id: 'song', songbookId: 'standard', origin: {kind: 'local'}, fileId: file.id, path: file.path};
    if (other) w.state.setlistReservations.song = {id: 'song', path: file.path, fileId};
    else w.state.reservations.song = {...link, fileId};
    return {
      ...linkMove(
        file,
        other || shaped ? {id: 'song', songbookId: 'standard', fileId: file.id, path: file.path} : link,
      ),
      key: 'song:song',
    };
  },
  setlist(w, {fileId = 'id:moving', other = false, shaped = false} = {}) {
    const file = w.byId('id:moving'),
      link = {id: 'moving', songbookId: 'standard', fileId: file.id, path: file.path};
    if (other) w.state.reservations.moving = {...link, origin: {kind: 'local'}, fileId};
    else w.state.setlistReservations.moving = {id: 'moving', path: file.path, fileId};
    return linkMove(file, other || shaped ? {...link, origin: {kind: 'local'}} : link);
  },
};

test('#178 5: the queue moves a setlist file on the same terms as a song file: by the own link with its ID, not with another ID, not by a link of the other kind, and not when the file left Private of its source book', async () => {
  for (const [kind, move] of Object.entries(ownMoves)) {
    const fileId = kind === 'song' ? 'id:song' : 'id:moving';
    // Accepted with the device's own link, before the library has it.
    let w = world();
    await w.queue.move([move(w)]);
    assert.equal(w.sent.length, 1, kind);
    assert.equal(w.byId(fileId).path.startsWith('/Songbooks/Standard/Private/'), true, kind);
    // Refused when the own link has another file ID.
    w = world();
    await assert.rejects(w.queue.move([move(w, {fileId: 'id:own-song'})]), invalid, `${kind}: another file ID`);
    assert.deepEqual(w.sent, [], kind);
    // Refused when the link is of the other kind.
    w = world();
    await assert.rejects(w.queue.move([move(w, {other: true})]), invalid, `${kind}: a link of the other kind`);
    assert.deepEqual(w.sent, [], kind);
    // Refused when the move carries a link shaped as the other kind's, even with the own link's ID.
    w = world();
    await assert.rejects(w.queue.move([move(w, {shaped: true})]), invalid, `${kind}: a link shaped as the other kind`);
    assert.deepEqual(w.sent, [], kind);
    // Left, and the job dropped, when the file is no longer directly in Private of its source book.
    for (const folder of ['/Songbooks/Band/Private/gammelt', '/Songbooks/Alfa/Private']) {
      w = world();
      const entry = move(w),
        file = w.byId(fileId);
      file.path = `${folder}/${file.path.split('/').at(-1)}`;
      await assert.rejects(w.queue.move([entry]), RetrySync, `${kind}: ${folder}`);
      assert.deepEqual(w.sent, [], `${kind}: ${folder}`);
      assert.equal(w.state.namespaceJob, undefined, `${kind}: ${folder}`);
    }
  }
});
