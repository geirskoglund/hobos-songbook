import {test} from 'node:test';
import assert from 'node:assert/strict';
import {songDownload} from '../src/domain/download.ts';

// #206: Last ned gir sangfilens gjeldende innhold, tegn for tegn, under sangens filnavn med endelsen .cho.
const song = {
  id: 'one',
  songbookId: 'standard',
  original: '﻿{t: Blåbær}\r\n{key: D}\r\n[D]Ærlig talt – «øl»\r\n',
  title: 'Blåbær',
  key: 'D',
  origin: {kind: 'local', filename: 'blåbær.cho', importedAt: '2026-01-01'},
};

test('#206 3–4: the file is the song file name with .cho and the current text, character for character', () => {
  assert.deepEqual(songDownload(song), {filename: 'blåbær.cho', text: song.original});
});

test('#206 4: personal adaptations are not part of the file', () => {
  const personal = {
    songId: 'one',
    chorus: {},
    capo: 2,
    tuning: 'DADGAD',
    chordGrid: 'D: xx0232',
    notes: {a: {line: 1, text: 'Pust her'}},
    annotations: {b: {anchor: {songId: 'one', occurrence: '1', sourceLine: 2}, highlights: [{start: 0, end: 3}]}},
  };
  const {text} = songDownload(song);
  assert.equal(text, song.original);
  for (const own of [personal.notes.a.text, personal.tuning, personal.chordGrid, 'capo'])
    assert.ok(!text.includes(own));
});

test('#206 4: the file is the text Råtekst shows, not the imported file before the title tag was added', () => {
  const imported = {...song, original: '{title: Uten}\nTekst\n', source: 'Tekst\n'};
  assert.equal(songDownload(imported).text, '{title: Uten}\nTekst\n');
});

test('#206 3: another extension becomes .cho, and characters not allowed in file names are replaced', () => {
  const named = filename => songDownload({...song, origin: {...song.origin, filename}}).filename;
  assert.equal(named('Gammel.txt'), 'Gammel.cho');
  assert.equal(named('Ark.pdf'), 'Ark.cho');
  assert.equal(named('Sang.v2.chordpro'), 'Sang.v2.cho');
  assert.equal(named('A/B\\C:D*E?F"G<H>I|J\u0001.crd'), 'A_B_C_D_E_F_G_H_I_J_.cho');
});

test('#206 3: a song without a file name is named after its title', () => {
  assert.equal(
    songDownload({...song, title: 'Hva nå?', origin: {...song.origin, filename: ''}}).filename,
    'Hva nå_.cho',
  );
});

// #207: Last ned sangbok gir sangbokens sanger som én ZIP med .cho-filer rett i roten.
const {songbookDownload} = await import('../src/domain/download.ts');
const {unzipSync} = await import('fflate');
const entry = (id, filename, original, more = {}) => ({
  ...song,
  id,
  title: filename.replace(/\.[^.]+$/, '') || 'Uten navn',
  original,
  origin: {...song.origin, filename},
  ...more,
});
const book = {id: 'bandet', name: 'Bandet'};
/** The files in the ZIP, by name, as UTF-8 text character for character, a byte order mark included. */
const utf8 = new TextDecoder('utf-8', {ignoreBOM: true, fatal: true});
const files = zip =>
  Object.fromEntries(Object.entries(unzipSync(zip)).map(([name, data]) => [name, utf8.decode(data)]));
const library = (songs, more = {}) => ({songs, setlists: [], personal: [], songbooks: [book], ...more});

test('#207 4–5: the ZIP holds every song in the songbook, own and imported, as .cho with the current text, and nothing from other songbooks', () => {
  const own = entry('own', 'Egen.txt', '﻿{t: Egen}\r\n[D]Ærlig – «øl»\r\n', {songbookId: 'bandet'});
  const imported = entry('imp', 'Hentet.cho', '{t: Hentet}\n', {
    songbookId: 'bandet',
    origin: {kind: 'external', provider: 'dropbox', sourceId: 's', filename: 'Hentet.cho', importedAt: ''},
  });
  const other = entry('other', 'Annen.cho', '{t: Annen}\n', {songbookId: 'standard'});
  const download = songbookDownload(library([own, imported, other]), book.id);
  assert.equal(download.filename, 'Bandet.zip');
  assert.deepEqual(files(download.data), {'Egen.cho': own.original, 'Hentet.cho': imported.original});
});

test('#207 4: published and private songs are both in the ZIP, flat in its root without folders', () => {
  const paths = {
    a: '/Songbooks/Bandet/Private/Privat.cho',
    b: '/Songbooks/Bandet/Shared/Delt.cho',
    c: '/Songbooks/Bandet/Import/Kilde/Under/Dypt/Inne.cho',
  };
  const songs = [
    entry('a', 'Privat.cho', 'a', {songbookId: 'bandet'}),
    entry('b', 'Delt.cho', 'b', {songbookId: 'bandet'}),
    entry('c', 'Inne.cho', 'c', {songbookId: 'bandet'}),
  ];
  assert.deepEqual(Object.keys(files(songbookDownload(library(songs), book.id, paths).data)).sort(), [
    'Delt.cho',
    'Inne.cho',
    'Privat.cho',
  ]);
});

test('#207 4: setlists and personal adaptations are not in the ZIP', () => {
  const own = entry('own', 'Egen.cho', '{t: Egen}\n', {songbookId: 'bandet'});
  const download = songbookDownload(
    library([own], {
      setlists: [{id: 'sl', songbookId: 'bandet', name: 'Konsert', items: []}],
      personal: [{songId: 'own', capo: 3, tuning: 'DADGAD', tempo: 90}],
    }),
    book.id,
  );
  assert.deepEqual(files(download.data), {'Egen.cho': '{t: Egen}\n'});
});

test('#207 6: equal names after flattening get a running number, compared without case, ordered by original path', () => {
  const songs = [
    entry('z', 'Sang.cho', 'fra b', {songbookId: 'bandet'}),
    entry('y', 'SANG.txt', 'fra c', {songbookId: 'bandet'}),
    entry('x', 'Sang.cho', 'fra a', {songbookId: 'bandet'}),
    entry('w', 'Sang (2).cho', 'egen toer', {songbookId: 'bandet'}),
  ];
  const paths = {
    z: '/Songbooks/Bandet/Import/Kilde/b/Sang.cho',
    y: '/Songbooks/Bandet/Import/Kilde/c/SANG.cho',
    x: '/Songbooks/Bandet/Import/Kilde/a/Sang.cho',
    w: '/Songbooks/Bandet/Private/Sang (2).cho',
  };
  const expected = {
    'Sang.cho': 'fra a',
    'Sang (2).cho': 'fra b',
    'SANG (3).cho': 'fra c',
    'Sang (2) (2).cho': 'egen toer',
  };
  assert.deepEqual(files(songbookDownload(library(songs), book.id, paths).data), expected);
  // The same library always gives the same names, whatever order the songs are read in.
  assert.deepEqual(files(songbookDownload(library([...songs].reverse()), book.id, paths).data), expected);
});

test('#207 6: songs without a known path are ordered by their file name, so the result is still fixed', () => {
  const songs = [
    entry('b', 'sang.cho', 'andre', {songbookId: 'bandet'}),
    entry('a', 'Sang.cho', 'første', {songbookId: 'bandet'}),
  ];
  const once = files(songbookDownload(library(songs), book.id).data);
  assert.deepEqual(once, files(songbookDownload(library([...songs].reverse()), book.id).data));
  assert.equal(Object.keys(once).length, 2);
});

test('#207 3: characters not allowed in file names are replaced in the songbook name', () => {
  assert.equal(
    songbookDownload({...library([]), songbooks: [{...book, name: 'A/B\\C:D*E?F"G<H>I|J\u0001'}]}, book.id).filename,
    'A_B_C_D_E_F_G_H_I_J_.zip',
  );
});

test('#207 7: an empty songbook gives an empty ZIP', () => {
  assert.deepEqual(files(songbookDownload(library([]), book.id).data), {});
});

// #208: Last ned alle sanger gir én ZIP med én mappe per sangbok og sangbokens .cho-filer rett under.
const {allSongsDownload} = await import('../src/domain/download.ts');
const books = (...items) => items.map(([id, name]) => ({id, name}));
const all = (songs, songbooks, more = {}) => ({songs, setlists: [], personal: [], songbooks, ...more});
const today = new Date(2026, 0, 5, 0, 30);

test('#208 4: the ZIP is named after the app with the date on the device clock, in its time zone', () => {
  assert.equal(allSongsDownload(all([], []), {}, today).filename, "Hobo's Songbook 2026-01-05.zip");
  assert.equal(
    allSongsDownload(all([], []), {}, new Date(2026, 11, 31, 23, 59)).filename,
    "Hobo's Songbook 2026-12-31.zip",
  );
});

test('#208 5: one folder per songbook, named after it, with its songs as .cho right below and nothing else', () => {
  const songbooks = books(['standard', 'Standard'], ['bandet', 'Bandet']);
  const songs = [
    entry('a', 'Egen.txt', '﻿{t: Egen}\r\n[D]Ærlig – «øl»\r\n', {songbookId: 'standard'}),
    entry('b', 'Hentet.cho', '{t: Hentet}\n', {
      songbookId: 'bandet',
      origin: {kind: 'external', provider: 'dropbox', sourceId: 's', filename: 'Hentet.cho', importedAt: ''},
    }),
    entry('c', 'Delt.cho', '{t: Delt}\n', {songbookId: 'bandet'}),
  ];
  const download = allSongsDownload(
    all(songs, songbooks, {
      setlists: [{id: 'sl', songbookId: 'bandet', name: 'Konsert', items: []}],
      personal: [{songId: 'a', capo: 3, tuning: 'DADGAD', notes: {n: {line: 1, text: 'Pust her'}}}],
    }),
    {},
    today,
  );
  assert.deepEqual(files(download.data), {
    'Standard/': '',
    'Standard/Egen.cho': songs[0].original,
    'Bandet/': '',
    'Bandet/Hentet.cho': '{t: Hentet}\n',
    'Bandet/Delt.cho': '{t: Delt}\n',
  });
});

test('#208 5: songs from subfolders are flattened, and equal names in a songbook get a running number as in #207', () => {
  const songs = [
    entry('z', 'Sang.cho', 'fra b', {songbookId: 'bandet'}),
    entry('x', 'sang.cho', 'fra a', {songbookId: 'bandet'}),
    entry('y', 'Sang.cho', 'i standard', {songbookId: 'standard'}),
  ];
  const paths = {
    z: '/Songbooks/Bandet/Import/Kilde/b/Sang.cho',
    x: '/Songbooks/Bandet/Import/Kilde/a/sang.cho',
    y: '/Songbooks/Standard/Private/Sang.cho',
  };
  const songbooks = books(['standard', 'Standard'], ['bandet', 'Bandet']);
  // The same name in another songbook keeps its name: each folder has its own names.
  assert.deepEqual(files(allSongsDownload(all(songs, songbooks), paths, today).data), {
    'Bandet/': '',
    'Bandet/sang.cho': 'fra a',
    'Bandet/Sang (2).cho': 'fra b',
    'Standard/': '',
    'Standard/Sang.cho': 'i standard',
  });
});

test('#208 5: characters not allowed in file names are replaced in the folder name as in #207', () => {
  const songs = [entry('a', 'Sang.cho', 'a', {songbookId: 'rar'})];
  assert.deepEqual(
    Object.keys(files(allSongsDownload(all(songs, books(['rar', 'A/B\\C:D*E?F"G<H>I|J\u0001'])), {}, today).data)),
    ['A_B_C_D_E_F_G_H_I_J_/', 'A_B_C_D_E_F_G_H_I_J_/Sang.cho'],
  );
});

test('#208 5: an empty songbook gives an empty folder, and no songbooks give an empty ZIP', () => {
  assert.deepEqual(files(allSongsDownload(all([], books(['tom', 'Tom bok'])), {}, today).data), {'Tom bok/': ''});
  assert.deepEqual(files(allSongsDownload(all([], []), {}, today).data), {});
});

test('#208 6: two songbooks with the same folder name after replacement get a running number, ordered by songbook name', () => {
  const songbooks = books(['b2', 'Rock:Pop'], ['b1', 'Rock?Pop'], ['b3', 'rock_pop']);
  const songs = [
    entry('a', 'A.cho', 'a', {songbookId: 'b1'}),
    entry('b', 'B.cho', 'b', {songbookId: 'b2'}),
    entry('c', 'C.cho', 'c', {songbookId: 'b3'}),
  ];
  const expected = {
    'Rock_Pop/': '',
    'Rock_Pop/B.cho': 'b',
    'Rock_Pop (2)/': '',
    'Rock_Pop (2)/A.cho': 'a',
    'rock_pop (3)/': '',
    'rock_pop (3)/C.cho': 'c',
  };
  const once = files(allSongsDownload(all(songs, songbooks), {}, today).data);
  assert.deepEqual(once, expected);
  // The same library always gives the same names, whatever order the songbooks are read in.
  assert.deepEqual(files(allSongsDownload(all(songs, [...songbooks].reverse()), {}, today).data), expected);
});
