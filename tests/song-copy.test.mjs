import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copySong} from '../src/domain/song.ts';
import {importedSong} from '../src/domain/song.ts';

// #202: Kopier til sangbok lager en ny sang med ny ID i målsangboken, med samme innhold og et identisk
// personlig lag.
const own = {
  id: 'one',
  songbookId: 'standard',
  original: '{t: En sang}\n[C]Hei',
  title: 'En sang',
  key: 'C',
  origin: {kind: 'local', filename: 'en.cho', importedAt: '2026-01-01'},
};
const imported = {
  ...own,
  id: 'alfa',
  title: 'Alfa',
  origin: {
    kind: 'external',
    filename: 'Alfa.cho',
    importedAt: '2026-01-02',
    provider: 'dropbox',
    sourceId: 'bandet',
    relativePath: 'Alfa.cho',
  },
};
const personal = {
  songId: 'one',
  version: 3,
  chorus: {c1: true},
  capo: 2,
  tuning: 'DADGAD',
  tempo: 96,
  notes: {n1: {line: 1, text: 'Husk'}},
  annotations: {a1: {anchor: {songId: 'one', occurrence: 'o1', sourceLine: 1}, highlights: [{start: 0, end: 3}]}},
};

test('#202 4: the copy is a new song in the target songbook with the same content and an identical personal layer; the original is unchanged', () => {
  const before = structuredClone({own, personal});
  const copy = copySong(own, personal, 'two', 'band');
  assert.equal(copy.song.id, 'two');
  assert.equal(copy.song.songbookId, 'band');
  assert.equal(copy.song.original, own.original);
  assert.equal(copy.song.title, own.title);
  assert.equal(copy.song.key, own.key);
  assert.deepEqual(copy.personal, {
    ...personal,
    songId: 'two',
    annotations: {a1: {anchor: {songId: 'two', occurrence: 'o1', sourceLine: 1}, highlights: [{start: 0, end: 3}]}},
  });
  // 6: the copy shares nothing with the original.
  copy.personal.notes.n1.text = 'Endret';
  copy.personal.annotations.a1.highlights[0].end = 9;
  assert.deepEqual({own, personal}, before);
});

test('#202 4: a song without a personal layer gives a copy without one', () => {
  assert.equal(copySong(own, undefined, 'two', 'band').personal, undefined);
});

test('#202 5, 7: a copy of an imported song is an ordinary own song with the song file name, without a copy in Originals', () => {
  const copy = copySong(imported, undefined, 'two', 'band');
  assert.equal(importedSong(copy.song), false);
  assert.deepEqual(copy.song.origin, {kind: 'local', filename: 'Alfa.cho', importedAt: '2026-01-02'});
  // A song read from a .txt file gets the .cho name of its song file; the copy has no source file.
  const fromText = copySong(
    {...own, origin: {...own.origin, filename: 'en.txt'}, source: 'Hei'},
    undefined,
    'two',
    'band',
  );
  assert.equal(fromText.song.origin.filename, 'en.cho');
  assert.equal('source' in fromText.song, false);
});
