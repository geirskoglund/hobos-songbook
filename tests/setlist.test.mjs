import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  addNote,
  addSongs,
  changeNote,
  noteTitle,
  pauseMinutes,
  reminderText,
  readSetlist,
  moveItem,
  removeItem,
  rememberSongs,
  setlistSongCount,
  duplicateSetlist,
} from '../src/domain/setlist.ts';
import {withSongbook} from '../src/domain/songbook.ts';

test('#180 6: a song and a setlist without a songbook get Standard by the same rule, an unknown songbook is kept, and reading a setlist adds none', () => {
  assert.deepEqual(withSongbook({id: 'song'}), {id: 'song', songbookId: 'standard'});
  assert.deepEqual(withSongbook({id: 'b', songIds: [], future: {keep: true}}), {
    id: 'b',
    songIds: [],
    future: {keep: true},
    songbookId: 'standard',
  });
  assert.equal(withSongbook({id: 'c', items: [], songbookId: 'slettet'}).songbookId, 'slettet');
  assert.equal(withSongbook({id: 'a', items: [], songbookId: 'band'}).songbookId, 'band');
  // The rule runs once, in the storage upgrade; reading leaves the songbook as stored, as for a song.
  assert.deepEqual(readSetlist({id: 'b', songIds: [], future: {keep: true}}), {
    id: 'b',
    items: [],
    future: {keep: true},
  });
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

test('#121: pauses and reminders are added last and changed in place, and do not count as songs', () => {
  const song = {id: 's', type: 'song', songId: 'a', title: 'A', key: null};
  let items = addNote([song], {type: 'pause', minutes: 15}, 'p');
  items = addNote(items, {type: 'reminder', text: '  Stem gitaren  '}, 'r');
  assert.deepEqual(items, [
    song,
    {type: 'pause', minutes: 15, id: 'p'},
    {type: 'reminder', text: 'Stem gitaren', id: 'r'},
  ]);
  assert.equal(setlistSongCount(items), 1);
  assert.deepEqual(
    addSongs(items, [{id: 'a', title: 'A', key: null}], () => 'x'),
    items,
  );
  const changed = changeNote(items, 'p', {type: 'pause', minutes: 0});
  assert.deepEqual(changed[1], {type: 'pause', minutes: null, id: 'p'});
  assert.deepEqual(changeNote(changed, 'r', {type: 'reminder', text: 'Capo 2'})[2], {
    type: 'reminder',
    text: 'Capo 2',
    id: 'r',
  });
  assert.throws(() => changeNote(items, 'r', {type: 'pause', minutes: 5}), /finnes ikke/);
  assert.throws(() => changeNote(items, 'borte', {type: 'reminder', text: 'x'}), /finnes ikke/);
});

test('#121: a reminder needs text and a pause lasts 0–120 whole minutes', () => {
  assert.throws(() => reminderText('   '), /Skriv inn/);
  assert.throws(() => addNote([], {type: 'reminder', text: ''}, 'r'), /Skriv inn/);
  assert.equal(pauseMinutes(0), null);
  assert.equal(pauseMinutes(120), 120);
  for (const bad of [-1, 121, 2.5]) assert.throws(() => pauseMinutes(bad), /0–120/);
});

test('#121: pause and reminder rows show the duration and the text', () => {
  assert.equal(noteTitle({type: 'pause', minutes: null}), 'Pause');
  assert.equal(noteTitle({type: 'pause', minutes: 15}), 'Pause · 15 min');
  assert.equal(noteTitle({type: 'reminder', text: 'Bytt til capo 3'}), 'Bytt til capo 3');
});

test('#122: moveItem places the element at the new position and keeps the rest in order', () => {
  const items = ['a', 'b', 'c', 'd'].map(id => ({id, type: 'reminder', text: id}));
  const order = list => list.map(item => item.id).join('');
  assert.equal(order(moveItem(items, 'a', 2)), 'bcad');
  assert.equal(order(moveItem(items, 'd', 0)), 'dabc');
  assert.equal(order(moveItem(items, 'b', 1)), 'abcd');
  assert.equal(order(moveItem(items, 'b', 99)), 'acdb');
  assert.equal(order(moveItem(items, 'c', -3)), 'cabd');
  assert.equal(order(items), 'abcd');
  assert.throws(() => moveItem(items, 'x', 0), /finnes ikke/);
});

test('#123 F23: song rows remember the last known title and key; missing songs keep theirs', () => {
  const items = [
    {id: 'a', type: 'song', songId: 's1', title: 'Gammel', key: 'C'},
    {id: 'p', type: 'pause', minutes: null},
    {id: 'b', type: 'song', songId: 'borte', title: 'Borte', key: 'G'},
  ];
  const next = rememberSongs(items, new Map([['s1', {title: 'Ny', key: 'D'}]]));
  assert.deepEqual(next, [{id: 'a', type: 'song', songId: 's1', title: 'Ny', key: 'D'}, items[1], items[2]]);
  assert.equal(rememberSongs(next, new Map([['s1', {title: 'Ny', key: 'D'}]])), next);
  assert.equal(rememberSongs(items, new Map()), items);
});

test('#126: a copy gets a new identity, the same elements in the same order, «[navn] (kopi)» and the same songbook', () => {
  const original = {
    id: 'kilde',
    name: 'Konsert',
    createdAt: 5,
    songbookId: 'band',
    items: [
      {type: 'song', id: 'ola', songId: 'ola', title: 'Ola', key: 'G'},
      {type: 'pause', id: 'p1', minutes: 15},
      {type: 'reminder', id: 'r1', text: 'Stem gitaren'},
    ],
  };
  const before = structuredClone(original);
  const copy = duplicateSetlist(original, 'kopi-id', 9);
  assert.deepEqual(copy, {...before, id: 'kopi-id', name: 'Konsert (kopi)', createdAt: 9});
  // Changing the copy leaves the original unchanged.
  copy.items[0].title = 'Endret';
  copy.items.push({type: 'pause', id: 'p2'});
  assert.deepEqual(original, before);
});

test('#126: a copy of an older setlist with only song IDs gets song elements and no song IDs', () => {
  const copy = duplicateSetlist(
    {id: 'gammel', name: 'Øving', createdAt: 1, songbookId: 'standard', songIds: ['a']},
    'ny',
    2,
  );
  assert.deepEqual(copy, {
    id: 'ny',
    name: 'Øving (kopi)',
    createdAt: 2,
    songbookId: 'standard',
    items: [{id: 'a', type: 'song', songId: 'a', title: '', key: null}],
  });
});
