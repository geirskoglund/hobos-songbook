import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';

// #125: setlister lastes opp som én fil i sangbokens Private-mappe.
const setlist = (id = 'sl', name = 'Øving') => ({
  id,
  name,
  createdAt: 1,
  songbookId: 'standard',
  items: [
    {id: 'i1', type: 'song', songId: 'one', title: 'En sang', key: 'C'},
    {id: 'i2', type: 'pause', minutes: 15},
    {id: 'i3', type: 'reminder', text: 'Stem gitaren'},
  ],
});
const setlistFiles = f => [...f.entries.values()].filter(entry => entry.path.endsWith('.setlist'));
async function connected() {
  const f = fixture();
  await f.run();
  return f;
}

test('#125: a new setlist is uploaded on an automatic run, with song references and remembered titles', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  const state = await f.run(false);
  const file = await f.files.read('/Songbooks/Standard/Private/Øving.setlist');
  // The book is the folder the file is in.
  const {songbookId, ...stored} = setlist();
  assert.equal(songbookId, 'standard');
  assert.deepEqual(JSON.parse(file.text), {version: 1, ...stored});
  assert.equal(state.pending, false);
  assert.equal(state.setlists.sl.fileId, file.id);
  assert.equal(state.setlists.sl.rev, file.rev);
  // The song reference is the song's cloud identity, as the library names it.
  const library = JSON.parse((await f.files.read('/.app/library.json')).text);
  assert.ok(library.songs.one);
  // Nothing more to do: the next automatic run does not touch Dropbox.
  f.calls.length = 0;
  await f.run(false);
  assert.equal(f.calls.filter(([name]) => name === 'write').length, 0);
});

test('#125: a file with the same name in Dropbox is never overwritten', async () => {
  const f = await connected();
  const other = JSON.stringify({version: 1, id: 'other', name: 'Øving', createdAt: 0, items: []});
  await f.files.write('/Songbooks/Standard/Private/Øving.setlist', other, null);
  f.change(d => d.setlists.push(setlist()));
  const state = await f.run(false);
  assert.equal((await f.files.read('/Songbooks/Standard/Private/Øving.setlist')).text, other);
  assert.equal(JSON.parse((await f.files.read('/Songbooks/Standard/Private/Øving (2).setlist')).text).id, 'sl');
  assert.equal(state.setlists.sl.path, '/Songbooks/Standard/Private/Øving (2).setlist');
  assert.equal(state.pending, false);
});

test('#125: a changed setlist updates its own file with the known revision; the file name stays', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const before = await f.files.read('/Songbooks/Standard/Private/Øving.setlist');
  f.change(d => {
    d.setlists[0].name = 'Konsert';
    d.setlists[0].items.reverse();
  });
  const state = await f.run(false);
  const after = await f.files.read('/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(after.id, before.id);
  assert.notEqual(after.rev, before.rev);
  assert.equal(JSON.parse(after.text).name, 'Konsert');
  assert.deepEqual(
    JSON.parse(after.text).items.map(item => item.id),
    ['i3', 'i2', 'i1'],
  );
  assert.equal(setlistFiles(f).length, 1);
  assert.equal(state.pending, false);
});

test('#125: a file changed in Dropbox since the last upload is kept, and the local change waits', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    uploaded = await f.files.read(path);
  const remote = JSON.stringify({...JSON.parse(uploaded.text), name: 'Fra en annen enhet'});
  await f.files.write(path, remote, uploaded.rev);
  f.change(d => (d.setlists[0].name = 'Lokalt'));
  const state = await f.run(false);
  assert.equal((await f.files.read(path)).text, remote);
  assert.equal(state.pending, true);
  assert.equal(state.setlists.sl.base.name, 'Øving');
  // The local change is kept and still waits on the next run.
  f.calls.length = 0;
  await f.run(false);
  assert.equal((await f.files.read(path)).text, remote);
  assert.equal(f.data.setlists[0].name, 'Lokalt');
});

test('#125: a lost answer to the first upload gives no second file', async () => {
  const f = await connected();
  f.fail('/Songbooks/Standard/Private/Øving.setlist');
  f.change(d => d.setlists.push(setlist()));
  await assert.rejects(f.run(false));
  assert.equal(f.data.state.setlists.sl.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(f.data.state.setlists.sl.fileId, undefined);
  const state = await f.run(false);
  assert.equal(setlistFiles(f).length, 1);
  assert.equal(state.setlists.sl.fileId, setlistFiles(f)[0].id);
  assert.equal(state.pending, false);
  // The adopted file is the base: an unchanged setlist is not uploaded again.
  f.calls.length = 0;
  await f.run(false);
  assert.equal(f.calls.filter(([name]) => name === 'write').length, 0);
});

test('#125: remembered title and key alone are no change to upload', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  f.change(d => {
    d.setlists[0].items[0].title = 'Ny tittel';
    d.setlists[0].items[0].key = 'G';
  });
  f.calls.length = 0;
  const state = await f.run(false);
  assert.equal(f.calls.length, 0);
  assert.equal(state.pending, false);
});

test('#125: setlists present at first connection are all uploaded', async () => {
  const f = fixture();
  f.change(d => d.setlists.push(setlist('a', 'Øving'), setlist('b', 'Øving')));
  const state = await f.run();
  assert.deepEqual(
    setlistFiles(f)
      .map(entry => entry.path)
      .sort(),
    ['/Songbooks/Standard/Private/Øving (2).setlist', '/Songbooks/Standard/Private/Øving.setlist'],
  );
  assert.deepEqual(
    setlistFiles(f)
      .map(entry => JSON.parse(entry.text).id)
      .sort(),
    ['a', 'b'],
  );
  assert.equal(state.pending, false);
});

test('#125: a file changed in Dropbox just before the write is kept (409), and the change waits', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    write = f.files.write;
  let remote;
  f.files.write = async (target, text, rev) => {
    if (target === path && !remote) {
      const current = await f.files.read(path);
      remote = JSON.stringify({...JSON.parse(current.text), name: 'Samtidig'});
      await write(path, remote, current.rev);
    }
    return write(target, text, rev);
  };
  f.change(d => (d.setlists[0].name = 'Lokalt'));
  const state = await f.run(false);
  assert.equal((await f.files.read(path)).text, remote);
  assert.equal(state.pending, true);
  assert.equal(state.setlists.sl.base.name, 'Øving');
});

// #147: Synkroniser henter setlister fra andre enheter.
const syncOn = (device, cloud, manual = true) =>
  syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(manual);
/** Device A with an uploaded setlist, and device B on the same Dropbox with its own copy of song one. */
async function twoDevices() {
  const a = await connected();
  a.change(d => d.setlists.push(setlist()));
  await a.run(false);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  return {a, b};
}

test('#147: Synkroniser fetches a new setlist with name, book and items; song references follow the song', async () => {
  const {a, b} = await twoDevices();
  const state = await syncOn(b, a);
  assert.equal(b.data.songs.length, 1);
  assert.equal(b.data.state.bindings.songs['b-one'], 'one');
  const [fetched] = b.data.setlists;
  assert.deepEqual(fetched, {
    ...setlist(),
    items: [{...setlist().items[0], songId: 'b-one'}, ...setlist().items.slice(1)],
  });
  assert.equal(state.pending, false);
  // Nothing to upload back, and no second file.
  assert.equal(setlistFiles(a).length, 1);
  a.calls.length = 0;
  await syncOn(b, a, false);
  assert.equal(a.calls.filter(([name]) => name === 'write').length, 0);
});

test('#147: a song that is not on this device is a missing song with its remembered title and key', async () => {
  const {a, b} = await twoDevices();
  a.change(d => d.setlists[0].items.push({id: 'i4', type: 'song', songId: 'gone', title: 'Borte', key: 'Dm'}));
  await a.run(false);
  await syncOn(b, a);
  assert.deepEqual(b.data.setlists[0].items.at(-1), {
    id: 'i4',
    type: 'song',
    songId: 'gone',
    title: 'Borte',
    key: 'Dm',
  });
  assert.ok(!b.data.songs.some(s => s.id === 'gone'));
});

test('#147: a setlist changed on another device replaces an unchanged local copy', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  a.change(d => {
    d.setlists[0].name = 'Konsert';
    d.setlists[0].items.reverse();
  });
  await a.run(false);
  const state = await syncOn(b, a);
  assert.equal(b.data.setlists[0].name, 'Konsert');
  assert.deepEqual(
    b.data.setlists[0].items.map(item => item.id),
    ['i3', 'i2', 'i1'],
  );
  assert.equal(state.pending, false);
});

test('#147: an automatic run fetches nothing', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  a.change(d => (d.setlists[0].name = 'Konsert'));
  await a.run(false);
  b.change(d => d.songs.push(song('two')));
  await syncOn(b, a, false);
  assert.equal(b.data.setlists[0].name, 'Øving');
  await syncOn(b, a);
  assert.equal(b.data.setlists[0].name, 'Konsert');
});

test('#147: a local change not yet uploaded is never overwritten; both versions are kept', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  a.change(d => (d.setlists[0].name = 'Fra A'));
  await a.run(false);
  const remote = (await a.files.read('/Songbooks/Standard/Private/Øving.setlist')).text;
  b.change(d => (d.setlists[0].name = 'Fra B'));
  for (const manual of [true, false, true]) {
    const state = await syncOn(b, a, manual);
    assert.equal(b.data.setlists[0].name, 'Fra B');
    assert.equal((await a.files.read('/Songbooks/Standard/Private/Øving.setlist')).text, remote);
    assert.equal(state.pending, true);
  }
  assert.equal(setlistFiles(a).length, 1);
});

test('#147: setlists in Dropbox before this device knew about fetching are fetched, even with nothing changed', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  // As before #147: the device knows the library but has never fetched the setlist.
  b.change(d => {
    d.setlists = [];
    delete d.state.setlists;
  });
  await syncOn(b, a);
  assert.equal(b.data.setlists[0]?.name, 'Øving');
});

test('#147: at first connection the same setlist locally and in Dropbox gets one file', async () => {
  const {a, b} = await twoDevices();
  // The file was renamed in Dropbox, so the local name does not find it.
  const entry = a.entries.get('/songbooks/standard/private/øving.setlist');
  a.entries.delete('/songbooks/standard/private/øving.setlist');
  a.entries.set('/songbooks/standard/private/gammel.setlist', {
    ...entry,
    path: '/Songbooks/Standard/Private/Gammel.setlist',
  });
  b.change(d =>
    d.setlists.push({...setlist(), items: [{...setlist().items[0], songId: 'b-one'}, ...setlist().items.slice(1)]}),
  );
  const state = await syncOn(b, a);
  assert.equal(setlistFiles(a).length, 1);
  assert.equal(b.data.setlists.length, 1);
  assert.equal(state.pending, false);
  assert.equal(state.setlists.sl.path, '/Songbooks/Standard/Private/Gammel.setlist');
});

test('#147: at first connection a different version of the same setlist keeps both until resolved', async () => {
  const {a, b} = await twoDevices();
  const remote = (await a.files.read('/Songbooks/Standard/Private/Øving.setlist')).text;
  b.change(d => d.setlists.push({...setlist(), name: 'Lokal', items: []}));
  for (const manual of [true, true, false]) {
    const state = await syncOn(b, a, manual);
    assert.equal(state.pending, true);
  }
  assert.equal(setlistFiles(a).length, 1);
  assert.equal((await a.files.read('/Songbooks/Standard/Private/Øving.setlist')).text, remote);
  assert.equal(b.data.setlists.length, 1);
  assert.equal(b.data.setlists[0].name, 'Lokal');
});

test('#147: a copy of the file with the same setlist ID does not stop changes from reaching this device', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  const original = await a.files.read('/Songbooks/Standard/Private/Øving.setlist');
  await a.files.write('/Songbooks/Standard/Private/Øving (1).setlist', original.text, null);
  a.change(d => (d.setlists[0].name = 'Konsert'));
  await a.run(false);
  await syncOn(b, a);
  assert.equal(b.data.setlists.length, 1);
  assert.equal(b.data.setlists[0].name, 'Konsert');
  // The copy is read once and then left alone.
  a.calls.length = 0;
  await syncOn(b, a);
  assert.ok(!a.calls.some(([name, path]) => name === 'read' && String(path).includes('setlist')));
});

test('#147: a file that is not a setlist is read once, not on every Synkroniser', async () => {
  const {a, b} = await twoDevices();
  await a.files.write('/Songbooks/Standard/Private/Rot.setlist', 'ikke json', null);
  await syncOn(b, a);
  assert.equal(b.data.setlists.length, 1);
  const rot = [...a.entries.values()].find(entry => entry.path.endsWith('Rot.setlist'));
  a.calls.length = 0;
  const state = await syncOn(b, a);
  assert.ok(!a.calls.some(([name, path]) => name === 'read' && [rot.id, rot.path].includes(path)));
  assert.equal(state.pending, false);
});

test('#147: a setlist in a songbook that is new to this device is fetched into that songbook', async () => {
  const a = await connected();
  a.change(d => {
    d.songbooks.push({id: 'band', name: 'Band'});
    d.setlists.push({...setlist(), songbookId: 'band'});
  });
  await a.run();
  await a.run(false);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  await syncOn(b, a);
  const book = b.data.songbooks.find(book => book.name === 'Band');
  assert.ok(book);
  assert.equal(b.data.setlists[0].songbookId, book.id);
  assert.equal(b.data.setlists[0].items[0].songId, 'b-one');
});
