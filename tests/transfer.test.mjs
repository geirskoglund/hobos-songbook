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
