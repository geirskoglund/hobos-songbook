import test from 'node:test';
import assert from 'node:assert/strict';
import {syncEngine} from '../src/sync/engine.ts';
import {publicationError, publicationView} from '../src/sync/publication.ts';
import {DeferredSync, PublicationInProgress, SyncFailure, failureCodes} from '../src/core/failure.ts';
import {fixture} from './sync-fixture.mjs';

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
    new SyncFailure({code: failureCodes.authentication, stage: 'dropbox.token', action: 'reconnect'}, 'reconnect'),
    new SyncFailure({code: failureCodes.permission, stage: 'dropbox.move-batch'}, 'permission'),
    new DeferredSync('remote', 'unfinished'),
    new Error('unexpected'),
  ];
  for (const failure of failures) {
    assert.equal(publicationError(failure, 'setlists'), 'Publisering feilet. Prøv senere.', failure.message);
    assert.notEqual(publicationError(failure), 'Publisering feilet. Prøv senere.', failure.message);
  }
});
