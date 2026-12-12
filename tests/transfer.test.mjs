import test from 'node:test';
import assert from 'node:assert/strict';
import {transferPlan} from '../src/domain/transfer.ts';
const song = (id, book, filename, title = id) => ({id, songbookId: book, title, origin: {filename}});
test('transfer: imported names match only other songs in the destination, including their extension', () => {
  const rows = [
    song('a', 'source', 'same.txt'),
    song('b', 'target', 'same.txt'),
    song('c', 'other', 'same.txt'),
    song('d', 'target', 'same.cho'),
  ];
  const plan = transferPlan({songs: rows}, 'source', 'target');
  assert.deepEqual(
    plan.matches.map(m => [m.songId, m.matches]),
    [['a', ['b']]],
  );
  assert.equal(transferPlan({songs: rows}, 'source', 'empty').matches.length, 0);
});
test('transfer: app-created songs use their stored file name and never match through an empty origin', () => {
  const rows = [
    song('a', 'source', '', 'Changed title'),
    song('b', 'target', '', 'Other title'),
    song('c', 'target', '', 'Changed title'),
  ];
  assert.deepEqual(
    transferPlan({songs: rows}, 'source', 'target', {songs: {a: 'Original name.cho', b: 'Original name.cho'}})
      .matches[0].matches,
    ['b'],
  );
  assert.deepEqual(transferPlan({songs: rows}, 'source', 'target').matches[0].matches, ['c']);
});
test('transfer: candidate changes invalidate approval without treating an unrelated book as a change', () => {
  const rows = [song('a', 'source', 'a.cho'), song('b', 'target', 'a.cho')],
    plan = transferPlan({songs: rows}, 'source', 'target');
  assert.equal(
    transferPlan({songs: [...rows, song('c', 'other', 'a.cho')]}, 'source', 'target').signature,
    plan.signature,
  );
  assert.notEqual(
    transferPlan({songs: [...rows, song('c', 'target', 'a.cho')]}, 'source', 'target').signature,
    plan.signature,
  );
});
const setlist = (id, book, name = id) => ({id, songbookId: book, name});
test('#180 9: setlists match only other setlists with the same file name in the destination', () => {
  const rows = [
    setlist('a', 'source', 'Kveld'),
    setlist('b', 'target', 'Kveld'),
    setlist('c', 'other', 'Kveld'),
    setlist('d', 'target', 'Natt'),
  ];
  const plan = transferPlan({songs: [song('s', 'target', 'Kveld.setlist')], setlists: rows}, 'source', 'target');
  assert.deepEqual(
    plan.matches.map(m => [m.field, m.songId, m.title, m.filename, m.matches]),
    [['setlists', 'a', 'Kveld', 'Kveld.setlist', ['b']]],
  );
  assert.equal(transferPlan({songs: [], setlists: rows}, 'source', 'empty').matches.length, 0);
});
test('#180 9: setlists use their stored file name, so a renamed setlist matches by its file', () => {
  const rows = [setlist('a', 'source', 'Endret'), setlist('b', 'target', 'Annen'), setlist('c', 'target', 'Endret')];
  assert.deepEqual(
    transferPlan({songs: [], setlists: rows}, 'source', 'target', {
      setlists: {a: 'Opprinnelig.setlist', b: 'Opprinnelig.setlist'},
    }).matches[0].matches,
    ['b'],
  );
  assert.deepEqual(transferPlan({songs: [], setlists: rows}, 'source', 'target').matches[0].matches, ['c']);
});
test('#180 9: setlist changes invalidate approval without treating an unrelated book as a change', () => {
  const rows = [setlist('a', 'source', 'Kveld'), setlist('b', 'target', 'Kveld')],
    plan = transferPlan({songs: [], setlists: rows}, 'source', 'target');
  assert.equal(
    transferPlan({songs: [], setlists: [...rows, setlist('c', 'other')]}, 'source', 'target').signature,
    plan.signature,
  );
  assert.notEqual(
    transferPlan({songs: [], setlists: [...rows, setlist('c', 'target')]}, 'source', 'target').signature,
    plan.signature,
  );
});
// #201: Flytt til sangbok bruker den samme kontrollen for én sang, og sammenligner tittel, ikke filnavn.
test('#201 4: a song moved to another songbook matches own and imported songs there with the same title', () => {
  const imported = {...song('c', 'target', 'annet.cho', 'Kveld'), origin: {kind: 'import', filename: 'annet.cho'}};
  const rows = [
    song('a', 'source', 'kveld.cho', 'Kveld'),
    song('b', 'target', 'helt-annet.cho', 'Kveld'),
    imported,
    song('d', 'target', 'kveld.cho', 'Natt'),
    song('e', 'other', 'kveld.cho', 'Kveld'),
    song('f', 'source', 'f.cho', 'Kveld'),
  ];
  const plan = transferPlan({songs: rows}, 'source', 'target', {}, {songId: 'a'});
  assert.deepEqual(
    plan.matches.map(m => [m.field, m.songId, m.title, m.matches]),
    [['songs', 'a', 'Kveld', ['b', 'c']]],
  );
  assert.deepEqual(transferPlan({songs: rows}, 'source', 'other', {}, {songId: 'f'}).matches[0].matches, ['e']);
  assert.equal(transferPlan({songs: rows}, 'source', 'empty', {}, {songId: 'a'}).matches.length, 0);
});
test('#201 4: the same title ignores case and surrounding spaces, and a file name alone is no match', () => {
  const rows = [
    song('a', 'source', 'x.cho', 'Kveld i Bergen'),
    song('b', 'target', 'y.cho', '  kveld i bergen '),
    song('c', 'target', 'x.cho', 'Annen'),
  ];
  assert.deepEqual(transferPlan({songs: rows}, 'source', 'target', {}, {songId: 'a'}).matches[0].matches, ['b']);
});
test('#201 4: setlists are not part of the check for one song, and a change in the target book changes the signature', () => {
  const rows = [song('a', 'source', 'a.cho', 'Kveld')],
    setlists = [setlist('s', 'source', 'Kveld'), setlist('t', 'target', 'Kveld')];
  const plan = transferPlan({songs: rows, setlists}, 'source', 'target', {}, {songId: 'a'});
  assert.deepEqual(plan.matches, []);
  assert.notEqual(
    transferPlan(
      {songs: [...rows, song('b', 'target', 'b.cho', 'Ny')], setlists},
      'source',
      'target',
      {},
      {songId: 'a'},
    ).signature,
    plan.signature,
  );
});
