import {readFile} from 'node:fs/promises';
import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {
  beginImport,
  errorMessages,
  goSongs,
  importAndOpenSong,
  importListChecked,
  openMenu,
  savedPersonal,
  savedSongs,
  setCapo,
} from './song-helpers.mjs';

// #201: an own song can be moved to another songbook from its row menu in Sanger.
const url = '/hobos-songbook/test/';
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
const dialog = page => page.getByRole('dialog', {name: 'Flytt til sangbok', exact: true});
/** Opens Flytt til sangbok from the song's row menu. */
async function openMove(page, id) {
  await row(page, id).locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Flytt til sangbok', exact: true}).click();
  await expect(dialog(page)).toBeVisible();
}
/** Chooses `book` in the open book choice and continues. */
async function moveTo(page, book) {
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
const bookOf = async (page, id) => (await savedSongs(page)).find(song => song.id === id)?.songbookId;

test('#201 1, 3–5, 9: without Dropbox an own song moves to another songbook from the row menu, with its content and personal layer, and the setlist still finds it; a song with the same title there asks first', async ({
  page,
}) => {
  await page.goto(url);
  const song = await importAndOpenSong(page, 'egen.cho', '{t: Egen}\n{key: D}\n[D]Ord\n');
  await setCapo(page, 2);
  await goSongs(page);
  await setlistWith(page, 'Øving', 'Egen');

  // 1: Flytt til sangbok with flytt.svg, first of the song's own actions (#202: Kopier til sangbok stands
  // between it and Slett; #206: Last ned stands above them).
  await row(page, song.id).locator('.row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Last ned', 'Flytt til sangbok', 'Kopier til sangbok', 'Slett']);
  await expect(page.getByRole('menuitem').nth(1).locator('.icon path')).toHaveAttribute('d', await iconPath('flytt'));
  await page.keyboard.press('Escape');

  // 3: no unpublishing question without Dropbox; the book choice is D10 with the songbook icon and the
  // heading Flytt til sangbok, Ny sangbok, Avbryt and Fortsett. The song's own songbook is not offered.
  await openMove(page, song.id);
  const choice = dialog(page);
  await expect(choice).not.toContainText('avpubliseres');
  await expect(choice.getByRole('heading')).toHaveText('Flytt til sangbok');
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
  expect(await bookOf(page, song.id)).toBe('standard');

  // 3, 5: Ny sangbok makes Band, which is chosen; Fortsett moves the song there.
  await openMove(page, song.id);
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
  await expect.poll(() => bookOf(page, song.id)).not.toBe('standard');
  const band = await bookOf(page, song.id);
  const moved = (await savedSongs(page)).find(item => item.id === song.id);
  expect(moved.original).toBe(song.original);
  expect((await savedPersonal(page)).find(item => item.songId === song.id)?.capo).toBe(2);
  // 5: the setlist finds the song.
  await go(page, 'Setlister');
  await page.locator('#setlist-list .row-choice').click();
  await page.locator('#setlist-items .row-choice').click();
  await expect(page.locator('#song-title')).toHaveText('Egen');
  await goSongs(page);

  // 4: another song with the same title in Standard; moving back asks first.
  await beginImport(page, 'Standard');
  await page.locator('#song-file').setInputFiles({name: 'annen.cho', mimeType: '', buffer: Buffer.from('{t: egen}\n')});
  await expect.poll(async () => (await savedSongs(page)).length).toBe(2);
  // The import shows Standard in the filter; Alle shows the moved song too.
  await page.locator('#songbook-filter').click();
  await page.getByRole('option', {name: 'Alle', exact: true}).click();
  await openMove(page, song.id);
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
  await same.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(same).toHaveCount(0);
  expect(await bookOf(page, song.id)).toBe(band);
  await openMove(page, song.id);
  await moveTo(page, 'Standard');
  await same.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(same).toHaveCount(0);
  await expect.poll(() => bookOf(page, song.id)).toBe('standard');
});

test('#201 2, 6: a published song asks about unpublishing first, and its file moves from Shared to Private in the new songbook on the next upload, with its personal file kept', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const song = await importAndOpenSong(page, 'egen.cho', '{t: Egen}\n{key: D}\n[D]Ord\n');
  await setCapo(page, 2);
  await goSongs(page);
  await expect.poll(() => Boolean(mock.find(`/.app/songs/${song.id}.json`))).toBe(true);
  await go(page, 'Publisering');
  await page.locator('#publication .row-choice', {hasText: 'Egen'}).click();
  await page.getByRole('button', {name: 'Utfør', exact: true}).click();
  await expect.poll(() => Boolean(mock.find('/Songbooks/Standard/Shared/egen.cho'))).toBe(true);
  await go(page, 'Sangbøker');
  await page.locator('#add-songbook').click();
  await page.getByLabel('Navn', {exact: true}).fill('Band');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await goSongs(page);
  await expect(row(page, song.id).locator('.row-statuses')).toHaveCount(1);

  // 2: the question comes first, with Avbryt and OK; Avbryt changes nothing.
  await openMove(page, song.id);
  const question = dialog(page);
  await expect(question).toContainText('Dette medfører at sangen avpubliseres.');
  await expect(question.getByRole('button')).toHaveText(['Avbryt', 'OK']);
  await question.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(question).toHaveCount(0);
  expect(await bookOf(page, song.id)).toBe('standard');
  // OK goes on to the book choice.
  await openMove(page, song.id);
  await question.getByRole('button', {name: 'OK', exact: true}).click();
  await expect(dialog(page).getByRole('heading')).toHaveText('Flytt til sangbok');
  await moveTo(page, 'Band');
  await expect(dialog(page)).toHaveCount(0);

  // 6: the file goes to Private in Band, not left in Shared; the personal file is kept.
  await expect.poll(() => Boolean(mock.find('/Songbooks/Band/Private/egen.cho'))).toBe(true);
  expect(mock.find('/Songbooks/Standard/Shared/egen.cho')).toBeFalsy();
  expect(JSON.parse(mock.find(`/.app/songs/${song.id}.json`).text).data.capo).toBe(2);
});

test('#295: a failed move shows its error in the message box, and the next try on the same song removes it', async ({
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
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'songs') this.transaction.abort();
      return request;
    };
    window.restorePut = () => (IDBObjectStore.prototype.put = put);
  });
  await openMove(page, song.id);
  await moveTo(page, 'Band');
  await expect(errorMessages(page)).toContainText('Kunne ikke flytte sangen.');
  await expect(page.locator('#library-status')).toBeEmpty();
  await page.evaluate(() => window.restorePut());
  await openMove(page, song.id);
  await moveTo(page, 'Band');
  await expect(page.locator('.message')).toHaveCount(0);
  await expect.poll(async () => (await savedSongs(page)).filter(item => item.songbookId !== 'standard').length).toBe(1);
});
