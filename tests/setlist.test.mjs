import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  addSongs,
  fallbackSongbook,
  placeSetlists,
  readSetlist,
  removeItem,
  setlistSongCount,
} from '../src/domain/setlist.ts';

const standard = {id: 'standard', name: 'Standard'},
  band = {id: 'band', name: 'Band'},
  akustisk = {id: 'akustisk', name: 'Akustisk'};

test('#119 F38: a setlist without a songbook gets the first book alphabetically', () => {
  assert.equal(fallbackSongbook([standard, band]), 'band');
  assert.equal(fallbackSongbook([band, standard, akustisk]), 'akustisk');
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

test('#120: older setlists read their song IDs as song elements and keep unknown fields', () => {
  assert.deepEqual(readSetlist({id: 'a', songIds: ['x'], future: 1}), {
    id: 'a',
    future: 1,
    items: [{id: 'x', type: 'song', songId: 'x', title: '', key: null}],
  });
  const items = [{id: '1', type: 'song', songId: 'x', title: 'X', key: 'D'}];
  assert.deepEqual(readSetlist({id: 'b', items, songIds: ['ignored']}), {id: 'b', items});
  assert.deepEqual(readSetlist({id: 'c'}), {id: 'c', items: []});
});

test('#120 F11/F16: songs are added last in the given order, at most once each', () => {
  let next = 0;
  const newId = () => `n${++next}`;
  const start = [{id: 'e', type: 'song', songId: 'x', title: 'X', key: 'D'}];
  const added = addSongs(
    start,
    [
      {id: 'z', title: 'Z', key: null},
      {id: 'x', title: 'X', key: 'D'},
      {id: 'y', title: 'Y', key: 'Am'},
      {id: 'z', title: 'Z', key: null},
    ],
    newId,
  );
  assert.deepEqual(added, [
    ...start,
    {id: 'n1', type: 'song', songId: 'z', title: 'Z', key: null},
    {id: 'n2', type: 'song', songId: 'y', title: 'Y', key: 'Am'},
  ]);
  assert.equal(setlistSongCount(added), 3);
});

test('#133 F10: Fjern takes out only the chosen element and keeps the order', () => {
  const items = [
    {id: 'a', type: 'song', songId: 'x', title: 'X', key: 'D'},
    {id: 'b', type: 'song', songId: 'y', title: 'Y', key: null},
    {id: 'c', type: 'song', songId: 'z', title: 'Z', key: 'Am'},
  ];
  assert.deepEqual(
    removeItem(items, 'b').map(item => item.id),
    ['a', 'c'],
  );
  assert.equal(items.length, 3);
  assert.deepEqual(removeItem(items, 'ukjent'), items);
});
