import test from 'node:test';
import assert from 'node:assert/strict';
import {syncEngine} from '../src/sync/engine.ts';
import {publicationView} from '../src/sync/publication.ts';
import {parseManifest} from '../src/sync/model.ts';
import {SyncFailure, failureCodes} from '../src/core/failure.ts';
import {fixture, song} from './sync-fixture.mjs';

// #129: publisering og avpublisering går gjennom én kode for sanger og setlister (#128 F01, F03, F16).
const engine = (f, files = f.files) => syncEngine(f.storage, files, 'account', {valid: () => true, changed() {}});
const physical = (f, id) => [...f.entries.values()].find(file => file.id === id);
const library = f => JSON.parse(f.entries.get('/.app/library.json').text);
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
const ownSong = (id, original = `{t: ${id}}\n[G]Hei`) => ({
  ...song(id, 'standard', original),
  title: id,
  origin: {kind: 'local', filename: `${id}.cho`, importedAt: '2026-01-01'},
});

/** Det testene trenger å vite om hver filtype. Valget for en sang har ingen filtype, som før. */
const kinds = {
  song: {
    id: 'two',
    key: 'two',
    field: 'songs',
    name: 'two.cho',
    choice: (published = true) => ({id: 'two', published}),
    add: d => d.songs.push(ownSong('two')),
    edit: (d, text) => (d.songs.find(x => x.id === 'two').original = `{t: ${text}}\nNy tekst`),
    item: d => d.songs.find(x => x.id === 'two'),
    named: (item, text) => item.original.startsWith(`{t: ${text}}`),
    fileNamed: (file, text) => file.text.startsWith(`{t: ${text}}`),
  },
  setlist: {
    id: 'sl',
    key: 'setlist:sl',
    field: 'setlists',
    name: 'Øving.setlist',
    choice: (published = true) => ({id: 'sl', published, field: 'setlists'}),
    add: d => d.setlists.push(setlist()),
    edit: (d, text) => (d.setlists.find(x => x.id === 'sl').name = text),
    item: d => d.setlists.find(x => x.id === 'sl'),
    named: (item, text) => item.name === text,
    fileNamed: (file, text) => JSON.parse(file.text).name === text,
  },
};
const linkOf = (state, kind) => state.manifest[kind.field]?.[kind.id];
/** The files in the songbooks with the item's file name, numbered or not. */
const filesOf = (f, kind) => {
  const dot = kind.name.lastIndexOf('.'),
    named = new RegExp(`^/Songbooks/.*/${kind.name.slice(0, dot)}(?: \\(\\d+\\))?\\${kind.name.slice(dot)}$`);
  return [...f.entries.values()].filter(e => !e.folder && named.test(e.path));
};

/** En ny enhet på samme Dropbox, uten egne sanger. */
function otherDevice() {
  const b = fixture();
  b.change(d => {
    d.songs = [];
    d.personal = [];
  });
  return b;
}

for (const [name, kind] of Object.entries(kinds)) {
  test(`#129: publishing a ${name} moves its file from Private to Shared in its songbook, and withdrawing moves it back, with the same identity`, async () => {
    const f = fixture();
    f.change(kind.add);
    await f.run();
    const before = linkOf(f.data.state, kind);
    assert.match(physical(f, before.fileId).path, /^\/Songbooks\/Standard\/Private\//);

    const published = await engine(f).executePublication([kind.choice()]);
    assert.deepEqual(published.completed, [kind.key], published.message);
    assert.deepEqual(published.moved, [kind.key]);
    const shared = linkOf(f.data.state, kind);
    assert.equal(shared.fileId, before.fileId);
    assert.equal(shared.songbookId, before.songbookId);
    assert.equal(shared.path, `/Songbooks/Standard/Shared/${kind.name}`);
    assert.equal(physical(f, before.fileId).path, shared.path);
    assert.equal(library(f)[kind.field][kind.id].path, shared.path);
    assert.equal(filesOf(f, kind).length, 1);
    // An ordinary sync leaves the published file where it is.
    await f.run();
    assert.equal(physical(f, before.fileId).path, shared.path);
    assert.equal(kind.item(f.data).id, kind.id);

    const withdrawn = await engine(f).executePublication([kind.choice(false)]);
    assert.deepEqual(withdrawn.completed, [kind.key], withdrawn.message);
    assert.equal(physical(f, before.fileId).path, `/Songbooks/Standard/Private/${kind.name}`);
    assert.equal(linkOf(f.data.state, kind).fileId, before.fileId);
    assert.equal(library(f)[kind.field][kind.id].path, `/Songbooks/Standard/Private/${kind.name}`);
    await f.run();
    assert.equal(physical(f, before.fileId).path, `/Songbooks/Standard/Private/${kind.name}`);
    assert.equal(filesOf(f, kind).length, 1);
  });

  test(`#129: changes to a published ${name} are uploaded to Shared, and no sync moves it back to Private, on this or another device`, async () => {
    const f = fixture();
    f.change(kind.add);
    await f.run();
    const {fileId} = linkOf(f.data.state, kind);
    await engine(f).executePublication([kind.choice()]);
    const shared = `/Songbooks/Standard/Shared/${kind.name}`;

    f.change(d => kind.edit(d, 'Endret her'));
    await f.run(false);
    assert.equal(physical(f, fileId).path, shared);
    assert.ok(kind.fileNamed(physical(f, fileId), 'Endret her'));
    await f.run();
    assert.equal(physical(f, fileId).path, shared);

    const b = otherDevice();
    await engine(b, f.files).run(true);
    assert.ok(kind.named(kind.item(b.data), 'Endret her'));
    assert.equal(physical(f, fileId).path, shared);
    b.change(d => kind.edit(d, 'Endret der'));
    await engine(b, f.files).run(false);
    assert.equal(physical(f, fileId).path, shared);
    assert.ok(kind.fileNamed(physical(f, fileId), 'Endret der'));
    await engine(b, f.files).run(true);
    assert.equal(physical(f, fileId).path, shared);

    await f.run();
    assert.ok(kind.named(kind.item(f.data), 'Endret der'));
    assert.equal(physical(f, fileId).path, shared);
    assert.equal(linkOf(f.data.state, kind).path, shared);
    assert.equal(filesOf(f, kind).length, 1);
  });

  test(`#129: a ${name} without a file in Dropbox gets its file uploaded to Private before it is moved`, async () => {
    const f = fixture();
    await f.run();
    f.change(kind.add);
    const start = f.calls.length;
    const result = await engine(f).executePublication([kind.choice()]);
    assert.deepEqual(result.completed, [kind.key], result.message);
    const link = linkOf(f.data.state, kind);
    assert.equal(physical(f, link.fileId).path, `/Songbooks/Standard/Shared/${kind.name}`);
    assert.ok(
      f.calls
        .slice(start)
        .some(([call, , path]) => call === 'move' && path === `/Songbooks/Standard/Private/${kind.name}`),
    );
    assert.equal(filesOf(f, kind).length, 1);
  });

  test(`#129: a ${name} publication whose reply is lost is finished on recovery without a second file`, async () => {
    const f = fixture();
    f.change(kind.add);
    await f.run();
    const {fileId} = linkOf(f.data.state, kind);
    const batch = f.files.moveBatch;
    let sent = 0;
    f.files.moveBatch = async entries => {
      sent++;
      await batch(entries);
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.move-batch'}, 'lost response');
    };
    const first = await engine(f).executePublication([kind.choice()]);
    assert.deepEqual(first.completed, [kind.key], first.message);
    f.files.moveBatch = batch;
    const again = await engine(f).executePublication([kind.choice()]);
    assert.deepEqual(again.completed, [kind.key], again.message);
    assert.equal(sent, 1);
    assert.equal(f.data.state.namespaceJob, undefined);
    assert.equal(JSON.parse(f.entries.get('/.app/mutation.json').text).owner, null);
    await f.run();
    assert.equal(physical(f, fileId).path, `/Songbooks/Standard/Shared/${kind.name}`);
    assert.equal(linkOf(f.data.state, kind).path, `/Songbooks/Standard/Shared/${kind.name}`);
    assert.equal(filesOf(f, kind).length, 1);
  });

  test(`#129: a ${name} whose file name is taken in Shared gets a readable number`, async () => {
    const f = fixture();
    f.change(kind.add);
    await f.run();
    const {fileId} = linkOf(f.data.state, kind);
    const occupied = await f.files.write(`/Songbooks/Standard/Shared/${kind.name}`, 'Annen fil', null);
    const result = await engine(f).executePublication([kind.choice()]);
    assert.deepEqual(result.completed, [kind.key], result.message);
    const numbered = `/Songbooks/Standard/Shared/${kind.name.replace(/(\.[^.]+)$/, ' (2)$1')}`;
    assert.equal(physical(f, fileId).path, numbered);
    assert.equal(physical(f, occupied.id).path, `/Songbooks/Standard/Shared/${kind.name}`);
    assert.equal(linkOf(f.data.state, kind).path, numbered);
  });
}

test('#129: a song and a setlist with the same ID are published in one Utfør, each with its own receipt', async () => {
  const f = fixture();
  f.change(d => d.setlists.push(setlist('one')));
  await f.run();
  const songFile = f.data.state.manifest.songs.one.fileId,
    setlistFile = f.data.state.manifest.setlists.one.fileId;
  const result = await engine(f).executePublication([
    {id: 'one', published: true},
    {id: 'one', published: true, field: 'setlists'},
  ]);
  assert.deepEqual(result.completed.sort(), ['one', 'setlist:one'], result.message);
  assert.deepEqual(result.moved.sort(), ['one', 'setlist:one']);
  assert.equal(physical(f, songFile).path, '/Songbooks/Standard/Shared/en.cho');
  assert.equal(physical(f, setlistFile).path, '/Songbooks/Standard/Shared/Øving.setlist');
  assert.equal(library(f).setlists.one.path, '/Songbooks/Standard/Shared/Øving.setlist');
  assert.match(library(f).songs.one.path, /\/Shared\//);
  assert.deepEqual(f.data.state.movedPublications ?? {}, {});
});

test('#129: a receipt for a song that older code stored under the song ID is read as before', async () => {
  const f = fixture();
  f.change(d => d.songs.push(ownSong('two')));
  await f.run();
  const link = f.data.state.manifest.songs.one;
  // The file was moved and the receipt stored, but the library was not written.
  await f.files.move(link.fileId, '/Songbooks/Standard/Shared/en.cho');
  f.data.state.movedPublications = {one: {...link, path: '/Songbooks/Standard/Shared/en.cho'}};
  const result = await engine(f).executePublication([{id: 'two', published: true}]);
  assert.deepEqual(result.completed, ['two'], result.message);
  assert.equal(library(f).songs.one.path, '/Songbooks/Standard/Shared/en.cho');
  assert.equal(f.data.state.manifest.songs.one.path, '/Songbooks/Standard/Shared/en.cho');
  assert.equal(f.data.state.reservations.one.path, '/Songbooks/Standard/Shared/en.cho');
  assert.deepEqual(f.data.state.movedPublications, {});
});

test('#129: a receipt for a setlist is stored under its item key and acknowledged by the library', async () => {
  const f = fixture();
  f.change(d => d.setlists.push(setlist()));
  await f.run();
  const link = f.data.state.manifest.setlists.sl;
  await f.files.move(link.fileId, '/Songbooks/Standard/Shared/Øving.setlist');
  f.data.state.movedPublications = {'setlist:sl': {...link, path: '/Songbooks/Standard/Shared/Øving.setlist'}};
  const result = await engine(f).executePublication([{id: 'one', published: true}]);
  assert.deepEqual(result.completed, ['one'], result.message);
  assert.equal(library(f).setlists.sl.path, '/Songbooks/Standard/Shared/Øving.setlist');
  assert.equal(f.data.state.manifest.setlists.sl.path, '/Songbooks/Standard/Shared/Øving.setlist');
  assert.equal(f.data.state.setlistReservations.sl.path, '/Songbooks/Standard/Shared/Øving.setlist');
  assert.deepEqual(f.data.state.movedPublications, {});
});

test('#129, #130: the library accepts a setlist link in Shared, and a received one in Import', () => {
  const text = (path, fields = {}) =>
    JSON.stringify({
      version: 1,
      books: {standard: {id: 'standard', name: 'Standard', path: '/Songbooks/Standard'}},
      songs: {},
      setlists: {sl: {id: 'sl', songbookId: 'standard', fileId: 'id:sl', path, ...fields}},
    });
  assert.equal(
    parseManifest(text('/Songbooks/Standard/Shared/Øving.setlist')).setlists.sl.path,
    '/Songbooks/Standard/Shared/Øving.setlist',
  );
  const origin = {kind: 'external', provider: 'dropbox', sourceId: 'kilde', filename: 'Øving.setlist', importedAt: 'x'};
  assert.deepEqual(
    parseManifest(text('/Songbooks/Standard/Import/Kilde/Øving.setlist', {origin})).setlists.sl.origin,
    origin,
  );
  assert.throws(() => parseManifest(text('/Songbooks/Standard/Import/Kilde/Øving.setlist', {origin: null})));
});

test('#129: the Publisering page shows only songs, also with setlists published', async () => {
  const f = fixture();
  f.change(d => d.setlists.push(setlist('one')));
  await f.run();
  const before = await engine(f).refreshPublication();
  assert.deepEqual(
    before.songs.map(s => s.id),
    ['one'],
  );
  await engine(f).executePublication([{id: 'one', published: true, field: 'setlists'}]);
  const after = await engine(f).refreshPublication();
  assert.deepEqual(
    after.songs.map(s => [s.id, s.published]),
    [['one', false]],
  );
  assert.deepEqual(
    publicationView(await f.storage.snapshot()).songs.map(s => s.id),
    ['one'],
  );
});

test('#129 (#159): after Utfør, moved songs only in Dropbox show title, key and time, offline too, without being read again', async () => {
  const f = fixture();
  f.change(d => (d.songs[0].original = '{t: Alfa}\n{key: G}\n{time: 3/4}\nTekst'));
  await f.run();
  const {fileId} = f.data.state.manifest.songs.one;
  const b = otherDevice();
  const shown = view => view.songs.map(({id, title, key, time, published}) => ({id, title, key, time, published}));
  const alfa = published => [{id: 'one', title: 'Alfa', key: 'G', time: '3/4', published}];
  assert.deepEqual(shown(await engine(b, f.files).refreshPublication()), alfa(false));

  const published = await engine(b, f.files).executePublication([{id: 'one', published: true}]);
  assert.deepEqual(published.completed, ['one'], published.message);
  assert.deepEqual(shown(published.view), alfa(true));
  // Offline: the view the app shows from what is stored.
  assert.deepEqual(shown(publicationView(await b.storage.snapshot())), alfa(true));
  const start = f.calls.length;
  assert.deepEqual(shown(await engine(b, f.files).refreshPublication()), alfa(true));
  assert.ok(!f.calls.slice(start).some(([call, path]) => call === 'read' && (path === fileId || /\.cho$/.test(path))));

  const withdrawn = await engine(b, f.files).executePublication([{id: 'one', published: false}]);
  assert.deepEqual(withdrawn.completed, ['one'], withdrawn.message);
  assert.deepEqual(shown(withdrawn.view), alfa(false));
  assert.deepEqual(shown(publicationView(await b.storage.snapshot())), alfa(false));
});

test('#129: a song with personal changes not yet uploaded is moved as before when its file has changed in Dropbox', async () => {
  const f = fixture();
  await f.run();
  const link = f.data.state.manifest.songs.one,
    file = physical(f, link.fileId);
  await f.files.write(file.path, '{t: Endret i Dropbox}\nNy tekst', file.rev);
  f.change(d => (d.personal[0].capo = 5));
  const result = await engine(f).executePublication([{id: 'one', published: true}]);
  assert.deepEqual(result.completed, ['one'], result.message);
  assert.equal(physical(f, link.fileId).path, '/Songbooks/Standard/Shared/en.cho');
});
