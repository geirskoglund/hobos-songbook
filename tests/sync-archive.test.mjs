import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {BatchStatusUnconfirmed, RetrySync, SyncFailure, failureCodes} from '../src/core/failure.ts';
import {archiveBooks} from '../src/sync/archive.ts';
import {inspectRemovals, trashFiles} from '../src/sync/removals.ts';
import {mergeManifest} from '../src/sync/model.ts';
import {emptyManifest, offeredConflict} from '../src/sync/state.ts';

async function run(f, files = f.files, manual = true) {
  for (let i = 0; i < 5; i++)
    try {
      return await syncEngine(f.storage, files, 'account', {valid: () => true, changed() {}}).run(manual);
    } catch (e) {
      if (!(e instanceof RetrySync) || i === 4) throw e;
    }
}
const manifest = f => JSON.parse(f.entries.get('/.app/library.json').text);
async function setup() {
  const f = fixture();
  f.change(d => {
    d.songbooks = [
      {id: 'old', name: 'Archive.A'},
      {id: 'target', name: 'Target'},
    ];
    d.songs = [{...song('one', 'old'), origin: {kind: 'local', filename: 'Song.txt', importedAt: ''}}];
    d.personal = [{songId: 'one', version: 3, chorus: {}, capo: 3}];
  });
  await run(f);
  return f;
}
function remove(f) {
  f.change(d => {
    d.songbooks = d.songbooks.filter(b => b.id !== 'old');
    for (const s of d.songs) if (s.songbookId === 'old') s.songbookId = 'target';
    d.journal.deletedBooks.old = {id: 'old', name: 'Archive.A', deleted: true};
  });
}
function stale(snapshot) {
  const f = fixture();
  delete snapshot.state.mutationOwner;
  delete snapshot.state.mutationPending;
  f.data = snapshot;
  return f;
}

test('archive: a whole historical folder moves once, preserving Originals and unknown remaining files', async () => {
  const f = await setup(),
    before = manifest(f);
  // An Originals copy as an earlier version left it (#262).
  await f.files.folder('/Songbooks/Archive.A/Originals');
  const original = await f.files.write('/Songbooks/Archive.A/Originals/Song.txt', 'Kilde', null);
  await f.files.folder('/Songbooks/Archive.A/Shared/Unknown');
  const unknown = await f.files.write('/Songbooks/Archive.A/Shared/Unknown/source.bin', 'unknown bytes', null);
  const start = f.calls.length;
  remove(f);
  await run(f);
  const book = manifest(f).books.old;
  assert.equal(book.deleted, true);
  assert.equal(book.folderId, before.books.old.folderId);
  assert.equal(book.path, '/Songbooks/Archive.A');
  assert.match(book.archive.path, /^\/Deleted\/Archive\.A \d{4}-\d{2}-\d{2} \d{4}$/);
  assert.equal(book.archive.done, true);
  assert.equal(f.entries.has('/songbooks/archive.a'), false);
  const archived = [...f.entries.values()].find(e => e.id === original.id),
    other = [...f.entries.values()].find(e => e.id === unknown.id);
  assert.equal(archived.path, book.archive.path + '/Originals/Song.txt');
  assert.equal(archived.text, original.text);
  assert.equal(other.path, book.archive.path + '/Shared/Unknown/source.bin');
  assert.equal(other.text, 'unknown bytes');
  assert.equal(manifest(f).songs.one.fileId, before.songs.one.fileId);
  assert.equal(manifest(f).songs.one.songbookId, 'target');
  assert.equal(f.data.personal[0].capo, 3);
  assert.equal(f.data.state.pending, false);
  assert.equal(f.calls.slice(start).filter(c => c[0] === 'metadata').length, 0);
  assert.equal(
    f.calls.slice(start).some(c => c[0] === 'deleteBatch'),
    false,
  );
});
// #173: an unpublished offline song in a book deleted without a target waits for the user's choice.
test('multi-device: stale membership cannot delete a published moved song or newer personal data; unpublished offline songs wait', async () => {
  const a = await setup(),
    old = structuredClone(a.data);
  remove(a);
  await run(a);
  a.change(d => (d.personal[0].capo = 9));
  await run(a);
  const b = stale(old);
  b.change(d => {
    d.songs.push(song('unpublished', 'old'));
    d.personal.push({songId: 'unpublished', version: 3, chorus: {}});
  });
  await run(b, a.files);
  assert.deepEqual(
    b.data.songs.map(s => [s.id, s.songbookId]),
    [
      ['one', 'target'],
      ['unpublished', 'old'],
    ],
  );
  assert.equal(b.data.personal[0].capo, 9);
  assert.equal(manifest(a).songs.one.songbookId, 'target');
  assert.equal(manifest(a).deletedSongs?.one, undefined);
  assert.equal(manifest(a).deletedSongs?.unpublished, undefined);
  assert.deepEqual(b.data.state.conflicts, [
    {kind: 'deleted-book', songbookId: 'old', name: 'Archive.A', songs: ['unpublished'], setlists: []},
  ]);
  assert.equal(b.data.state.pending, true);
});
test('archive: recreation uses a new identity; an inactive device sees the new book without a name conflict', async () => {
  const a = await setup(),
    old = structuredClone(a.data),
    folder = manifest(a).books.old.folderId;
  remove(a);
  await run(a);
  a.change(d => {
    d.songbooks.push({id: 'replacement', name: 'Archive.A'});
    d.songs.push({
      ...song('two', 'replacement', '{t: New book}\nNew text'),
      origin: {kind: 'local', filename: 'New.cho', importedAt: ''},
    });
    d.personal.push({songId: 'two', version: 3, chorus: {}, capo: 4});
  });
  await run(a);
  assert.notEqual(manifest(a).books.replacement.folderId, folder);
  assert.equal(manifest(a).books.replacement.path, '/Songbooks/Archive.A');
  const b = stale(old),
    start = a.calls.length;
  await run(b, a.files);
  assert.equal(
    a.calls.slice(start).some(c => c[0] === 'deleteBatch' || c[0] === 'deleteFile'),
    false,
  );
  assert.deepEqual(b.data.songbooks.map(b => b.id).sort(), ['replacement', 'target']);
  assert.equal(b.data.songbooks.find(b => b.id === 'replacement').name, 'Archive.A');
  assert.deepEqual(b.data.songs.map(s => [s.id, s.songbookId]).sort(), [
    ['one', 'target'],
    ['two', 'replacement'],
  ]);
  assert.equal(b.data.state.conflicts.length, 0);
  assert.equal(manifest(a).deletedSongs?.one, undefined);
  assert.equal(b.data.state.pending, false);
});
test('archive: delete, transfer and recreate the same name offline completes within one manual synchronization', async () => {
  const f = await setup(),
    snapshot = structuredClone(f.data),
    old = manifest(f).books.old.folderId;
  remove(f);
  f.change(d => {
    d.songbooks.push({id: 'replacement', name: 'Archive.A'});
    d.songs.push({...song('two', 'replacement'), origin: {kind: 'local', filename: 'New.cho', importedAt: ''}});
    d.personal.push({songId: 'two', version: 3, chorus: {}});
  });
  await run(f);
  assert.equal(manifest(f).books.old.archive.done, true);
  assert.notEqual(manifest(f).books.replacement.folderId, old);
  assert.equal(manifest(f).songs.one.songbookId, 'target');
  assert.equal(manifest(f).songs.two.songbookId, 'replacement');
  assert.equal(f.data.state.pending, false);
  // An inactive device keeps the moved song and gets the replacement, without a name conflict or a deletion.
  const b = stale(snapshot),
    start = f.calls.length;
  await run(b, f.files);
  assert.deepEqual(b.data.songbooks.map(b => b.id).sort(), ['replacement', 'target']);
  assert.equal(b.data.songbooks.find(b => b.id === 'replacement').name, 'Archive.A');
  assert.deepEqual(b.data.songs.map(s => [s.id, s.songbookId]).sort(), [
    ['one', 'target'],
    ['two', 'replacement'],
  ]);
  assert.equal(b.data.personal.find(p => p.songId === 'one').capo, 3);
  assert.equal(b.data.state.conflicts.length, 0);
  assert.equal(b.data.state.pending, false);
  assert.equal(manifest(f).deletedSongs?.one, undefined);
  assert.equal(
    f.calls.slice(start).some(c => c[0] === 'deleteBatch' || c[0] === 'deleteFile'),
    false,
  );
});
test('archive: a lost reply recovers the same target without a second ID move', async () => {
  const f = await setup(),
    move = f.files.moveBatch;
  let lost = false,
    launches = 0;
  f.files.moveBatch = async entries => {
    const reply = await move(entries);
    if (entries.some(e => e.to.startsWith('/Deleted/'))) {
      launches++;
      if (!lost) {
        lost = true;
        throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost archive reply');
      }
    }
    return reply;
  };
  remove(f);
  await assert.rejects(run(f));
  const intent = structuredClone(manifest(f).books.old.archive);
  await run(f);
  assert.equal(launches, 1);
  assert.equal(manifest(f).books.old.archive.path, intent.path);
  assert.equal(manifest(f).books.old.archive.at, intent.at);
  assert.equal(manifest(f).books.old.archive.done, true);
  assert.equal(f.data.state.pending, false);
});
test('archive: two generations deleted in the same minute get readable numbering without changing the first archive', async t => {
  t.mock.timers.enable({apis: ['Date'], now: new Date(2026, 11, 20, 16, 30).getTime()});
  const f = await setup();
  remove(f);
  await run(f);
  const first = structuredClone(manifest(f).books.old.archive);
  assert.equal(first.path, '/Deleted/Archive.A 2026-12-20 1630');
  f.change(d => d.songbooks.push({id: 'second', name: 'Archive.A'}));
  await run(f);
  f.change(d => {
    d.songbooks = d.songbooks.filter(b => b.id !== 'second');
    d.journal.deletedBooks.second = {id: 'second', name: 'Archive.A', deleted: true};
  });
  await run(f);
  assert.equal(manifest(f).books.second.archive.path, first.path + ' (2)');
  assert.equal(manifest(f).books.old.archive.path, first.path);
  assert.equal([...f.entries.values()].filter(e => e.folder && /^\/Deleted\/[^/]+$/.test(e.path)).length, 2);
});
test('archive: many retired books share bounded folder moves, never per-file transfers or metadata lookups', async () => {
  const f = fixture();
  f.change(d => {
    d.songbooks = [
      {id: 'target', name: 'Target'},
      ...Array.from({length: 40}, (_, i) => ({id: 'b' + i, name: 'Book ' + i})),
    ];
    d.songs = [];
    d.personal = [];
  });
  await run(f);
  const start = f.calls.length;
  f.change(d => {
    for (const b of d.songbooks.filter(b => b.id !== 'target')) d.journal.deletedBooks[b.id] = {...b, deleted: true};
    d.songbooks = d.songbooks.filter(b => b.id === 'target');
  });
  await run(f);
  const calls = f.calls.slice(start);
  assert.deepEqual(
    calls.filter(c => c[0] === 'moveBatch').map(c => c[1]),
    [40],
  );
  assert.equal(calls.filter(c => c[0] === 'metadata').length, 0);
  assert.equal(Object.values(manifest(f).books).filter(b => b.archive?.done).length, 40);
});
test('archive: an async receipt survives a newer generation and resumes the same server job', async () => {
  const f = await setup(),
    move = f.files.moveBatch;
  let plan,
    launches = 0;
  f.files.moveBatch = async entries => {
    if (entries.some(e => e.archive)) {
      launches++;
      plan = structuredClone(entries);
      f.change(d => (d.personal[0].capo = 7));
      return {asyncJobId: 'archive-job'};
    }
    return move(entries);
  };
  remove(f);
  await assert.rejects(run(f));
  const at = manifest(f).books.old.archive.at;
  assert.equal(f.data.state.namespaceJob.jobId, 'archive-job');
  assert.equal(manifest(f).books.old.archive.done, undefined);
  f.files.checkMoveBatch = async id => {
    assert.equal(id, 'archive-job');
    return move(plan);
  };
  await run(f);
  assert.equal(launches, 1);
  assert.equal(manifest(f).books.old.archive.at, at);
  assert.equal(manifest(f).books.old.archive.done, true);
  assert.equal(f.data.personal[0].capo, 7);
  assert.equal(JSON.parse(f.entries.get('/.app/songs/one.json').text).data.capo, 7);
  assert.equal(f.data.state.pending, false);
});
test('archive: an unknown launch cannot replay or be overtaken before a late server effect', async () => {
  const a = await setup(),
    old = structuredClone(a.data),
    move = a.files.moveBatch;
  let plan,
    launches = 0;
  a.files.moveBatch = async entries => {
    if (entries.some(e => e.archive)) {
      launches++;
      plan = structuredClone(entries);
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'unknown launch');
    }
    return move(entries);
  };
  remove(a);
  await assert.rejects(run(a));
  const b = stale(old);
  assert.equal(a.data.state.namespaceJob.submitted, true);
  await assert.rejects(run(b, a.files), e => e.reason === 'remote');
  assert.equal(launches, 1);
  // #171 1: the folder still lies at its source, so the next run sends the archive move again, and the
  // late first server effect changes nothing.
  a.files.moveBatch = async entries => {
    if (entries.some(e => e.archive)) launches++;
    return move(entries);
  };
  await run(a);
  assert.equal(launches, 2);
  await move(plan);
  await run(a);
  await run(b, a.files);
  assert.equal(launches, 2);
  assert.equal(manifest(a).books.old.archive.done, true);
  assert.equal(b.data.state.pending, false);
});
test('archive: a late collision changes only its failed target and never repeats completed archives', async () => {
  const f = await setup();
  f.change(d => d.songbooks.push({id: 'other', name: 'Other'}));
  await run(f);
  const move = f.files.moveBatch,
    groups = [];
  let first = true;
  f.files.moveBatch = async entries => {
    if (!entries.some(e => e.archive)) return move(entries);
    groups.push(entries.length);
    if (first) {
      first = false;
      await f.files.folder(entries[1].to);
      const result = await move(entries.slice(0, 1));
      return {
        entries: [
          ...result.entries,
          {failure: {code: 'SYNC-006', stage: 'dropbox.move-batch', status: 200}, collision: true},
        ],
      };
    }
    return move(entries);
  };
  remove(f);
  f.change(d => {
    d.songbooks = d.songbooks.filter(b => b.id !== 'other');
    d.journal.deletedBooks.other = {id: 'other', name: 'Other', deleted: true};
  });
  await run(f);
  assert.deepEqual(groups, [2, 1]);
  assert.match(manifest(f).books.other.archive.path, / \(2\)$/);
  assert.equal(manifest(f).books.old.archive.done, true);
  assert.equal(manifest(f).books.other.archive.done, true);
  assert.equal(f.data.state.pending, false);
});
test('archive: moving its parent during an accepted job cannot adopt a replacement parent or replay', async () => {
  const f = await setup(),
    move = f.files.moveBatch;
  let shifted = false,
    launches = 0;
  f.files.moveBatch = async entries => {
    if (entries.some(e => e.archive)) {
      launches++;
      if (!shifted) {
        shifted = true;
        await f.files.move('/Deleted', '/Moved archive');
      }
    }
    return move(entries);
  };
  remove(f);
  await assert.rejects(run(f));
  await assert.rejects(run(f), e => e.info?.code === failureCodes.bookChanges && e.info.stage === 'sync.namespace');
  assert.equal(launches, 1);
  assert.equal(f.entries.has('/deleted'), false);
  assert.equal(manifest(f).books.old.archive.done, undefined);
  await f.files.move('/Moved archive', '/Deleted');
  await run(f);
  assert.equal(launches, 1);
  assert.equal(manifest(f).books.old.archive.done, true);
});
test('archive: an older complete index with unchanged historical leftovers still starts archiving', async () => {
  const f = await setup();
  remove(f);
  await run(f);
  const m = manifest(f),
    book = m.books.old;
  await f.files.move(book.folderId, '/Songbooks/Archive.A');
  delete book.archive;
  const file = await f.files.write('/.app/library.json', JSON.stringify(m), f.entries.get('/.app/library.json').rev),
    update = await f.files.changes();
  f.data.state.manifest = structuredClone(m);
  f.data.state.library = {id: file.id, rev: file.rev, value: structuredClone(m)};
  f.data.state.remote = {
    cursor: update.cursor,
    entries: Object.fromEntries(update.entries.map(e => [e.path.toLowerCase(), e])),
  };
  f.data.state.pending = false;
  delete f.data.state.archivePending;
  await run(f);
  assert.equal(manifest(f).books.old.archive.done, true);
  assert.equal(f.entries.has('/songbooks/archive.a'), false);
});
test('offline dependency: a replacement book can receive songs from a second deleted book before its name is free', async () => {
  const f = await setup();
  remove(f);
  f.change(d => {
    d.songbooks = [{id: 'replacement', name: 'Archive.A'}];
    d.songs[0].songbookId = 'replacement';
    d.journal.deletedBooks.target = {id: 'target', name: 'Target', deleted: true};
  });
  await run(f);
  assert.equal(f.data.state.pending, false);
  assert.equal(manifest(f).songs.one.songbookId, 'replacement');
  assert.equal(manifest(f).books.replacement.path, '/Songbooks/Archive.A');
  assert.equal(manifest(f).books.old.archive.done, true);
  assert.equal(manifest(f).books.target.archive.done, true);
  assert.equal(f.data.personal[0].capo, 3);
});
test('offline dependency: an existing target may take the deleted source book name before network return', async () => {
  const f = await setup();
  remove(f);
  f.change(d => (d.songbooks[0].name = 'Archive.A'));
  await run(f);
  assert.equal(f.data.state.pending, false);
  assert.equal(manifest(f).songs.one.songbookId, 'target');
  assert.equal(manifest(f).books.target.name, 'Archive.A');
  assert.equal(manifest(f).books.target.path, '/Songbooks/Archive.A');
  assert.equal(manifest(f).books.old.archive.done, true);
});
test('first-join recovery never binds a newly created replacement to the explicitly retired old identity', async () => {
  const f = fixture();
  f.change(d => {
    d.songbooks = [
      {id: 'old', name: 'Archive.A'},
      {id: 'target', name: 'Target'},
    ];
    d.songs = [song('one', 'old')];
    d.personal = [{songId: 'one', version: 3, chorus: {}, capo: 3}];
  });
  f.fail('/.app/library.json');
  await assert.rejects(run(f));
  assert.equal(f.data.state.joined, undefined);
  remove(f);
  f.change(d => {
    d.songbooks.push({id: 'replacement', name: 'Archive.A'});
    d.songs.push(song('two', 'replacement'));
    d.personal.push({songId: 'two', version: 3, chorus: {}});
  });
  await run(f);
  assert.equal(f.data.state.bindings?.books.replacement, undefined);
  assert.equal(manifest(f).songs.one.songbookId, 'target');
  assert.equal(manifest(f).songs.two.songbookId, 'replacement');
  assert.notEqual(manifest(f).books.old.folderId, manifest(f).books.replacement.folderId);
  assert.equal(f.data.state.pending, false);
});
test('temporary folder conflict cannot adopt or move a foreign folder as the replacement identity', async () => {
  const f = await setup(),
    create = f.files.createFoldersBatch;
  let foreign,
    collision = false;
  f.files.createFoldersBatch = async entries => {
    if (!collision && entries.some(e => e.temporary)) {
      collision = true;
      const results = [];
      for (const entry of entries)
        if (entry.temporary) {
          foreign = await f.files.folder(entry.path);
          await f.files.folder(entry.path + '/Private');
          await f.files.write(entry.path + '/Private/foreign.cho', '{t: Foreign content}', null);
          results.push({failure: {code: 'SYNC-006', stage: 'dropbox.folders-batch', status: 200}, collision: true});
        } else results.push((await create([entry])).entries[0]);
      return {entries: results};
    }
    return create(entries);
  };
  remove(f);
  f.change(d => d.songbooks.push({id: 'replacement', name: 'Archive.A'}));
  await run(f);
  assert.notEqual(manifest(f).books.replacement.folderId, foreign.id);
  assert.ok([...f.entries.values()].some(e => e.id === foreign.id && e.path === foreign.path));
  assert.ok(Object.values(manifest(f).songs).every(link => link.songbookId !== 'replacement'));
});
test('unknown temporary-folder creation retires its path before retrying; a foreign folder is never adopted', async () => {
  const f = await setup(),
    create = f.files.createFoldersBatch;
  let foreign;
  f.files.createFoldersBatch = async entries => {
    const temporary = entries.find(e => e.temporary);
    if (temporary && !foreign) {
      foreign = await f.files.folder(temporary.path);
      await f.files.folder(temporary.path + '/Private');
      await f.files.write(temporary.path + '/Private/foreign.cho', '{t: Foreign content}', null);
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'unknown create launch');
    }
    return create(entries);
  };
  remove(f);
  f.change(d => d.songbooks.push({id: 'replacement', name: 'Archive.A'}));
  await assert.rejects(run(f));
  await run(f);
  assert.equal(f.data.state.namespaceJob, undefined);
  assert.ok([...f.entries.values()].some(e => e.id === foreign.id && e.path === foreign.path));
  assert.notEqual(manifest(f).books.replacement.folderId, foreign.id);
  assert.ok(Object.values(manifest(f).books).some(b => b.deleted && !b.folderId && b.path === foreign.path));
  assert.ok(Object.values(manifest(f).songs).every(s => s.origin.filename !== 'foreign.cho'));
  assert.equal(f.data.state.pending, false);
});
test('a temporary folder at the expected path is insufficient proof after a status error', async () => {
  const f = await setup(),
    create = f.files.createFoldersBatch;
  let foreign,
    launches = 0;
  f.files.createFoldersBatch = async entries => {
    const temporary = entries.find(entry => entry.temporary);
    if (!temporary) return create(entries);
    launches++;
    foreign = await f.files.folder(temporary.path);
    return {asyncJobId: 'pending-temporary'};
  };
  f.files.checkCreateFoldersBatch = async id => {
    assert.equal(id, 'pending-temporary');
    throw new BatchStatusUnconfirmed(
      {code: failureCodes.changed, stage: 'dropbox.folders-batch', status: 409},
      'status unavailable',
    );
  };
  remove(f);
  f.change(d => d.songbooks.push({id: 'replacement', name: 'Archive.A'}));
  await assert.rejects(
    run(f),
    error => error.info?.code === failureCodes.changed && error.info.stage === 'sync.namespace' && !error.info.signal,
  );
  await assert.rejects(
    run(f),
    error => error.info?.code === failureCodes.changed && error.info.stage === 'sync.namespace' && !error.info.signal,
  );
  assert.equal(launches, 1);
  assert.equal(f.data.state.namespaceJob.jobId, 'pending-temporary');
  assert.ok(JSON.parse(f.entries.get('/.app/mutation.json').text).owner);
  assert.notEqual(manifest(f).books.replacement?.folderId, foreign.id);
  assert.equal(f.entries.get(foreign.path.toLowerCase()).id, foreign.id);
});
test('retired temporary paths survive a late create effect and never become books on an inactive client', async () => {
  const f = await setup(),
    before = structuredClone(f.data),
    create = f.files.createFoldersBatch;
  let plan;
  f.files.createFoldersBatch = async entries => {
    if (!plan && entries.some(e => e.temporary)) {
      plan = structuredClone(entries);
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'delayed temporary create');
    }
    return create(entries);
  };
  remove(f);
  f.change(d => d.songbooks.push({id: 'replacement', name: 'Archive.A'}));
  await assert.rejects(run(f));
  const other = stale(before);
  other.change(d => (d.personal[0].capo = 7));
  await assert.rejects(run(other, f.files), e => e.reason === 'remote');
  await run(f);
  const replacement = structuredClone(manifest(f).books.replacement);
  assert.equal(f.entries.has(plan[0].path.toLowerCase()), false);
  await create(plan);
  await f.files.folder(plan[0].path + '/Private');
  await f.files.write(plan[0].path + '/Private/late.cho', '{t: Late unrelated file}', null);
  await run(other, f.files);
  assert.deepEqual(other.data.songbooks.map(b => b.id).sort(), ['replacement', 'target']);
  assert.equal(manifest(f).books.replacement.folderId, replacement.folderId);
  assert.equal(other.data.songs.length, 1);
  assert.equal(other.data.state.pending, false);
  const start = f.calls.length;
  await run(other, f.files);
  assert.deepEqual(f.calls.slice(start), [['changes']]);
});
for (const changed of [false, true])
  test(`temporary path retirement is durable across ${changed ? 'a newer generation' : 'a lost manifest reply'}`, async () => {
    const f = await setup(),
      create = f.files.createFoldersBatch,
      write = f.files.write;
    let plan,
      interrupted = false;
    f.files.createFoldersBatch = async entries => {
      if (!plan && entries.some(e => e.temporary)) {
        plan = structuredClone(entries);
        throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost create');
      }
      return create(entries);
    };
    remove(f);
    f.change(d => d.songbooks.push({id: 'replacement', name: 'Archive.A'}));
    await assert.rejects(run(f));
    f.files.write = async (path, text, rev) => {
      const result = await write(path, text, rev);
      if (
        !interrupted &&
        path === '/.app/library.json' &&
        Object.values(JSON.parse(text).books).some(b => b.deleted && !b.folderId && b.path === plan[0].path)
      ) {
        interrupted = true;
        if (changed) f.change(d => (d.personal[0].capo = 9));
        else
          throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost path retirement receipt');
      }
      return result;
    };
    await assert.rejects(run(f));
    assert.equal(interrupted, true);
    assert.equal(f.data.state.namespaceJob.submitted, true);
    assert.ok(Object.values(manifest(f).books).some(b => b.deleted && b.path === plan[0].path));
    await run(f);
    await create(plan);
    await run(f);
    assert.equal(Object.values(manifest(f).books).filter(b => b.deleted && b.path === plan[0].path).length, 1);
    assert.equal(manifest(f).books.replacement.path, '/Songbooks/Archive.A');
    assert.equal(f.data.state.pending, false);
    if (changed) assert.equal(f.data.personal[0].capo, 9);
  });
test('archive timestamp and target survive a failed intent publication before any server effect', async t => {
  t.mock.timers.enable({apis: ['Date'], now: new Date(2026, 11, 20, 16, 30).getTime()});
  const f = await setup(),
    write = f.files.write;
  let failed = false,
    first;
  f.files.write = async (path, text, rev) => {
    if (path === '/.app/library.json') {
      const intent = JSON.parse(text).books.old?.archive;
      if (intent && !intent.done && !failed) {
        failed = true;
        first = structuredClone(intent);
        throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'unsent intent publication');
      }
    }
    return write(path, text, rev);
  };
  remove(f);
  await assert.rejects(run(f));
  assert.equal(manifest(f).books.old.archive, undefined);
  assert.equal(f.data.state.archiveIntents.old.at, first.at);
  t.mock.timers.tick(120000);
  await run(f);
  assert.equal(manifest(f).books.old.archive.at, first.at);
  assert.equal(manifest(f).books.old.archive.path, first.path);
  assert.equal(manifest(f).books.old.archive.done, true);
});
test('a postponed content conflict cannot adopt the provisional folder name as the replacement name', async () => {
  const f = await setup(),
    link = manifest(f).songs.one,
    current = f.entries.get(link.path.toLowerCase());
  await f.files.write(current.path, '{t: Server edit}\nRemote words', current.rev);
  f.change(d => (d.songs[0].original += '\nLocal words'));
  remove(f);
  f.change(d => {
    d.songbooks.push({id: 'replacement', name: 'Archive.A'});
    d.songs.push({...song('two', 'replacement'), origin: {kind: 'local', filename: 'New.cho', importedAt: ''}});
    d.personal.push({songId: 'two', version: 3, chorus: {}});
  });
  await run(f);
  assert.equal(f.data.state.conflicts.length, 1);
  assert.equal(f.data.state.archivePending, true);
  assert.equal(f.data.songbooks.find(b => b.id === 'replacement').name, 'Archive.A');
  const conflict = structuredClone(f.data.state.conflicts[0]);
  for (let i = 0; i < 5; i++)
    try {
      await f.run(true, {conflict, choice: 'dropbox'});
      break;
    } catch (e) {
      if (!(e instanceof RetrySync) || i === 4) throw e;
    }
  assert.equal(f.data.state.pending, false);
  assert.equal(f.data.state.conflicts.length, 0);
  assert.equal(manifest(f).books.replacement.name, 'Archive.A');
  assert.equal(manifest(f).books.replacement.path, '/Songbooks/Archive.A');
  assert.equal(manifest(f).books.old.archive.done, true);
  assert.equal(manifest(f).songs.one.songbookId, 'target');
  assert.equal(manifest(f).songs.two.songbookId, 'replacement');
  assert.equal(f.data.songbooks.find(b => b.id === 'replacement').name, 'Archive.A');
});

// #168 9: setlistekoblinger regnes som sangkoblinger når bokmappen arkiveres.
function archiveWorld(setlists, conflicts = []) {
  const entries = [
    {id: 'id:band', path: '/Songbooks/Band', folder: true},
    {id: 'id:band-private', path: '/Songbooks/Band/Private', folder: true},
    {id: 'id:file', path: '/Songbooks/Band/Private/Øving.setlist', rev: 'r1'},
    {id: 'id:std', path: '/Songbooks/Standard', folder: true},
    {id: 'id:root', path: '/Deleted', folder: true},
  ];
  const manifest = {
    version: 1,
    books: {
      band: {id: 'band', name: 'Band', deleted: true, folderId: 'id:band', path: '/Songbooks/Band'},
      standard: {id: 'standard', name: 'Standard', folderId: 'id:std', path: '/Songbooks/Standard'},
    },
    songs: {},
    ...(setlists ? {setlists} : {}),
  };
  const find = path => entries.find(entry => entry.id === path || entry.path.toLowerCase() === path.toLowerCase());
  const moves = [];
  const hooks = {
    check: async () => {},
    save: async () => {},
    publish: async () => {},
    find,
    move: async batch => {
      moves.push(batch);
      for (const entry of batch) {
        const from = find(entry.fileId).path;
        for (const item of entries)
          if (item.path === from || item.path.startsWith(from + '/'))
            item.path = entry.to + item.path.slice(from.length);
      }
    },
  };
  const files = {folder: async () => ({id: 'id:root', path: '/Deleted'})};
  return {manifest, moves, find, archive: () => archiveBooks(manifest, files, {conflicts}, hooks)};
}
const bandLink = (fields = {}) => ({
  sl: {id: 'sl', songbookId: 'band', fileId: 'id:file', path: '/Songbooks/Band/Private/Øving.setlist', ...fields},
});

test('#168 9: a songbook folder is not archived while a setlist link points to the book or has its file in the folder', async () => {
  for (const setlists of [bandLink(), bandLink({songbookId: 'standard'})]) {
    const w = archiveWorld(setlists);
    await assert.rejects(w.archive(), RetrySync);
    assert.deepEqual(w.moves, []);
    assert.equal(w.find('id:file').path, '/Songbooks/Band/Private/Øving.setlist');
  }
});

test('#168 9: a setlist file without a link does not hold the archiving back, and follows the folder to the archive', async () => {
  const w = archiveWorld();
  await w.archive();
  assert.equal(w.moves.length, 1);
  assert.equal(w.manifest.books.band.archive.done, true);
  assert.equal(w.find('id:file').path, `${w.manifest.books.band.archive.path}/Private/Øving.setlist`);
});

// #169: innhold i en slettet sangbok følger gjeldende målbok. Oppskriftene S1 og S2 i #171.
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
/** A with the songbooks Standard and Band, and B connected to the same Dropbox. */
async function devices(extra = []) {
  const a = fixture();
  a.change(d => d.songbooks.push({id: 'band', name: 'Band'}, ...extra));
  await settle(a);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  await settle(b, a);
  return {a, b};
}
const newSong = book => ({
  ...song('b-two', book, '{t: To}\n[C]To'),
  origin: {kind: 'local', filename: 'to.txt', importedAt: '2026-01-02'},
});
/**
 * A deletes Band as the dialog does, with Standard as the stored target (#161). Without `stored`, the
 * deletion is journaled as before #161, without a target.
 */
const deleteBandOn = (a, stored = true) =>
  a.change(d => {
    d.songbooks = d.songbooks.filter(x => x.id !== 'band');
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true, ...(stored ? {target: 'standard'} : {})};
  });
const bookOf = (f, name) => f.data.songbooks.find(book => book.name === name)?.id;

test('#169 1: a song B uploaded in a songbook A deletes follows the stored target, with the same file', async () => {
  const {a, b} = await devices();
  b.change(d => d.songs.push(newSong(bookOf(b, 'Band'))));
  await settle(b, a, false);
  const uploaded = manifest(a).songs['b-two'];
  assert.ok(uploaded?.fileId);
  deleteBandOn(a);
  const state = await settle(a);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  const link = manifest(a).songs['b-two'];
  assert.equal(link.songbookId, 'standard');
  const file = [...a.entries.values()].find(entry => entry.id === uploaded.fileId);
  assert.match(file.path, /^\/Songbooks\/Standard\/Private\/[^/]+\.cho$/);
  assert.equal(link.fileId, uploaded.fileId);
  assert.equal(manifest(a).books.band.archive?.done, true);
  await settle(b, a);
  assert.equal(b.data.songs.find(x => x.id === 'b-two').songbookId, bookOf(b, 'Standard'));
});

test('#169 3: a song B adds in a songbook A has deleted follows the stored target and is never deleted', async () => {
  const {a, b} = await devices();
  deleteBandOn(a);
  await settle(a);
  b.change(d => d.songs.push(newSong(bookOf(b, 'Band'))));
  await settle(b, a, false);
  assert.ok(b.data.songs.some(x => x.id === 'b-two'));
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  assert.equal(b.data.songs.find(x => x.id === 'b-two').songbookId, bookOf(b, 'Standard'));
  const link = manifest(a).songs['b-two'];
  assert.equal(link.songbookId, 'standard');
  const file = [...a.entries.values()].find(entry => entry.id === link.fileId);
  assert.match(file.path, /^\/Songbooks\/Standard\/Private\/[^/]+\.cho$/);
  assert.equal(manifest(a).deletedSongs?.['b-two'], undefined);
});

// #173: innhold i en slettet sangbok uten gjeldende målbok venter i én post per sangbok.
const newSetlist = book => ({id: 'b-list', name: 'Fra B', createdAt: 1, songbookId: book, items: []});
const posts = state => state.conflicts.filter(conflict => conflict.kind === 'deleted-book');
const fileOf = (f, id) => [...f.entries.values()].find(entry => entry.id === id);
/** B has uploaded a song and a setlist in Band that A does not know (situation 1). */
async function uploadedInBand() {
  const {a, b} = await devices();
  b.change(d => {
    d.songs.push(newSong(bookOf(b, 'Band')));
    d.setlists.push(newSetlist(bookOf(b, 'Band')));
  });
  await settle(b, a, false);
  const before = manifest(a);
  assert.ok(before.songs['b-two']?.fileId && before.setlists['b-list']?.fileId);
  return {a, b, song: before.songs['b-two'], setlist: before.setlists['b-list']};
}

test('#173 1: content B uploaded in a songbook A deletes without a target waits in one post, without error or deletion', async () => {
  const {a, song, setlist} = await uploadedInBand();
  deleteBandOn(a, false);
  for (let i = 0; i < 3; i++) {
    // No RetrySync reaches out of the run.
    const state = await syncOn(a, a);
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, true);
    const library = manifest(a);
    assert.equal(library.books.band.deleted, true);
    assert.deepEqual(library.songs['b-two'], song);
    assert.deepEqual(library.setlists['b-list'], setlist);
    assert.equal(fileOf(a, song.fileId).path, song.path);
    assert.equal(fileOf(a, setlist.fileId).path, setlist.path);
    assert.equal(library.deletedSongs?.['b-two'], undefined);
    assert.equal(library.deletedSetlists?.['b-list'], undefined);
    assert.deepEqual(posts(state), [
      {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: ['b-two'], setlists: ['b-list']},
    ]);
    assert.equal(state.conflicts.length, 1);
    assert.equal(a.entries.get('/songbooks/band')?.folder, true);
  }
});

/** A has deleted Band without a target and synced; B adds a song and a setlist in Band (situation 2). */
async function addedInDeletedBand() {
  const {a, b} = await devices();
  deleteBandOn(a, false);
  await settle(a);
  b.change(d => {
    d.songs.push(newSong(bookOf(b, 'Band')));
    d.setlists.push(newSetlist(bookOf(b, 'Band')));
  });
  return {a, b, song: structuredClone(newSong(bookOf(b, 'Band'))), setlist: newSetlist(bookOf(b, 'Band'))};
}

test('#173 3: content B adds in a songbook A has deleted without a target waits in one post, and nothing is lost', async () => {
  const {a, b, song, setlist} = await addedInDeletedBand();
  for (const manual of [false, true]) {
    const state = await settle(b, a, manual);
    assert.equal(state.failure, undefined);
    assert.deepEqual(
      b.data.songs.find(x => x.id === 'b-two'),
      song,
    );
    assert.deepEqual(
      b.data.setlists.find(x => x.id === 'b-list'),
      setlist,
    );
    const library = manifest(a);
    assert.equal(library.songs['b-two'], undefined);
    assert.equal(library.setlists?.['b-list'], undefined);
    assert.equal(library.deletedSongs?.['b-two'], undefined);
    assert.equal(library.deletedSetlists?.['b-list'], undefined);
    assert.ok(![...a.entries.values()].some(entry => entry.text?.includes('{t: To}') || entry.text?.includes('Fra B')));
    assert.deepEqual(state.conflicts, [
      {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: ['b-two'], setlists: ['b-list']},
    ]);
  }
});

test('#173 4: the songbook stays on the device that has content waiting in it; a device without removes it', async () => {
  const {a, b} = await devices();
  const c = fixture();
  await settle(c, a);
  assert.ok(bookOf(c, 'Band'));
  deleteBandOn(a, false);
  await settle(a);
  b.change(d => {
    d.songs.push(newSong(bookOf(b, 'Band')));
    d.setlists.push(newSetlist(bookOf(b, 'Band')));
  });
  await settle(b, a);
  const band = bookOf(b, 'Band');
  assert.ok(band);
  assert.equal(b.data.songs.find(x => x.id === 'b-two').songbookId, band);
  assert.equal(b.data.setlists.find(x => x.id === 'b-list').songbookId, band);
  await settle(c, a);
  assert.equal(bookOf(c, 'Band'), undefined);
  assert.deepEqual(c.data.state.conflicts, []);
});

const editSong = (f, id, text) =>
  f.change(d => {
    const item = d.songs.find(x => x.id === id);
    item.original = text;
  });
const songText = (f, id) => fileOf(f, manifest(f).songs[id].fileId).text;
/** As devices(), with a second song in Standard that both devices have: 'one' and 'three'. */
async function twoSongs() {
  const {a, b} = await devices();
  a.change(d =>
    d.songs.push({
      ...song('three', 'standard', '{t: Tre}\n[C]Tre'),
      origin: {kind: 'local', filename: 'tre.txt', importedAt: '2026-01-03'},
    }),
  );
  await settle(a);
  await settle(b, a);
  assert.ok(b.data.songs.some(x => x.id === 'three'));
  return {a, b};
}

test('#173 5: in situation 1, everything else syncs: a local change is uploaded and a change from B is fetched', async () => {
  const {a, b} = await twoSongs();
  b.change(d => {
    d.songs.push(newSong(bookOf(b, 'Band')));
    d.setlists.push(newSetlist(bookOf(b, 'Band')));
  });
  editSong(b, 'three', '{t: Tre}\n[C]Endret på B');
  await settle(b, a, false);
  assert.equal(songText(a, 'three'), '{t: Tre}\n[C]Endret på B');
  deleteBandOn(a, false);
  editSong(a, 'one', '{t: En sang}\n[C]Endret på A');
  const state = await syncOn(a, a);
  assert.equal(posts(state).length, 1);
  assert.equal(songText(a, 'one'), '{t: En sang}\n[C]Endret på A');
  assert.equal(a.data.songs.find(x => x.id === 'three').original, '{t: Tre}\n[C]Endret på B');
});

test('#173 5: in situation 2, everything else syncs: a local change is uploaded and a change from A is fetched', async () => {
  const {a, b} = await twoSongs();
  deleteBandOn(a, false);
  await settle(a);
  b.change(d => {
    d.songs.push(newSong(bookOf(b, 'Band')));
    d.setlists.push(newSetlist(bookOf(b, 'Band')));
  });
  editSong(a, 'three', '{t: Tre}\n[C]Endret på A');
  await settle(a);
  // B's own song is the cloud song 'one' (joined at first connection).
  editSong(b, 'b-one', '{t: En sang}\n[C]Endret på B');
  const automatic = await settle(b, a, false);
  assert.equal(posts(automatic).length, 1);
  assert.equal(songText(a, 'one'), '{t: En sang}\n[C]Endret på B');
  const state = await settle(b, a);
  assert.equal(posts(state).length, 1);
  assert.equal(b.data.songs.find(x => x.id === 'three').original, '{t: Tre}\n[C]Endret på A');
});

test('#173 6: more content in the deleted songbook joins the open post, which stays one post', async () => {
  const {a, b} = await addedInDeletedBand();
  await settle(b, a);
  b.change(d => {
    d.songs.push({
      ...song('b-four', bookOf(b, 'Band'), '{t: Fire}\n[C]Fire'),
      origin: {kind: 'local', filename: 'fire.txt', importedAt: '2026-01-04'},
    });
    d.setlists.push({...newSetlist(bookOf(b, 'Band')), id: 'b-list2', name: 'Fra B 2'});
  });
  for (const manual of [false, true]) {
    const state = await settle(b, a, manual);
    assert.deepEqual(posts(state), [
      {
        kind: 'deleted-book',
        songbookId: 'band',
        name: 'Band',
        songs: ['b-four', 'b-two'],
        setlists: ['b-list', 'b-list2'],
      },
    ]);
  }
});

test('#173 6: when all the content is deleted by hand in Dropbox, the post is gone and the folder is archived', async () => {
  const {a, song, setlist} = await uploadedInBand();
  deleteBandOn(a, false);
  assert.equal(posts(await syncOn(a, a)).length, 1);
  for (const id of [song.fileId, setlist.fileId]) a.entries.delete(fileOf(a, id).path.toLowerCase());
  const state = await settle(a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(state.conflicts, []);
  assert.equal(manifest(a).books.band.archive?.done, true);
  assert.equal(a.entries.get('/songbooks/band'), undefined);
});

/** Another device stores a target on the deleted Band in the library, as the answer in #170 will. */
async function storeTarget(f, target) {
  const file = await f.files.read('/.app/library.json'),
    library = JSON.parse(file.text);
  library.books.band.target = target;
  await f.files.write('/.app/library.json', JSON.stringify(library), file.rev);
}

test('#173 7: a target stored by another device resolves the post: the content follows it, and the folder is archived', async () => {
  const {a, song, setlist} = await uploadedInBand();
  deleteBandOn(a, false);
  assert.equal(posts(await syncOn(a, a)).length, 1);
  await storeTarget(a, 'standard');
  const state = await settle(a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(state.conflicts, []);
  const library = manifest(a);
  assert.equal(library.songs['b-two'].songbookId, 'standard');
  assert.equal(library.songs['b-two'].fileId, song.fileId);
  assert.match(fileOf(a, song.fileId).path, /^\/Songbooks\/Standard\/Private\/[^/]+\.cho$/);
  assert.equal(library.setlists['b-list'].songbookId, 'standard');
  assert.equal(library.setlists['b-list'].fileId, setlist.fileId);
  assert.equal(fileOf(a, setlist.fileId).path, '/Songbooks/Standard/Private/Fra B.setlist');
  assert.equal(library.books.band.archive?.done, true);
});

test('#173 7: the target stored first in the library applies over a later one from this device', () => {
  const sides = deletedBand('standard');
  sides.remote.books.gamma = {id: 'gamma', name: 'Gamma', path: '/Songbooks/Gamma'};
  sides.local.books.gamma = structuredClone(sides.remote.books.gamma);
  sides.local.books.band = {...sides.local.books.band, deleted: true, target: 'gamma'};
  sides.remote.songs = {two: structuredClone(bandSong)};
  const merged = mergeManifest(sides.base, sides.local, sides.remote);
  assert.equal(merged.books.band.target, 'standard');
  assert.equal(merged.songs.two.songbookId, 'standard');
});

test('#173 8: a songbook folder deleted by hand: content never uploaded waits in one post, uploaded content is removed', async () => {
  const {a, b} = await devices();
  b.change(d => {
    d.songs.push({
      ...song('b-up', bookOf(b, 'Band'), '{t: Oppe}\n[C]Oppe'),
      origin: {kind: 'local', filename: 'oppe.txt', importedAt: '2026-01-05'},
    });
    d.setlists.push({...newSetlist(bookOf(b, 'Band')), id: 'b-uplist', name: 'Oppe'});
  });
  await settle(b, a, false);
  assert.ok(manifest(a).songs['b-up'] && manifest(a).setlists['b-uplist']);
  await settle(a);
  b.change(d => {
    d.songs.push(newSong(bookOf(b, 'Band')));
    d.setlists.push(newSetlist(bookOf(b, 'Band')));
  });
  const {song: local, setlist} = {song: newSong(bookOf(b, 'Band')), setlist: newSetlist(bookOf(b, 'Band'))};
  for (const key of [...a.entries.keys()])
    if (key === '/songbooks/band' || key.startsWith('/songbooks/band/')) a.entries.delete(key);
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  const band = bookOf(b, 'Band');
  assert.ok(band);
  assert.deepEqual(
    b.data.songs.find(x => x.id === 'b-two'),
    local,
  );
  assert.deepEqual(
    b.data.setlists.find(x => x.id === 'b-list'),
    setlist,
  );
  assert.deepEqual(posts(state), [
    {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: ['b-two'], setlists: ['b-list']},
  ]);
  const library = manifest(a);
  assert.equal(library.books.band.deleted, true);
  assert.equal(library.deletedSongs?.['b-two'], undefined);
  assert.equal(library.deletedSetlists?.['b-list'], undefined);
  // What was uploaded is gone with its file (rule 3).
  assert.ok(library.deletedSongs['b-up']);
  assert.ok(library.deletedSetlists['b-uplist']);
  assert.ok(!b.data.songs.some(x => x.id === 'b-up'));
  assert.ok(!b.data.setlists.some(x => x.id === 'b-uplist'));
  // A, without such content, removes the songbook.
  await settle(a);
  assert.equal(bookOf(a, 'Band'), undefined);
  assert.ok(!a.data.songs.some(x => x.id === 'b-up'));
});

for (const [kind, add] of [
  [
    'a song',
    (b, book) =>
      b.change(d =>
        d.songs.push({
          ...song('b-four', book, '{t: Fire}\n[C]Fire'),
          origin: {kind: 'local', filename: 'fire.txt', importedAt: '2026-01-04'},
        }),
      ),
  ],
  ['a setlist', (b, book) => b.change(d => d.setlists.push({...newSetlist(book), id: 'b-list2', name: 'Fra B 2'}))],
])
  test(`#173 6: ${kind} alone added to the deleted songbook joins the open post at the next automatic run`, async () => {
    const {a, b} = await addedInDeletedBand();
    await settle(b, a);
    add(b, bookOf(b, 'Band'));
    const [post] = posts(await settle(b, a, false));
    assert.deepEqual(
      kind === 'a song' ? post.songs : post.setlists,
      kind === 'a song' ? ['b-four', 'b-two'] : ['b-list', 'b-list2'],
    );
  });

// Setlistenes motstykke til «#173 6: a song alone added …»: postens ID-er er sortert likt for begge filtyper,
// også når elementet som kommer til, har en ID som står foran den som alt er i posten.
test('#173 6: a setlist added to the deleted songbook with an ID before the one in the post is sorted into the post, as a song', async () => {
  const {a, b} = await addedInDeletedBand();
  await settle(b, a);
  b.change(d => d.setlists.push({...newSetlist(bookOf(b, 'Band')), id: 'a-list', name: 'Fra B 2'}));
  const [post] = posts(await settle(b, a, false));
  assert.deepEqual(post.setlists, ['a-list', 'b-list']);
});

test('#173: a song file renamed by hand in the deleted songbook keeps its link, with the new path', async () => {
  const {a, song} = await uploadedInBand();
  deleteBandOn(a, false);
  await syncOn(a, a);
  const path = '/Songbooks/Band/Private/omdøpt.cho';
  await a.files.move(song.path, path);
  const state = await syncOn(a, a);
  assert.deepEqual(manifest(a).songs['b-two'], {...song, path});
  assert.deepEqual(posts(state)[0].songs, ['b-two']);
});

test('#173 11: archiving gives a new attempt while a song link to the book is not in its open post', async () => {
  const post = {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: [], setlists: ['sl']};
  const w = archiveWorld(bandLink(), [post]);
  w.manifest.songs.two = structuredClone(bandSong);
  await assert.rejects(w.archive(), RetrySync);
  assert.deepEqual(w.moves, []);
});

// #169 7: flettingen gir en sangkobling i en slettet sangbok gjeldende målbok, og stopper bare uten.
function deletedBand(target) {
  const library = () => {
    const value = emptyManifest();
    value.books.standard = {id: 'standard', name: 'Standard', path: '/Songbooks/Standard'};
    value.books.band = {id: 'band', name: 'Band', path: '/Songbooks/Band'};
    return value;
  };
  const sides = {base: library(), local: library(), remote: library()};
  sides.remote.books.band = {...sides.remote.books.band, deleted: true, ...(target ? {target} : {})};
  return sides;
}
const bandSong = {
  id: 'two',
  songbookId: 'band',
  origin: {kind: 'local', filename: 'to.txt', importedAt: ''},
  path: '/Songbooks/Band/Private/to.cho',
  fileId: 'id:two',
};
for (const side of ['remote', 'local'])
  test(`#169 7: a song link (${side}) in a deleted songbook with a current target gets the target, and the merge does not stop`, () => {
    const sides = deletedBand('standard');
    sides[side].songs = {two: structuredClone(bandSong)};
    const merged = mergeManifest(sides.base, sides.local, sides.remote);
    assert.equal(merged.songs.two.songbookId, 'standard');
    assert.equal(merged.songs.two.fileId, 'id:two');
  });

test('#173 11: a song link in a deleted songbook without a current target keeps the book, and the merge does not stop', () => {
  for (const target of [undefined, 'finnes-ikke']) {
    const sides = deletedBand(target);
    sides.remote.songs = {two: structuredClone(bandSong)};
    const merged = mergeManifest(sides.base, sides.local, sides.remote);
    assert.deepEqual(merged.songs.two, bandSong);
  }
});

test('#173 11: a local song link in a deleted songbook without a current target is kept with that book', () => {
  for (const target of [undefined, 'finnes-ikke']) {
    const sides = deletedBand(target);
    sides.local.songs = {two: structuredClone(bandSong)};
    const merged = mergeManifest(sides.base, sides.local, sides.remote);
    assert.deepEqual(merged.songs.two, bandSong);
  }
});

test('#173 11: archiving waits without a new attempt while the links to the book are content in its open post', async () => {
  const post = {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: [], setlists: ['sl']};
  const w = archiveWorld(bandLink(), [post]);
  await w.archive();
  assert.deepEqual(w.moves, []);
  assert.equal(w.manifest.books.band.archive, undefined);
  assert.equal(w.find('id:file').path, '/Songbooks/Band/Private/Øving.setlist');
  // A link the post does not name still gives a new attempt.
  const other = archiveWorld(bandLink(), [{...post, setlists: ['annen']}]);
  await assert.rejects(other.archive(), RetrySync);
});

test('#173 11: inspectRemovals gives no deletion mark because the songbook is deleted, without a file or a remote index', async () => {
  for (const index of ['folder', 'none']) {
    const remote = emptyManifest();
    remote.books.band = {id: 'band', name: 'Band', path: '/Songbooks/Band', deleted: true};
    remote.songs.two = structuredClone(bandSong);
    const folder = {id: bandSong.fileId, path: bandSong.path, folder: true};
    const s = {
      state: {
        held: {},
        manifest: emptyManifest(),
        folders: {},
        reservations: {},
        uploads: {},
        ...(index === 'folder' ? {remote: {entries: {}}} : {}),
      },
      step: work => work(),
      files: {locateFolder: async () => null},
      index: {find: path => (path === folder.id || path === folder.path ? folder : undefined)},
      snapshot: {songs: [], setlists: []},
      uploads: {discardMany: async () => new Set()},
    };
    await inspectRemovals(s, remote);
    assert.equal(remote.deletedSongs?.two, undefined, index);
    assert.deepEqual(remote.songs.two, bandSong, index);
  }
});

test('#169 7: a local song link in a deleted songbook keeps the book Dropbox gives it, also when that is not the target', () => {
  const sides = deletedBand('standard');
  sides.remote.books.gamma = {id: 'gamma', name: 'Gamma', path: '/Songbooks/Gamma'};
  for (const side of ['base', 'local']) sides[side].songs = {two: structuredClone(bandSong)};
  sides.remote.songs = {
    two: {...structuredClone(bandSong), songbookId: 'gamma', path: '/Songbooks/Gamma/Private/to.cho'},
  };
  assert.equal(mergeManifest(sides.base, sides.local, sides.remote).songs.two.songbookId, 'gamma');
});

test('#169 7: a song A moved to Gamma before deleting Band with Standard as target stays in Gamma on B', async () => {
  const {a, b} = await devices([{id: 'gamma', name: 'Gamma'}]);
  b.change(d => d.songs.push(newSong(bookOf(b, 'Band'))));
  await settle(b, a, false);
  await settle(a);
  a.change(d => (d.songs.find(x => x.id === 'b-two').songbookId = 'gamma'));
  await settle(a);
  deleteBandOn(a);
  await settle(a);
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  assert.equal(b.data.songs.find(x => x.id === 'b-two').songbookId, bookOf(b, 'Gamma'));
  assert.equal(manifest(a).songs['b-two'].songbookId, 'gamma');
});

// Brudd-prøve for trinn 19 (#178): sangen alene, som setlisten i «#168 13a».
test('F1 trinn 19: an automatic run on the device that deleted the songbook holds it back while a song there is not fetched, until Synkroniser', async () => {
  const {a, b} = await devices();
  b.change(d => d.songs.push(newSong(bookOf(b, 'Band'))));
  await settle(b, a, false);
  const song = manifest(a).songs['b-two'];
  assert.ok(song?.fileId);
  deleteBandOn(a);
  const automatic = await settle(a, a, false);
  assert.equal(automatic.failure, undefined);
  assert.equal(automatic.pending, true);
  assert.equal(manifest(a).books.band.deleted, undefined);
  assert.deepEqual(manifest(a).songs['b-two'], song);
  const state = await settle(a);
  assert.equal(state.failure, undefined);
  assert.equal(manifest(a).books.band.deleted, true);
  assert.equal(manifest(a).songs['b-two'].songbookId, 'standard');
});

test('#169 7: an automatic run on the device that deleted the songbook waits for Synkroniser, without error or loss', async () => {
  const {a, b} = await devices();
  b.change(d => {
    d.songs.push(newSong(bookOf(b, 'Band')));
    d.setlists.push({id: 'b-list', name: 'Fra B', createdAt: 1, songbookId: bookOf(b, 'Band'), items: []});
  });
  await settle(b, a, false);
  const before = manifest(a),
    file = id => [...a.entries.values()].find(entry => entry.id === id)?.path;
  const song = before.songs['b-two'],
    setlist = before.setlists['b-list'];
  assert.ok(song?.fileId && setlist?.fileId);
  deleteBandOn(a);
  const automatic = await settle(a, a, false);
  assert.equal(automatic.failure, undefined);
  assert.equal(automatic.pending, true);
  const waiting = manifest(a);
  assert.equal(waiting.books.band.deleted, undefined);
  assert.deepEqual(waiting.songs['b-two'], song);
  assert.deepEqual(waiting.setlists['b-list'], setlist);
  assert.equal(file(song.fileId), song.path);
  assert.equal(file(setlist.fileId), setlist.path);
  const state = await settle(a);
  assert.equal(state.failure, undefined);
  const after = manifest(a);
  assert.equal(after.songs['b-two'].songbookId, 'standard');
  assert.equal(after.songs['b-two'].fileId, song.fileId);
  assert.match(file(song.fileId), /^\/Songbooks\/Standard\/Private\/[^/]+\.cho$/);
  assert.equal(after.setlists['b-list'].songbookId, 'standard');
  assert.equal(after.setlists['b-list'].fileId, setlist.fileId);
  assert.equal(file(setlist.fileId), '/Songbooks/Standard/Private/Fra B.setlist');
  assert.equal(after.books.band.archive?.done, true);
});

// #170: svaret på spørsmålet om innhold i en slettet sangbok gis til run som resolution.
/** The device answers the post it has for Band (or the given post, as the dialog showed it). */
const answer = (device, cloud, choice, conflict = posts(device.data.state)[0]) =>
  syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(true, {conflict, choice});
/** Situation 1 without a target: B has uploaded a song and a setlist in Band, and A deletes Band and has the post. */
async function postOnA() {
  const found = await uploadedInBand();
  deleteBandOn(found.a, false);
  assert.equal(posts(await syncOn(found.a, found.a)).length, 1);
  return found;
}
/** The song and the setlist are in Standard on the device, and their files in Standard's Private. */
function inStandard(f, cloud, song, setlist) {
  const standard = bookOf(f, 'Standard');
  assert.equal(f.data.songs.find(x => x.id === 'b-two')?.songbookId, standard);
  assert.equal(f.data.setlists.find(x => x.id === 'b-list')?.songbookId, standard);
  assert.match(fileOf(cloud, song.fileId).path, /^\/Songbooks\/Standard\/Private\/[^/]+\.cho$/);
  assert.equal(fileOf(cloud, setlist.fileId).path, '/Songbooks/Standard/Private/Fra B.setlist');
}

test('#170 1: the answer Standard is stored as the target, the content follows it on both devices, and the folder is archived', async () => {
  const {a, b, song, setlist} = await postOnA();
  await answer(a, a, {songbookId: 'standard'});
  const stateA = await settle(a);
  const library = manifest(a);
  assert.equal(library.books.band.target, 'standard');
  assert.equal(library.songs['b-two'].songbookId, 'standard');
  assert.equal(library.setlists['b-list'].songbookId, 'standard');
  assert.equal(library.books.band.archive?.done, true);
  assert.deepEqual(stateA.conflicts, []);
  inStandard(a, a, song, setlist);
  // Every state B saves, to see that B never has a post for Band.
  const saved = [],
    commit = b.storage.commit;
  b.storage.commit = async (generation, state, changes) => {
    saved.push(...posts(state));
    return commit(generation, state, changes);
  };
  const stateB = await settle(b, a);
  assert.deepEqual(saved, []);
  assert.deepEqual(stateB.conflicts, []);
  assert.equal(bookOf(b, 'Band'), undefined);
  inStandard(b, a, song, setlist);
});

test('#170 2: content a third device never uploaded in Band follows the answer at its Synkroniser, without a post', async () => {
  const {a} = await uploadedInBand();
  const c = fixture();
  await settle(c, a);
  c.change(d => {
    d.songs.push({
      ...song('c-three', bookOf(c, 'Band'), '{t: Tre fra C}\n[C]Tre'),
      origin: {kind: 'local', filename: 'tre-c.txt', importedAt: '2026-01-03'},
    });
    d.setlists.push({id: 'c-list', name: 'Fra C', createdAt: 1, songbookId: bookOf(c, 'Band'), items: []});
  });
  deleteBandOn(a, false);
  assert.equal(posts(await syncOn(a, a)).length, 1);
  await answer(a, a, {songbookId: 'standard'});
  await settle(a);
  const state = await settle(c, a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(state.conflicts, []);
  // The setlist's record follows it too, so nothing waits.
  assert.equal(state.pending, false);
  assert.equal(state.setlistBases['c-list'].content.songbookId, 'standard');
  const standard = bookOf(c, 'Standard');
  assert.equal(c.data.songs.find(x => x.id === 'c-three').songbookId, standard);
  assert.equal(c.data.setlists.find(x => x.id === 'c-list').songbookId, standard);
  const library = manifest(a);
  assert.equal(library.songs['c-three'].songbookId, 'standard');
  assert.match(fileOf(a, library.songs['c-three'].fileId).path, /^\/Songbooks\/Standard\/Private\/[^/]+\.cho$/);
  assert.equal(fileOf(a, library.setlists['c-list'].fileId).path, '/Songbooks/Standard/Private/Fra C.setlist');
  assert.equal(bookOf(c, 'Band'), undefined);
});

test('#170 3: the answer delete marks the content, moves its files to Deleted in the book folder, and archives the folder', async () => {
  const {a, b, song, setlist} = await postOnA();
  assert.ok(a.entries.get('/.app/songs/b-two.json'));
  await answer(a, a, 'delete');
  const state = await settle(a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(state.conflicts, []);
  const library = manifest(a);
  assert.equal(library.deletedSongs['b-two'].fileId, song.fileId);
  assert.equal(library.deletedSetlists['b-list'].fileId, setlist.fileId);
  assert.equal(library.songs['b-two'], undefined);
  assert.equal(library.setlists?.['b-list'], undefined);
  // The files were in Band's Deleted when the folder was archived, with the same Dropbox ID.
  const archive = library.books.band.archive;
  assert.equal(archive?.done, true);
  assert.equal(fileOf(a, song.fileId).path, `${archive.path}/Deleted/${song.path.split('/').at(-1)}`);
  assert.equal(fileOf(a, setlist.fileId).path, `${archive.path}/Deleted/Fra B.setlist`);
  assert.equal(a.entries.get('/.app/songs/b-two.json'), undefined);
  const stateB = await settle(b, a);
  assert.deepEqual(stateB.conflicts, []);
  assert.ok(!b.data.songs.some(x => x.id === 'b-two'));
  assert.ok(!b.data.setlists.some(x => x.id === 'b-list'));
  assert.equal(bookOf(b, 'Band'), undefined);
});

test('#170 3: a song file with a deletion mark in a deleted songbook moves to its Deleted, but an imported copy is never moved', async () => {
  const entries = [
    {id: 'id:band', path: '/Songbooks/Band', folder: true},
    {id: 'id:own', path: '/Songbooks/Band/Private/to.cho', rev: '1'},
    {id: 'id:import', path: '/Songbooks/Band/Import/Viser/tre.cho', rev: '1'},
  ];
  const merged = emptyManifest();
  merged.books.band = {id: 'band', name: 'Band', path: '/Songbooks/Band', folderId: 'id:band', deleted: true};
  merged.deletedSongs = {
    two: {id: 'two', fileId: 'id:own', songbookId: 'band'},
    three: {id: 'three', fileId: 'id:import', songbookId: 'band'},
  };
  const moves = [];
  const s = {
    state: {reservations: {}, bases: {}},
    snapshot: {songs: [], setlists: []},
    index: {find: key => entries.find(entry => entry.id === key || entry.path === key)},
    folder: async path => ({id: 'id:deleted', path}),
    namespace: {move: async batch => moves.push(...batch)},
    save: async () => {},
  };
  await trashFiles(s, merged);
  assert.deepEqual(
    moves.map(move => [move.fileId, move.to]),
    [['id:own', '/Songbooks/Band/Deleted/to.cho']],
  );
});

test('#170 4: the answer delete for content never uploaded removes it and the songbook on the device, and leaves nothing in Dropbox', async () => {
  const {a, b} = await addedInDeletedBand();
  assert.equal(posts(await settle(b, a)).length, 1);
  const before = new Set(a.entries.keys());
  await answer(b, a, 'delete');
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(state.conflicts, []);
  assert.ok(!b.data.songs.some(x => x.id === 'b-two'));
  assert.ok(!b.data.setlists.some(x => x.id === 'b-list'));
  assert.equal(bookOf(b, 'Band'), undefined);
  // No new key anywhere, also under /.app/ and /Deleted.
  assert.deepEqual(
    [...a.entries.keys()].filter(key => !before.has(key)),
    [],
  );
  assert.ok(![...a.entries.values()].some(entry => entry.text?.includes('{t: To}') || entry.text?.includes('Fra B')));
  const library = manifest(a);
  assert.equal(library.deletedSongs?.['b-two'], undefined);
  assert.equal(library.deletedSetlists?.['b-list'], undefined);
});

test('#170 1: the answer Standard for content never uploaded puts it in Standard on the device and in Dropbox in the run with the answer', async () => {
  const {a, b} = await addedInDeletedBand();
  assert.equal(posts(await settle(b, a)).length, 1);
  // The one run that processes the answer.
  const state = await answer(b, a, {songbookId: bookOf(b, 'Standard')});
  assert.equal(state.failure, undefined);
  assert.deepEqual(state.conflicts, []);
  const standard = bookOf(b, 'Standard');
  assert.equal(b.data.songs.find(x => x.id === 'b-two')?.songbookId, standard);
  assert.equal(b.data.setlists.find(x => x.id === 'b-list')?.songbookId, standard);
  assert.equal(bookOf(b, 'Band'), undefined);
  const library = manifest(a);
  assert.equal(library.books.band.target, 'standard');
  assert.equal(library.songs['b-two']?.songbookId, 'standard');
  assert.match(fileOf(a, library.songs['b-two'].fileId).path, /^\/Songbooks\/Standard\/Private\/[^/]+\.cho$/);
  assert.equal(library.setlists?.['b-list']?.songbookId, 'standard');
  assert.equal(fileOf(a, library.setlists['b-list'].fileId).path, '/Songbooks/Standard/Private/Fra B.setlist');
});

test('#170 1: the answer Standard on the device that uploaded the content puts it in Standard in the run with the answer', async () => {
  const {a, b, song, setlist} = await uploadedInBand();
  // Another device deletes Band without a target.
  const value = manifest(a);
  value.books.band.deleted = true;
  await a.files.write('/.app/library.json', JSON.stringify(value), a.entries.get('/.app/library.json').rev);
  assert.equal(posts(await settle(b, a)).length, 1);
  const state = await answer(b, a, {songbookId: bookOf(b, 'Standard')});
  assert.equal(state.failure, undefined);
  assert.deepEqual(state.conflicts, []);
  assert.equal(bookOf(b, 'Band'), undefined);
  inStandard(b, a, song, setlist);
});

/** One run with the answer, retried on RetrySync as the controller does, without a further Synkroniser. */
async function answerOnce(device, cloud, choice) {
  const conflict = posts(device.data.state)[0];
  for (let attempt = 0; ; attempt++)
    try {
      return await syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(true, {
        conflict,
        choice,
      });
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
}

for (const [name, add] of [
  ['a setlist', (d, band) => d.setlists.push(newSetlist(band))],
  ['a song', (d, band) => d.songs.push(newSong(band))],
]) {
  test(`#170 1: ${name} A never downloaded is in the chosen songbook on A after the one run with the answer`, async () => {
    // Import2 is already the target of another deleted songbook.
    const {a, b} = await devices([
      {id: 'import2', name: 'Import2'},
      {id: 'old', name: 'Old'},
    ]);
    a.change(d => {
      d.songbooks = d.songbooks.filter(x => x.id !== 'old');
      d.journal.deletedBooks.old = {id: 'old', name: 'Old', deleted: true, target: 'import2'};
    });
    await settle(a);
    const band = bookOf(b, 'Band');
    b.change(d => add(d, band));
    await settle(b, a, false);
    deleteBandOn(a, false);
    assert.equal(posts(await syncOn(a, a)).length, 1);
    const state = await answerOnce(a, a, {songbookId: 'import2'});
    assert.equal(state.failure, undefined);
    assert.deepEqual(state.conflicts, []);
    const library = manifest(a);
    for (const [kind, id] of [
      ['songs', 'b-two'],
      ['setlists', 'b-list'],
    ]) {
      const link = library[kind]?.[id];
      if (!link) continue;
      assert.equal(a.data[kind].find(x => x.id === id)?.songbookId, 'import2', `${kind} on A`);
      assert.match(fileOf(a, link.fileId).path, /^\/Songbooks\/Import2\/Private\//);
    }
    assert.ok(library.songs['b-two'] || library.setlists?.['b-list']);
  });
}

test('#170 5: the answer delete applies to what the dialog showed; a song that came to Band since waits in a new post', async () => {
  const {a, song, setlist} = await postOnA();
  const shown = structuredClone(posts(a.data.state)[0]);
  // Another device's Dropbox moves a known song file into Band before the answer is processed.
  const one = manifest(a).songs.one;
  await a.files.move(one.path, '/Songbooks/Band/Private/en.cho');
  // The run that processes the answer.
  const state = await answer(a, a, 'delete', shown);
  const library = manifest(a);
  assert.equal(library.deletedSongs['b-two'].fileId, song.fileId);
  assert.equal(library.deletedSetlists['b-list'].fileId, setlist.fileId);
  assert.equal(library.deletedSongs.one, undefined);
  assert.equal(library.songs.one.songbookId, 'band');
  assert.equal(fileOf(a, one.fileId).path, '/Songbooks/Band/Private/en.cho');
  assert.deepEqual(posts(state), [
    {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: ['one'], setlists: []},
  ]);
  assert.equal(library.books.band.archive, undefined);
  assert.equal(a.entries.get('/songbooks/band')?.folder, true);
});

test('#170 6: content a device that has not synced since adds in Band after the answer follows the target, without a new post', async () => {
  const {a, b} = await postOnA();
  await answer(a, a, {songbookId: 'standard'});
  await settle(a);
  b.change(d => {
    d.songs.push({
      ...song('b-four', bookOf(b, 'Band'), '{t: Fire}\n[C]Fire'),
      origin: {kind: 'local', filename: 'fire.txt', importedAt: '2026-01-04'},
    });
    d.setlists.push({id: 'b-list2', name: 'Fra B 2', createdAt: 1, songbookId: bookOf(b, 'Band'), items: []});
  });
  for (const manual of [false, true]) {
    const state = await settle(b, a, manual);
    assert.equal(state.failure, undefined);
    assert.deepEqual(posts(state), []);
  }
  const standard = bookOf(b, 'Standard');
  assert.equal(b.data.songs.find(x => x.id === 'b-four').songbookId, standard);
  assert.equal(b.data.setlists.find(x => x.id === 'b-list2').songbookId, standard);
  const library = manifest(a);
  assert.equal(library.songs['b-four'].songbookId, 'standard');
  assert.equal(library.setlists['b-list2'].songbookId, 'standard');
  assert.equal(bookOf(b, 'Band'), undefined);
});

for (const [name, choice] of [
  ['delete', () => 'delete'],
  ['another songbook', b => ({songbookId: bookOf(b, 'Gamma')})],
])
  test(`#170 7: the answer that reached Dropbox first applies; B answering ${name} afterwards changes nothing`, async () => {
    const {a, b, song, setlist} = await uploadedInBand();
    a.change(d => d.songbooks.push({id: 'gamma', name: 'Gamma'}));
    await settle(a);
    deleteBandOn(a, false);
    assert.equal(posts(await syncOn(a, a)).length, 1);
    assert.equal(posts(await settle(b, a)).length, 1);
    assert.ok(bookOf(b, 'Gamma'));
    await answer(a, a, {songbookId: 'standard'});
    await settle(a);
    const answered = await answer(b, a, choice(b));
    assert.equal(answered.failure, undefined);
    const stateB = await settle(b, a),
      stateA = await settle(a);
    for (const state of [stateA, stateB]) {
      assert.equal(state.failure, undefined);
      assert.equal(state.pending, false);
      assert.deepEqual(state.conflicts, []);
    }
    const library = manifest(a);
    assert.equal(library.books.band.target, 'standard');
    assert.equal(library.deletedSongs?.['b-two'], undefined);
    assert.equal(library.deletedSetlists?.['b-list'], undefined);
    inStandard(b, a, song, setlist);
  });

test('#170 8: without an answer nothing is moved, deleted or marked, the post stays, and Synkroniser offers it again', async () => {
  const {a, song, setlist} = await postOnA();
  for (let i = 0; i < 2; i++) {
    const state = await settle(a);
    assert.equal(state.failure, undefined);
    const library = manifest(a);
    assert.equal(library.books.band.target, undefined);
    assert.equal(library.books.band.archive, undefined);
    assert.deepEqual(library.songs['b-two'], song);
    assert.deepEqual(library.setlists['b-list'], setlist);
    assert.equal(library.deletedSongs?.['b-two'], undefined);
    assert.equal(library.deletedSetlists?.['b-list'], undefined);
    assert.equal(fileOf(a, song.fileId).path, song.path);
    assert.equal(fileOf(a, setlist.fileId).path, setlist.path);
    // An automatic run opens no question; Synkroniser does.
    assert.equal(offeredConflict(state.conflicts), undefined);
    assert.deepEqual(offeredConflict(state.conflicts, true), {
      kind: 'deleted-book',
      songbookId: 'band',
      name: 'Band',
      songs: ['b-two'],
      setlists: ['b-list'],
    });
  }
});

test('#170 8: an answer given to an automatic run on the device that deleted the songbook is processed as at Synkroniser, without failure', async () => {
  const {a, song, setlist} = await postOnA();
  const conflict = posts(a.data.state)[0];
  const state = await syncEngine(a.storage, a.files, 'account', {valid: () => true, changed() {}}).run(false, {
    conflict,
    choice: {songbookId: 'standard'},
  });
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  assert.deepEqual(state.conflicts, []);
  const library = manifest(a);
  assert.equal(library.books.band.target, 'standard');
  assert.equal(library.books.band.archive?.done, true);
  assert.match(fileOf(a, song.fileId).path, /^\/Songbooks\/Standard\/Private\/[^/]+\.cho$/);
  assert.equal(fileOf(a, setlist.fileId).path, '/Songbooks/Standard/Private/Fra B.setlist');
});

test('#170 1: a chosen songbook with another local ID than in Dropbox is stored as the target by its ID in Dropbox', async () => {
  const a = fixture();
  a.change(d => d.songbooks.push({id: 'band', name: 'Band'}, {id: 'gamma', name: 'Gamma'}));
  await settle(a);
  const b = fixture();
  // B had its own Gamma before connecting; the first connection joins it with the one in Dropbox.
  b.change(d => d.songbooks.push({id: 'b-gamma', name: 'Gamma'}));
  await settle(b, a);
  assert.equal(b.data.state.bindings?.books['b-gamma'], 'gamma');
  b.change(d => {
    d.songs.push(newSong(bookOf(b, 'Band')));
    d.setlists.push(newSetlist(bookOf(b, 'Band')));
  });
  await settle(b, a, false);
  deleteBandOn(a, false);
  await syncOn(a, a);
  assert.equal(posts(await settle(b, a)).length, 1);
  await answer(b, a, {songbookId: 'b-gamma'});
  const state = await settle(b, a);
  assert.equal(manifest(a).books.band.target, 'gamma');
  assert.deepEqual(state.conflicts, []);
  assert.equal(b.data.songs.find(x => x.id === 'b-two').songbookId, 'b-gamma');
});

test('#170 5: the answer delete leaves content the dialog showed that has left Band since', async () => {
  const {a, song, setlist} = await postOnA();
  const shown = structuredClone(posts(a.data.state)[0]);
  // Another device's Dropbox moves both files to Standard before the answer is processed.
  await a.files.move(song.path, '/Songbooks/Standard/Private/to.cho');
  await a.files.move(setlist.path, '/Songbooks/Standard/Private/Fra B.setlist');
  const state = await answer(a, a, 'delete', shown);
  assert.equal(state.failure, undefined);
  const library = manifest(a);
  assert.equal(library.deletedSongs?.['b-two'], undefined);
  assert.equal(library.deletedSetlists?.['b-list'], undefined);
  assert.equal(library.songs['b-two'].songbookId, 'standard');
  assert.equal(library.setlists['b-list'].songbookId, 'standard');
  assert.equal(fileOf(a, song.fileId).path, '/Songbooks/Standard/Private/to.cho');
  assert.equal(fileOf(a, setlist.fileId).path, '/Songbooks/Standard/Private/Fra B.setlist');
});

test('#170 5: the answer delete leaves content never uploaded in Band that the dialog did not show', async () => {
  const {a, b} = await addedInDeletedBand();
  const shown = structuredClone(posts(await settle(b, a))[0]);
  b.change(d =>
    d.songs.push({
      ...song('b-four', bookOf(b, 'Band'), '{t: Fire}\n[C]Fire'),
      origin: {kind: 'local', filename: 'fire.txt', importedAt: '2026-01-04'},
    }),
  );
  const state = await answer(b, a, 'delete', shown);
  assert.ok(!b.data.songs.some(x => x.id === 'b-two'));
  assert.ok(!b.data.setlists.some(x => x.id === 'b-list'));
  assert.equal(b.data.songs.find(x => x.id === 'b-four')?.songbookId, bookOf(b, 'Band'));
  assert.deepEqual(posts(state), [
    {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: ['b-four'], setlists: []},
  ]);
});

test('#170 5: the answer delete leaves content never uploaded that the dialog showed and that has left Band since', async () => {
  const {a, b} = await addedInDeletedBand();
  const shown = structuredClone(posts(await settle(b, a))[0]);
  b.change(d => {
    d.songs.find(x => x.id === 'b-two').songbookId = bookOf(b, 'Standard');
    d.setlists.find(x => x.id === 'b-list').songbookId = bookOf(b, 'Standard');
  });
  await answer(b, a, 'delete', shown);
  assert.equal(b.data.songs.find(x => x.id === 'b-two')?.songbookId, bookOf(b, 'Standard'));
  assert.equal(b.data.setlists.find(x => x.id === 'b-list')?.songbookId, bookOf(b, 'Standard'));
});

test('#170 5: uploaded content the answer delete marks is removed on the device after the library is written, not before', async () => {
  const {a, b} = await postOnA();
  const shown = structuredClone(posts(await settle(b, a))[0]);
  const write = a.files.write;
  a.files.write = async (path, text, rev) => {
    if (path === '/.app/library.json')
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.upload'}, 'offline');
    return write(path, text, rev);
  };
  await assert.rejects(answer(b, a, 'delete', shown));
  a.files.write = write;
  assert.ok(b.data.songs.some(x => x.id === 'b-two'));
  assert.ok(b.data.setlists.some(x => x.id === 'b-list'));
  await answer(b, a, 'delete', shown);
  assert.ok(!b.data.songs.some(x => x.id === 'b-two'));
  assert.ok(!b.data.setlists.some(x => x.id === 'b-list'));
  assert.ok(manifest(a).deletedSongs['b-two'] && manifest(a).deletedSetlists['b-list']);
});

/** B deletes the songbook as the dialog does when it has nothing in it on B: without a target. */
const deleteEmptyOnB = (b, name) =>
  b.change(d => {
    const id = bookOf(b, name);
    d.songbooks = d.songbooks.filter(x => x.id !== id);
    d.journal.deletedBooks[id] = {id, name, deleted: true};
  });
/**
 * A has put the song file with the old deletion mark for b-two back in the songbook `name`, and it is a
 * living song with the same file. B, that has not synced since, deletes the songbook without a target:
 * the file stays where it is, the song keeps its link and waits in the post, and A keeps the song.
 */
async function livingAfterOldMark(a, b, name, fileId, path) {
  const back = Object.values(manifest(a).songs).find(link => link.fileId === fileId);
  assert.ok(back && back.id !== 'b-two');
  assert.equal(manifest(a).deletedSongs['b-two'].fileId, fileId);
  deleteEmptyOnB(b, name);
  for (let i = 0; i < 2; i++) {
    const state = await settle(b, a);
    assert.equal(state.failure, undefined);
    assert.equal(fileOf(a, fileId).path, path);
    assert.deepEqual(manifest(a).songs[back.id], back);
    assert.equal(manifest(a).deletedSongs[back.id], undefined);
    assert.deepEqual(
      posts(state).map(post => post.songs),
      [[back.id]],
    );
  }
  await settle(a);
  assert.ok(a.data.songs.some(x => x.id === back.id));
  assert.equal(fileOf(a, fileId).path, path);
}

test('#170 8: a song file taken out by hand and put back is not moved to Deleted by its old deletion mark when its songbook is deleted', async () => {
  const {a, b} = await devices();
  a.change(d => d.songs.push(newSong('band')));
  await settle(a);
  const {fileId, path} = manifest(a).songs['b-two'];
  await a.files.move(path, '/Songbooks/Band/Originals/ut.cho');
  await settle(a);
  await settle(b, a);
  await a.files.move('/Songbooks/Band/Originals/ut.cho', path);
  await settle(a);
  await livingAfterOldMark(a, b, 'Band', fileId, path);
});

test('#170 8: a song deleted by the answer and put back by hand from Deleted is not moved to Deleted again when its songbook is deleted', async () => {
  const {a, b} = await devices([{id: 'gamma', name: 'Gamma'}]);
  b.change(d => d.songs.push(newSong(bookOf(b, 'Band'))));
  await settle(b, a, false);
  const {fileId} = manifest(a).songs['b-two'];
  deleteBandOn(a, false);
  assert.equal(posts(await syncOn(a, a)).length, 1);
  await answer(a, a, 'delete');
  await settle(a);
  const deleted = fileOf(a, fileId).path;
  assert.match(deleted, /\/Deleted\/to\.cho$/);
  await settle(b, a);
  const path = '/Songbooks/Gamma/Private/to.cho';
  await a.files.move(deleted, path);
  await settle(a);
  await livingAfterOldMark(a, b, 'Gamma', fileId, path);
});

test('#170 8: the post for a deleted songbook stays behind a song conflict at every Synkroniser, which offers the song conflict', async () => {
  const {a, b} = await addedInDeletedBand();
  await settle(b, a);
  editSong(a, 'one', '{t: En sang}\n[C]Fra A');
  await settle(a);
  editSong(b, 'b-one', '{t: En sang}\n[C]Fra B');
  for (let i = 0; i < 3; i++) {
    const state = await settle(b, a);
    assert.deepEqual(
      state.conflicts.map(conflict => conflict.kind),
      ['content', 'deleted-book'],
    );
    assert.equal(offeredConflict(state.conflicts, true).kind, 'content');
  }
});

/** A session for trashFiles over the given Dropbox entries, and the moves it sends. */
function trashSession(entries) {
  const moves = [];
  const s = {
    state: {reservations: {}, bases: {}},
    snapshot: {songs: [], setlists: []},
    index: {find: key => entries.find(entry => entry.id === key || entry.path === key)},
    folder: async path => ({id: 'id:deleted', path}),
    namespace: {move: async batch => moves.push(...batch)},
    save: async () => {},
  };
  return {s, moves};
}

test('#167 7: two files with the same name moved to Deleted in one run get the next numbered name', async () => {
  const {s, moves} = trashSession([
    {id: 'id:band', path: '/Songbooks/Band', folder: true},
    {id: 'id:private', path: '/Songbooks/Band/Private/to.cho', rev: '1'},
    {id: 'id:shared', path: '/Songbooks/Band/Shared/to.cho', rev: '1'},
  ]);
  const merged = emptyManifest();
  merged.books.band = {id: 'band', name: 'Band', path: '/Songbooks/Band', folderId: 'id:band', deleted: true};
  merged.deletedSongs = {
    two: {id: 'two', fileId: 'id:private', songbookId: 'band'},
    three: {id: 'three', fileId: 'id:shared', songbookId: 'band'},
  };
  await trashFiles(s, merged);
  assert.deepEqual(
    moves.map(move => [move.fileId, move.to]),
    [
      ['id:private', '/Songbooks/Band/Deleted/to.cho'],
      ['id:shared', '/Songbooks/Band/Deleted/to (2).cho'],
    ],
  );
});

test('#170 8: a setlist file the library links to a living setlist is not moved to Deleted by an old deletion mark', async () => {
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    entries = [
      {id: 'id:std', path: '/Songbooks/Standard', folder: true},
      {id: 'id:sl', path, rev: '1'},
    ];
  const merged = emptyManifest();
  merged.books.standard = {id: 'standard', name: 'Standard', path: '/Songbooks/Standard', folderId: 'id:std'};
  merged.deletedSetlists = {sl: {id: 'sl', fileId: 'id:sl', songbookId: 'standard'}};
  merged.setlists = {back: {id: 'back', songbookId: 'standard', fileId: 'id:sl', path}};
  const linked = trashSession(entries);
  await trashFiles(linked.s, merged);
  assert.deepEqual(linked.moves, []);
  // Without the link, the mark moves the file.
  delete merged.setlists;
  const free = trashSession(entries);
  await trashFiles(free.s, merged);
  assert.deepEqual(
    free.moves.map(move => [move.fileId, move.to]),
    [['id:sl', '/Songbooks/Standard/Deleted/Øving.setlist']],
  );
});

test('#170 8: the post for a deleted songbook stays behind a setlist conflict at every Synkroniser, which offers the setlist conflict', async () => {
  const {a, b} = await devices();
  a.change(d => d.setlists.push({id: 'sl', name: 'Øving', createdAt: 1, songbookId: 'standard', items: []}));
  await settle(a);
  await settle(b, a);
  deleteBandOn(a, false);
  await settle(a);
  // B adds a song in Band, which A has deleted without a target, and both change the setlist.
  b.change(d => d.songs.push(newSong(bookOf(b, 'Band'))));
  a.change(d => (d.setlists[0].name = 'Fra A'));
  await settle(a);
  b.change(d => (d.setlists.find(x => x.id === 'sl').name = 'Fra B'));
  for (let i = 0; i < 3; i++) {
    const state = await settle(b, a);
    assert.deepEqual(
      state.conflicts.map(conflict => conflict.kind),
      ['setlist', 'deleted-book'],
    );
    assert.equal(offeredConflict(state.conflicts, true).kind, 'setlist');
  }
});
