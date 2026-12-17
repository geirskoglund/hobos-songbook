import {readFile} from 'node:fs/promises';
import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {
  beginImport,
  editSong,
  errorMessages,
  goSongs,
  importAndOpenSong,
  importListChecked,
  openMenu,
  savedPersonal,
  savedSongs,
  setCapo,
} from './song-helpers.mjs';

// #202: own and imported songs can be copied to another songbook from the row menu in Sanger.
const url = '/hobos-songbook/test/';
const source = 'https://www.dropbox.com/scl/fo/kilde/Bandet?rlkey=a';
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});
async function go(page, name) {
  await openMenu(page);
  await page.getByRole('button', {name, exact: true}).click();
  if (name === 'Synkronisering') await importListChecked(page);
}
const iconPath = async name =>
  (await readFile(`assets/ui-icons/${name}.svg`, 'utf8')).match(/<path[^>]* d="([^"]+)"/)[1];
/** The row of the song with `id` in Sanger. */
const row = (page, id) => page.locator('#song-list .list-row', {has: page.locator(`[data-song-id="${id}"]`)});
const dialog = page => page.getByRole('dialog', {name: 'Kopier til sangbok', exact: true});
/** Opens Kopier til sangbok from the song's row menu. */
async function openCopy(page, id) {
  await row(page, id).locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Kopier til sangbok', exact: true}).click();
  await expect(dialog(page)).toBeVisible();
}
/** Chooses `book` in the open book choice and continues. */
async function copyTo(page, book) {
  await dialog(page)
    .getByRole('button', {name: /^Sangbok:/})
    .click();
  await page.getByRole('option', {name: book, exact: true}).click();
  await dialog(page).getByRole('button', {name: 'Fortsett', exact: true}).click();
}
/** A new setlist in Standard with the song in it, then back to Sanger. */
async function setlistWith(page, name, title) {
  await go(page, 'Setlister');
  await page.locator('#add-setlist').click();
  await page
    .getByRole('dialog', {name: 'Opprett i sangbok', exact: true})
    .getByRole('button', {name: 'Fortsett', exact: true})
    .click();
  await page.getByLabel('Navn', {exact: true}).fill(name);
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.locator('#page-title')).toHaveText(name);
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Sanger', exact: true}).click();
  const add = page.getByRole('dialog', {name: 'Legg til sanger', exact: true});
  await add.getByRole('listbox', {name: 'Sanger'}).getByRole('option').filter({hasText: title}).click();
  await add.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(add).toHaveCount(0);
  await page.locator('#back').click();
  await goSongs(page);
}
/**
 * Sets capo on the open song `songId` in Egentilpasning, also for an imported song, which has only
 * personal adaptations, and for a song whose title another song shares.
 */
async function capo(page, songId, value) {
  await editSong(page);
  const tab = page.getByRole('tab', {name: 'Egentilpasning', exact: true});
  if (await tab.count()) await tab.click();
  await page.locator('.edit-toolbar').getByRole('button', {name: 'Capo', exact: true}).click();
  const current = Number(await page.getByRole('spinbutton', {name: 'Capo', exact: true}).textContent());
  for (let n = 0; n < Math.abs(value - current); n++)
    await page.getByRole('button', {name: value > current ? 'Øk capo' : 'Reduser capo', exact: true}).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', {name: 'Capo', exact: true})).not.toBeVisible();
  await expect
    .poll(async () => (await savedPersonal(page)).find(personal => personal.songId === songId)?.capo ?? 0)
    .toBe(value);
}
const savedSetlists = page =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const read = request.result.transaction('setlists').objectStore('setlists').getAll();
          read.onsuccess = () => {
            request.result.close();
            resolve(read.result);
          };
          read.onerror = () => reject(read.error);
        };
        request.onerror = () => reject(request.error);
      }),
  );
test('#202 1–4, 6, 9: without Dropbox an own song is copied to another songbook from the row menu, with the same content and personal layer; the original and the setlist are unchanged, and a song with the same title there asks first', async ({
  page,
}) => {
  await page.goto(url);
  const song = await importAndOpenSong(page, 'egen.cho', '{t: Egen}\n{key: D}\n[D]Ord\n');
  await setCapo(page, 2);
  await goSongs(page);
  await setlistWith(page, 'Øving', 'Egen');

  // 1: Kopier til sangbok with dupliser.svg, between Flytt til sangbok and Slett.
  await row(page, song.id).locator('.row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Last ned', 'Flytt til sangbok', 'Kopier til sangbok', 'Slett']);
  await expect(page.getByRole('menuitem').nth(2).locator('.icon path').first()).toHaveAttribute(
    'd',
    await iconPath('dupliser'),
  );
  await page.keyboard.press('Escape');

  // 2: the book choice is D10 with the songbook icon and the heading Kopier til sangbok, Ny sangbok, Avbryt
  // and Fortsett. The song's own songbook is not offered.
  await openCopy(page, song.id);
  const choice = dialog(page);
  await expect(choice.getByRole('heading')).toHaveText('Kopier til sangbok');
  await expect(choice.getByRole('heading').locator('.icon path').first()).toHaveAttribute(
    'd',
    await iconPath('sangbok'),
  );
  await expect(choice.locator('.dialog-footer button')).toHaveText(['Avbryt', 'Fortsett']);
  await expect(choice.getByRole('button', {name: 'Fortsett', exact: true})).toBeDisabled();
  await choice.getByRole('button', {name: /^Sangbok:/}).click();
  await expect(choice.getByRole('option')).toHaveCount(0);
  await expect(choice.getByRole('button', {name: 'Ny sangbok', exact: true})).toBeVisible();
  // Avbryt changes nothing.
  await choice.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(choice).toHaveCount(0);
  expect(await savedSongs(page)).toHaveLength(1);

  // 2, 4: Ny sangbok makes Band, which is chosen; Fortsett copies the song there.
  await openCopy(page, song.id);
  await dialog(page)
    .getByRole('button', {name: /^Sangbok:/})
    .click();
  await dialog(page).getByRole('button', {name: 'Ny sangbok', exact: true}).click();
  const name = page.getByRole('dialog', {name: 'Ny sangbok', exact: true});
  await name.getByLabel('Navn', {exact: true}).fill('Band');
  await name.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(name).toHaveCount(0);
  await dialog(page).getByRole('button', {name: 'Fortsett', exact: true}).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(async () => (await savedSongs(page)).length).toBe(2);
  const original = (await savedSongs(page)).find(item => item.id === song.id),
    copy = (await savedSongs(page)).find(item => item.id !== song.id);
  expect(original.id).toBe(song.id);
  expect(original.songbookId).toBe('standard');
  expect(original.original).toBe(song.original);
  expect(copy.id).not.toBe(song.id);
  expect(copy.songbookId).not.toBe('standard');
  expect(copy.original).toBe(song.original);
  expect(copy.origin.kind).toBe('local');
  const personal = await savedPersonal(page);
  const {songId: _a, ...originalLayer} = personal.find(item => item.songId === song.id);
  const {songId: _b, ...copyLayer} = personal.find(item => item.songId === copy.id);
  expect(copyLayer).toEqual(originalLayer);
  expect(copyLayer.capo).toBe(2);
  // Both rows are in Sanger under Alle, with capo 2.
  await page.locator('#songbook-filter').click();
  await page.getByRole('option', {name: 'Alle', exact: true}).click();
  await expect(row(page, song.id)).toHaveCount(1);
  await expect(row(page, copy.id)).toHaveCount(1);
  await expect(row(page, copy.id)).toContainText('Capo 2');

  // 6: the setlist still points at the original.
  expect((await savedSetlists(page))[0].items.map(item => item.songId)).toEqual([song.id]);
  // 6: a change in the copy does not reach the original.
  await row(page, copy.id).locator('.row-choice').click();
  await capo(page, copy.id, 4);
  await goSongs(page);
  expect((await savedPersonal(page)).find(item => item.songId === song.id)?.capo).toBe(2);

  // 3: another song with the same title in Standard; copying the copy there asks first.
  await beginImport(page, 'Standard');
  await page.locator('#song-file').setInputFiles({name: 'annen.cho', mimeType: '', buffer: Buffer.from('{t: egen}\n')});
  await expect.poll(async () => (await savedSongs(page)).length).toBe(3);
  await page.locator('#songbook-filter').click();
  await page.getByRole('option', {name: 'Alle', exact: true}).click();
  await openCopy(page, copy.id);
  await dialog(page)
    .getByRole('button', {name: /^Sangbok:/})
    .click();
  await expect(dialog(page).getByRole('option')).toHaveText(['Standard']);
  await page.getByRole('option', {name: 'Standard', exact: true}).click();
  await dialog(page).getByRole('button', {name: 'Fortsett', exact: true}).click();
  const same = page
    .getByRole('dialog')
    .filter({hasText: 'En sang med samme navn ligger allerede i den nye sangboken.'});
  await expect(same).toBeVisible();
  await expect(same.getByRole('button')).toHaveText(['Avbryt', 'Legg til']);
  // Avbryt changes nothing.
  await same.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(same).toHaveCount(0);
  expect(await savedSongs(page)).toHaveLength(3);
  // Legg til copies the song.
  await openCopy(page, copy.id);
  await copyTo(page, 'Standard');
  await same.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(same).toHaveCount(0);
  await expect.poll(async () => (await savedSongs(page)).length).toBe(4);
  const added = (await savedSongs(page)).filter(item => item.songbookId === 'standard' && item.title === 'Egen');
  expect(added).toHaveLength(2);
  const third = added.find(item => item.id !== song.id);
  expect((await savedPersonal(page)).find(item => item.songId === third.id)?.capo).toBe(4);
});

test('#202 1, 5, 7: an imported song has a row menu with Last ned and Kopier til sangbok; the copy is an own song that can be edited and published, and is uploaded to Private in the target songbook with its own personal layer', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign(source, {files: {'/Alfa.cho': '{t: Alfa}\n[C]Ord'}});
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  mock.put(
    '/.app/imports.json',
    JSON.stringify({version: 1, imports: {bandet: {name: 'Bandet', folder: source, songbookId: 'standard'}}}),
  );
  await go(page, 'Synkronisering');
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /);
  await go(page, 'Sangbøker');
  await page.locator('#add-songbook').click();
  await page.getByLabel('Navn', {exact: true}).fill('Band');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await goSongs(page);
  const alfa = (await savedSongs(page)).find(item => item.title === 'Alfa');
  expect(alfa.origin.kind).toBe('external');
  await row(page, alfa.id).locator('.row-choice').click();
  await capo(page, alfa.id, 3);
  await goSongs(page);

  // 1: the imported song has a row menu with Last ned and Kopier til sangbok.
  await row(page, alfa.id).locator('.row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Last ned', 'Kopier til sangbok']);
  await page.keyboard.press('Escape');

  await openCopy(page, alfa.id);
  await copyTo(page, 'Band');
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(async () => (await savedSongs(page)).length).toBe(2);
  const copy = (await savedSongs(page)).find(item => item.id !== alfa.id);
  expect(copy.title).toBe('Alfa');
  expect(copy.original).toBe(alfa.original);
  expect(copy.origin.kind).toBe('local');
  expect((await savedPersonal(page)).find(item => item.songId === copy.id)?.capo).toBe(3);

  // 7: the copy is uploaded to Private in Band, with its own personal file; the import is untouched.
  await expect.poll(() => mock.find('/Songbooks/Band/Private/Alfa.cho')?.text).toBe('{t: Alfa}\n[C]Ord');
  await expect.poll(() => Boolean(mock.find(`/.app/songs/${copy.id}.json`))).toBe(true);
  expect(JSON.parse(mock.find(`/.app/songs/${copy.id}.json`).text).data.capo).toBe(3);
  expect((await savedSongs(page)).find(item => item.id === alfa.id).origin.kind).toBe('external');

  // 5: no import icon; the row menu is the one of an own song.
  await expect(row(page, alfa.id).locator('.row-statuses .icon')).toHaveCount(1);
  await expect(row(page, copy.id).locator('.row-statuses')).toHaveCount(0);
  await row(page, copy.id).locator('.row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Last ned', 'Flytt til sangbok', 'Kopier til sangbok', 'Slett']);
  await page.keyboard.press('Escape');
  // 5: the copy can be edited in Filinnhold.
  await row(page, copy.id).locator('.row-choice').click();
  await editSong(page);
  await expect(page.getByRole('tab', {name: 'Filinnhold', exact: true})).toHaveCount(1);
  await page.getByRole('button', {name: 'Visning', exact: true}).click();
  // 5: the copy is offered in Publisering, and can be published.
  await go(page, 'Publisering');
  const offered = page.locator('#publication .row-choice', {hasText: 'Alfa'});
  await expect(offered).toHaveCount(1);
  await offered.click();
  await page.getByRole('button', {name: 'Utfør', exact: true}).click();
  await expect.poll(() => Boolean(mock.find('/Songbooks/Band/Shared/Alfa.cho'))).toBe(true);
});

test('#295: a failed copy shows its error in the message box, and the next try on the same song removes it', async ({
  page,
}) => {
  await page.goto(url);
  const song = await importAndOpenSong(page, 'egen.cho', '{t: Egen}\nOrd\n');
  await go(page, 'Sangbøker');
  await page.locator('#add-songbook').click();
  await page.getByLabel('Navn', {exact: true}).fill('Band');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.locator('#songbook-list li')).toHaveCount(2);
  await goSongs(page);
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args);
      if (this.name === 'songs') this.transaction.abort();
      return request;
    };
    window.restoreAdd = () => (IDBObjectStore.prototype.add = add);
  });
  await openCopy(page, song.id);
  await copyTo(page, 'Band');
  await expect(errorMessages(page)).toContainText('Kunne ikke kopiere sangen.');
  await expect(page.locator('#library-status')).toBeEmpty();
  await page.evaluate(() => window.restoreAdd());
  await openCopy(page, song.id);
  await copyTo(page, 'Band');
  await expect(page.locator('.message')).toHaveCount(0);
  await expect.poll(async () => (await savedSongs(page)).filter(item => item.songbookId !== 'standard').length).toBe(1);
});
