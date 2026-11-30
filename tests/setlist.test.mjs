import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fallbackSongbook, placeSetlists} from '../src/domain/setlist.ts';

const standard = {id: 'standard', name: 'Standard'},
  band = {id: 'band', name: 'Band'},
  akustisk = {id: 'akustisk', name: 'Akustisk'};

test('#119 F38: a setlist without a songbook gets Standard, or the first book alphabetically', () => {
  assert.equal(fallbackSongbook([band, standard, akustisk]), 'standard');
  assert.equal(fallbackSongbook([band, akustisk]), 'akustisk');
  assert.equal(fallbackSongbook([]), undefined);
});

test('only setlists without a known songbook are placed, and unknown fields are kept', () => {
  const kept = {id: 'a', songbookId: 'band'},
    old = {id: 'b', future: {keep: true}},
    orphan = {id: 'c', songbookId: 'slettet'};
  const {placed, changed} = placeSetlists([kept, old, orphan], [band, akustisk]);
  assert.deepEqual(placed, [kept, {...old, songbookId: 'akustisk'}, {...orphan, songbookId: 'akustisk'}]);
  assert.deepEqual(changed, placed.slice(1));
  assert.deepEqual(placeSetlists([old], []), {placed: [old], changed: []});
});
