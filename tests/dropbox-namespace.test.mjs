import {storageSaved} from './saved-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {dropboxAdapter} from '../src/adapters/dropbox.ts';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {namespaceQueue} from '../src/sync/namespace.ts';
import {DeferredSync, SubmittedBatchInterruption, BatchJobFailed, RetrySync} from '../src/core/failure.ts';
async function adapterTest(request, run, guard = () => {}) {
  const old = {
      localStorage: globalThis.localStorage,
      navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    },
    store = new Map([
      [
        'namespace-test:dropbox-auth-v1',
        JSON.stringify({
          version: 1,
          accountId: 'fixture',
          name: 'Fixture',
          email: 'fixture@example.invalid',
          accessToken: 'token',
          refreshToken: 'refresh',
          expires: Date.now() + 3600000,
        }),
      ],
    ]);
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {locks: {request: async (_key, operation) => operation()}},
  });
  try {
    const events = [],
      adapter = dropboxAdapter(
        {channel: 'test', namespace: 'namespace-test'},
        storageSaved({channel: 'test', namespace: 'namespace-test'}),
        request,
        guard,
        event => events.push(event),
      );
    adapter.beginRun();
    await run(adapter, events);
  } finally {
    globalThis.localStorage = old.localStorage;
    if (old.navigator) Object.defineProperty(globalThis, 'navigator', old.navigator);
    else delete globalThis.navigator;
  }
}
const deletion = (id, folder = false) => ({
  key: id,
  path: 'id:' + id,
  fileId: 'id:' + id,
  ...(folder ? {folder: true, category: 'folder'} : {rev: 'rev-' + id, category: 'personal'}),
});
const owner = f => JSON.parse(f.entries.get('/.app/mutation.json').text).owner;
const publish = (f, remote, id) =>
  syncEngine(f.storage, remote, 'account', {valid: () => true, changed() {}}).executePublication([
    {id, published: true},
  ]);
test('namespace contract: file deletion carries stable ID and revision; folders carry no unsupported revision', async () => {
  const entries = [deletion('a'), deletion('b', true)];
  await adapterTest(
    async (url, options) => {
      assert.ok(url.endsWith('/files/delete_batch'));
      assert.equal(new URL(url).host, 'api.dropboxapi.com');
      assert.deepEqual(JSON.parse(options.body), {entries: [{path: 'id:a', parent_rev: 'rev-a'}, {path: 'id:b'}]});
      return Response.json({
        '.tag': 'complete',
        entries: entries.map((e, i) => ({
          '.tag': 'success',
          metadata: {
            '.tag': i ? 'folder' : 'file',
            id: e.fileId,
            path_display: '/example/' + e.key,
            ...(!i ? {rev: e.rev} : {}),
          },
        })),
      });
    },
    async adapter => {
      const result = await adapter.files.deleteBatch(entries);
      assert.equal(result.entries[0].value.id, 'id:a');
      assert.equal(result.entries[1].value.folder, true);
      await assert.rejects(
        adapter.files.deleteBatch([{...deletion('b', true), rev: 'forbidden'}]),
        error => error.info.code === 'SYNC-008',
      );
    },
  );
});
test('namespace contract: not-found, revision conflict and write contention are separate HTTP200 entry outcomes', async () => {
  await adapterTest(
    async () =>
      Response.json({
        '.tag': 'complete',
        entries: [
          {'.tag': 'failure', failure: {'.tag': 'path_lookup', path_lookup: {'.tag': 'not_found'}}},
          {
            '.tag': 'failure',
            failure: {'.tag': 'path_write', path_write: {'.tag': 'conflict', conflict: {'.tag': 'file'}}},
          },
          {'.tag': 'failure', failure: {'.tag': 'too_many_write_operations'}},
        ],
      }),
    async (adapter, events) => {
      const result = await adapter.files.deleteBatch([deletion('a'), deletion('b'), deletion('c')]);
      assert.equal(result.entries[0].missing, true);
      assert.equal(result.entries[1].collision, true);
      assert.equal(result.entries[2].failure.status, 200);
      assert.equal(events[0].status, 200);
      assert.equal(events[0].entryLimit, true);
    },
  );
});
test('namespace contract: folder batches use absolute paths, no autorename and inlined FolderMetadata without a union tag', async () => {
  const entries = [
    {key: 'a', path: '/Songbooks/Åpen'},
    {key: 'b', path: '/Songbooks/Andre'},
  ];
  await adapterTest(
    async (url, options) => {
      assert.ok(url.endsWith('/create_folder_batch'));
      assert.deepEqual(JSON.parse(options.body), {
        paths: entries.map(e => e.path),
        autorename: false,
        force_async: false,
      });
      return Response.json({
        '.tag': 'complete',
        entries: entries.map(e => ({'.tag': 'success', metadata: {id: 'id:' + e.key, path_display: e.path}})),
      });
    },
    async adapter => {
      const result = await adapter.files.createFoldersBatch(entries);
      assert.ok(result.entries.every(e => e.value.folder));
    },
  );
});
test('namespace contract: documented asynchronous status, terminal job failure and expired IDs', async () => {
  await adapterTest(
    async url => {
      if (url.endsWith('/delete_batch')) return Response.json({'.tag': 'async_job_id', async_job_id: 'delete-job'});
      if (url.endsWith('/delete_batch/check')) return Response.json({'.tag': 'in_progress'});
      if (url.endsWith('/create_folder_batch/check'))
        return Response.json({'.tag': 'failed', failed: {'.tag': 'internal_error'}});
      return Response.json({error: {'.tag': 'invalid_async_job_id'}}, {status: 409});
    },
    async adapter => {
      assert.deepEqual(await adapter.files.deleteBatch([deletion('a')]), {asyncJobId: 'delete-job'});
      assert.deepEqual(await adapter.files.checkDeleteBatch('delete-job'), {inProgress: true});
      await assert.rejects(adapter.files.checkCreateFoldersBatch('failed-job'), BatchJobFailed);
      assert.deepEqual(await adapter.files.checkMoveBatch('expired'), {jobExpired: true});
    },
  );
});

test('namespace recovery: a status error verifies completed book creation before first publication', async () => {
  const f = fixture();
  await f.run();
  f.change(d => {
    d.songbooks.push({id: 'ny-bok', name: 'Ny bok'}, {id: 'tom-bok', name: 'Tom bok'});
    d.songs.push(song('ny-sang', 'ny-bok'));
  });
  const create = f.files.createFoldersBatch;
  const calls = [];
  await adapterTest(
    async (url, options) => {
      const path = new URL(url).pathname,
        body = JSON.parse(options.body);
      calls.push(path);
      if (path.endsWith('/create_folder_batch')) {
        assert.deepEqual(body.paths.toSorted(), ['/Songbooks/Ny bok', '/Songbooks/Tom bok']);
        for (const directory of body.paths) await f.files.folder(directory);
        return Response.json({'.tag': 'async_job_id', async_job_id: 'new-books'});
      }
      assert.ok(path.endsWith('/create_folder_batch/check'));
      assert.deepEqual(body, {async_job_id: 'new-books'});
      return Response.json({error: {'.tag': 'internal_error'}}, {status: 409});
    },
    async adapter => {
      f.files.createFoldersBatch = (entries, attempt) =>
        entries.some(entry => entry.path === '/Songbooks/Ny bok')
          ? adapter.files.createFoldersBatch(entries, attempt)
          : create(entries);
      f.files.checkCreateFoldersBatch = adapter.files.checkCreateFoldersBatch;
      assert.deepEqual((await publish(f, f.files, 'ny-sang')).moved, ['ny-sang']);
    },
  );
  assert.deepEqual(calls, ['/2/files/create_folder_batch', '/2/files/create_folder_batch/check']);
  assert.equal(f.data.state.namespaceJob, undefined);
  assert.equal(owner(f), null);
  const manifest = JSON.parse(f.entries.get('/.app/library.json').text);
  assert.equal(manifest.books['ny-bok'].folderId, f.entries.get('/songbooks/ny bok').id);
  assert.equal(manifest.songs['ny-sang'].path, '/Songbooks/Ny bok/Shared/en.cho');
});

test('namespace recovery: a delete status error keeps the job until every target has disappeared', async () => {
  const f = fixture();
  f.change(d => {
    d.songs.push(song('to'));
    d.songbooks.push({id: 'other', name: 'Annen bok'});
    d.songs.push(song('other-song', 'other'));
  });
  await f.run();
  const peer = fixture();
  peer.data = f.data;
  delete peer.data.state.mutationOwner;
  delete peer.data.state.mutationPending;
  for (const key of [...f.entries.keys()])
    if (key === '/songbooks/standard' || key.startsWith('/songbooks/standard/')) f.entries.delete(key);
  const remove = f.files.deleteBatch,
    calls = [];
  let plan;
  await adapterTest(
    async (url, options) => {
      const path = new URL(url).pathname,
        body = JSON.parse(options.body);
      calls.push(path);
      if (path.endsWith('/delete_batch')) {
        assert.equal(plan.length, 2);
        assert.deepEqual(
          body.entries,
          plan.map(entry => ({path: entry.fileId, parent_rev: entry.rev})),
        );
        await remove([plan[0]]);
        return Response.json({'.tag': 'async_job_id', async_job_id: 'old-sidecars'});
      }
      assert.ok(path.endsWith('/delete_batch/check'));
      assert.deepEqual(body, {async_job_id: 'old-sidecars'});
      return Response.json({error_summary: 'internal_error/...'}, {status: 409});
    },
    async adapter => {
      f.files.deleteBatch = (entries, attempt) => {
        plan = entries;
        return adapter.files.deleteBatch(entries, attempt);
      };
      f.files.checkDeleteBatch = adapter.files.checkDeleteBatch;
      await assert.rejects(f.run());
      assert.equal(f.data.state.namespaceJob.jobId, 'old-sidecars');
      assert.equal(f.entries.has(plan[0].sourcePath), false);
      assert.equal(f.entries.has(plan[1].sourcePath), true);
      assert.ok(owner(f));
      assert.deepEqual((await publish(peer, f.files, 'other-song')).moved, []);
      await remove([plan[1]]);
      await f.run();
      assert.equal(f.data.state.namespaceJob, undefined);
      assert.equal(owner(f), null);
      assert.deepEqual((await publish(peer, f.files, 'other-song')).moved, ['other-song']);
    },
  );
  assert.deepEqual(calls, ['/2/files/delete_batch', '/2/files/delete_batch/check', '/2/files/delete_batch/check']);
  assert.equal(
    f.calls.some(([kind]) => kind === 'metadata'),
    false,
  );
});
test('namespace contract: a successful job receipt reaches its journal even when the local generation changes during fetch', async () => {
  let allowed = true;
  await adapterTest(
    async () => {
      allowed = false;
      return Response.json({'.tag': 'async_job_id', async_job_id: 'accepted-before-edit'});
    },
    async adapter => {
      assert.deepEqual(await adapter.files.deleteBatch([deletion('a')]), {asyncJobId: 'accepted-before-edit'});
    },
    () => {
      if (!allowed) throw new DeferredSync('changed', 'new generation');
    },
  );
});
test('namespace contract: malformed batch results cannot acknowledge work', async () => {
  for (const value of [
    {'.tag': 'complete', entries: []},
    {'.tag': 'complete', entries: [{'.tag': 'success', success: {metadata: {id: 'wrong-shape'}}}]},
    {'.tag': 'async_job_id'},
  ])
    await adapterTest(
      async () => Response.json(value),
      async adapter => {
        await assert.rejects(
          adapter.files.createFoldersBatch([{key: 'a', path: '/A'}]),
          error => error.info.code === 'SYNC-008',
        );
      },
    );
});

test('namespace recovery: a rejected empty-folder delete checks for new contents after token renewal', async () => {
  const folder = {id: 'id:retired', path: '/Songbooks/Retired', folder: true};
  const added = {id: 'id:new', path: `${folder.path}/New.cho`, rev: 'new', folder: false};
  const entries = [folder],
    calls = [];
  const book = {id: 'retired', name: 'Retired', path: folder.path, folderId: folder.id, deleted: true};
  const manifest = {books: {retired: book}, songs: {}},
    state = {manifest, library: {value: manifest}, folders: {}, reservations: {}};
  const noop = () => {};
  await adapterTest(
    async (url, init) => {
      const route = new URL(url).pathname;
      calls.push(route);
      if (route === '/oauth2/token') {
        entries.push(added);
        return Response.json({access_token: 'renewed', expires_in: 3600});
      }
      assert.equal(route, '/2/files/delete_batch');
      assert.deepEqual(JSON.parse(init.body), {entries: [{path: folder.id}]});
      if (calls.filter(call => call === route).length === 1)
        return Response.json({error: {'.tag': 'expired_access_token'}}, {status: 401});
      entries.length = 0; // Dropbox recursively deletes the contents of a folder.
      return Response.json({
        '.tag': 'complete',
        entries: [{'.tag': 'success', metadata: {'.tag': 'folder', id: folder.id, path_display: folder.path}}],
      });
    },
    async adapter => {
      const files = {
        ...adapter.files,
        async metadataSnapshot() {
          calls.push('snapshot');
          return structuredClone(entries);
        },
      };
      const queue = namespaceQueue(files, state, {
        check: noop,
        save: noop,
        receipt: noop,
        freshList: async () => [],
        find: noop,
        removed: noop,
        moved: noop,
      });
      await assert.rejects(
        queue.remove([{...deletion('retired', true), sourcePath: folder.path, bookId: book.id}]),
        error => error.reason === 'remote',
      );
      assert.equal(state.namespaceJob, undefined);
      assert.equal(adapter.account().id, 'fixture');
    },
  );
  assert.deepEqual(calls, ['snapshot', '/2/files/delete_batch', '/oauth2/token', 'snapshot']);
  assert.deepEqual(entries, [folder, added]);
});
for (const area of ['Originals', 'Deleted'])
  test(`#163: the queue deletes an empty ${area} folder in a deleted songbook`, async () => {
    const root = {id: 'id:retired', path: '/Songbooks/Retired', folder: true};
    const folder = {id: 'id:area', path: `${root.path}/${area}`, folder: true};
    const entries = [root, folder],
      calls = [];
    const book = {id: 'retired', name: 'Retired', path: root.path, folderId: root.id, deleted: true};
    const manifest = {books: {retired: book}, songs: {}},
      state = {manifest, library: {value: manifest}, folders: {}, reservations: {}};
    const noop = () => {};
    await adapterTest(
      async (url, init) => {
        const route = new URL(url).pathname;
        calls.push(route);
        assert.equal(route, '/2/files/delete_batch');
        assert.deepEqual(JSON.parse(init.body), {entries: [{path: folder.id}]});
        entries.splice(entries.indexOf(folder), 1);
        return Response.json({
          '.tag': 'complete',
          entries: [{'.tag': 'success', metadata: {'.tag': 'folder', id: folder.id, path_display: folder.path}}],
        });
      },
      async adapter => {
        const files = {
          ...adapter.files,
          async metadataSnapshot() {
            calls.push('snapshot');
            return structuredClone(entries);
          },
        };
        const queue = namespaceQueue(files, state, {
          check: noop,
          save: noop,
          receipt: noop,
          freshList: async () => [],
          find: noop,
          removed: noop,
          moved: noop,
        });
        await queue.remove([{...deletion('area', true), sourcePath: folder.path, bookId: book.id}]);
        assert.equal(state.namespaceJob, undefined);
      },
    );
    assert.deepEqual(calls, ['snapshot', '/2/files/delete_batch']);
    assert.deepEqual(entries, [root]);
  });

test('namespace recovery: a rejected folder create checks its parent identity after token renewal', async () => {
  const root = {id: 'id:book', path: '/Songbooks/Book', folder: true};
  const book = {id: 'book', name: 'Book', path: root.path, folderId: root.id};
  const entries = [root],
    calls = [];
  const manifest = {books: {book}, songs: {}},
    state = {manifest, library: {value: manifest}, folders: {}, reservations: {}};
  const noop = () => {};
  await adapterTest(
    async (url, init) => {
      const route = new URL(url).pathname;
      calls.push(route);
      if (route === '/oauth2/token') {
        entries[0] = {...root, path: '/Songbooks/Renamed'};
        entries.push({...root, id: 'id:unrelated'});
        return Response.json({access_token: 'renewed', expires_in: 3600});
      }
      assert.equal(route, '/2/files/create_folder_batch');
      assert.deepEqual(JSON.parse(init.body).paths, [root.path + '/Private']);
      if (calls.filter(call => call === route).length === 1)
        return Response.json({error: {'.tag': 'expired_access_token'}}, {status: 401});
      throw new Error('Creation would use the unrelated replacement parent');
    },
    async adapter => {
      const files = {
        ...adapter.files,
        async metadataSnapshot() {
          calls.push('snapshot');
          return structuredClone(entries);
        },
      };
      const queue = namespaceQueue(files, state, {
        check: noop,
        save: noop,
        receipt: noop,
        freshList: async () => [],
        find: path => entries.find(entry => entry.path === path),
        removed: noop,
        moved: noop,
      });
      await assert.rejects(queue.folders([{key: 'private', path: root.path + '/Private'}]), RetrySync);
      assert.equal(state.namespaceJob, undefined);
    },
  );
  assert.deepEqual(calls, ['snapshot', '/2/files/create_folder_batch', '/oauth2/token', 'snapshot']);
});

for (const status of [500, 408])
  test(`namespace contract: HTTP${status} followed by a new-generation guard retains the already submitted ID move`, async () => {
    const f = fixture();
    f.change(d => {
      d.songs[0].origin.filename = 'Song.cho';
      d.songbooks.push({id: 'target', name: 'Target'});
    });
    await f.run();
    f.change(d => {
      d.songs[0].songbookId = 'target';
    });
    const generation = f.data.journal.generation,
      move = f.files.moveBatch;
    let launched = 0;
    await adapterTest(
      async url => {
        assert.ok(url.endsWith('/move_batch_v2'));
        launched++;
        f.change(d => {
          d.personal[0].capo = 9;
        });
        return Response.json({error_summary: 'uncertain/'}, {status});
      },
      async adapter => {
        f.files.moveBatch = adapter.files.moveBatch;
        await assert.rejects(f.run(), error => error instanceof SubmittedBatchInterruption);
        assert.equal(f.data.state.namespaceJob.submitted, true);
        assert.equal(launched, 1);
      },
      () => {
        if (f.data.journal.generation !== generation) throw new DeferredSync('changed', 'new generation');
      },
    );
    // #171 1: the file still lies in its source book, so the next run checks that and sends the move again.
    f.files.moveBatch = async entries => {
      launched++;
      return move(entries);
    };
    await assert.rejects(f.run(), RetrySync);
    assert.equal(f.data.state.namespaceJob, undefined);
    assert.equal(launched, 1);
    await f.run();
    assert.equal(launched, 2);
    assert.equal(JSON.parse(f.entries.get('/.app/library.json').text).songs.one.songbookId, 'target');
  });

test('#107: an import folder is deleted with its content only while its import is being removed', async () => {
  const root = {id: 'id:book', path: '/Songbooks/Book', folder: true},
    folder = {id: 'id:import', path: '/Songbooks/Book/Import/Bandet', folder: true},
    copy = {id: 'id:copy', path: '/Songbooks/Book/Import/Bandet/Alfa.cho', rev: 'r1'};
  const book = {id: 'book', name: 'Book', path: root.path, folderId: root.id};
  const manifest = {books: {book}, songs: {}},
    state = {manifest, library: {value: manifest}, folders: {}, reservations: {}, sharedImports: {status: {}}};
  const sent = [],
    noop = () => {};
  const files = {
    metadataSnapshot: async () => [root, folder, copy],
    async deleteBatch(entries) {
      sent.push(entries.map(entry => entry.path));
      return {entries: entries.map(() => ({value: folder}))};
    },
  };
  const queue = namespaceQueue(files, state, {
    check: noop,
    save: noop,
    receipt: noop,
    freshList: async () => [],
    find: noop,
    removed: noop,
    moved: noop,
  });
  const entry = (sourcePath = folder.path) => ({
    key: 'import:bandet',
    path: folder.id,
    fileId: folder.id,
    folder: true,
    category: 'import',
    sourcePath,
  });
  // Without a pending removal the job is dropped, so it can never block the sync.
  await assert.rejects(queue.remove([entry()]), RetrySync);
  assert.equal(state.namespaceJob, undefined);
  state.sharedImports.removing = {bandet: true};
  // Only a folder directly in Import is an import folder.
  await assert.rejects(queue.remove([entry('/Songbooks/Book/Import')]), /Ugyldig fullmakt/);
  delete state.namespaceJob;
  // A folder renamed or moved since the job was planned is left as it is.
  await assert.rejects(queue.remove([entry('/Songbooks/Book/Import/Gammelt')]), RetrySync);
  assert.equal(state.namespaceJob, undefined);
  // So is a folder in a deleted songbook; it is archived with the book.
  book.deleted = true;
  await assert.rejects(queue.remove([entry()]), RetrySync);
  delete book.deleted;
  assert.deepEqual(sent, []);
  // The folder is not empty; an import folder goes with its content.
  await queue.remove([entry()]);
  assert.deepEqual(sent, [[folder.id]]);
});
