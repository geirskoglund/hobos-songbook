import {readFile} from 'node:fs/promises';
import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {
  goSongs,
  importAndOpenSong,
  importListChecked,
  openMenu,
  original,
  savedPersonal,
  savedSongs,
  setCapo,
} from './song-helpers.mjs';

// #206: Last ned in the row menu in Sanger downloads the song as one .cho file without personal adaptations.
const url = '/hobos-songbook/test/';
const source = 'https://www.dropbox.com/scl/fo/kilde/Bandet?rlkey=a';
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});
const iconPath = async name =>
  (await readFile(`assets/ui-icons/${name}.svg`, 'utf8')).match(/<path[^>]* d="([^"]+)"/)[1];
/** The row of the song with `id` in Sanger. */
const row = (page, id) => page.locator('#song-list .list-row', {has: page.locator(`[data-song-id="${id}"]`)});
/** Everything the app keeps on the device for songs, the personal layer and the sync. */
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
/** Chooses Last ned in the song's row menu and returns the downloaded file's name and bytes. */
async function download(page, id) {
  await row(page, id).locator('.row-menu').click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', {name: 'Last ned', exact: true}).click(),
  ]);
  return {name: file.suggestedFilename(), bytes: await readFile(await file.path())};
}

test('#206 1–6: offline and without Dropbox, Last ned in the row menu of an own song downloads its current text as .cho without personal adaptations, and changes nothing', async ({
  page,
  context,
}) => {
  await page.goto(url);
  await context.setOffline(true);
  const song = await importAndOpenSong(page, 'Gammel: «sang»?.txt', original);
  await setCapo(page, 2);
  await goSongs(page);
  expect((await savedPersonal(page)).find(item => item.songId === song.id)?.capo).toBe(2);

  // 1: Last ned with eksporter.svg, above Flytt til sangbok, Kopier til sangbok and Slett.
  await row(page, song.id).locator('.row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Last ned', 'Flytt til sangbok', 'Kopier til sangbok', 'Slett']);
  await expect(page.getByRole('menuitem').first().locator('.icon path').first()).toHaveAttribute(
    'd',
    await iconPath('eksporter'),
  );
  await page.keyboard.press('Escape');

  const before = await stored(page);
  const file = await download(page, song.id);
  // 2: no dialog in the app, and the menu is closed.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // 3: the file name with .cho instead of .txt, and the characters not allowed in file names replaced.
  expect(file.name).toBe('Gammel_ «sang»_.cho');
  // 4: the text Råtekst shows, character for character in UTF-8, without capo.
  expect(file.bytes.equals(Buffer.from(song.original, 'utf8'))).toBe(true);
  expect(file.bytes.toString('utf8')).not.toContain('capo');
  // 5: nothing changed in the song, the personal layer or the sync.
  expect(await stored(page)).toEqual(before);

  // 6: tapping the row still opens the song.
  await row(page, song.id).locator('.row-choice').click();
  await expect(page.locator('#song-title')).toHaveText('Samme tittel');
});

test('#206 1, 3–5: Last ned in the row menu of an imported song downloads its text as .cho, and calls nothing in Dropbox', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign(source, {files: {'/Alfa.cho': '{t: Alfa}\n[C]Ærlig ord'}});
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
  await goSongs(page);
  const alfa = (await savedSongs(page)).find(item => item.title === 'Alfa');
  expect(alfa.origin.kind).toBe('external');

  // 1: the imported song's row menu has Last ned above Kopier til sangbok.
  await row(page, alfa.id).locator('.row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Last ned', 'Kopier til sangbok']);
  await page.keyboard.press('Escape');

  const before = await stored(page),
    calls = mock.calls.length;
  const file = await download(page, alfa.id);
  await expect(page.getByRole('menu')).toHaveCount(0);
  expect(file.name).toBe('Alfa.cho');
  expect(file.bytes.equals(Buffer.from('{t: Alfa}\n[C]Ærlig ord', 'utf8'))).toBe(true);
  // 5: nothing changed on the device, and nothing was sent to Dropbox.
  expect(await stored(page)).toEqual(before);
  expect(mock.calls.length).toBe(calls);
});
