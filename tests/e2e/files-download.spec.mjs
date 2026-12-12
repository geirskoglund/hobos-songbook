import {readFile} from 'node:fs/promises';
import {unzipSync} from 'fflate';
import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {goSongs, importAndOpenSong, openMenu, savedPersonal, setCapo} from './song-helpers.mjs';

// #208: Filer in the main menu opens a page with Last ned alle sanger, one ZIP with a folder per songbook.
const url = '/hobos-songbook/test/';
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
const menuRows = page => page.locator('#main-menu > button:not([hidden])');
async function goFiles(page) {
  await openMenu(page);
  await page.locator('#main-menu').getByRole('button', {name: 'Filer', exact: true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-page', 'files');
}
/** Chooses Last ned alle sanger and returns the ZIP's name and its entries as UTF-8 text. */
async function download(page) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', {name: 'Last ned alle sanger', exact: true}).click(),
  ]);
  const zip = unzipSync(new Uint8Array(await readFile(await file.path())));
  return {
    name: file.suggestedFilename(),
    files: Object.fromEntries(Object.entries(zip).map(([name, data]) => [name, utf8.decode(data)])),
  };
}

test('#208 1–5, 7: offline and without Dropbox, Filer under Sangbøker downloads every songbook as a folder of .cho files, and changes nothing', async ({
  page,
  context,
}) => {
  await page.clock.setFixedTime(new Date(2026, 2, 7, 12));
  await page.goto(url);
  await context.setOffline(true);
  // An empty songbook and one more. Characters not allowed in file names are covered by the unit tests:
  // the app does not accept them in songbook names.
  for (const name of ['Tom bok', 'Bandet']) {
    await openMenu(page);
    await page.locator('#main-menu').getByRole('button', {name: 'Sangbøker', exact: true}).click();
    await page.locator('#add-songbook').click();
    await page.getByLabel('Navn', {exact: true}).fill(name);
    await page.getByRole('dialog').getByRole('button', {name: 'Lagre', exact: true}).click();
    await expect(page.locator('#songbook-list')).toContainText(name);
  }
  const first = await importAndOpenSong(
    page,
    'Første: «sang»?.txt',
    '\ufeff{t: Første}\r\n[D]Ærlig – «øl»\r\n',
    'Standard',
  );
  await setCapo(page, 2);
  const second = await importAndOpenSong(page, 'Andre.cho', '{t: Andre}\n[G]Ord\n', 'Bandet');
  await goSongs(page);
  expect((await savedPersonal(page)).find(item => item.songId === first.id)?.capo).toBe(2);

  // 1: Filer with fil-sang.svg right under Sangbøker when Publisering is not shown.
  await openMenu(page);
  await expect(menuRows(page)).toHaveText([
    'Sanger',
    'Setlister',
    'Synkronisering',
    'Sangbøker',
    'Filer',
    'Innstillinger',
  ]);
  await expect(page.locator('[data-destination=files] .icon path').first()).toHaveAttribute(
    'd',
    await iconPath('fil-sang'),
  );
  await page.locator('#main-menu').getByRole('button', {name: 'Filer', exact: true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-page', 'files');

  // 2: the shared top bar with the title Filer, and one action, Last ned alle sanger with eksporter.svg.
  await expect(page.locator('#page-title')).toHaveText('Filer');
  await expect(page.locator('#menu-button')).toBeVisible();
  await expect(page.locator('#files').getByRole('button')).toHaveText(['Last ned alle sanger']);
  await expect(
    page.getByRole('button', {name: 'Last ned alle sanger', exact: true}).locator('.icon path').first(),
  ).toHaveAttribute('d', await iconPath('eksporter'));
  // 1: the active row is marked like the other main pages.
  await openMenu(page);
  await expect(page.locator('[data-destination=files]')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#main-menu [aria-current]')).toHaveCount(1);
  await page.keyboard.press('Escape');

  const before = await stored(page);
  const zip = await download(page);
  // 3: no dialog in the app.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // 4: the app's name and the date on the device clock.
  expect(zip.name).toBe("Hobo's Songbook 2026-03-07.zip");
  // 5: one folder per songbook with its songs as .cho right below, without capo; an empty songbook is an empty folder.
  expect(zip.files).toEqual({
    'Bandet/': '',
    'Bandet/Andre.cho': second.original,
    'Standard/': '',
    'Standard/Første_ «sang»_.cho': first.original,
    'Tom bok/': '',
  });
  expect(zip.files['Standard/Første_ «sang»_.cho']).not.toContain('capo');
  // 7: nothing changed on the device.
  expect(await stored(page)).toEqual(before);
});

test('#208 1, 7: with Dropbox connected, Filer stands right under Publisering, and the download sends nothing to Dropbox', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await importAndOpenSong(page, 'Sang.cho', '{t: Sang}\n');
  await goSongs(page);
  await openMenu(page);
  await expect(menuRows(page)).toHaveText([
    'Sanger',
    'Setlister',
    'Synkronisering',
    'Sangbøker',
    'Publisering',
    'Filer',
    'Innstillinger',
  ]);
  await page.keyboard.press('Escape');
  await goFiles(page);
  const before = await stored(page),
    calls = mock.calls.length;
  const zip = await download(page);
  expect(zip.files).toEqual({'Standard/': '', 'Standard/Sang.cho': '{t: Sang}\n'});
  expect(await stored(page)).toEqual(before);
  expect(mock.calls.length).toBe(calls);
});

test('#208 8: an app update keeps Filer as the active page', async ({page, request}) => {
  await page.goto(url);
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await goFiles(page);
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await page.getByRole('button', {name: 'Oppdater nå', exact: true}).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('html')).toHaveAttribute('data-page', 'files');
  await expect(page.locator('#files')).toBeVisible();
  await expect(page.locator('#page-title')).toHaveText('Filer');
});
