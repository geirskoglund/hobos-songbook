import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {base, register, sharedFolder} from './shared-folder.mjs';
import {linkSongs} from '../src/sync/setlist-links.ts';
import {syncIdentities} from '../src/sync/identities.ts';

/**
 * #131 (#128 F11–F13): sangene i en mottatt setliste kobles til sanger mottakeren har, på fil-ID,
 * filnavn og tittel, i den oversettelsen av sangreferanser synken alt har.
 */

const read = async (f, path) => (await f.files.read(path))?.text;
const library = async f => JSON.parse(await read(f, '/.app/library.json'));
const received = f => f.data.setlists.filter(setlist => setlist.origin?.kind === 'external');
const songRows = setlist => setlist.items.filter(item => item.type === 'song');
const linked = f => songRows(received(f)[0]).map(item => item.songId);
const imported = (f, title) => f.data.songs.find(song => song.origin.kind === 'external' && song.title === title)?.id;

/** A song row as the publisher's device writes it, with the publisher's song ID. */
const row = (id, songId, title, extra = {}) => ({id, type: 'song', songId, title, key: null, ...extra});
const setlistText = items => JSON.stringify({version: 1, id: 'avsenderens', name: 'Øving', createdAt: 1, items});

/** A receiver with own songs in two songbooks, the songs' files in Dropbox, and an import in Standard. */
async function receiver(more = []) {
  const f = fixture();
  f.change(d => {
    d.songbooks.push({id: 'band', name: 'Band'});
    d.songs.push(
      {
        ...song('to', 'band', '{t: To}\nB'),
        title: 'To',
        origin: {kind: 'local', filename: 'to.txt', importedAt: '2026-01-01'},
      },
      ...more,
    );
  });
  await f.run();
  return {f, source: sharedFolder(f)};
}
/** The publisher's setlist and songs in the source; Synkroniser fetches them. */
async function receive(f, source, items, songs = {}) {
  for (const [path, [text, id]] of Object.entries(songs)) source.put(path, text, id);
  source.put('/Øving.setlist', setlistText(items));
  await register(f);
  await f.run();
}

// Steg for steg, uten synk.

const known = (id, place, {title = id, fileId, filename} = {}) => ({
  id,
  place,
  title,
  ...(fileId ? {fileId} : {}),
  ...(filename ? {filename} : {}),
});

test('#131 1: a row is linked to the song with the same file ID, before filename and title', () => {
  const songs = [
    known('a', 'book:x', {title: 'Alpha', fileId: 'id:1', filename: 'Alpha.cho'}),
    known('b', 'import:y', {title: 'Annen', fileId: 'id:2', filename: 'Annen.cho'}),
  ];
  assert.deepEqual(linkSongs([{title: 'Alpha', fileId: 'id:2', filename: 'Alpha.cho'}], songs), ['b']);
});

test('#131 2: without a file ID match, a row is linked on the filename without extension, case or spaces at the ends', () => {
  const songs = [
    known('a', 'book:x', {title: 'Noe', fileId: 'id:1', filename: 'Alpha.cho'}),
    known('b', 'book:x', {title: 'Alpha', filename: 'Beta.cho'}),
  ];
  assert.deepEqual(linkSongs([{title: 'Alpha', fileId: 'id:9', filename: ' alpha.CHO '}], songs), ['a']);
  // The extension is not compared.
  assert.deepEqual(linkSongs([{title: 'Annen', filename: 'ALPHA.txt'}], songs), ['a']);
});

test('#131 3: without a filename match, a row is linked on the title without case or spaces at the ends', () => {
  const songs = [known('a', 'book:x', {title: 'Gamma', filename: 'g.cho'}), known('b', 'book:x', {title: 'Delta'})];
  assert.deepEqual(linkSongs([{title: '  gAMMA ', filename: 'Ukjent.cho'}], songs), ['a']);
  // An empty title or filename matches nothing.
  assert.deepEqual(linkSongs([{title: ' '}], [known('c', 'book:x', {title: ''})]), [undefined]);
});

test('#131 4: a row no step links is not linked', () => {
  assert.deepEqual(linkSongs([{title: 'Borte', fileId: 'id:9', filename: 'Borte.cho'}], [known('a', 'book:x')]), [
    undefined,
  ]);
});

test('#131 5: of several songs on one step, the one in the place of most of the other rows with one match is chosen', () => {
  const songs = [
    known('a', 'book:x', {title: 'A'}),
    known('b', 'book:x', {title: 'B'}),
    known('c', 'import:y', {title: 'C'}),
    known('d1', 'book:x', {title: 'D', filename: 'D.cho'}),
    known('d2', 'import:y', {title: 'D', filename: 'D.cho'}),
  ];
  // Two other rows are in book x, one in import y.
  assert.deepEqual(linkSongs([{title: 'A'}, {title: 'B'}, {title: 'C'}, {title: 'D'}], songs), ['a', 'b', 'c', 'd1']);
  assert.deepEqual(linkSongs([{title: 'A'}, {title: 'C'}, {title: 'C'}, {filename: 'd.cho', title: 'D'}], songs), [
    'a',
    'c',
    'c',
    'd2',
  ]);
});

test('#131 6: a tie on one step sends the row on to the next step, and a tie on the last leaves it unlinked', () => {
  const songs = [
    known('a', 'book:x', {title: 'A'}),
    known('c', 'import:y', {title: 'C'}),
    known('d1', 'book:x', {title: 'Delta', filename: 'D.cho'}),
    known('d2', 'import:y', {title: 'Delta (live)', filename: 'D.cho'}),
    known('e1', 'book:x', {title: 'E'}),
    known('e2', 'import:y', {title: 'E'}),
  ];
  // One row in each place: the filename ties, and the title decides.
  assert.deepEqual(linkSongs([{title: 'A'}, {title: 'C'}, {filename: 'D.cho', title: 'Delta (live)'}], songs), [
    'a',
    'c',
    'd2',
  ]);
  // No other row has one match: the title ties too.
  assert.deepEqual(linkSongs([{title: 'E'}], songs), [undefined]);
  // Two songs in the same place tie as well.
  assert.deepEqual(
    linkSongs(
      [{title: 'A'}, {title: 'Z'}],
      [known('a', 'book:x', {title: 'A'}), known('z1', 'book:x', {title: 'Z'}), known('z2', 'book:x', {title: 'Z'})],
    ),
    ['a', undefined],
  );
});

// Skriving av setlistefilen.

test('#131: the file gives an own song its file ID and filename, an imported song the source file ID and filename, and a song without a file neither', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Viser/Alpha.cho', '{t: Alpha}\nA', 'src:alpha');
  await register(f);
  await f.run();
  const alpha = imported(f, 'Alpha'),
    one = (await library(f)).songs.one;
  f.change(d => {
    d.songs.push({...song('ny'), title: 'Ny', origin: {kind: 'local', filename: 'ny.txt', importedAt: '2026-01-01'}});
    d.setlists.push({
      id: 'sl',
      name: 'Øving',
      createdAt: 1,
      songbookId: 'standard',
      items: [
        row('i1', 'one', 'En sang'),
        row('i2', alpha, 'Alpha'),
        row('i3', 'ny', 'Ny'),
        {id: 'i4', type: 'pause', minutes: 5},
      ],
    });
  });
  await f.run();
  const file = JSON.parse(await read(f, '/Songbooks/Standard/Private/Øving.setlist'));
  assert.deepEqual(file.items, [
    row('i1', 'one', 'En sang', {fileId: one.fileId, filename: one.path.split('/').at(-1)}),
    row('i2', alpha, 'Alpha', {fileId: 'src:alpha', filename: 'Alpha.cho'}),
    row('i3', 'ny', 'Ny'),
    {id: 'i4', type: 'pause', minutes: 5},
  ]);
});

test('#131: a song that gets its file after the setlist was written gives no change to upload', async () => {
  const f = fixture();
  await f.run();
  f.change(d => {
    d.songs.push({...song('ny'), title: 'Ny', origin: {kind: 'local', filename: 'ny.txt', importedAt: '2026-01-01'}});
    d.setlists.push({id: 'sl', name: 'Øving', createdAt: 1, songbookId: 'standard', items: [row('i1', 'ny', 'Ny')]});
  });
  await f.run();
  const before = await f.files.read('/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(JSON.parse(before.text).items[0].fileId, undefined);
  f.calls.length = 0;
  await f.run();
  await f.run(false);
  assert.equal((await f.files.read('/Songbooks/Standard/Private/Øving.setlist')).rev, before.rev);
  assert.deepEqual(f.data.state.conflicts, []);
  assert.equal(f.data.state.pending, false);
});

// Kobling hos mottakeren.

test('#131: a song is linked to an own or imported song with the same file ID, in any songbook', async () => {
  const {f, source} = await receiver();
  const to = (await library(f)).songs.to;
  await receive(
    f,
    source,
    [
      row('r1', 'avsenderens-to', 'Feil tittel', {fileId: to.fileId, filename: 'Feil.cho'}),
      row('r2', 'avsenderens-alpha', 'Annen feil', {fileId: 'src:alpha', filename: 'Annen.cho'}),
    ],
    {'/Alpha.cho': ['{t: Alpha}\nA', 'src:alpha']},
  );
  // The own song is in Band, the setlist in the import in Standard.
  assert.deepEqual(linked(f), ['to', imported(f, 'Alpha')]);
});

test('#131: without a file ID match, a song is linked on the filename and then on the title when exactly one song fits', async () => {
  const {f, source} = await receiver();
  await receive(
    f,
    source,
    [
      row('r1', 'x1', 'Ukjent', {fileId: 'ukjent', filename: ' alpha.CHO '}),
      row('r2', 'x2', 'Ukjent 2', {filename: 'TO.cho'}),
      row('r3', 'x3', ' en SANG '),
    ],
    {'/Viser/Alpha.cho': ['{t: Alpha}\nA', 'src:alpha']},
  );
  assert.deepEqual(linked(f), [imported(f, 'Alpha'), 'to', 'one']);
});

test('#131: of several songs, the one where most of the other songs are is chosen; a tie leaves the song missing', async () => {
  const dobbel = (id, book) => ({
    ...song(id, book, '{t: Dobbel}\nD'),
    title: 'Dobbel',
    origin: {kind: 'local', filename: `${id}.txt`, importedAt: '2026-01-01'},
  });
  const {f, source} = await receiver([dobbel('dobbel-standard', 'standard'), dobbel('dobbel-band', 'band')]);
  // One other song is in Standard: Standard is chosen.
  await receive(f, source, [row('r1', 'x1', 'En sang'), row('r2', 'x2', 'Dobbel')]);
  assert.deepEqual(linked(f), ['one', 'dobbel-standard']);
  // One other song in each songbook: the song is missing.
  source.put(
    '/Øving.setlist',
    setlistText([row('r1', 'x1', 'En sang'), row('r3', 'x3', 'To'), row('r2', 'x2', 'Dobbel')]),
  );
  await f.run();
  assert.deepEqual(linked(f), ['one', 'to', 'x2']);
});

test('#131: a song without a match is a missing song with the title and key in the setlist', async () => {
  const {f, source} = await receiver();
  await receive(f, source, [row('r1', 'privat', 'Gamma', {key: 'D', fileId: 'src:gamma', filename: 'Gamma.cho'})]);
  const [item] = songRows(received(f)[0]);
  assert.equal(item.songId, 'privat');
  assert.equal(item.title, 'Gamma');
  assert.equal(item.key, 'D');
  assert.equal(
    f.data.songs.some(song => song.id === item.songId),
    false,
  );
});

test('#131: a private song published later opens after the next Synkroniser, without the setlist being published again', async () => {
  const {f, source} = await receiver();
  await receive(f, source, [row('r1', 'privat', 'Gamma', {key: 'D', fileId: 'src:gamma', filename: 'Gamma.cho'})]);
  assert.deepEqual(linked(f), ['privat']);
  const copy = await f.files.read(`${base}/Øving.setlist`),
    basis = structuredClone(f.data.state.setlistBases);
  // The publisher publishes the song; the setlist file stays as it was.
  source.put('/Gamma.cho', '{t: Gamma}\nG', 'src:gamma');
  await f.run();
  assert.deepEqual(linked(f), [imported(f, 'Gamma')]);
  // The link is no change to the setlist: its copy, its base and the conflicts stay.
  assert.equal((await f.files.read(`${base}/Øving.setlist`)).rev, copy.rev);
  assert.deepEqual(f.data.state.setlistBases, basis);
  assert.deepEqual(f.data.state.conflicts, []);
  assert.equal(f.data.state.pending, false);
});

test('#131: a song added here later is linked at the next Synkroniser; the link changes nothing in Dropbox', async () => {
  const {f, source} = await receiver();
  await receive(f, source, [row('r1', 'privat', 'Gamma')]);
  assert.deepEqual(linked(f), ['privat']);
  f.change(d =>
    d.songs.push({
      ...song('gamma', 'band', '{t: Gamma}\nG'),
      title: 'Gamma',
      origin: {kind: 'local', filename: 'gamma.txt', importedAt: '2026-01-01'},
    }),
  );
  await f.run();
  assert.deepEqual(linked(f), ['gamma']);
  // Nothing more to do: the next Synkroniser writes no setlist and changes nothing on the device.
  const setlists = structuredClone(f.data.setlists);
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(
    f.calls.filter(([name, path]) => name === 'write' && String(path).endsWith('.setlist')),
    [],
  );
  assert.deepEqual(f.data.setlists, setlists);
});

test('#131: a source file that only gains file IDs and filenames is no change or conflict here, and the songs are linked', async () => {
  const {f, source} = await receiver();
  await receive(f, source, [row('r1', 'x1', 'Ukjent')], {'/Alpha.cho': ['{t: Alpha}\nA', 'src:alpha']});
  assert.deepEqual(linked(f), ['x1']);
  const basis = structuredClone(f.data.state.setlistBases);
  source.put('/Øving.setlist', setlistText([row('r1', 'x1', 'Ukjent', {fileId: 'src:alpha', filename: 'Alpha.cho'})]));
  await f.run();
  assert.deepEqual(linked(f), [imported(f, 'Alpha')]);
  assert.deepEqual(f.data.state.conflicts, []);
  const [id] = Object.keys(basis);
  assert.deepEqual(f.data.state.setlistBases[id].content, basis[id].content);
  assert.equal(f.data.state.pending, false);
});

test('#131 (#128 F16): the link is in the translation of song references; the sync sees the songs in the file', async () => {
  const {f, source} = await receiver();
  await receive(f, source, [row('r1', 'avsenderens-to', 'To'), row('r2', 'privat', 'Borte')]);
  assert.deepEqual(linked(f), ['to', 'privat']);
  // Toward Dropbox the setlist has the publisher's song IDs, as in the file.
  const projected = syncIdentities(await f.storage.snapshot())
    .project()
    .setlists.find(setlist => setlist.origin?.kind === 'external');
  assert.deepEqual(
    songRows(projected).map(item => item.songId),
    ['avsenderens-to', 'privat'],
  );
});
