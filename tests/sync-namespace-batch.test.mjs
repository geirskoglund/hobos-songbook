import test from 'node:test';
import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {fixture, song} from './sync-fixture.mjs';
import {RetrySync, SyncFailure, failureCodes} from '../src/core/failure.ts';
import {syncEngine} from '../src/sync/engine.ts';
async function run(f) {
  for (let n = 0; n < 5; n++)
    try {
      return await f.run();
    } catch (error) {
      if (!(error instanceof RetrySync) || n === 4) throw error;
    }
}
const manifest = f => JSON.parse(f.entries.get('/.app/library.json').text);
function multiple(n = 8) {
  const f = fixture();
  f.change(d => {
    d.songs = Array.from({length: n}, (_, i) => ({
      ...song('song-' + i),
      origin: {kind: 'local', filename: 'Song ' + i + '.cho', importedAt: ''},
    }));
    d.personal = d.songs.map(s => ({songId: s.id, version: 3, chorus: {}}));
  });
  return f;
}
function batchFixture(f) {
  const folders = [],
    deletes = [],
    moves = [],
    folder = f.files.folder,
    remove = f.files.deleteFile,
    move = f.files.moveBatch;
  f.files.metadata = async path => {
    const value = path.startsWith('id:')
      ? [...f.entries.values()].find(e => e.id === path)
      : f.entries.get(path.toLowerCase());
    return value
      ? {id: value.id, path: value.path, folder: Boolean(value.folder), ...(value.rev ? {rev: value.rev} : {})}
      : null;
  };
  f.files.createFoldersBatch = async entries => {
    folders.push(structuredClone(entries));
    return {entries: await Promise.all(entries.map(async entry => ({value: await folder(entry.path)})))};
  };
  f.files.deleteBatch = async entries => {
    deletes.push(structuredClone(entries));
    const results = [];
    for (const entry of entries) {
      const old = await f.files.metadata(entry.path);
      if (!old) {
        results.push({
          failure: {code: failureCodes.missingFile, stage: 'dropbox.delete-batch', status: 200},
          missing: true,
        });
        continue;
      }
      if (entry.folder) {
        if ((await f.files.list(entry.path)).length) throw Error('Refusing nonempty folder in fixture');
        f.entries.delete(old.path.toLowerCase());
      } else await remove(entry.path, entry.rev);
      results.push({value: old});
    }
    return {entries: results};
  };
  f.files.moveBatch = async entries => {
    moves.push(structuredClone(entries));
    return move(entries);
  };
  return {f, folders, deletes, moves};
}
test('namespace batch: several new book layouts use grouped folder creation', async () => {
  const {f, folders} = batchFixture(fixture());
  f.change(d => {
    d.songbooks = Array.from({length: 4}, (_, i) => ({id: 'book-' + i, name: 'Book ' + i}));
    d.songs = [];
    d.personal = [];
  });
  await run(f);
  assert.ok(
    folders.some(group => group.length >= 4),
    'new folders must use the documented batch path',
  );
});
test('namespace batch: deleting a master book groups personal cleanup and removes every local member', async () => {
  const {f, deletes} = batchFixture(multiple());
  await run(f);
  const book = manifest(f).books.standard;
  for (const [key, e] of [...f.entries])
    if (e.path === book.path || e.path.startsWith(book.path + '/')) f.entries.delete(key);
  await run(f);
  assert.deepEqual(
    deletes.filter(group => group[0].category === 'personal').map(group => group.length),
    [8],
  );
  assert.equal(f.data.songs.length, 0);
  assert.equal(f.data.personal.length, 0);
  assert.equal(f.data.songbooks.length, 0);
});
test('namespace batch: master deletion is committed locally even when remote cleanup fails', async () => {
  const f = multiple();
  await run(f);
  const book = manifest(f).books.standard;
  for (const [key, e] of [...f.entries])
    if (e.path === book.path || e.path.startsWith(book.path + '/')) f.entries.delete(key);
  const fail = async () => {
    throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'simulated transport loss');
  };
  f.files.deleteFile = fail;
  f.files.deleteBatch = fail;
  await assert.rejects(f.run());
  assert.equal(f.data.songs.length, 0);
  assert.equal(f.data.songbooks.length, 0);
  assert.equal(f.data.state.pending, true);
});
test('namespace batch: transferring existing songs uses one move batch and preserves the physical IDs', async () => {
  const {f, moves} = batchFixture(multiple(6));
  f.change(d => {
    d.songbooks.push({id: 'target', name: 'Target'});
  });
  await run(f);
  const before = manifest(f);
  moves.length = 0;
  f.change(d => {
    d.songbooks = d.songbooks.filter(book => book.id !== 'standard');
    for (const song of d.songs) song.songbookId = 'target';
    d.journal.deletedBooks.standard = {id: 'standard', name: 'Standard', deleted: true};
  });
  await run(f);
  assert.ok(
    moves.some(group => group.length === 6),
    'existing files must use the documented move batch',
  );
  for (const [id, link] of Object.entries(manifest(f).songs)) {
    assert.equal(link.fileId, before.songs[id].fileId);
    assert.equal(link.songbookId, 'target');
  }
});

test('namespace recovery: lost delete reply leaves F57 committed and resumes after files have already disappeared', async () => {
  const f = multiple(7);
  await run(f);
  const book = manifest(f).books.standard;
  for (const [key, e] of [...f.entries])
    if (e.path === book.path || e.path.startsWith(book.path + '/')) f.entries.delete(key);
  const remove = f.files.deleteBatch,
    deleteFile = f.files.deleteFile,
    sent = [];
  let first = true,
    inside = false,
    single = 0;
  f.files.deleteFile = async (...args) => {
    if (!inside) single++;
    return deleteFile(...args);
  };
  f.files.deleteBatch = async entries => {
    sent.push(entries.length);
    inside = true;
    let reply;
    try {
      reply = await remove(entries);
    } finally {
      inside = false;
    }
    if (first) {
      first = false;
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost reply');
    }
    return reply;
  };
  await assert.rejects(f.run());
  assert.equal(f.data.songs.length, 0);
  assert.equal(f.data.personal.length, 0);
  assert.equal(f.data.songbooks.length, 0);
  assert.equal(f.data.state.namespaceJob.kind, 'delete');
  await run(f);
  assert.equal(f.data.state.pending, false);
  assert.equal(f.data.state.namespaceJob, undefined);
  assert.equal(f.data.songs.length, 0);
  assert.deepEqual(sent, [7, 7], 'the same batch is sent again');
  assert.equal(single, 0, 'never one file at a time');
});

for (const kind of ['folders', 'move', 'delete'])
  test(`namespace preflight: ${kind} interrupted after journal commit is unsent and resumes from fresh state`, async () => {
    const f = multiple(1),
      launches = [],
      method = {folders: 'createFoldersBatch', move: 'moveBatch', delete: 'deleteBatch'}[kind];
    if (kind !== 'folders') {
      f.change(d => d.songbooks.push({id: 'target', name: 'Target'}));
      await run(f);
    }
    const transmit = f.files[method];
    f.files[method] = async entries => {
      launches.push(structuredClone(entries));
      return transmit(entries);
    };
    const commit = f.storage.commit;
    let interrupted = false;
    f.storage.commit = async (...args) => {
      await commit(...args);
      const job = args[1].namespaceJob;
      if (
        !interrupted &&
        job?.kind === kind &&
        job.submitted &&
        (kind !== 'folders' || job.entries.some(e => e.path.endsWith('/Private')))
      ) {
        interrupted = true;
        f.change(d => {
          if (d.personal[0]) d.personal[0].capo = 9;
        });
      }
    };
    if (kind === 'move') f.change(d => (d.songs[0].songbookId = 'target'));
    if (kind === 'delete') {
      const book = manifest(f).books.standard;
      for (const [key, e] of [...f.entries])
        if (e.path === book.path || e.path.startsWith(book.path + '/')) f.entries.delete(key);
    }
    await assert.rejects(f.run(), e => e.reason === 'changed');
    assert.equal(interrupted, true);
    assert.equal(f.data.state.namespaceJob.submitted, false);
    assert.notEqual(f.data.state.localGeneration, f.data.journal.generation);
    assert.equal(
      launches.filter(group => kind !== 'folders' || group.some(e => e.path.endsWith('/Private'))).length,
      0,
      'a saved sent flag is not evidence that any API call started',
    );
    await run(f);
    assert.equal(f.data.state.pending, false);
    assert.equal(f.data.state.namespaceJob, undefined);
    if (kind === 'delete') {
      assert.equal(f.data.songs.length, 0);
      assert.equal(f.data.personal.length, 0);
    } else {
      assert.equal(f.data.songs.length, 1);
      assert.equal(f.data.personal[0].capo, 9);
      assert.equal(manifest(f).songs['song-0'].songbookId, kind === 'move' ? 'target' : 'standard');
    }
  });

test('namespace recovery: several hundred personal files use bounded batches, including missing files from another device', async () => {
  const {f, deletes} = batchFixture(multiple(205));
  await run(f);
  const book = manifest(f).books.standard;
  for (const [key, e] of [...f.entries])
    if (e.path === book.path || e.path.startsWith(book.path + '/')) f.entries.delete(key);
  const remove = f.files.deleteBatch;
  let first = true;
  f.files.deleteBatch = async entries => {
    if (first) {
      first = false;
      f.entries.delete('/.app/songs/song-0.json');
    }
    return remove(entries);
  };
  await run(f);
  assert.deepEqual(
    deletes.filter(group => group[0].category === 'personal').map(group => group.length),
    [100, 100, 5],
  );
  assert.equal(f.data.state.pending, false);
  assert.equal(f.data.songs.length, 0);
});

test('namespace recovery: an async move receipt survives a new local generation without acknowledging it', async () => {
  const f = multiple(3);
  f.change(d => {
    d.songbooks.push({id: 'target', name: 'Target'});
  });
  await run(f);
  const move = f.files.moveBatch;
  let plan,
    first = true;
  f.files.moveBatch = async entries => {
    if (first) {
      first = false;
      plan = structuredClone(entries);
      f.change(d => {
        d.personal[0].capo = 9;
      });
      return {asyncJobId: 'saved-job'};
    }
    return move(entries);
  };
  f.change(d => {
    for (const song of d.songs) song.songbookId = 'target';
  });
  await assert.rejects(f.run());
  assert.equal(f.data.state.namespaceJob.jobId, 'saved-job');
  assert.notEqual(f.data.state.localGeneration, f.data.journal.generation);
  f.files.checkMoveBatch = async id => {
    assert.equal(id, 'saved-job');
    return move(plan);
  };
  await run(f);
  assert.equal(f.data.state.pending, false);
  assert.equal(JSON.parse(f.entries.get('/.app/songs/song-0.json').text).data.capo, 9);
});

for (const status of [403, 429])
  test(`namespace recovery: explicit HTTP ${status} rejection can retry rather than being held as an unknown launch`, async () => {
    const f = multiple(2);
    f.change(d => d.songbooks.push({id: 'target', name: 'Target'}));
    await run(f);
    const move = f.files.moveBatch;
    let first = true;
    f.files.moveBatch = async entries => {
      if (first) {
        first = false;
        throw new SyncFailure(
          {code: status === 403 ? failureCodes.permission : failureCodes.throttled, stage: 'dropbox.request', status},
          'rejected',
        );
      }
      return move(entries);
    };
    f.change(d => {
      for (const song of d.songs) song.songbookId = 'target';
    });
    await assert.rejects(f.run());
    assert.equal(f.data.state.namespaceJob.submitted, false);
    await run(f);
    assert.equal(f.data.state.pending, false);
  });

test('namespace recovery: HTTP200 partial write contention retries only failed entries', async () => {
  const f = multiple(3);
  f.change(d => d.songbooks.push({id: 'target', name: 'Target'}));
  await run(f);
  const move = f.files.moveBatch,
    groups = [];
  let first = true;
  f.files.moveBatch = async entries => {
    groups.push(entries.length);
    if (first) {
      first = false;
      const reply = await move(entries.slice(1));
      return {
        entries: [
          {failure: {code: failureCodes.throttled, stage: 'dropbox.move-batch', status: 200}},
          ...reply.entries,
        ],
      };
    }
    return move(entries);
  };
  f.change(d => {
    for (const song of d.songs) song.songbookId = 'target';
  });
  await run(f);
  assert.deepEqual(groups, [3, 1]);
  assert.equal(f.data.state.pending, false);
});

test('namespace authority: a forged personal deletion cannot delete an active song file', async () => {
  const f = multiple(1);
  await run(f);
  const link = manifest(f).songs['song-0'],
    value = f.entries.get(link.path.toLowerCase());
  f.data.state.namespaceJob = {
    id: crypto.randomUUID(),
    kind: 'delete',
    entries: [
      {
        key: 'personal:song-0',
        path: link.fileId,
        fileId: link.fileId,
        rev: value.rev,
        sourcePath: '/.app/songs/song-0.json',
        category: 'personal',
      },
    ],
    attempt: 0,
    // A job never sent is dropped unchecked (#171 1); a sent one is checked before it is resumed.
    submitted: true,
  };
  await assert.rejects(f.run(), error => error.info?.code === failureCodes.manifest);
  assert.equal(f.entries.get(link.path.toLowerCase()).id, link.fileId);
  assert.equal(f.data.songs.length, 1);
});

test('namespace fence: a second device cannot overtake an unknown ID move, including a late first server effect', async () => {
  const a = fixture(),
    b = fixture();
  a.change(d => {
    d.songbooks = [
      {id: 'a', name: 'A'},
      {id: 'b', name: 'B'},
      {id: 'c', name: 'C'},
    ];
    d.songs = [{...song('one', 'a'), origin: {kind: 'local', filename: 'Song.cho', importedAt: ''}}];
  });
  await run(a);
  b.data = a.data;
  delete b.data.state.mutationOwner;
  delete b.data.state.mutationPending;
  const move = a.files.moveBatch;
  let delayed,
    launches = 0;
  a.files.moveBatch = async entries => {
    if (entries.some(e => e.to === '/Songbooks/B/Private/Song.cho')) {
      launches++;
      delayed = structuredClone(entries);
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'unknown launch');
    }
    return move(entries);
  };
  a.change(d => {
    d.songs[0].songbookId = 'b';
  });
  await assert.rejects(a.run());
  b.change(d => {
    d.songs[0].songbookId = 'c';
  });
  const runB = () =>
    import('../src/sync/engine.ts').then(({syncEngine}) =>
      syncEngine(b.storage, a.files, 'account', {valid: () => true, changed() {}}).run(true),
    );
  await assert.rejects(runB(), error => error.reason === 'remote');
  assert.equal(manifest(a).songs.one.songbookId, 'a');
  // #171 1: the file still lies in its source book, so the next run sends the move again, and the late
  // first server effect changes nothing.
  a.files.moveBatch = async entries => {
    if (entries.some(e => e.to === '/Songbooks/B/Private/Song.cho')) launches++;
    return move(entries);
  };
  await run(a);
  assert.equal(launches, 2);
  await move(delayed);
  await run(a);
  await assert.rejects(runB(), error => error.info?.code === failureCodes.bookChanges);
  assert.equal(manifest(a).songs.one.songbookId, 'b');
  assert.equal(
    [...a.entries.values()].find(e => e.id === manifest(a).songs.one.fileId).path,
    manifest(a).songs.one.path,
  );
});

test('namespace recovery: a known completed move with an omitted path cannot replay after a metadata guard interrupts', async () => {
  const f = multiple(1);
  f.change(d => d.songbooks.push({id: 'target', name: 'Target'}));
  await run(f);
  const move = f.files.moveBatch;
  let count = 0;
  f.files.moveBatch = async entries => {
    count++;
    const reply = await move(entries);
    for (const result of reply.entries) if ('value' in result) delete result.value.path;
    f.change(() => {});
    return reply;
  };
  f.change(d => {
    d.songs[0].songbookId = 'target';
  });
  await assert.rejects(f.run());
  assert.ok(f.data.state.namespaceJob.reply?.entries);
  const id = f.data.state.namespaceJob.entries[0].fileId;
  await f.files.move(id, '/Songbooks/Target/Shared/moved.cho');
  f.files.moveBatch = async entries => {
    count++;
    return move(entries);
  };
  await run(f);
  assert.equal(count, 1);
  assert.ok(f.entries.has('/songbooks/target/shared/moved.cho'));
});

test('AK39-04: a definitively rejected songbook transfer is recomputed from Shared to Private', async () => {
  const f = multiple(1);
  f.change(d => d.songbooks.push({id: 'target', name: 'Target'}));
  await run(f);
  const move = f.files.moveBatch;
  let first = true;
  f.files.moveBatch = async entries => {
    if (first) {
      first = false;
      throw new SyncFailure({code: failureCodes.permission, stage: 'dropbox.request', status: 403}, 'rejected');
    }
    return move(entries);
  };
  f.change(d => {
    d.songs[0].songbookId = 'target';
  });
  await assert.rejects(f.run());
  const id = f.data.state.namespaceJob.entries[0].fileId;
  await f.files.move(id, '/Songbooks/Standard/Shared/moved.cho');
  await run(f);
  assert.equal(f.entries.get('/songbooks/target/private/moved.cho').id, id);
  assert.ok(!f.entries.has('/songbooks/standard/shared/moved.cho'));
  assert.equal(f.data.state.manifest.songs['song-0'].path, '/Songbooks/Target/Private/moved.cho');
});

test('namespace recovery: external rename between folder creation and its receipt preserves the sent component basis', async () => {
  const f = fixture(),
    create = f.files.createFoldersBatch;
  let renamed = false;
  f.files.createFoldersBatch = async entries => {
    const reply = await create(entries);
    if (!renamed && entries.some(entry => entry.path === '/Songbooks/Standard')) {
      renamed = true;
      const entry = reply.entries[entries.findIndex(entry => entry.path === '/Songbooks/Standard')].value;
      await f.files.move(entry.id, '/Songbooks/DropboxName');
    }
    return reply;
  };
  await run(f);
  assert.equal(manifest(f).books.standard.name, 'DropboxName');
  assert.equal(f.data.songbooks[0].name, 'DropboxName');
  assert.equal(f.entries.has('/songbooks/standard'), false);
  assert.equal(f.data.state.pending, false);
});

test('namespace recovery: observing a later content revision during move cannot turn it into processed bytes', async () => {
  const f = multiple(1);
  f.change(d => d.songbooks.push({id: 'target', name: 'Target'}));
  await run(f);
  const move = f.files.moveBatch;
  let changed = false;
  f.files.moveBatch = async entries => {
    const reply = await move(entries);
    if (!changed) {
      changed = true;
      const old = await f.files.read(entries[0].fileId);
      await f.files.write(old.path, '{t: External edit}\nNew words', old.rev);
    }
    return reply;
  };
  f.change(d => {
    d.songs[0].songbookId = 'target';
  });
  await run(f);
  assert.equal(f.data.state.pending, true);
  await run(f);
  assert.equal(f.data.songs[0].original, '{t: External edit}\nNew words');
  assert.equal(f.data.state.pending, false);
});

test('namespace batch: new books, a transfer of 100 songs and the archive of the old folder use only batch routes', async () => {
  const {f, folders, moves} = batchFixture(multiple(100)),
    // Every Dropbox request the engine makes; what the fixture does inside a batch belongs to that batch.
    requests = [],
    insideBatch = new AsyncLocalStorage(),
    batch = ['commitBatch', 'moveBatch', 'createFoldersBatch', 'deleteBatch', 'beginUploadBatch'];
  const begin = f.files.beginUpload;
  f.files.beginUploadBatch = texts => Promise.all(texts.map(async text => ({session: await begin(text)})));
  for (const [name, inner] of Object.entries(f.files))
    if (typeof inner === 'function')
      f.files[name] = async (...args) => {
        if (insideBatch.getStore()) return inner(...args);
        requests.push(name);
        return batch.includes(name) ? insideBatch.run(true, () => inner(...args)) : inner(...args);
      };
  const singles = () => requests.filter(name => ['folder', 'move', 'deleteFile', 'removeEmpty'].includes(name));
  f.change(d => {
    d.songbooks.push(...Array.from({length: 4}, (_, i) => ({id: 'book-' + i, name: 'Book ' + i})));
  });
  await run(f);
  assert.ok(
    folders.some(group => group.length >= 16),
    'four book layouts in one group',
  );
  assert.deepEqual(singles(), []);
  const before = manifest(f),
    personal = structuredClone(f.data.personal);
  await f.files.write('/Songbooks/Standard/Originals/unknown.pdf', 'preserved source', null);
  moves.length = 0;
  requests.length = 0;
  f.change(d => {
    d.songbooks = d.songbooks.filter(book => book.id !== 'standard');
    for (const s of d.songs) s.songbookId = 'book-0';
    d.journal.deletedBooks.standard = {id: 'standard', name: 'Standard', deleted: true};
  });
  await run(f);
  const after = manifest(f);
  assert.deepEqual(
    moves.map(group => group.length),
    [100, 1],
  );
  assert.deepEqual(singles(), []);
  assert.ok(requests.length < 30, `${requests.length} Dropbox requests for the transfer`);
  assert.deepEqual(
    requests.filter(name => ['metadata', 'deleteBatch', 'deleteFile'].includes(name)),
    [],
  );
  assert.equal(after.books.standard.archive.done, true);
  assert.equal(
    [...f.entries.values()].find(e => e.text === 'preserved source').path,
    after.books.standard.archive.path + '/Originals/unknown.pdf',
  );
  for (const [id, link] of Object.entries(after.songs)) {
    assert.equal(link.fileId, before.songs[id].fileId);
    assert.equal(link.songbookId, 'book-0');
    assert.equal([...f.entries.values()].find(e => e.id === link.fileId).path, link.path);
  }
  assert.deepEqual(f.data.personal, personal);
  assert.equal(f.data.state.pending, false);
  assert.equal(f.entries.has('/songbooks/standard'), false);
});

test('namespace recovery: an async delete receipt survives a new local generation and resumes the same server job', async () => {
  const f = multiple(3);
  await run(f);
  const book = manifest(f).books.standard;
  for (const [key, e] of [...f.entries])
    if (e.path === book.path || e.path.startsWith(book.path + '/')) f.entries.delete(key);
  const remove = f.files.deleteBatch;
  let plan,
    launches = 0;
  f.files.deleteBatch = async entries => {
    launches++;
    plan = structuredClone(entries);
    f.change(d => d.songbooks.push({id: 'new', name: 'New'}));
    return {asyncJobId: 'delete-job'};
  };
  await assert.rejects(f.run());
  assert.equal(f.data.state.namespaceJob.jobId, 'delete-job');
  assert.notEqual(f.data.state.localGeneration, f.data.journal.generation);
  const checked = [];
  f.files.checkDeleteBatch = async id => {
    checked.push(id);
    return remove(plan);
  };
  await run(f);
  assert.equal(launches, 1);
  assert.deepEqual(checked, ['delete-job']);
  assert.equal(f.data.state.namespaceJob, undefined);
  assert.equal(f.data.state.pending, false);
  assert.equal(f.data.songs.length, 0);
});

test('namespace recovery: an async folder batch is checked without a new launch, and a lost reply resumes with the folder made', async () => {
  const f = fixture(),
    create = f.files.createFoldersBatch,
    launches = [],
    checks = [];
  let pending;
  f.change(d => {
    d.songbooks.push(...Array.from({length: 4}, (_, i) => ({id: 'book-' + i, name: 'Book ' + i})));
  });
  f.files.createFoldersBatch = async entries => {
    launches.push(entries.map(e => e.path));
    if (entries.some(e => e.path === '/Songbooks/Book 0')) {
      pending = entries;
      return {asyncJobId: 'folders-job'};
    }
    return create(entries);
  };
  f.files.checkCreateFoldersBatch = async id => {
    checks.push(id);
    return checks.length === 1 ? {inProgress: true} : create(pending);
  };
  await run(f);
  assert.deepEqual(checks, ['folders-job', 'folders-job']);
  assert.equal(launches.filter(paths => paths.includes('/Songbooks/Book 0')).length, 1, 'no new launch');
  assert.equal(f.data.state.pending, false);
  for (let i = 0; i < 4; i++) assert.ok(manifest(f).books['book-' + i].folderId);
  let lost = true;
  f.files.createFoldersBatch = async entries => {
    const reply = await create(entries);
    if (lost && entries.some(e => e.path === '/Songbooks/Lost response')) {
      lost = false;
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost reply');
    }
    return reply;
  };
  f.change(d => d.songbooks.push({id: 'lost', name: 'Lost response'}));
  await assert.rejects(f.run());
  const id = f.entries.get('/songbooks/lost response').id;
  await run(f);
  assert.equal(manifest(f).books.lost.folderId, id);
  assert.equal(f.data.state.pending, false);
});

test('namespace fence: a second device that chose the same target sends no move while the first move is unknown, and finishes after it', async () => {
  const a = fixture(),
    b = fixture();
  a.change(d => {
    d.songbooks = [
      {id: 'a', name: 'A'},
      {id: 'b', name: 'B'},
    ];
    d.songs = [{...song('one', 'a'), origin: {kind: 'local', filename: 'Song.cho', importedAt: ''}}];
  });
  await run(a);
  b.data = structuredClone(a.data);
  delete b.data.state.mutationOwner;
  delete b.data.state.mutationPending;
  const move = a.files.moveBatch;
  let delayed,
    fromB = 0,
    runningB = false;
  a.files.moveBatch = async entries => {
    if (runningB) fromB++;
    if (!delayed && entries.some(e => e.to === '/Songbooks/B/Private/Song.cho')) {
      delayed = structuredClone(entries);
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'unknown launch');
    }
    return move(entries);
  };
  a.change(d => (d.songs[0].songbookId = 'b'));
  await assert.rejects(a.run());
  assert.equal(a.data.state.namespaceJob.submitted, true);
  b.change(d => (d.songs[0].songbookId = 'b'));
  const runB = async () => {
    runningB = true;
    try {
      return await syncEngine(b.storage, a.files, 'account', {valid: () => true, changed() {}}).run(true);
    } finally {
      runningB = false;
    }
  };
  await assert.rejects(runB(), error => error.reason === 'remote');
  assert.equal(fromB, 0, 'B sends no move while the move from A is unknown');
  assert.equal(b.data.state.pending, true);
  await move(delayed);
  await run(a);
  assert.equal(a.data.state.pending, false);
  for (let i = 0; i < 5; i++)
    try {
      await runB();
      break;
    } catch (error) {
      if (!(error instanceof RetrySync) || i === 4) throw error;
    }
  assert.equal(fromB, 0);
  assert.equal(b.data.state.pending, false);
  assert.deepEqual(
    b.data.songs.map(s => [s.id, s.songbookId]),
    [['one', 'b']],
  );
  for (const link of Object.values(manifest(a).songs))
    assert.equal([...a.entries.values()].find(e => e.id === link.fileId).path, link.path);
});
