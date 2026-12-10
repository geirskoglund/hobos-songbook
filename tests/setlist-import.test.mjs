import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './sync-fixture.mjs';
import {bandet, base, register, sharedFolder} from './shared-folder.mjs';
import {duplicateSetlist, receivedSetlist} from '../src/domain/setlist.ts';
import {removeImport} from '../src/sync/imports.ts';

/**
 * #130 (#128 F07–F10): mottak av publiserte setlister gjennom importen, med den samme importkoden som
 * sangene (#128 F16).
 */

const read = async (f, path) => (await f.files.read(path))?.text;
const library = async f => JSON.parse(await read(f, '/.app/library.json'));
const importState = async f => JSON.parse(await read(f, '/.app/import-state.json'));

/** A setlist file as the publisher's device writes it: the songs with the publisher's IDs. */
const setlistText = (name = 'Øving', items = undefined) =>
  JSON.stringify({
    version: 1,
    id: 'avsenderens-setliste',
    name,
    createdAt: 1,
    items: items ?? [
      {id: 'i1', type: 'song', songId: 'avsenderens-sang', title: 'Alpha', key: 'G'},
      {id: 'i2', type: 'pause', minutes: 15},
      {id: 'i3', type: 'reminder', text: 'Stem gitaren'},
      {id: 'i4', type: 'song', songId: 'privat-sang', title: 'Gamma', key: null},
    ],
  });
const received = f => f.data.setlists.filter(setlist => setlist.origin?.kind === 'external');

/** An import in Standard with one song and one setlist in a subfolder, fetched by Synkroniser. */
async function fetched() {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  source.put('/Konserter/Øving.setlist', setlistText());
  await register(f);
  await f.run();
  return {f, source};
}

test('#130: Synkroniser fetches .setlist files with the songs, also from subfolders, into the import songbook', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  source.put('/Konserter/Øving.setlist', setlistText());
  source.put('/Konserter/Stor.setlist', 'x'.repeat(10_000_001));
  await register(f);
  await f.run();

  // F07: the setlist is copied with the source's structure; a file over 10 MB is not.
  assert.equal(await read(f, `${base}/Konserter/Øving.setlist`), setlistText());
  assert.equal(await read(f, `${base}/Konserter/Stor.setlist`), undefined);
  // F07: the setlist is in the import's songbook, with the import as its origin.
  const [setlist] = received(f);
  assert.equal(received(f).length, 1);
  assert.equal(setlist.name, 'Øving');
  assert.equal(setlist.songbookId, 'standard');
  assert.equal(setlist.origin.sourceId, 'bandet');
  // Every song keeps the title and key the setlist has; #131 links the songs.
  assert.deepEqual(
    setlist.items.map(item => (item.type === 'song' ? [item.title, item.key] : item.type)),
    [['Alpha', 'G'], 'pause', 'reminder', ['Gamma', null]],
  );
  // The library links the setlist to its copy in the import folder, as an imported song.
  const link = (await library(f)).setlists[setlist.id];
  assert.equal(link.path, `${base}/Konserter/Øving.setlist`);
  assert.equal(link.origin.kind, 'external');
  assert.equal(link.origin.sourceId, 'bandet');
  // The setlist is not uploaded anywhere else.
  assert.equal(
    [...f.entries.values()].filter(entry => entry.path.endsWith('.setlist')).length,
    1,
    [...f.entries.values()].map(entry => entry.path).join(', '),
  );
  assert.equal(f.data.state.pending, false);
});

test('#130: changes at the publisher come with the next Synkroniser', async () => {
  const {f, source} = await fetched();
  const id = received(f)[0].id;
  source.put('/Konserter/Øving.setlist', setlistText('Konsert', [{id: 'i3', type: 'reminder', text: 'Ny tekst'}]));
  await f.run();
  assert.deepEqual(
    received(f).map(setlist => [setlist.id, setlist.name, setlist.items]),
    [[id, 'Konsert', [{id: 'i3', type: 'reminder', text: 'Ny tekst'}]]],
  );
});

test('#130: a setlist gone from the source is removed with its copy at the next Synkroniser; a song gone stays', async () => {
  const {f, source} = await fetched();
  const id = received(f)[0].id;
  source.remove('/Konserter/Øving.setlist');
  source.remove('/Alpha.cho');
  await f.run();
  // F10: the setlist leaves the device and the library, and its copy leaves the import folder.
  assert.deepEqual(received(f), []);
  assert.equal(await read(f, `${base}/Konserter/Øving.setlist`), undefined);
  const manifest = await library(f);
  assert.equal(manifest.setlists?.[id], undefined);
  assert.ok(manifest.deletedSetlists[id]);
  // #101 F12: the song stays, as before.
  assert.ok(f.data.songs.some(song => song.title === 'Alpha' && song.origin.kind === 'external'));
  assert.equal(await read(f, `${base}/Alpha.cho`), '{t: Alpha}\nA');
  assert.equal(f.data.state.pending, false);

  // #183 symptom 2: a new file with the same name in the source gets the name in the import folder.
  source.put('/Konserter/Øving.setlist', setlistText('Ny øving'), 'src:ny');
  await f.run();
  assert.deepEqual(
    received(f).map(setlist => setlist.name),
    ['Ny øving'],
  );
  assert.notEqual(received(f)[0].id, id);
  assert.equal(await read(f, `${base}/Konserter/Øving.setlist`), setlistText('Ny øving'));
  assert.equal(await read(f, `${base}/Konserter/Øving (2).setlist`), undefined);
});

test('#130: a received setlist is never uploaded from this device, also after Dupliser and a change here', async () => {
  const {f} = await fetched();
  const [setlist] = received(f);
  // Dupliser gives a normal own setlist in the same songbook, without origin.
  const copy = duplicateSetlist(setlist, 'kopien', 2);
  assert.equal('origin' in copy, false);
  f.change(d => {
    d.setlists.push(copy);
    // A change on the device, which the app does not offer, is not uploaded either.
    d.setlists.find(item => item.id === setlist.id).name = 'Endret her';
  });
  await f.run();
  // The copy is uploaded to Private as an own setlist.
  const manifest = await library(f);
  assert.equal(manifest.setlists.kopien.path, '/Songbooks/Standard/Private/Øving (kopi).setlist');
  assert.equal('origin' in manifest.setlists.kopien, false);
  // The received setlist's file is the source's, and the source's version stands on the device.
  assert.equal(await read(f, `${base}/Konserter/Øving.setlist`), setlistText());
  assert.equal(received(f)[0].name, 'Øving');
  assert.deepEqual(f.data.state.conflicts, []);
  assert.equal(
    [...f.entries.values()].filter(entry => entry.path.endsWith('.setlist')).length,
    2,
    [...f.entries.values()].map(entry => entry.path).join(', '),
  );
});

test('#130: import-state.json keeps the song entries in the form older code stored, and names the setlists', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  await register(f);
  await f.run();
  // Older code wrote the song entries without a file kind; they are read as songs.
  const older = await importState(f);
  const [song] = Object.values(older.imports.bandet.files);
  assert.deepEqual(Object.keys(song).sort(), ['hash', 'own', 'path', 'songId']);
  source.put('/Øving.setlist', setlistText());
  await f.run();
  const files = Object.values((await importState(f)).imports.bandet.files);
  assert.deepEqual(files.map(file => [file.path, file.field]).sort(), [
    ['/Alpha.cho', undefined],
    ['/Øving.setlist', 'setlists'],
  ]);
  assert.deepEqual(
    files.find(file => file.path === '/Alpha.cho'),
    song,
  );
  assert.equal(f.data.songs.filter(song => song.origin.kind === 'external').length, 1);
  assert.equal(received(f).length, 1);
});

// #132 (#128 F15): Slett import og Slett import og innhold gjelder mottatte setlister som sangene.
const item = (id = 'bandet') => ({id, ...bandet});
const imported = f => f.data.songs.filter(song => song.origin.kind === 'external');

test('#132 (#128 F15): Slett import leaves the received setlist, read-only, and it is no longer updated', async () => {
  const {f, source} = await fetched();
  const [setlist] = received(f);
  await removeImport(f.files, item(), false);
  source.put('/Konserter/Øving.setlist', setlistText('Endret hos avsenderen'));
  source.put('/Konserter/Ny.setlist', setlistText('Ny'), 'src:ny');
  await f.run();
  // The setlist stays as it was, with its file, and is still received: read-only, with Dupliser only.
  assert.deepEqual(received(f), [setlist]);
  assert.ok(receivedSetlist(received(f)[0]));
  assert.equal(await read(f, `${base}/Konserter/Øving.setlist`), setlistText());
  assert.equal(await read(f, `${base}/Konserter/Ny.setlist`), undefined);
  const link = (await library(f)).setlists[setlist.id];
  assert.equal(link.origin.kind, 'external');
  assert.equal(link.path, `${base}/Konserter/Øving.setlist`);
  // The songs stay too, as before (#107).
  assert.equal(imported(f).length, 1);
  assert.equal(f.data.state.pending, false);
});

test('#132 (#128 F15): Slett import og innhold removes the received setlists with the songs; own setlists stay', async () => {
  const {f} = await fetched();
  const [setlist] = received(f);
  f.change(d => d.setlists.push(duplicateSetlist(setlist, 'egen', 2)));
  await f.run();
  // Dropbox lists the folders that hold the copies; this fixture makes only the import folder.
  await f.files.folder(base);
  await removeImport(f.files, item(), true);
  await f.run();
  assert.deepEqual(received(f), []);
  assert.deepEqual(imported(f), []);
  assert.equal(await read(f, `${base}/Konserter/Øving.setlist`), undefined);
  assert.equal(f.entries.get(base.toLowerCase()), undefined);
  const manifest = await library(f);
  assert.equal(manifest.setlists[setlist.id], undefined);
  assert.ok(manifest.deletedSetlists[setlist.id]);
  assert.equal((await read(f, '/.app/imports.json')).includes('removals'), false);
  // The own copy made with Dupliser is not the import's, and stays with its file.
  assert.deepEqual(
    f.data.setlists.map(item => item.id),
    ['egen'],
  );
  assert.equal(manifest.setlists.egen.path, '/Songbooks/Standard/Private/Øving (kopi).setlist');
  assert.equal(f.data.state.pending, false);
});

test('#132 (#128 F15): a removal of an import whose folder a new import with the same name has taken over leaves the folder, also with setlists only', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Øving.setlist', setlistText());
  await register(f);
  await f.run();
  await f.files.folder(base);
  // Slett import keeps the setlist; a new import with the same name takes it over.
  await removeImport(f.files, item(), false);
  await f.run();
  await register(f, {imports: {igjen: bandet}});
  await f.run();
  const [setlist] = received(f);
  assert.equal(setlist.origin.sourceId, 'igjen');
  const copy = (await f.files.read(`${base}/Øving.setlist`)).id,
    folder = f.entries.get(base.toLowerCase()).id;
  // A removal of the old import with its content, marked before the new import took the folder over.
  await register(f, {imports: {igjen: bandet}, removals: {bandet: {name: 'Bandet', songbookId: 'standard'}}});
  await f.run();
  assert.deepEqual(
    received(f).map(item => item.id),
    [setlist.id],
  );
  // The folder and the copy in it are left where they are, not removed and fetched again.
  assert.equal(f.entries.get(base.toLowerCase()).id, folder);
  assert.equal((await f.files.read(`${base}/Øving.setlist`)).id, copy);
  assert.equal(await read(f, `${base}/Øving.setlist`), setlistText());
  assert.ok((await library(f)).setlists[setlist.id]);
  assert.equal((await read(f, '/.app/imports.json')).includes('removals'), false);
});
