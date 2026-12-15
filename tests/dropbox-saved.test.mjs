import {test} from 'node:test';
import assert from 'node:assert/strict';
import {moveLegacySaved, savedConnection, startSavedConnection} from '../src/adapters/dropbox-saved.ts';

/** A store as the local database keeps it, shared by every part of the app that opens it. */
function store(values = new Map()) {
  return {
    values,
    async read(name) {
      return values.get(name) ?? null;
    },
    async write(name, value) {
      const changed = (values.get(name) ?? null) !== value;
      if (value === null) values.delete(name);
      else values.set(name, value);
      return changed;
    },
    async replace(name, expected, value) {
      if ((values.get(name) ?? null) !== expected) return false;
      values.set(name, value);
      return true;
    },
  };
}
/** Channels between parts of the app, as BroadcastChannel delivers them: never to the sender. */
function channels() {
  const all = [];
  return () => {
    const channel = {
      onmessage: null,
      postMessage(data) {
        for (const other of all) if (other !== channel) other.onmessage?.({data});
      },
    };
    all.push(channel);
    return channel;
  };
}

test('a value set is kept at once in this part of the app, and saved for the others', async () => {
  const shared = store(),
    saved = savedConnection(shared);
  const writing = saved.set('auth', 'a');
  assert.equal(saved.get('auth'), 'a');
  await writing;
  assert.equal(shared.values.get('auth'), 'a');
  await saved.set('auth', null);
  assert.equal(saved.get('auth'), null);
  assert.equal(shared.values.has('auth'), false);
});

test('read gives the value another part of the app saved, after this part’s own writes', async () => {
  const shared = store(new Map([['auth', 'old']])),
    saved = savedConnection(shared, undefined, {auth: 'old'});
  shared.values.set('auth', 'other');
  assert.equal(saved.get('auth'), 'old');
  assert.equal(await saved.read('auth'), 'other');
  assert.equal(saved.get('auth'), 'other');
  void saved.set('auth', 'mine');
  assert.equal(await saved.read('auth'), 'mine');
});

test('a change saved in another tab or worker reaches the others, which read it again', async () => {
  const shared = store(),
    channel = channels(),
    here = savedConnection(shared, channel()),
    there = savedConnection(shared, channel());
  const heard = [];
  there.changed(name => heard.push([name, there.get(name)]));
  here.changed(name => heard.push(['self', name]));
  await here.set('auth', 'connected');
  await new Promise(resolve => setTimeout(resolve));
  assert.deepEqual(heard, [['auth', 'connected']]);
  await here.set('rate', 'cooldown');
  await new Promise(resolve => setTimeout(resolve));
  assert.deepEqual(heard.at(-1), ['rate', 'cooldown']);
});

test('a connection saved by an older version is moved once, and the old copy removed', async () => {
  const legacy = new Map([
    ['ns:dropbox-auth-v1', 'auth-from-before'],
    ['ns:dropbox-rate-v1', 'rate-from-before'],
    ['ns:display', 'kept'],
  ]);
  const old = {
    getItem: key => legacy.get(key) ?? null,
    removeItem: key => legacy.delete(key),
  };
  const shared = store();
  await moveLegacySaved(shared, old, 'ns');
  assert.equal(shared.values.get('auth'), 'auth-from-before');
  assert.equal(shared.values.get('rate'), 'rate-from-before');
  assert.deepEqual([...legacy.keys()], ['ns:display']);

  // A value already moved is never replaced by an old copy written again by an older version.
  legacy.set('ns:dropbox-auth-v1', 'stale');
  await moveLegacySaved(shared, old, 'ns');
  assert.equal(shared.values.get('auth'), 'auth-from-before');
  assert.equal(legacy.has('ns:dropbox-auth-v1'), false);
});

test('Dropbox calls and renewal use the saved connection, with no localStorage, as a worker has none', async () => {
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const locks = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {locks: {request: async (name, fn) => (locks.push(name), fn())}},
  });
  assert.equal(globalThis.localStorage, undefined);
  const {dropboxAdapter} = await import('../src/adapters/dropbox.ts');
  const auth = {
    version: 1,
    accountId: 'dbid:fixture',
    name: 'Fixture',
    email: 'fixture@example.invalid',
    accessToken: 'expired',
    refreshToken: 'refresh',
    expires: Date.now() - 1,
  };
  const shared = store(new Map([['auth', JSON.stringify(auth)]])),
    saved = savedConnection(shared, undefined, {auth: JSON.stringify(auth)});
  const bearers = [];
  try {
    const adapter = dropboxAdapter({channel: 'test', namespace: 'hobos-songbook-test'}, saved, async (url, init) => {
      if (url.endsWith('/oauth2/token')) return Response.json({access_token: 'renewed', expires_in: 14400});
      bearers.push(init.headers.Authorization);
      return new Response('text', {headers: {'Dropbox-API-Result': JSON.stringify({id: 'id:file', rev: 'r1'})}});
    });
    assert.equal(adapter.account().id, 'dbid:fixture');
    await adapter.files.read('id:file', '/Songbooks/A/Private/a.cho');
    assert.deepEqual(bearers, ['Bearer renewed']);
    assert.ok(locks.includes('hobos-songbook-test:dropbox-token'));
    assert.equal(JSON.parse(shared.values.get('auth')).accessToken, 'renewed');

    // Another tab renewed meanwhile: the renewal reads the saved connection again and uses its token.
    shared.values.set('auth', JSON.stringify({...auth, accessToken: 'from-other-tab', expires: Date.now() + 3600000}));
    await saved.set('auth', JSON.stringify({...auth, accessToken: 'renewed', expires: Date.now() - 1}));
    shared.values.set('auth', JSON.stringify({...auth, accessToken: 'from-other-tab', expires: Date.now() + 3600000}));
    await adapter.files.read('id:file', '/Songbooks/A/Private/a.cho');
    assert.equal(bearers.at(-1), 'Bearer from-other-tab');

    await adapter.disconnect().catch(() => {});
    assert.equal(shared.values.has('auth'), false);
    assert.equal(adapter.account(), null);
  } finally {
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator);
    else delete globalThis.navigator;
  }
});

test('the cooldown Dropbox asked for is kept in the saved connection', async () => {
  const {dropboxRate} = await import('../src/adapters/dropbox-rate.ts');
  const shared = store(),
    saved = savedConnection(shared);
  const gate = dropboxRate(
    saved,
    () => 'account',
    () => {},
    () => {},
  );
  await assert.rejects(
    gate.send('files/upload', async () =>
      Response.json({error: {reason: {'.tag': 'too_many_write_operations'}, retry_after: 60}}, {status: 429}),
    ),
  );
  await new Promise(resolve => setTimeout(resolve));
  const kept = JSON.parse(shared.values.get('rate'));
  assert.equal(kept.accountId, 'account');
  assert.ok(kept.until > Date.now() + 50000);

  // A new session remembers it.
  const later = dropboxRate(
    savedConnection(shared, undefined, {rate: shared.values.get('rate')}),
    () => 'account',
    () => {},
    () => {},
  );
  await assert.rejects(later.send('files/upload', async () => new Response('ok')));
});

test('a read that began before a set never brings the old value back (#281)', async () => {
  const shared = store(new Map([['auth', 'old']])),
    saved = savedConnection(shared, undefined, {auth: 'old'});
  let answer;
  shared.read = () => new Promise(resolve => (answer = () => resolve('old')));
  const reading = saved.read('auth');
  await new Promise(resolve => setTimeout(resolve));
  await saved.set('auth', null);
  answer();
  assert.equal(await reading, null);
  assert.equal(saved.get('auth'), null);
});

test('a rejected access renewed by another tab meanwhile does not disconnect (#281)', async () => {
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {locks: {request: async (name, fn) => fn()}},
  });
  const {dropboxAdapter} = await import('../src/adapters/dropbox.ts');
  const auth = {
    version: 1,
    accountId: 'dbid:fixture',
    name: 'Fixture',
    email: 'fixture@example.invalid',
    accessToken: 'first',
    refreshToken: 'refresh',
    expires: Date.now() + 3600000,
  };
  const shared = store(new Map([['auth', JSON.stringify(auth)]])),
    saved = savedConnection(shared, undefined, {auth: JSON.stringify(auth)});
  try {
    const adapter = dropboxAdapter({channel: 'test', namespace: 'hobos-songbook-test'}, saved, async (url, init) => {
      if (init.headers?.Authorization === 'Bearer first') {
        // Another tab renews while this request is on its way; its message has not arrived here yet.
        shared.values.set('auth', JSON.stringify({...auth, accessToken: 'from-other-tab'}));
        return Response.json({error: {'.tag': 'invalid_access_token'}}, {status: 401});
      }
      return new Response('text', {headers: {'Dropbox-API-Result': JSON.stringify({id: 'id:file', rev: 'r1'})}});
    });
    await adapter.files.read('id:file', '/Songbooks/A/Private/a.cho').catch(() => {});
    assert.equal(JSON.parse(shared.values.get('auth') ?? 'null')?.accessToken, 'from-other-tab');
    assert.notEqual(adapter.account(), null);
  } finally {
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator);
    else delete globalThis.navigator;
  }
});

/** Runs a Dropbox adapter over a saved connection whose copy here lags behind what another tab saved. */
async function withAdapter(auth, respond, check) {
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {locks: {request: async (name, fn) => fn()}},
  });
  const {dropboxAdapter} = await import('../src/adapters/dropbox.ts');
  const shared = store(new Map([['auth', JSON.stringify(auth)]])),
    saved = savedConnection(shared, undefined, {auth: JSON.stringify(auth)});
  try {
    const adapter = dropboxAdapter({channel: 'test', namespace: 'hobos-songbook-test'}, saved, (url, init) =>
      respond(url, init, shared),
    );
    await check(adapter, shared);
  } finally {
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator);
    else delete globalThis.navigator;
  }
}
const fixtureAuth = {
  version: 1,
  accountId: 'dbid:fixture',
  name: 'Fixture',
  email: 'fixture@example.invalid',
  accessToken: 'first',
  refreshToken: 'refresh',
  expires: Date.now() + 3600000,
};

test('a refused renewal does not disconnect a connection another tab just made (#281)', async () => {
  await withAdapter(
    {...fixtureAuth, expires: Date.now() - 1},
    async (url, init, shared) => {
      if (url.endsWith('/oauth2/token')) {
        shared.values.set('auth', JSON.stringify({...fixtureAuth, accessToken: 'new', refreshToken: 'new-refresh'}));
        return Response.json({error: 'invalid_grant'}, {status: 400});
      }
      return new Response('text', {headers: {'Dropbox-API-Result': JSON.stringify({id: 'id:file', rev: 'r1'})}});
    },
    async (adapter, shared) => {
      await adapter.files.read('id:file', '/Songbooks/A/Private/a.cho').catch(() => {});
      assert.equal(JSON.parse(shared.values.get('auth') ?? 'null')?.refreshToken, 'new-refresh');
    },
  );
});

test('a missing sharing permission keeps the access another tab just renewed (#281)', async () => {
  const scopes = ['files.content.read', 'sharing.read', 'sharing.write'];
  await withAdapter(
    {...fixtureAuth, scopes},
    async (url, init, shared) => {
      shared.values.set('auth', JSON.stringify({...fixtureAuth, scopes, accessToken: 'from-other-tab'}));
      return Response.json({error: {'.tag': 'missing_scope', required_scope: 'sharing.read'}}, {status: 401});
    },
    async (adapter, shared) => {
      await adapter.sharedLink({id: 'id:shared-folder', path: '/Songbooks/Standard/Shared'}).catch(() => {});
      const kept = JSON.parse(shared.values.get('auth'));
      assert.equal(kept.accessToken, 'from-other-tab');
      assert.deepEqual(kept.scopes, ['files.content.read']);
    },
  );
});

test('a change another tab saves while this one starts is not missed (#281)', async () => {
  const shared = store(new Map([['auth', 'old']])),
    channel = channels(),
    there = savedConnection(shared, channel());
  const read = shared.read.bind(shared);
  let first = true;
  shared.read = async name => {
    const value = await read(name);
    if (name === 'auth' && first) {
      first = false;
      await there.set('auth', null);
    }
    return value;
  };
  const here = await startSavedConnection(shared, channel(), undefined, 'hobos-songbook-test');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(here.get('auth'), null);
});

test('a read overtaken by a later one still gives what is stored (#281)', async () => {
  const shared = store(new Map([['auth', 'old']])),
    saved = savedConnection(shared, undefined, {auth: 'old'});
  const answers = [];
  shared.read = () => new Promise(resolve => answers.push(resolve));
  const first = saved.read('auth');
  await new Promise(resolve => setTimeout(resolve));
  const second = saved.read('auth');
  await new Promise(resolve => setTimeout(resolve));
  answers[0]('new');
  assert.equal(await first, 'new');
  answers[1]('new');
  assert.equal(await second, 'new');
  assert.equal(saved.get('auth'), 'new');
});

test('the other tabs hear only of a change, not of the same value saved again (#281)', async () => {
  const shared = store(),
    channel = channels(),
    here = savedConnection(shared, channel()),
    there = savedConnection(shared, channel());
  const heard = [];
  there.changed(name => heard.push(name));
  await here.set('auth', 'a');
  await here.set('auth', 'a');
  await here.set('auth', null);
  await here.set('auth', null);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(heard, ['auth', 'auth']);
});

test('a renewed access never brings back a connection removed elsewhere meanwhile (#282)', async () => {
  const shared = store(new Map([['auth', 'old']])),
    channel = channels(),
    worker = savedConnection(shared, channel(), {auth: 'old'}),
    screen = savedConnection(shared, channel(), {auth: 'old'});
  assert.equal(await worker.read('auth'), 'old');
  await screen.set('auth', null);
  assert.equal(await worker.replace('auth', 'old', 'renewed'), false);
  assert.equal(shared.values.has('auth'), false);
  // Uendret: den nye verdien lagres, gjelder her, og de andre får vite det.
  await screen.set('auth', 'new');
  assert.equal(await worker.replace('auth', 'new', 'renewed'), true);
  assert.equal(worker.get('auth'), 'renewed');
  await new Promise(resolve => setTimeout(resolve));
  assert.equal(screen.get('auth'), 'renewed');
  // Fjernet i samme del av appen mens den nye verdien lagres: den blir ikke hentet tilbake.
  const replacing = worker.replace('auth', 'renewed', 'again');
  await worker.set('auth', null);
  await replacing;
  assert.equal(worker.get('auth'), null);
  assert.equal(shared.values.has('auth'), false);
});

test('a value the sync worker saved is read here and told to the other tabs, without being a change here (#282)', async () => {
  const shared = store(new Map([['auth', 'old']])),
    channel = channels(),
    screen = savedConnection(shared, channel(), {auth: 'old'}),
    tab = savedConnection(shared, channel(), {auth: 'old'}),
    heard = [];
  screen.changed(() => heard.push('screen'));
  tab.changed(() => heard.push('tab'));
  shared.values.set('auth', 'renewed');
  await screen.told('auth');
  await new Promise(resolve => setTimeout(resolve));
  assert.equal(screen.get('auth'), 'renewed');
  assert.equal(tab.get('auth'), 'renewed');
  assert.deepEqual(heard, ['tab']);
});
