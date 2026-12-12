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
