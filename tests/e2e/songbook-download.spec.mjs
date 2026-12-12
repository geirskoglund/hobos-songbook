import {readFile} from 'node:fs/promises';
import {unzipSync} from 'fflate';
import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {
  goSongs,
  importAndOpenSong,
  importListChecked,
  openMenu,
  savedPersonal,
  savedSongs,
  setCapo,
} from './song-helpers.mjs';

// #207: Last ned in the row menu in Sangbøker downloads the songbook's songs as one ZIP of .cho files.
const url = '/hobos-songbook/test/';
const source = 'https://www.dropbox.com/scl/fo/kilde/Bandet?rlkey=a';
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});
const iconPath = async name =>
  (await readFile(`assets/ui-icons/${name}.svg`, 'utf8')).match(/<path[^>]* d="([^"]+)"/)[1];
/** Everything the app keeps on the device: songs, songbooks, setlists, the personal layer and the sync. */
const stored = page =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result,
            names = [...db.objectStoreNames],
            result = {},
            transaction = db.transaction(names);
          for (const name of names) {
            const read = transaction.objectStore(name).getAll();
            read.onsuccess = () => (result[name] = read.result);
          }
          transaction.oncomplete = () => {
            db.close();
            resolve(result);
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
  );
const utf8 = new TextDecoder('utf-8', {ignoreBOM: true, fatal: true});
async function goSongbooks(page) {
  await openMenu(page);
  await page.getByRole('button', {name: 'Sangbøker', exact: true}).click();
}
/** Chooses Last ned in the songbook's row menu and returns the ZIP's name and its files as UTF-8 text. */
async function download(page, id) {
  await page.locator(`#songbook-menu-${id}`).click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', {name: 'Last ned', exact: true}).click(),
  ]);
  const zip = unzipSync(new Uint8Array(await readFile(await file.path())));
  return {
    name: file.suggestedFilename(),
    files: Object.fromEntries(Object.entries(zip).map(([name, data]) => [name, utf8.decode(data)])),
  };
}

test('#207 1–5, 7–8: offline and without Dropbox, Last ned in the songbook row menu downloads its songs as one ZIP of .cho files without personal adaptations, and changes nothing', async ({
  page,
  context,
}) => {
  await page.goto(url);
  await context.setOffline(true);
  const first = await importAndOpenSong(page, 'Første: «sang»?.txt', '﻿{t: Første}\r\n[D]Ærlig – «øl»\r\n');
  await setCapo(page, 2);
  const second = await importAndOpenSong(page, 'Andre.cho', '{t: Andre}\n[G]Ord\n');
  await goSongs(page);
  expect((await savedPersonal(page)).find(item => item.songId === first.id)?.capo).toBe(2);
  await goSongbooks(page);

  // 1: Last ned with eksporter.svg, above Slett; the other choices are unchanged.
  await page.locator('#songbook-menu-standard').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Endre navn', 'Last ned', 'Slett']);
  await expect(
    page.getByRole('menuitem', {name: 'Last ned', exact: true}).locator('.icon path').first(),
  ).toHaveAttribute('d', await iconPath('eksporter'));
  await page.keyboard.press('Escape');

  // An empty songbook.
  await page.locator('#add-songbook').click();
  await page.getByLabel('Navn', {exact: true}).fill('Tom bok');
  await page.getByRole('dialog').getByRole('button', {name: 'Lagre', exact: true}).click();
  const empty = await page
    .locator('#songbook-list [data-songbook-id]', {hasText: 'Tom bok'})
    .getAttribute('data-songbook-id');

  const before = await stored(page);
  const zip = await download(page, 'standard');
  // 2: no dialog in the app, and the menu is closed.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // 3–5: the songbook's name with .zip, and each song's current text as .cho, without capo.
  expect(zip.name).toBe('Standard.zip');
  expect(zip.files).toEqual({'Første_ «sang»_.cho': first.original, 'Andre.cho': second.original});
  expect(zip.files['Første_ «sang»_.cho']).not.toContain('capo');
  // 3, 7: an empty songbook gives an empty ZIP under its name.
  const none = await download(page, empty);
  expect(none.name).toBe('Tom bok.zip');
  expect(none.files).toEqual({});
  // 8: nothing changed on the device.
  expect(await stored(page)).toEqual(before);
});

test('#207 4, 6, 8: imported songs from subfolders are flattened into the ZIP root, equal names get a running number, and nothing is sent to Dropbox', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign(source, {
    files: {'/A/sang.cho': '{t: Sang A}\n', '/B/Sang.cho': '{t: Sang B}\n', '/Alfa.cho': '{t: Alfa}\n'},
  });
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  mock.put(
    '/.app/imports.json',
    JSON.stringify({version: 1, imports: {bandet: {name: 'Bandet', folder: source, songbookId: 'standard'}}}),
  );
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /);
  await expect.poll(async () => (await savedSongs(page)).length).toBe(3);
  await goSongbooks(page);

  const before = await stored(page),
    calls = mock.calls.length;
  const zip = await download(page, 'standard');
  // Sorted on the original path, not the file name: A/sang.cho keeps its name, B/Sang.cho gets (2).
  expect(zip.files).toEqual({'Alfa.cho': '{t: Alfa}\n', 'sang.cho': '{t: Sang A}\n', 'Sang (2).cho': '{t: Sang B}\n'});
  expect(await stored(page)).toEqual(before);
  expect(mock.calls.length).toBe(calls);
});
