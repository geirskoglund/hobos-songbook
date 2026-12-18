import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openFiles} from '../src/ui/open-files.ts';

// #300: visningen etter en oppdatering eller Restart appen, når sangen som ble vist, ikke kan åpnes igjen. Hvordan
// det ser ut, prøves i tests/e2e/setlists.spec.mjs.

/** Setlistesiden og sangsiden med falske filer: `song` er svaret når sangen åpnes igjen. */
function pages(song) {
  const files = openFiles({begin: async () => {}, end: async () => {}, resume() {}});
  const opened = [];
  files.page({
    holder: 'setlist',
    file: view => view.setlistId,
    reopen: async (id, _view, shown) => (opened.push(['setlist', id, shown]), true),
    forget: view => delete view.setlistId,
  });
  files.page({
    holder: 'song',
    file: view => view.songId,
    reopen: async (id, _view, shown) => (opened.push(['song', id, shown]), song),
    forget(view) {
      view.songId = null;
      if (view.page === 'reader') view.page = 'library';
    },
  });
  return {files, opened};
}

test('a song from a setlist that cannot be opened again shows the setlist instead, also behind Innstillinger', async () => {
  const {files, opened} = pages('unopened');
  const view = {
    page: 'reader',
    songId: 'kari',
    setlistId: 'konsert',
    settingsReturn: {page: 'reader', songId: 'kari', setlistId: 'konsert'},
  };
  assert.equal(await files.restore(view), 'konsert');
  assert.deepEqual(opened, [
    ['setlist', 'konsert', false],
    ['song', 'kari', true],
    ['setlist', 'konsert', true],
  ]);
  // Setlistesiden avgjør selv hvilken side som vises i stedet for sangen.
  assert.deepEqual(view, {
    page: 'reader',
    songId: null,
    setlistId: 'konsert',
    settingsReturn: {page: 'reader', songId: null, setlistId: 'konsert'},
  });
});

test('a song that cannot be opened again with no setlist behind it shows no file', async () => {
  const {files} = pages('unopened');
  const view = {page: 'reader', songId: 'hold'};
  assert.equal(await files.restore(view), null);
  assert.deepEqual(view, {page: 'library', songId: null});
});

test('a song from a setlist that no longer exists shows no file', async () => {
  const {files, opened} = pages(false);
  const view = {page: 'reader', songId: 'kari', setlistId: 'konsert'};
  assert.equal(await files.restore(view), null);
  assert.deepEqual(opened, [
    ['setlist', 'konsert', false],
    ['song', 'kari', true],
  ]);
  assert.deepEqual(view, {page: 'library', songId: null});
});
