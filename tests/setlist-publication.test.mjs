import test from 'node:test';
import assert from 'node:assert/strict';
import {syncEngine} from '../src/sync/engine.ts';
import {publicationError, publicationView} from '../src/sync/publication.ts';
import {DeferredSync, PublicationInProgress, RetrySync, SyncFailure, failureCodes} from '../src/core/failure.ts';
import {fixture} from './sync-fixture.mjs';
import {rememberDeleted, restoreDeleted} from '../src/storage/journal.ts';

// #185: setlister publiseres og avpubliseres fra radmenyen i Setlister, gjennom samme publisering som sangene.
const engine = f => syncEngine(f.storage, f.files, 'account', {valid: () => true, changed() {}});
const physical = (f, id) => [...f.entries.values()].find(file => file.id === id);
const setlist = (id = 'sl') => ({
  id,
  name: 'Øving',
  createdAt: 1,
  songbookId: 'standard',
  items: [
    {id: 'i1', type: 'song', songId: 'one', title: 'En sang', key: 'C'},
    {id: 'i2', type: 'pause', minutes: 15},
    {id: 'i3', type: 'reminder', text: 'Stem gitaren'},
    {id: 'i4', type: 'song', songId: 'borte', title: 'Borte', key: null},
  ],
});
const choice = (published = true, id = 'sl') => ({id, published, field: 'setlists'});
const shown = view => view.setlists.map(({id, published}) => ({id, published}));

test('#185: whether a setlist is published is read from what is stored on the device, offline too', async () => {
  const f = fixture();
  f.change(d => d.setlists.push(setlist(), {...setlist('lokal'), name: 'Bare her'}));
  assert.deepEqual(shown(publicationView(await f.storage.snapshot())), [
    {id: 'sl', published: false},
    {id: 'lokal', published: false},
  ]);
  await f.run();
  assert.deepEqual(shown(publicationView(await f.storage.snapshot())), [
    {id: 'sl', published: false},
    {id: 'lokal', published: false},
  ]);

  const published = await engine(f).executePublication([choice()]);
  assert.deepEqual(published.completed, ['setlist:sl'], published.message);
  assert.deepEqual(shown(published.view), [
    {id: 'sl', published: true},
    {id: 'lokal', published: false},
  ]);
  assert.deepEqual(shown(publicationView(await f.storage.snapshot())), [
    {id: 'sl', published: true},
    {id: 'lokal', published: false},
  ]);

  const withdrawn = await engine(f).executePublication([choice(false)]);
  assert.deepEqual(withdrawn.completed, ['setlist:sl'], withdrawn.message);
  assert.deepEqual(shown(publicationView(await f.storage.snapshot())), [
    {id: 'sl', published: false},
    {id: 'lokal', published: false},
  ]);
});

test('#185 (#128 F06): the published file has the name and the items in order, with title and key, minutes and text, and no lyrics', async () => {
  const f = fixture();
  f.change(d => {
    d.songs[0].original = '{t: En sang}\n{key: C}\n[C]Tekstlinje som ikke skal med';
    d.setlists.push(setlist());
  });
  await f.run();
  const result = await engine(f).executePublication([choice()]);
  assert.deepEqual(result.completed, ['setlist:sl'], result.message);
  const file = physical(f, f.data.state.manifest.setlists.sl.fileId);
  assert.equal(file.path, '/Songbooks/Standard/Shared/Øving.setlist');
  assert.doesNotMatch(file.text, /Tekstlinje/);
  assert.deepEqual(JSON.parse(file.text), {
    version: 1,
    id: 'sl',
    name: 'Øving',
    createdAt: 1,
    items: [
      {id: 'i1', type: 'song', songId: f.data.state.bindings?.songs?.one ?? 'one', title: 'En sang', key: 'C'},
      {id: 'i2', type: 'pause', minutes: 15},
      {id: 'i3', type: 'reminder', text: 'Stem gitaren'},
      {id: 'i4', type: 'song', songId: 'borte', title: 'Borte', key: null},
    ],
  });
});

test('#185: messages about a setlist do not mention songs or the Publisering page; the songs keep theirs', async () => {
  const f = fixture();
  f.change(d => d.setlists.push(setlist()));
  await f.run();
  const missing = await engine(f).executePublication([choice(true, 'finnes-ikke')]);
  assert.deepEqual(missing.completed, []);
  assert.equal(missing.message, 'Publisering feilet. Prøv senere.');
  const withdrawn = await engine(f).executePublication([choice(false, 'finnes-ikke')]);
  assert.equal(withdrawn.message, 'Publisering feilet. Prøv senere.');
  const song = await engine(f).executePublication([{id: 'finnes-ikke', published: true}]);
  assert.equal(
    song.message,
    'Kontroller tilkoblingen og at sangene er synkronisert, og prøv de gjenstående valgene igjen.',
  );

  // Changed both here and in Dropbox: the version has to be settled with Synkroniser first.
  const link = f.data.state.manifest.setlists.sl,
    file = physical(f, link.fileId);
  await f.files.write(file.path, JSON.stringify({...JSON.parse(file.text), name: 'Fra Dropbox'}), file.rev);
  f.change(d => (d.setlists.find(item => item.id === 'sl').name = 'Lokal endring'));
  const conflict = await engine(f).executePublication([choice()]);
  assert.deepEqual(conflict.completed, []);
  assert.equal(conflict.message, 'Publisering feilet. Prøv senere.');
  assert.match(physical(f, link.fileId).path, /\/Private\//);

  const network = new SyncFailure({code: failureCodes.network, stage: 'dropbox.list'}, 'offline');
  assert.equal(publicationError(network, 'setlists'), 'Dropbox utilgjengelig. Prøv senere.');
  assert.equal(
    publicationError(network),
    'Dropbox er utilgjengelig akkurat nå. Åpne Publisering på nytt når forbindelsen er tilbake.',
  );
  // Every other failure from Publiser or Avpubliser has one message in Setlister; Publisering keeps its own.
  const failures = [
    new PublicationInProgress(),
    new SyncFailure({code: failureCodes.throttled, stage: 'dropbox.move-batch'}, 'pause'),
    new SyncFailure({code: failureCodes.authentication, stage: 'dropbox.token', signal: 'reconnect'}, 'reconnect'),
    new SyncFailure({code: failureCodes.permission, stage: 'dropbox.move-batch'}, 'permission'),
    new DeferredSync('remote', 'unfinished'),
    new Error('unexpected'),
  ];
  for (const failure of failures) {
    assert.equal(publicationError(failure, 'setlists'), 'Publisering feilet. Prøv senere.', failure.message);
    assert.notEqual(publicationError(failure), 'Publisering feilet. Prøv senere.', failure.message);
  }
});

// #302: Behold legger en setliste som ble slettet i en annen fane, tilbake der den lå (etter brukertest).
test('#302: a published setlist deleted in another tab and kept with Behold stays published, with the change, and gets no deletion mark', async () => {
  const f = fixture();
  f.change(d => d.setlists.push(setlist()));
  await f.run();
  const published = await engine(f).executePublication([choice()]);
  assert.deepEqual(published.completed, ['setlist:sl'], published.message);
  const fileId = f.data.state.manifest.setlists.sl.fileId;
  // The other tab deletes it while it is open here, so the sync waits.
  const kept = f.data.setlists.find(item => item.id === 'sl');
  f.change(d => {
    d.setlists = d.setlists.filter(item => item.id !== 'sl');
    rememberDeleted(d.journal, 'setlists', 'sl');
  });
  // Behold stores it anew under its ID, with the change.
  f.change(d => {
    d.setlists.push({...kept, items: kept.items.slice(1)});
    restoreDeleted(d.journal, 'setlists', 'sl');
  });
  await f.run();
  assert.equal(f.data.state.manifest.deletedSetlists?.sl, undefined);
  assert.equal(f.data.state.manifest.setlists.sl.fileId, fileId);
  const file = physical(f, fileId);
  assert.equal(file.path, '/Songbooks/Standard/Shared/Øving.setlist');
  assert.deepEqual(
    JSON.parse(file.text).items.map(item => item.id),
    ['i2', 'i3', 'i4'],
  );
  assert.deepEqual(shown(publicationView(await f.storage.snapshot())), [{id: 'sl', published: true}]);
});

// #132 (#128 F14): når en sangbok slettes, følger publiserte setlister sangene til målbokens Private.
test('#132 (#128 F14): a published setlist in a deleted songbook moves to Private in the target with the published song, and both are private', async () => {
  const f = fixture();
  f.change(d => {
    d.songbooks.push({id: 'band', name: 'Band'});
    d.songs[0].songbookId = 'band';
    d.setlists.push({...setlist(), songbookId: 'band'});
  });
  await f.run();
  const published = await engine(f).executePublication([choice(), {id: 'one', published: true}]);
  assert.deepEqual(published.completed.sort(), ['one', 'setlist:sl'], published.message);
  const before = f.data.state.manifest;
  assert.match(physical(f, before.setlists.sl.fileId).path, /^\/Songbooks\/Band\/Shared\//);
  assert.match(physical(f, before.songs.one.fileId).path, /^\/Songbooks\/Band\/Shared\//);

  // Slett sangbok as the dialog does: the content goes to the target, and the deletion is journaled with it.
  f.change(d => {
    d.songbooks = d.songbooks.filter(book => book.id !== 'band');
    for (const item of [...d.songs, ...d.setlists]) if (item.songbookId === 'band') item.songbookId = 'standard';
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true, target: 'standard'};
  });
  let state;
  for (let attempt = 0; ; attempt++)
    try {
      state = await f.run();
      break;
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
  assert.equal(state.failure, undefined);

  // The same files, with their identity, now in Private in Standard.
  assert.equal(physical(f, before.setlists.sl.fileId).path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.match(physical(f, before.songs.one.fileId).path, /^\/Songbooks\/Standard\/Private\//);
  const library = f.data.state.manifest;
  assert.deepEqual(
    [library.setlists.sl.songbookId, library.setlists.sl.path],
    ['standard', '/Songbooks/Standard/Private/Øving.setlist'],
  );
  assert.equal(f.data.setlists.find(item => item.id === 'sl').songbookId, 'standard');
  const view = publicationView(await f.storage.snapshot());
  assert.deepEqual(shown(view), [{id: 'sl', published: false}]);
  assert.equal(view.songs.find(song => song.id === 'one').published, false);
});
