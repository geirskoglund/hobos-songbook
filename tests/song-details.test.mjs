import {test} from 'node:test';
import assert from 'node:assert/strict';
import {songDetails, tempoText} from '../src/domain/song-details.ts';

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
