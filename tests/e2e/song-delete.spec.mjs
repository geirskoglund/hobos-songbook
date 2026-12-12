import {readFile} from 'node:fs/promises';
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

// #200: own songs have a row menu with Slett in Sanger.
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
/** The row with `title` in Sanger. */
const row = (page, title) => page.locator('#song-list .list-row', {has: page.locator('.row-title', {hasText: title})});
const confirmation = page => page.getByRole('dialog', {name: 'Slett sang', exact: true});
/** Opens Slett from the song's row menu. */
async function openDelete(page, title) {
  await row(page, title).locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  await expect(confirmation(page)).toBeVisible();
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
  const dialog = page.getByRole('dialog', {name: 'Legg til sanger', exact: true});
  await dialog.getByRole('listbox', {name: 'Sanger'}).getByRole('option').filter({hasText: title}).click();
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await page.locator('#back').click();
  await goSongs(page);
}

test('#200 1–3, 5, 8: without Dropbox an own song has a row menu with Slett, the confirmation changes nothing until Slett, and Slett deletes the song with its personal layer while the setlist keeps it as missing', async ({
  page,
}) => {
  await page.goto(url);
  const song = await importAndOpenSong(page, 'egen.cho', '{t: Egen}\n{key: D}\n[D]Ord\n');
  await setCapo(page, 2);
  await goSongs(page);
  await setlistWith(page, 'Øving', 'Egen');
  const before = await savedSongs(page);

  // 1: the row menu stands at the far right of the row, after the row's choice, with Slett last (#201).
  const menu = row(page, 'Egen').locator('.row-menu');
  await expect(menu).toHaveAccessibleName('Handlinger for Egen');
  await expect(row(page, 'Egen').locator('> *').last()).toHaveClass(/row-menu/);
  // 2: the row opens the song; the menu only opens the menu.
  await row(page, 'Egen').locator('.row-choice').click();
  await expect(page.locator('#song-title')).toBeVisible();
  await goSongs(page);
  await menu.click();
  await expect(page.getByRole('menuitem')).toHaveText(['Last ned', 'Flytt til sangbok', 'Kopier til sangbok', 'Slett']);
  await expect(page.getByRole('menuitem').last().locator('.icon path')).toHaveAttribute('d', await iconPath('slett'));
  await expect(page.locator('#library')).toBeVisible();
  await page.keyboard.press('Escape');

  // 3: the confirmation has the heading, the title, Avbryt with the first focus and Slett; 4: no
  // unpublishing without Dropbox.
  await openDelete(page, 'Egen');
  const dialog = confirmation(page);
  await expect(dialog.getByRole('heading')).toHaveText('Slett sang');
  await expect(dialog).toContainText('«Egen»');
  await expect(dialog).not.toContainText('avpubliseres');
  await expect(dialog.getByRole('button')).toHaveText(['Avbryt', 'Slett']);
  await expect(dialog.getByRole('button', {name: 'Avbryt', exact: true})).toBeFocused();
  // 3: Escape, a press outside and Avbryt change nothing.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await openDelete(page, 'Egen');
  // As in Slett setliste, a press outside leaves the confirmation open and deletes nothing.
  await page.mouse.click(5, 5);
  expect(await savedSongs(page)).toEqual(before);
  await expect(dialog.getByRole('button', {name: 'Avbryt', exact: true})).toBeEnabled();
  await dialog.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  expect(await savedSongs(page)).toEqual(before);
  await expect(row(page, 'Egen')).toHaveCount(1);

  // 5, 8: Slett takes the song and its personal layer away on the device.
  await openDelete(page, 'Egen');
  await dialog.getByRole('button', {name: 'Slett', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, 'Egen')).toHaveCount(0);
  expect(await savedSongs(page)).toEqual([]);
  expect((await savedPersonal(page)).filter(personal => personal.songId === song.id)).toEqual([]);
  // 5: the setlist shows the song as missing.
  await go(page, 'Setlister');
  await page.locator('#setlist-list .row-choice').click();
  await expect(page.locator('#setlist-items .row-title')).toHaveText(['Egen']);
  await page.locator('#setlist-items .row-choice').click();
  await expect(page.locator('#setlist-entry')).toBeVisible();
  await expect(page.locator('#setlist-entry-title')).toHaveText('Egen');
});

test('#200 1, 4, 6: an imported song has no Slett, and a published own song is unpublished by Slett, its file goes to Deleted in its songbook and its personal file goes', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign(source, {files: {'/Alfa.cho': '{t: Alfa}\n[C]Ord'}});
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const song = await importAndOpenSong(page, 'egen.cho', '{t: Egen}\n{key: D}\n[D]Ord\n');
  await setCapo(page, 2);
  await goSongs(page);
  mock.put(
    '/.app/imports.json',
    JSON.stringify({version: 1, imports: {bandet: {name: 'Bandet', folder: source, songbookId: 'standard'}}}),
  );
  await go(page, 'Synkronisering');
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /);
  await expect.poll(() => Boolean(mock.find(`/.app/songs/${song.id}.json`))).toBe(true);

  // 1: the imported song has no Slett (#202: its row menu has only Kopier til sangbok).
  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText(['Alfa', 'Egen']);
  await row(page, 'Alfa').locator('.row-menu').click();
  await expect(page.getByRole('menuitem', {name: 'Slett', exact: true})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(row(page, 'Egen').locator('.row-menu')).toHaveCount(1);

  // 4: a published song: the confirmation says it is unpublished.
  await go(page, 'Publisering');
  await page.locator('#publication .row-choice', {hasText: 'Egen'}).click();
  await page.getByRole('button', {name: 'Utfør', exact: true}).click();
  await expect.poll(() => Boolean(mock.find('/Songbooks/Standard/Shared/egen.cho'))).toBe(true);
  await goSongs(page);
  await expect(row(page, 'Egen').locator('.row-statuses')).toHaveCount(1);
  await openDelete(page, 'Egen');
  await expect(confirmation(page)).toContainText('Dette medfører at sangen avpubliseres.');

  // 6: the file moves from Shared to Deleted in Standard on the next upload; the personal file goes.
  await confirmation(page).getByRole('button', {name: 'Slett', exact: true}).click();
  await expect(row(page, 'Egen')).toHaveCount(0);
  await expect.poll(() => Boolean(mock.find('/Songbooks/Standard/Deleted/egen.cho'))).toBe(true);
  expect(mock.find('/Songbooks/Standard/Shared/egen.cho')).toBeFalsy();
  await expect.poll(() => Boolean(mock.find(`/.app/songs/${song.id}.json`))).toBe(false);
  expect([...mock.entries.keys()].filter(path => path.includes('/deleted/') && path.endsWith('.json'))).toEqual([]);
  await expect(row(page, 'Alfa')).toHaveCount(1);
});
