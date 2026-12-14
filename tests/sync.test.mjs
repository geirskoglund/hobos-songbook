import {storageSaved} from './saved-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {direction, mergeManifest, hash, parsePersonal} from '../src/sync/model.ts';
import {emptyJournal} from '../src/core/sync-model.ts';
import {emptyManifest, newSyncState} from '../src/sync/state.ts';
import {syncEngine} from '../src/sync/engine.ts';
import {pkceChallenge, dropboxConfig} from '../src/adapters/dropbox.ts';
import {fixture, song} from './sync-fixture.mjs';
import {RetrySync} from '../src/core/failure.ts';

test('AK37-01: official clients and RFC7636 S256 vector', async () => {
  assert.equal(
    await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
  assert.notEqual(dropboxConfig('production').key, dropboxConfig('test').key);
  assert.equal(dropboxConfig('test').redirect, 'https://geirskoglund.github.io/hobos-songbook/test/');
});
test('AK37-04: complete three-way matrix, unknown base, full chorus comparison', () => {
  for (const [l, r, b, manual, want] of [
    [1, 1, 1, true, 'same'],
    [2, 1, 1, true, 'upload'],
    [1, 2, 1, true, 'download'],
    [2, 3, 1, true, 'conflict'],
    [2, 2, 1, true, 'same'],
    [1, 2, 1, false, 'remote'],
    [1, 2, undefined, true, 'conflict'],
    [1, undefined, undefined, true, 'upload'],
  ])
    assert.equal(direction(l, r, b, manual), want);
  assert.equal(direction({chorus: {a: true}}, {chorus: {a: false}}, {chorus: {}}, true), 'conflict');
});
test('AK37-09: independent identities merge in either order; unsafe names stop; a rename on both sides is a conflict (#171 2)', () => {
  const base = emptyManifest(),
    a = emptyManifest(),
    b = emptyManifest();
  a.books.a = {id: 'a', name: 'A'};
  b.books.b = {id: 'b', name: 'B'};
  assert.deepEqual(mergeManifest(base, a, b).books, mergeManifest(base, b, a).books);
  b.books.b.name = 'A';
  assert.throws(() => mergeManifest(base, a, b), /Flere sangbøker/);
  base.books.a = {id: 'a', name: 'Basis'};
  a.books.a.name = 'Lokalt';
  b.books = {a: {id: 'a', name: 'Dropbox'}};
  // The Dropbox name applies until the user chooses, and the conflict is given to the caller.
  const named = [];
  assert.equal(mergeManifest(base, a, b, conflict => named.push(conflict)).books.a.name, 'Dropbox');
  assert.deepEqual(named, [{kind: 'book-name', songbookId: 'a', name: 'Basis', local: 'Lokalt', remote: 'Dropbox'}]);
  // A deletion is no name conflict: it stops as before.
  a.books.a.deleted = true;
  assert.throws(() => mergeManifest(base, a, b, () => assert.fail()), /samordnes trygt/);
});
test('AK37-02/03: empty cloud, BOM/CRLF text, personal sidecar, repeat and new device', async () => {
  const f = fixture();
  f.change(d => (d.songs[0].original = '\uFEFF{t: Sang}\r\n[C]Ord\r\n{x_future: behold}\r\n'));
  await f.run();
  const manifest = JSON.parse((await f.files.read('/.app/library.json')).text),
    link = manifest.songs.one;
  assert.equal((await f.files.read(link.path)).text, f.data.songs[0].original);
  // #262: an imported text file gives only its .cho file, with no copy in Originals.
  assert.equal([...f.entries.values()].filter(e => /\/Originals(\/|$)/i.test(e.path)).length, 0);
  const person = parsePersonal((await f.files.read('/.app/songs/one.json')).text, 'one');
  assert.equal(person.data.capo, 2);
  assert.equal(person.original.hash, await hash(f.data.songs[0].original));
  const count = f.entries.size;
  await f.run();
  assert.equal(f.entries.size, count);
  f.data = {
    songs: [],
    songbooks: [{id: 'standard', name: 'Standard'}],
    personal: [],
    journal: emptyJournal(),
    state: newSyncState('account'),
  };
  await f.run();
  assert.equal(f.data.songs[0].id, 'one');
  assert.equal(f.data.personal[0].capo, 2);
  assert.equal(f.data.songbooks.length, 1);
});
test('AK37-04: auto upload preserves timestamp and does not apply remote edits', async () => {
  const f = fixture();
  await f.run();
  const time = f.data.state.lastManual,
    link = f.data.state.manifest.songs.one;
  let remote = await f.files.read(link.path);
  await f.files.write(link.path, '{t: Fra Dropbox}\nNy tekst', remote.rev);
  const before = f.calls.length;
  await f.run(false);
  assert.equal(f.data.songs[0].title, 'En sang');
  assert.equal(f.data.state.lastManual, time);
  assert.equal(f.data.state.pending, false);
  assert.equal(f.calls.length, before);
  await f.run(true);
  assert.equal(f.data.songs[0].title, 'Fra Dropbox');
});
test('AK37-05: lost upload response retries same path with no duplicates', async () => {
  const f = fixture();
  await f.run();
  f.change(d => (d.songs[0].original = '{t: Ny tekst}\nOrd'));
  const path = f.data.state.manifest.songs.one.path;
  f.fail(path);
  const result = await f.run();
  assert.equal(result.pending, true);
  const count = f.entries.size;
  await f.run();
  assert.equal(f.entries.size, count);
  assert.equal(f.data.state.pending, false);
});
test('AK37-06: independent simultaneous conflicts can be deferred and chosen sequentially', async () => {
  const f = fixture();
  await f.run();
  const link = f.data.state.manifest.songs.one;
  const content = await f.files.read(link.path),
    person = await f.files.read('/.app/songs/one.json');
  await f.files.write(link.path, '{t: Sky}\nSky', content.rev);
  let p = JSON.parse(person.text);
  p.data.capo = 4;
  await f.files.write(person.path, JSON.stringify(p), person.rev);
  f.change(d => {
    d.songs[0].original = '{t: Lokal}\nLokal';
    d.personal[0].capo = 7;
  });
  await f.run();
  assert.equal(f.data.state.conflicts.length, 2);
  const old = (await f.files.read(link.path)).text;
  let c = f.data.state.conflicts.find(c => c.kind === 'content');
  await f.run(true, {conflict: c, choice: 'dropbox'});
  assert.equal(f.data.state.conflicts.length, 1);
  assert.equal((await f.files.read(link.path)).text, old);
  c = f.data.state.conflicts[0];
  await f.run(true, {conflict: c, choice: 'local'});
  assert.equal(f.data.state.conflicts.length, 0);
  assert.equal(f.data.songs[0].title, 'Sky');
  assert.equal(f.data.personal[0].capo, 7);
});
test('AK37-07: paused or stale generation cannot apply an incoming response', async () => {
  const f = fixture();
  await f.run();
  const before = structuredClone(f.data.songs);
  const changes = f.files.changes;
  f.files.changes = async cursor => {
    const result = await changes(cursor);
    f.pause();
    return result;
  };
  await assert.rejects(f.run(), /pauset/);
  assert.deepEqual(f.data.songs, before);
});
/** An Originals copy as an earlier version left it (#262). */
async function earlierCopy(f) {
  await f.files.folder('/Songbooks/Standard/Originals');
  return f.files.write('/Songbooks/Standard/Originals/en.txt', 'Kilde', null);
}
test('AK37-08: rename and deletion preserve unknown Originals and book tombstone', async () => {
  const f = fixture();
  await f.run();
  await earlierCopy(f);
  f.change(d => (d.songbooks[0].name = 'Endret navn'));
  await f.run();
  assert.equal((await f.files.read('/.app/library.json')).text.includes('Endret navn'), true);
  assert.equal(
    [...f.entries.values()].some(e => e.path.startsWith('/Songbooks/Standard/')),
    false,
  );
  f.change(d => {
    d.songbooks.push({id: 'target', name: 'Mål'});
    d.songs[0].songbookId = 'target';
    d.journal.deletedBooks.standard = {id: 'standard', name: 'Endret navn', deleted: true};
    d.songbooks = d.songbooks.filter(b => b.id !== 'standard');
  });
  await f.run();
  const manifest = JSON.parse((await f.files.read('/.app/library.json')).text);
  assert.equal(manifest.books.standard.deleted, true);
  assert.equal((await f.files.list(manifest.books.standard.archive.path + '/Originals')).length, 1);
  assert.match(manifest.songs.one.path, /\/Mål\/Private\//);
  await f.run();
  assert.equal(
    f.data.songbooks.some(b => b.id === 'standard'),
    false,
  );
});
test('#163: the book Deleted folder follows the book folder to the archive', async () => {
  const f = fixture();
  await f.run(true);
  await f.files.write('/Songbooks/Standard/Deleted/Gammel.cho', '{t: Gammel}\nOrd', null);
  const kept = f.entries.get('/songbooks/standard/deleted/gammel.cho');
  f.change(d => {
    d.songbooks.push({id: 'target', name: 'Mål'});
    d.songs[0].songbookId = 'target';
    d.journal.deletedBooks.standard = {id: 'standard', name: 'Standard', deleted: true};
    d.songbooks = d.songbooks.filter(b => b.id !== 'standard');
  });
  // Moving the song and archiving the folder finish in one run (#158).
  await f.run(true);
  assert.equal(f.data.state.pending, false);
  const manifest = JSON.parse((await f.files.read('/.app/library.json')).text);
  assert.ok(manifest.books.standard.archive?.done);
  const archived = await f.files.list(manifest.books.standard.archive.path + '/Deleted');
  assert.deepEqual(
    archived.map(e => [e.id, e.path.split('/').at(-1)]),
    [[kept.id, 'Gammel.cho']],
  );
});
test('AK37-04: independent personal upload does not accept remotely changed content', async () => {
  const f = fixture();
  await f.run();
  const link = f.data.state.manifest.songs.one,
    old = f.data.songs[0].original;
  const remote = await f.files.read(link.path);
  await f.files.write(link.path, '{t: Ny skytekst}\nSky', remote.rev);
  f.change(d => (d.personal[0].capo = 5));
  await f.run(false);
  assert.equal(f.data.songs[0].original, old);
  assert.equal(f.data.state.conflicts.length, 0);
  const p = JSON.parse((await f.files.read('/.app/songs/one.json')).text);
  assert.equal(p.data.capo, 5);
  assert.equal(p.original.hash, await hash(old));
  await f.run();
  assert.equal(f.data.songs[0].title, 'Ny skytekst');
  assert.equal(f.data.personal[0].capo, 5);
});
test('AK37-03/06: create new file remaps annotation anchors and retains original identity', async () => {
  const f = fixture();
  f.change(d => {
    d.personal[0].notes = {note: {line: 0, text: 'Notat'}};
    d.personal[0].annotations = {
      'source/line:1': {
        anchor: {songId: 'one', sourceLine: 1, occurrence: 'source/line:1'},
        highlights: [{start: 0, end: 3}],
      },
    };
  });
  await f.run();
  const link = f.data.state.manifest.songs.one;
  const remote = await f.files.read(link.path);
  await f.files.write(link.path, '{t: Sky}\nOrd', remote.rev);
  f.change(d => (d.songs[0].original = '{t: Lokal}\nOrd'));
  await f.run();
  await f.run(true, {conflict: f.data.state.conflicts[0], choice: 'copy'});
  assert.equal(f.data.songs.find(s => s.id === 'one').title, 'Sky');
  const copy = f.data.songs.find(s => s.id !== 'one');
  assert.ok(copy);
  assert.equal(copy.original, '{t: Lokal}\nOrd');
  assert.equal(f.data.personal.find(p => p.songId === copy.id).annotations['source/line:1'].anchor.songId, copy.id);
  await f.run(false);
  assert.equal(Object.keys(JSON.parse((await f.files.read('/.app/library.json')).text).songs).length, 2);
});
test('AK37-01: single-use callback, exact environment, granted scopes, refresh, disconnect and revoked access', async () => {
  const env = {channel: 'test', namespace: 'hobos-songbook-test'},
    values = new Map(),
    pending = new Map();
  const old = {
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    location: globalThis.location,
    history: globalThis.history,
    navigator: globalThis.navigator,
  };
  const mem = map => ({
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key),
  });
  let loc = new URL(dropboxConfig('test').redirect + '?code=one-use&state=known'),
    requests = [],
    revoked = false;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {locks: {request: async (_name, run) => run()}},
  });
  globalThis.localStorage = mem(values);
  globalThis.sessionStorage = mem(pending);
  globalThis.location = loc;
  globalThis.history = {
    replaceState(_state, _unused, path) {
      loc = new URL(path, loc);
      globalThis.location = loc;
    },
  };
  const {dropboxAdapter, requiredScopes} = await import('../src/adapters/dropbox.ts');
  const adapter = dropboxAdapter(env, storageSaved(env), async (url, options) => {
    requests.push({url, options});
    if (url.endsWith('/oauth2/token'))
      return new Response(
        JSON.stringify({
          access_token: 'access',
          refresh_token: 'refresh',
          expires_in: 0,
          account_id: 'dbid:one',
          scope: requiredScopes.join(' '),
        }),
      );
    if (url.endsWith('/get_current_account'))
      return new Response(
        JSON.stringify({account_id: 'dbid:one', name: {display_name: 'Navn'}, email: 'navn@eksempel.no'}),
      );
    if (url.endsWith('/token/revoke')) {
      revoked = true;
      return new Response('null');
    }
    return new Response(JSON.stringify({error_summary: 'invalid_access_token/'}), {status: 401});
  });
  try {
    pending.set(
      'hobos-songbook-test:dropbox-pkce-v1',
      JSON.stringify({
        state: 'known',
        verifier: 'verifier',
        redirect: dropboxConfig('test').redirect,
        created: Date.now(),
      }),
    );
    assert.equal(await adapter.callback(), true);
    assert.equal(loc.search, '');
    assert.equal(await adapter.callback(), false);
    assert.equal(adapter.account().id, 'dbid:one');
    await assert.rejects(
      adapter.files.read('/.app/library.json'),
      error => error.info?.code === 'SYNC-004' && error.info.signal === 'reconnect',
    );
    assert.equal(adapter.account(), null);
    assert.ok(
      requests.some(
        r => r.options.body instanceof URLSearchParams && r.options.body.get('grant_type') === 'refresh_token',
      ),
    );
    globalThis.location = new URL(dropboxConfig('test').redirect + '?code=replay&state=known');
    await assert.rejects(adapter.callback(), /ugyldig eller utløpt/);
    values.set(
      'hobos-songbook-test:dropbox-auth-v1',
      JSON.stringify({version: 1, accountId: 'dbid:one', refreshToken: 'refresh', accessToken: 'access'}),
    );
    assert.equal(await adapter.disconnect(), true);
    assert.equal(revoked, true);
    assert.equal(values.size, 0);
    assert.equal(
      dropboxAdapter(
        {...env, channel: 'production', namespace: 'hobos-songbook-production'},
        storageSaved({...env, channel: 'production', namespace: 'hobos-songbook-production'}),
      ).account(),
      null,
    );
  } finally {
    for (const [key, value] of Object.entries(old))
      Object.defineProperty(globalThis, key, {configurable: true, writable: true, value});
  }
});
test('AK37-09: two devices upload independent books/songs in both orders without automatic local import', async () => {
  for (const reverse of [false, true]) {
    const a = fixture(),
      b = fixture();
    a.change(d => {
      d.songbooks.push({id: 'a', name: 'A'});
      d.songs[0].songbookId = 'a';
    });
    b.change(d => {
      d.songbooks.push({id: 'b', name: 'B'});
      d.songs = [song('two', 'b')];
      d.personal = [{songId: 'two', version: 3, chorus: {}, tuning: 'DADGAD'}];
    });
    const runA = manual => syncEngine(a.storage, a.files, 'account', {valid: () => true, changed() {}}).run(manual),
      runB = manual => syncEngine(b.storage, a.files, 'account', {valid: () => true, changed() {}}).run(manual);
    if (reverse) {
      await runB(false);
      await runA(false);
    } else {
      await runA(false);
      await runB(false);
    }
    assert.equal(a.data.songs.length, 1);
    assert.equal(b.data.songs.length, 1);
    assert.equal(Object.keys(JSON.parse((await a.files.read('/.app/library.json')).text).songs).length, 2);
    await runA(true);
    await runB(true);
    assert.deepEqual(a.data.songs.map(s => s.id).sort(), ['one', 'two']);
    assert.deepEqual(b.data.songs.map(s => s.id).sort(), ['one', 'two']);
    assert.deepEqual(a.data.songbooks.map(s => s.id).sort(), ['a', 'b', 'standard']);
  }
});
test('AK37-08/09: reused name gets a new folder while the historical remnant remains archived', async () => {
  const f = fixture();
  await f.run();
  await earlierCopy(f);
  const old = f.data.state.manifest.books.standard.folderId;
  f.change(d => {
    d.songbooks.push({id: 'target', name: 'Mål'});
    d.songs[0].songbookId = 'target';
    d.journal.deletedBooks.standard = {id: 'standard', name: 'Standard', deleted: true};
    d.songbooks = d.songbooks.filter(b => b.id !== 'standard');
  });
  await f.run();
  const path = f.data.state.manifest.books.standard.archive.path;
  f.change(d => d.songbooks.push({id: 'different', name: 'Standard'}));
  await f.run();
  assert.equal(f.data.state.pending, false);
  assert.notEqual(f.data.state.manifest.books.different.folderId, old);
  assert.equal((await f.files.list(path + '/Originals')).length, 1);
  assert.equal((await f.files.list('/Songbooks/Standard/Originals')).length, 0);
});

test('AK37-06: a dialog choice cannot overwrite a Dropbox revision created while it was open', async () => {
  const f = fixture();
  await f.run();
  const link = f.data.state.manifest.songs.one;
  let remote = await f.files.read(link.path);
  await f.files.write(link.path, '{t: Sky én}\nOrd', remote.rev);
  f.change(d => (d.songs[0].original = '{t: Lokal}\nOrd'));
  await f.run();
  const conflict = f.data.state.conflicts[0];
  remote = await f.files.read(link.path);
  const newer = await f.files.write(link.path, '{t: Sky to}\nNyere', remote.rev);
  await f.run(true, {conflict, choice: 'local'});
  assert.equal((await f.files.read(link.path)).text, newer.text);
  assert.equal(f.data.state.conflicts[0].contentRev, newer.rev);
  assert.equal(f.data.songs[0].original, '{t: Lokal}\nOrd');
});
test('AK37-08: real adapter checks all listing pages and keeps a folder with later-page content', async () => {
  const {dropboxAdapter} = await import('../src/adapters/dropbox.ts');
  const old = globalThis.localStorage;
  const calls = [];
  globalThis.localStorage = {
    getItem: () =>
      JSON.stringify({
        version: 1,
        accountId: 'account',
        refreshToken: 'refresh',
        accessToken: 'access',
        expires: Date.now() + 3600000,
      }),
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {locks: {request: async (_key, run) => run()}},
  });
  const adapter = dropboxAdapter(
    {channel: 'test', namespace: 'hobos-songbook-test'},
    storageSaved({channel: 'test', namespace: 'hobos-songbook-test'}),
    async (url, options) => {
      const body = JSON.parse(options.body ?? 'null');
      calls.push(url);
      if (url.endsWith('/get_metadata'))
        return Response.json({'.tag': 'folder', id: 'id:folder', path_display: '/Songbooks/Bok'});
      if (url.endsWith('/list_folder')) return Response.json({entries: [], has_more: true, cursor: 'page2'});
      if (url.endsWith('/list_folder/continue')) {
        assert.equal(body.cursor, 'page2');
        return Response.json({
          entries: [{'.tag': 'file', id: 'id:unknown', path_display: '/Songbooks/Bok/ukjent.pdf'}],
          has_more: false,
        });
      }
      throw Error('Unexpected delete or endpoint');
    },
  );
  try {
    assert.equal(await adapter.files.removeEmpty('/Songbooks/Bok'), false);
    assert.ok(calls.some(url => url.endsWith('/list_folder/continue')));
    assert.ok(!calls.some(url => url.endsWith('/delete_v2')));
  } finally {
    globalThis.localStorage = old;
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
  }
});
test('AK37-08: manual sync follows a folder rename with the same book and folder identities', async () => {
  const f = fixture();
  await f.run();
  await earlierCopy(f);
  const book = f.data.state.manifest.books.standard;
  await f.files.move(book.folderId, '/Songbooks/Nytt navn');
  // An automatic run leaves the rename for manual sync, without a failure.
  const automatic = await f.run(false);
  assert.equal(automatic.failure, undefined);
  assert.equal(f.data.songbooks[0].name, 'Standard');
  await f.run();
  assert.equal(f.data.songbooks[0].name, 'Nytt navn');
  assert.equal(f.data.songbooks[0].id, 'standard');
  assert.equal(f.data.state.manifest.books.standard.folderId, book.folderId);
  assert.equal((await f.files.list('/Songbooks/Nytt navn/Originals')).length, 1);
  assert.equal(
    [...f.entries.values()].some(e => e.path.startsWith('/Songbooks/Standard')),
    false,
  );
  await f.run();
  assert.equal(f.data.songbooks.length, 1);
  assert.deepEqual(
    f.data.songs.map(s => [s.id, s.songbookId]),
    [['one', 'standard']],
  );
});
test('AK37-08: one manual sync adopts a book rename and a new empty book, and the song keeps its ID and book', async () => {
  const f = fixture();
  await f.run();
  const book = f.data.state.manifest.books.standard;
  await f.files.move(book.folderId, '/Songbooks/Nytt navn');
  await f.files.folder('/Songbooks/Tom bok fra Dropbox');
  await f.run();
  assert.equal(f.data.songbooks.find(b => b.id === 'standard').name, 'Nytt navn');
  assert.equal(f.data.songbooks.filter(b => b.name === 'Tom bok fra Dropbox').length, 1);
  assert.deepEqual(
    f.data.songs.map(s => [s.id, s.songbookId]),
    [['one', 'standard']],
  );
  assert.equal(f.data.state.manifest.songs.one.songbookId, 'standard');
  assert.equal(f.data.state.pending, false);
  assert.equal(
    [...f.entries.values()].some(e => e.path.startsWith('/Songbooks/Standard')),
    false,
  );
  await f.run();
  assert.equal(f.data.songbooks.length, 2);
  assert.deepEqual(
    f.data.songs.map(s => [s.id, s.songbookId]),
    [['one', 'standard']],
  );
});
test('AK37-01/05/07: adapter awaits the account/session guard again after acquiring a token', async () => {
  const {dropboxAdapter} = await import('../src/adapters/dropbox.ts');
  const oldStorage = globalThis.localStorage,
    descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let current = 'a',
    sent = 0;
  globalThis.localStorage = {
    getItem: () =>
      JSON.stringify({
        version: 1,
        accountId: current,
        refreshToken: 'refresh',
        accessToken: current,
        expires: Date.now() + 3600000,
      }),
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: async (_key, run) => {
          current = 'b';
          return run();
        },
      },
    },
  });
  const adapter = dropboxAdapter(
    {channel: 'test', namespace: 'hobos-songbook-test'},
    storageSaved({channel: 'test', namespace: 'hobos-songbook-test'}),
    async () => {
      sent++;
      return Response.json({});
    },
    async () => {
      await Promise.resolve();
      if (adapter.account()?.id !== 'a') throw Error('connection changed');
    },
  );
  try {
    await assert.rejects(adapter.files.write('/.app/library.json', '{}', null), /connection changed/);
    assert.equal(sent, 0);
  } finally {
    globalThis.localStorage = oldStorage;
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
  }
});
test('AK37-05/07: crash keeps dirty work until manual sync, including failed sync and ordinary conflicts', async () => {
  const f = fixture();
  await f.run();
  const id = f.data.state.manifest.songs.one.path;
  let remote = await f.files.read(id);
  await f.files.write(id, '{t: Dropbox etter krasj}\nSky', remote.rev);
  f.change(d => {
    d.journal.recoveryRequired = true;
    d.songs[0].original = '{t: Lokal etter krasj}\nLokal';
  });
  const before = f.calls.length;
  await assert.rejects(f.run(false), /venter på Synkroniser/);
  assert.equal(f.calls.length, before);
  assert.equal(f.data.journal.recoveryRequired, true);
  await f.run(true);
  assert.equal(f.data.state.conflicts.length, 1);
  assert.equal(f.data.journal.recoveryRequired, true);
  await f.run(true, {conflict: f.data.state.conflicts[0], choice: 'local'});
  assert.equal(f.data.journal.recoveryRequired, false);
  assert.equal((await f.files.read(id)).text, '{t: Lokal etter krasj}\nLokal');
});
test('AK37-08: a new empty Dropbox folder becomes exactly one book only on manual sync', async () => {
  const f = fixture();
  await f.run();
  await f.files.folder('/Songbooks/Tom fra Dropbox');
  await f.run(false);
  assert.equal(f.data.songbooks.length, 1);
  await f.run();
  const book = f.data.songbooks.find(b => b.name === 'Tom fra Dropbox');
  assert.ok(book);
  await f.run();
  assert.equal(f.data.songbooks.filter(b => b.name === book.name).length, 1);
  assert.equal((await f.files.list('/Songbooks/Tom fra Dropbox')).length, 4);
});
test('the first connection makes the book folder Standard with Private, Shared and Import as folders, and no Originals (#262)', async () => {
  const f = fixture();
  const state = await f.run(true);
  assert.equal(state.failure, undefined);
  for (const path of [
    '/Songbooks',
    '/Songbooks/Standard',
    '/Songbooks/Standard/Private',
    '/Songbooks/Standard/Shared',
    '/Songbooks/Standard/Import',
  ])
    assert.equal(f.entries.get(path.toLowerCase())?.folder, true, path);
  assert.equal(f.entries.has('/songbooks/standard/originals'), false);
  assert.equal(f.data.state.pending, false);
});
test('#163: a new songbook gets the Deleted folder beside the other areas', async () => {
  const f = fixture();
  await f.run(true);
  assert.equal(f.entries.get('/songbooks/standard/deleted')?.folder, true);
});
test('#163: a book folder discovered in Dropbox gets the Deleted folder', async () => {
  const f = fixture();
  await f.run(true);
  await f.files.folder('/Songbooks/Ny');
  await f.run(true);
  assert.equal(f.entries.get('/songbooks/ny/deleted')?.folder, true);
});
test('#163: an existing songbook gets the Deleted folder on the next run that has work', async () => {
  const f = fixture();
  await f.run(true);
  f.entries.delete('/songbooks/standard/deleted');
  f.change(d => (d.songs[0].original = '{t: Lokal}\nOrd'));
  await f.run(false);
  assert.equal(f.entries.get('/songbooks/standard/deleted')?.folder, true);
  assert.equal(f.data.state.pending, false);
});
test('AK37-08: interrupted case rename resumes its recorded operation instead of adopting the temporary name', async () => {
  const f = fixture();
  await f.run();
  await earlierCopy(f);
  f.change(d => (d.songbooks[0].name = 'sTANDARD'));
  const move = f.files.move;
  let first = true;
  f.files.move = async (from, to) => {
    const value = await move(from, to);
    if (first) {
      first = false;
      throw Error('lost move response');
    }
    return value;
  };
  await assert.rejects(f.run(), /lost move response/);
  assert.ok(f.data.state.renames.standard);
  await f.run();
  assert.equal(f.data.songbooks[0].name, 'sTANDARD');
  assert.equal(f.data.state.renames.standard, undefined);
  assert.equal(f.data.songbooks.length, 1);
  assert.equal((await f.files.list('/Songbooks/sTANDARD/Originals')).length, 1);
});
test('AK37-08/09: a physically new folder at a deleted book name gets a new identity', async () => {
  const f = fixture();
  await f.run();
  f.change(d => {
    d.songbooks.push({id: 'target', name: 'Mål'});
    d.songs[0].songbookId = 'target';
    d.journal.deletedBooks.standard = {id: 'standard', name: 'Standard', deleted: true};
    d.songbooks = d.songbooks.filter(b => b.id !== 'standard');
  });
  await f.run();
  for (const [key, value] of [...f.entries])
    if (value.path === '/Songbooks/Standard' || value.path.startsWith('/Songbooks/Standard/')) f.entries.delete(key);
  await f.files.folder('/Songbooks/Standard');
  await f.run();
  await f.run();
  const newBook = f.data.songbooks.find(b => b.name === 'Standard');
  assert.ok(newBook);
  assert.notEqual(newBook.id, 'standard');
  assert.equal(f.data.state.manifest.books.standard.deleted, true);
});
test('#215: a personal tempo is stored in the personal layer and synced to another device; «Uten tempo» syncs too', async () => {
  const f = fixture();
  f.change(d => (d.personal[0].tempo = 96));
  await f.run();
  const person = parsePersonal((await f.files.read('/.app/songs/one.json')).text, 'one');
  assert.equal(person.data.tempo, 96);
  assert.equal(person.data.capo, 2);
  const first = f.data;
  // Another device joins and gets the tempo with the other personal adaptations.
  f.data = {
    songs: [],
    songbooks: [{id: 'standard', name: 'Standard'}],
    personal: [],
    setlists: [],
    journal: emptyJournal(),
    state: newSyncState('account'),
  };
  await f.run();
  assert.equal(f.data.personal[0].tempo, 96);
  assert.equal(f.data.personal[0].capo, 2);
  assert.equal(f.data.songs[0].original, first.songs[0].original);
  // The second device removes it; the first device gets «Uten tempo» after Synkroniser.
  f.change(d => (d.personal[0].tempo = 0));
  await f.run();
  f.data = first;
  await f.run();
  assert.equal(f.data.personal[0].tempo ?? 0, 0);
  assert.equal(f.data.personal[0].capo, 2);
});
test('#215: an older personal layer without tempo is read without errors and without losing other data', () => {
  const data = {
    songId: 'one',
    version: 3,
    chorus: {'line:2': true},
    capo: 3,
    tuning: 'DADGAD',
    chordGrid: '| C |',
    notes: {n: {line: 1, text: 'Notat'}},
  };
  const text = JSON.stringify({version: 1, songId: 'one', original: {rev: 'r1', hash: 'a'.repeat(64)}, data});
  const person = parsePersonal(text, 'one');
  assert.deepEqual(person.data, data);
  assert.equal(person.data.tempo, undefined);
});
test('#215: personal tempo changed on both devices is a personal conflict, chosen like capo', async () => {
  const f = fixture();
  await f.run();
  const person = await f.files.read('/.app/songs/one.json');
  const p = JSON.parse(person.text);
  p.data.tempo = 90;
  await f.files.write(person.path, JSON.stringify(p), person.rev);
  f.change(d => (d.personal[0].tempo = 140));
  await f.run();
  assert.equal(f.data.state.conflicts.length, 1);
  assert.equal(f.data.state.conflicts[0].kind, 'personal');
  await f.run(true, {conflict: f.data.state.conflicts[0], choice: 'dropbox'});
  assert.equal(f.data.state.conflicts.length, 0);
  assert.equal(f.data.personal[0].tempo, 90);
});
test('#262: an existing Originals folder and copy stay untouched, and a song that has a copy syncs as before', async () => {
  const f = fixture();
  await f.run();
  // As an earlier version left it: the copy in Originals, named in the library.
  const copy = await earlierCopy(f),
    library = await f.files.read('/.app/library.json'),
    manifest = JSON.parse(library.text);
  manifest.songs.one.originalFile = {fileId: copy.id, path: copy.path};
  await f.files.write('/.app/library.json', JSON.stringify(manifest), library.rev);
  await f.run();
  f.change(d => (d.songs[0].original += '\nNy linje'));
  await f.run();
  const after = JSON.parse((await f.files.read('/.app/library.json')).text);
  assert.equal((await f.files.read(after.songs.one.path)).text, f.data.songs[0].original);
  assert.deepEqual(after.songs.one.originalFile, {fileId: copy.id, path: copy.path});
  const kept = await f.files.read('/Songbooks/Standard/Originals/en.txt');
  assert.deepEqual([kept.id, kept.rev, kept.text], [copy.id, copy.rev, 'Kilde']);
  assert.equal([...f.entries.values()].filter(e => /\/Originals\//i.test(e.path)).length, 1);
  assert.equal(f.data.state.pending, false);
});
test('#262: an Originals copy an earlier version had begun to upload is finished as before, and nothing is left waiting', async () => {
  const f = fixture();
  await f.run();
  // As an earlier version left an interrupted run: the copy written to the staging folder, not yet placed.
  const id = crypto.randomUUID(),
    staged = await f.files.write(`/.app/uploads/${id}.cho`, 'Kilde', null),
    target = '/Songbooks/Standard/Originals/en.txt';
  f.change(d => {
    d.state.uploads ??= {};
    d.state.uploads['original:one'] = {
      key: 'original:one',
      field: 'songs',
      songId: 'one',
      kind: 'original',
      path: target,
      text: 'Kilde',
      rev: null,
      status: 'planned',
      link: {...d.state.manifest.songs.one},
      creation: {path: staged.path, basePath: target, number: 1, file: {...staged, text: 'Kilde'}},
    };
  });
  for (let n = 0; n < 4; n++)
    try {
      await f.run();
      break;
    } catch (error) {
      if (!(error instanceof RetrySync) || n === 3) throw error;
    }
  await f.run();
  assert.equal(f.data.state.pending, false);
  assert.deepEqual(f.data.state.uploads, {});
  const placed = await f.files.read(target);
  assert.equal(placed.id, staged.id);
  assert.equal(placed.text, 'Kilde');
  assert.equal(JSON.parse((await f.files.read('/.app/library.json')).text).songs.one.originalFile.fileId, staged.id);
  assert.equal([...f.entries.values()].filter(e => e.path.startsWith('/.app/uploads/') && !e.folder).length, 0);
});
