import test from 'node:test';
import assert from 'node:assert/strict';
import {relocateSetlists} from '../src/sync/setlists.ts';
import {failureCodes} from '../src/core/failure.ts';

// #156 punkt 6: en setlistefil som ikke kan flyttes, gir en feilmelding og holder boken tilbake.
test('#156 punkt 6: a target book without a folder gives an error message, and nothing is moved', async () => {
  const entries = {
    band: {id: 'id:band', path: '/Songbooks/Band', folder: true},
    file: {id: 'id:file', path: '/Songbooks/Band/Private/Øving.setlist', rev: 'r1'},
  };
  const merged = {
    version: 1,
    books: {
      band: {id: 'band', name: 'Band', folderId: 'id:band', deleted: true},
      standard: {id: 'standard', name: 'Standard'},
    },
    songs: {},
  };
  const moves = [],
    failures = [];
  const s = {
    state: {remote: {cursor: '', entries}},
    index: {find: key => Object.values(entries).find(entry => entry.id === key || entry.path === key)},
    folder: async () => assert.fail('no folder is made'),
    namespace: {move: async batch => moves.push(batch)},
    hooks: {failed: error => failures.push(error)},
  };
  const result = await relocateSetlists(s, merged, new Map([['band', 'standard']]));
  assert.equal(result.complete, false);
  assert.deepEqual([...result.waiting], ['band']);
  assert.deepEqual(moves, []);
  assert.equal(s.state.failure.code, failureCodes.bookChanges);
  assert.equal(s.state.failure.action, 'folder-layout');
  assert.equal(failures.length, 1);
});
