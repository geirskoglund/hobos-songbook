import {readFile} from 'node:fs/promises';
import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {goSongs, importAndOpenSong, importListChecked, openMenu} from './song-helpers.mjs';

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
async function synchronize(page) {
  await go(page, 'Synkronisering');
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).not.toHaveAttribute('data-syncing');
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /);
}
const iconPath = async name =>
  (await readFile(`assets/ui-icons/${name}.svg`, 'utf8')).match(/<path[^>]* d="([^"]+)"/)[1];
/** The row with `title` in the list, as the user sees it. */
const row = (page, list, title) =>
  page.locator(`#${list} .list-row`, {has: page.locator('.row-title', {hasText: title})});
/** The row shows exactly the status icon `name`, and the screen reader reads `spoken` in the row's name. */
async function marked(page, list, title, name, spoken) {
  const shown = row(page, list, title);
  await expect(shown.locator('.row-statuses .icon')).toHaveCount(1);
  await expect(shown.locator('.row-statuses .icon path').first()).toHaveAttribute('d', await iconPath(name));
  await expect(shown.locator('.row-choice')).toHaveAccessibleName(new RegExp(`, ${spoken}$`));
}
async function unmarked(page, list, title) {
  const shown = row(page, list, title);
  await expect(shown).toHaveCount(1);
  await expect(shown.locator('.row-statuses')).toHaveCount(0);
  await expect(shown.locator('.row-choice')).not.toHaveAccessibleName(/Importert|Publisert/);
}
async function setlistMenu(page, title, action) {
  await expect(async () => {
    await page.keyboard.press('Escape');
    await row(page, 'setlist-list', title).locator('.row-menu').click();
    await expect(page.getByRole('menuitem', {name: action, exact: true})).toBeEnabled({timeout: 500});
  }).toPass();
  await page.getByRole('menuitem', {name: action, exact: true}).click();
}

test('#196: imported and published songs and setlists are marked on their rows, and the mark follows publishing, the import and the Dropbox connection without reload', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  const received = {version: 1, id: 'avsenderens', name: 'Konsert', createdAt: 1, items: []};
  mock.shareForeign(source, {
    files: {'/Alfa.cho': '{t: Alfa}\n[C]Ord', '/Konserter/Konsert.setlist': JSON.stringify(received)},
  });
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  // An own song read from a file, and an own setlist.
  await importAndOpenSong(page, 'egen.cho', '{t: Egen}\n{key: D}\n[D]Ord\n');
  await go(page, 'Setlister');
  await page.locator('#add-setlist').click();
  await page
    .getByRole('dialog', {name: 'Opprett i sangbok', exact: true})
    .getByRole('button', {name: 'Fortsett', exact: true})
    .click();
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.locator('#page-title')).toHaveText('Øving');
  await page.locator('#back').click();
  await expect.poll(() => Boolean(mock.find('/Songbooks/Standard/Private/Øving.setlist'))).toBe(true);
  // An import into Standard, fetched by Synkroniser.
  mock.put(
    '/.app/imports.json',
    JSON.stringify({version: 1, imports: {bandet: {name: 'Bandet', folder: source, songbookId: 'standard'}}}),
  );
  await synchronize(page);

  // 1, 2, 4: the imported song and setlist are marked imported; the own ones have no mark.
  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText(['Alfa', 'Egen']);
  await marked(page, 'song-list', 'Alfa', 'status-importert', 'Importert');
  await unmarked(page, 'song-list', 'Egen');
  await go(page, 'Setlister');
  await expect(page.locator('#setlist-list .row-title')).toHaveText(['Øving', 'Konsert']);
  await marked(page, 'setlist-list', 'Konsert', 'status-importert', 'Importert');
  await unmarked(page, 'setlist-list', 'Øving');

  // 3, 8: Publiser and Avpubliser in the setlist's row menu change the mark at once.
  await setlistMenu(page, 'Øving', 'Publiser');
  await marked(page, 'setlist-list', 'Øving', 'status-delt', 'Publisert');
  await setlistMenu(page, 'Øving', 'Avpubliser');
  await unmarked(page, 'setlist-list', 'Øving');
  await setlistMenu(page, 'Øving', 'Publiser');
  await marked(page, 'setlist-list', 'Øving', 'status-delt', 'Publisert');

  // 3, 8: a song published in Publisering is marked in Sanger.
  await go(page, 'Publisering');
  await page.locator('#publication .row-choice', {hasText: 'Egen'}).click();
  await page.getByRole('button', {name: 'Utfør', exact: true}).click();
  await expect.poll(() => Boolean(mock.find('/Songbooks/Standard/Shared/egen.cho'))).toBe(true);
  await goSongs(page);
  await marked(page, 'song-list', 'Egen', 'status-delt', 'Publisert');
  await marked(page, 'song-list', 'Alfa', 'status-importert', 'Importert');

  // 1, 2, 5, 8: after Koble fra, only the imported content is marked.
  await go(page, 'Synkronisering');
  await page.locator('#dropbox-disconnect').click();
  await page
    .getByRole('dialog', {name: 'Koble fra Dropbox', exact: true})
    .getByRole('button', {name: 'Koble fra', exact: true})
    .click();
  await expect(page.locator('#dropbox-connect')).toBeVisible();
  await goSongs(page);
  await unmarked(page, 'song-list', 'Egen');
  await marked(page, 'song-list', 'Alfa', 'status-importert', 'Importert');
  await go(page, 'Setlister');
  await unmarked(page, 'setlist-list', 'Øving');
  await marked(page, 'setlist-list', 'Konsert', 'status-importert', 'Importert');

  // 8: connected again in another tab, the published content is marked again here, without reload.
  const other = await context.newPage();
  await other.goto(url);
  await other.evaluate(() =>
    localStorage.setItem(
      'hobos-songbook-test:dropbox-auth-v1',
      JSON.stringify({
        version: 1,
        accountId: 'dbid:fixture',
        name: 'Fixture',
        email: 'fixture@example.invalid',
        accessToken: 'fixture-access',
        refreshToken: 'fixture-refresh',
        expires: Date.now() + 3600000,
      }),
    ),
  );
  await other.close();
  await marked(page, 'setlist-list', 'Øving', 'status-delt', 'Publisert');
  await goSongs(page);
  await marked(page, 'song-list', 'Egen', 'status-delt', 'Publisert');

  // 8: Slett import og innhold removes the imported song and setlist with their marks.
  await go(page, 'Synkronisering');
  await page.getByRole('button', {name: 'Handlinger for Bandet'}).click();
  await page.getByRole('menuitem', {name: 'Slett import og innhold'}).click();
  await page
    .getByRole('dialog', {name: 'Slett import og innhold'})
    .getByRole('button', {name: 'Slett', exact: true})
    .click();
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /);
  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText(['Egen']);
  await expect(page.locator('#song-list .row-statuses .icon')).toHaveCount(1);
  await go(page, 'Setlister');
  await expect(page.locator('#setlist-list .row-title')).toHaveText(['Øving']);
  await expect(page.locator('#setlist-list .row-statuses .icon')).toHaveCount(1);
});
