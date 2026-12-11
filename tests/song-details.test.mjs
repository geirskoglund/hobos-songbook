import {test} from 'node:test';
import assert from 'node:assert/strict';
import {shownTempo, songDetails, tempoText} from '../src/domain/song-details.ts';

const song = original => ({original, title: 'T'});

test('tempo is shown as BPM', () => {
  assert.equal(tempoText(120), '120 BPM');
});

test('song row metadata follows the pills: key, capo, tuning, time, tempo', () => {
  assert.deepEqual(songDetails(song('{key: Am}\n{time: 3/4}\n{tempo: 120}'), {capo: 3, tuning: 'DADGAD'}), [
    'Am',
    'Capo 3: F#m',
    'Stemming: DADGAD',
    '3/4',
    '120 BPM',
  ]);
  assert.deepEqual(songDetails(song('{key: G}\n{tempo: 96}'), undefined), ['G', '4/4', '96 BPM']);
});

test('song row metadata shows nothing for tempo without a valid tempo', () => {
  assert.deepEqual(songDetails(song('{key: G}'), undefined), ['G', '4/4']);
  assert.deepEqual(songDetails(song('{key: G}\n{tempo: 0}'), {capo: 0}), ['G', '4/4']);
  assert.deepEqual(songDetails(song('{tempo: 1201}'), undefined), ['4/4']);
  assert.deepEqual(songDetails(song('{tempo: rask}\n{tempo: 100}'), undefined), ['4/4']);
});

test('#215: a personal tempo is shown instead of the song tempo, without its own marking', () => {
  assert.equal(shownTempo(120, {tempo: 96}), 96);
  assert.equal(shownTempo(null, {tempo: 96}), 96);
  assert.equal(shownTempo(120, undefined), 120);
  assert.equal(shownTempo(null, {}), null);
  assert.deepEqual(songDetails(song('{key: G}\n{tempo: 120}'), {tempo: 96}), ['G', '4/4', '96 BPM']);
  assert.deepEqual(songDetails(song('{key: G}'), {capo: 2, tempo: 140}), ['G', 'Capo 2: F', '4/4', '140 BPM']);
});

test('#215: without a personal tempo, or with «Uten tempo» (0), the song tempo applies again', () => {
  assert.equal(shownTempo(120, {tempo: 0}), 120);
  assert.equal(shownTempo(null, {tempo: 0}), null);
  assert.deepEqual(songDetails(song('{key: G}\n{tempo: 120}'), {tempo: 0}), ['G', '4/4', '120 BPM']);
  assert.deepEqual(songDetails(song('{key: G}'), {tempo: 0}), ['G', '4/4']);
  // A value the control cannot set is no personal tempo.
  for (const tempo of [-1, 1201, 1.5, NaN, null, '96']) assert.equal(shownTempo(120, {tempo}), 120);
});
