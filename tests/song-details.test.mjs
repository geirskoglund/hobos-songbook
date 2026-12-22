import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  personalTempoAllowed,
  rowStatuses,
  searchDetails,
  shownTempo,
  songDetails,
  songHead,
  songRowDetails,
  tempoText,
} from '../src/domain/song-details.ts';

const own = {kind: 'local', filename: 't.cho', importedAt: '2026-01-01'},
  external = {kind: 'external'};
const song = (original, origin = own) => ({original, title: 'T', origin});
const imported = original => song(original, external);

test('tempo is shown as BPM', () => {
  assert.equal(tempoText(120), '120 BPM');
});

test('#332: the row in Sanger and in setlists shows no tempo; the player shows it', () => {
  const vise = song('{key: Am}\n{time: 3/4}\n{tempo: 92}', external);
  assert.deepEqual(songDetails(vise, undefined), ['Am', '3/4']);
  assert.deepEqual(songRowDetails(songDetails(vise, undefined), null, 'Viser'), ['Viser', 'Am', '3/4']);
  assert.deepEqual(songRowDetails(songDetails(vise, undefined), 'viser', 'Viser'), ['Am', '3/4']);
  assert.deepEqual(songDetails(imported('{key: G}'), {tempo: 96}), ['G', '4/4']);
  assert.deepEqual(searchDetails(vise, undefined), ['Am', '3/4', '92 BPM']);
});

test('song row metadata follows the pills: key, capo, tuning, time, and tempo in Søk', () => {
  assert.deepEqual(searchDetails(song('{key: Am}\n{time: 3/4}\n{tempo: 120}'), {capo: 3, tuning: 'DADGAD'}), [
    'Am',
    'Capo 3: F#m',
    'Stemming: DADGAD',
    '3/4',
    '120 BPM',
  ]);
  assert.deepEqual(searchDetails(song('{key: G}\n{tempo: 96}'), undefined), ['G', '4/4', '96 BPM']);
});

test('capo without a key gives no invented grip key, and nothing known but the time shows only the time', () => {
  assert.deepEqual(songDetails(song('Tekst'), {capo: 2}), ['Capo 2', '4/4']);
  assert.deepEqual(songDetails(song('Tekst'), undefined), ['4/4']);
  assert.deepEqual(songDetails(song('{key: Am}'), {capo: 3}), ['Am', 'Capo 3: F#m', '4/4']);
});

test('#326: with Alle chosen in Sanger, the songbook name comes first, without a label', () => {
  const vise = song('{key: G}\n{time: 4/4}');
  assert.deepEqual(songRowDetails(songDetails(vise, undefined), null, 'Viser'), ['Viser', 'G', '4/4']);
  assert.deepEqual(songRowDetails(songDetails(imported('{key: G}'), undefined), null, 'Viser'), ['Viser', 'G', '4/4']);
});

test('#326: with a songbook chosen in Sanger, the row shows no songbook name', () => {
  assert.deepEqual(songRowDetails(songDetails(song('{key: G}'), undefined), 'viser', 'Viser'), ['G', '4/4']);
});

test('#326: with Alle chosen and nothing else to show, the row shows only the songbook name', () => {
  assert.deepEqual(songRowDetails([], null, 'Viser'), ['Viser']);
});

test('#326: a songbook without a known name adds nothing to the row', () => {
  assert.deepEqual(songRowDetails(['G', '4/4'], null, undefined), ['G', '4/4']);
});

test('song row metadata shows nothing for tempo without a valid tempo', () => {
  assert.deepEqual(songDetails(song('{key: G}'), undefined), ['G', '4/4']);
  assert.deepEqual(searchDetails(song('{key: G}\n{tempo: 0}'), {capo: 0}), ['G', '4/4']);
  assert.deepEqual(searchDetails(song('{tempo: 1201}'), undefined), ['4/4']);
  assert.deepEqual(searchDetails(song('{tempo: rask}\n{tempo: 100}'), undefined), ['4/4']);
});

test('#223: the song tempo always wins; a personal tempo is never used in own songs', () => {
  assert.equal(shownTempo(120, {tempo: 96}, false), 120);
  assert.equal(shownTempo(120, {tempo: 96}, true), 120);
  assert.equal(shownTempo(null, {tempo: 96}, false), null);
  assert.equal(shownTempo(120, undefined, true), 120);
  assert.deepEqual(searchDetails(song('{key: G}\n{tempo: 120}'), {tempo: 96}), ['G', '4/4', '120 BPM']);
  assert.deepEqual(searchDetails(imported('{key: G}\n{tempo: 120}'), {tempo: 96}), ['G', '4/4', '120 BPM']);
  assert.deepEqual(searchDetails(song('{key: G}'), {capo: 2, tempo: 140}), ['G', 'Capo 2: F', '4/4']);
});

test('#223: an imported song without tempo shows the personal tempo, without its own marking', () => {
  assert.equal(shownTempo(null, {tempo: 96}, true), 96);
  assert.equal(shownTempo(null, {}, true), null);
  assert.equal(shownTempo(null, {tempo: 0}, true), null);
  assert.deepEqual(searchDetails(imported('{key: G}'), {capo: 2, tempo: 140}), ['G', 'Capo 2: F', '4/4', '140 BPM']);
  // Tempo 0 or an invalid tag is no song tempo: the personal tempo fills the gap.
  assert.deepEqual(searchDetails(imported('{key: G}\n{tempo: 0}'), {tempo: 96}), ['G', '4/4', '96 BPM']);
  assert.deepEqual(searchDetails(imported('{tempo: rask}\n{tempo: 100}'), {tempo: 96}), ['4/4', '96 BPM']);
  assert.deepEqual(searchDetails(imported('{key: G}'), {tempo: 0}), ['G', '4/4']);
  // A value the control cannot set is no personal tempo.
  for (const tempo of [-1, 1201, 1.5, NaN, null, '96']) assert.equal(shownTempo(null, {tempo}, true), null);
});

test('#223: a personal tempo can only be set in an imported song without tempo', () => {
  assert.equal(personalTempoAllowed(null, true), true);
  assert.equal(personalTempoAllowed(120, true), false);
  assert.equal(personalTempoAllowed(null, false), false);
  assert.equal(personalTempoAllowed(120, false), false);
});

test('#196: an imported song or setlist is marked imported, also when connected', () => {
  assert.deepEqual(rowStatuses({origin: external}, false), ['status-importert']);
  assert.deepEqual(rowStatuses({origin: external}, true), ['status-importert']);
});

test('#196: a published own song or setlist is marked published', () => {
  assert.deepEqual(rowStatuses({origin: own}, true), ['status-delt']);
  assert.deepEqual(rowStatuses({}, true), ['status-delt']);
});

test('#196: a private own song or setlist, also one read from a file, has no mark', () => {
  assert.deepEqual(rowStatuses({origin: own}, false), []);
  assert.deepEqual(rowStatuses({}, false), []);
});

test('the head of a song is read once, and again when the song changes (#282)', () => {
  const song = {id: 'a', title: 'A', original: '{key: D}\n{time: 3/4}\n{tempo: 90}\nOrd'},
    head = songHead(song);
  assert.deepEqual(head, {title: 'A', key: 'D', time: '3/4', tempo: 90});
  assert.equal(songHead({...song}), head);
  assert.equal(songHead({...song, original: '{key: E}\nOrd'}).key, 'E');
  assert.equal(songHead({...song, title: 'B'}).title, 'B');
  assert.equal(songHead({...song, id: 'b'}).key, 'D');
});
