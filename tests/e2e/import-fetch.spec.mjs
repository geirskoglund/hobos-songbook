import {test, expect} from './fixtures.mjs';
import {openMenu, goSongs, savedSongs, importListChecked} from './song-helpers.mjs';
import {dropboxMock} from './dropbox-mock.mjs';

const url = '/hobos-songbook/test/';
const source = 'https://www.dropbox.com/scl/fo/kilde/Bandet?rlkey=a';
const base = '/Songbooks/Standard/Import/Bandet';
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
const sharedCalls = mock =>
  mock.calls.filter(call => call.args?.shared_link || call.args?.cursor?.startsWith('shared-cursor-'));
const downloads = mock => mock.calls.filter(call => call.endpoint.endsWith('/get_shared_link_file'));

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('#106: Synkroniser fetches an import into its songbook, keeps it current and protects its files', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign(source, {
    files: {
      '/Alfa.cho': '{t: Alfa}\n[C]Ord',
      '/Viser/Beta.cho': '{t: Beta}\n[G]Ord',
      '/Viser/Notat.txt': 'ikke en sang',
    },
  });
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  // An import registered on another device, in the Standard songbook.
  mock.put(
    '/.app/imports.json',
    JSON.stringify({version: 1, imports: {bandet: {name: 'Bandet', folder: source, songbookId: 'standard'}}}),
  );
  await synchronize(page);

  // F10: every .cho file, also in subfolders, in Import/<importnavn>/ with the source's structure.
  expect(mock.find(`${base}/Alfa.cho`).text).toBe('{t: Alfa}\n[C]Ord');
  expect(mock.find(`${base}/Viser/Beta.cho`).text).toBe('{t: Beta}\n[G]Ord');
  expect(mock.find(`${base}/Viser/Notat.txt`)).toBeUndefined();
  // F15: a fetched import shows only its songbook.
  await expect(page.locator('#import-list .row-metadata > span')).toHaveText(['Standard']);
  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText(['Alfa', 'Beta']);

  // F11: an unchanged source gives one listing per folder and no downloads.
  const listed = sharedCalls(mock).length,
    fetched = downloads(mock).length;
  await synchronize(page);
  expect(sharedCalls(mock).length - listed).toBe(2);
  expect(downloads(mock).length).toBe(fetched);
  // Only the changed file is downloaded.
  mock.sharePut(source, '/Viser/Beta.cho', '{t: Beta}\n[G]Nye ord');
  await synchronize(page);
  expect(downloads(mock).map(call => call.args.path)).toEqual(['/Alfa.cho', '/Viser/Beta.cho', '/Viser/Beta.cho']);
  await expect
    .poll(async () => (await savedSongs(page)).find(song => song.title === 'Beta')?.original)
    .toBe('{t: Beta}\n[G]Nye ord');

  // F16: Rediger offers only personal adaptations, and they are kept.
  await goSongs(page);
  await page.locator('#song-list .row-choice', {hasText: 'Alfa'}).click();
  await page.getByRole('button', {name: 'Rediger', exact: true}).click();
  await expect(page.locator('.edit-toolbar')).toBeVisible();
  await expect(page.getByRole('tab', {name: 'Filinnhold'})).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'Råtekst'})).toHaveCount(0);
  await expect(page.locator('.edit-toolbar').getByRole('button', {name: 'Capo', exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Visning', exact: true}).click();

  // F16: imported songs are not offered in Publisering.
  await go(page, 'Publisering');
  await expect(page.locator('#publication .row-title', {hasText: 'Alfa'})).toHaveCount(0);

  // F15: an unavailable source does not fail Synkroniser; the row tells when it last succeeded.
  mock.unshare(source);
  await synchronize(page);
  await expect(page.locator('#import-list .row-metadata > span')).toHaveText([
    'Standard',
    /^Feilet, sist synkronisert: \d/,
  ]);
  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText(['Alfa', 'Beta']);
});

test('#106: opening Synkronisering shows imports registered on another device before any sync', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign(source, {files: {'/Alfa.cho': '{t: Alfa}\n[C]Ord'}});
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await go(page, 'Synkronisering');
  await expect(page.locator('#import-list > *')).toHaveCount(0);
  await goSongs(page);
  mock.put(
    '/.app/imports.json',
    JSON.stringify({version: 1, imports: {bandet: {name: 'Bandet', folder: source, songbookId: 'standard'}}}),
  );
  const list = () => mock.calls.filter(call => call.args?.path === '/.app/imports.json'),
    before = list().length;
  await go(page, 'Synkronisering');
  // The row shows this device's status: it has not fetched the import yet.
  await expect(page.locator('#import-list .row-metadata > span')).toHaveText(['Standard', 'Aldri synkronisert']);
  expect(
    list()
      .slice(before)
      .map(call => call.endpoint.split('/2/')[1]),
  ).toEqual(['files/get_metadata', 'files/download']);
  // An unchanged list costs one metadata call and no download.
  await goSongs(page);
  const again = list().length;
  await go(page, 'Synkronisering');
  await expect.poll(() => list().length).toBe(again + 1);
  expect(list().at(-1).endpoint).toMatch(/files\/get_metadata$/);
  await expect(page.locator('#import-list .row-title')).toHaveText(['Bandet']);
});

test('#107: the row menu deletes an import, with or without its content, after confirmation', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign(source, {files: {'/Alfa.cho': '{t: Alfa}\n[C]Ord', '/Viser/Beta.cho': '{t: Beta}\n[G]Ord'}});
  const other = 'https://www.dropbox.com/scl/fo/kilde/Andre?rlkey=b';
  mock.shareForeign(other, {files: {'/Gamma.cho': '{t: Gamma}\n[D]Ord'}});
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  mock.put(
    '/.app/imports.json',
    JSON.stringify({
      version: 1,
      imports: {
        andre: {name: 'Andre', folder: other, songbookId: 'standard'},
        bandet: {name: 'Bandet', folder: source, songbookId: 'standard'},
      },
    }),
  );
  // Dropbox lists the folder that holds the copies; this mock makes only folders it is given.
  mock.put(base, '', true);
  await synchronize(page);
  await expect(page.locator('#import-list .row-title')).toHaveText(['Andre', 'Bandet']);
  const list = () => mock.find('/.app/imports.json').text;

  // F08/F17: the row has a separate H04 menu with the two delete choices only.
  const menu = page.getByRole('button', {name: 'Handlinger for Bandet'});
  await menu.click();
  await expect(page.getByRole('menuitem')).toHaveText(['Slett import', 'Slett import og innhold']);
  await page.getByRole('menuitem', {name: 'Slett import og innhold'}).click();
  // E03: Avbryt has the initial focus and changes nothing.
  const dialog = page.getByRole('dialog', {name: 'Slett import og innhold'});
  await expect(dialog.getByRole('button', {name: 'Avbryt'})).toBeFocused();
  // Slett is the primary action.
  await expect(dialog.getByRole('button', {name: 'Slett'})).toHaveClass('primary');
  const before = list();
  await dialog.getByRole('button', {name: 'Avbryt'}).click();
  await expect(dialog).toHaveCount(0);
  await expect(menu).toBeFocused();
  expect(list()).toBe(before);

  // Without a connection nothing is deleted, and the dialog says so.
  await context.setOffline(true);
  await menu.click();
  await page.getByRole('menuitem', {name: 'Slett import og innhold'}).click();
  await dialog.getByRole('button', {name: 'Slett'}).click();
  await expect(dialog.getByRole('alert')).toHaveText(/Kunne ikke slette importen/);
  await dialog.getByRole('button', {name: 'Avbryt'}).click();
  expect(list()).toBe(before);
  await expect(page.locator('#import-list .row-title')).toHaveText(['Andre', 'Bandet']);
  await context.setOffline(false);

  // Slett import og innhold: the row, the import folder and its songs go.
  await menu.click();
  await page.getByRole('menuitem', {name: 'Slett import og innhold'}).click();
  await dialog.getByRole('button', {name: 'Slett'}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#import-list .row-title')).toHaveText(['Andre']);
  await expect(page.locator('#dropbox-sync')).not.toHaveAttribute('data-syncing');
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /);
  await expect.poll(() => mock.find(base)).toBeUndefined();
  expect(mock.find(`${base}/Alfa.cho`)).toBeUndefined();
  expect(JSON.parse(list()).removals).toBeUndefined();
  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText(['Gamma']);

  // Slett import: fetching stops; the songs stay.
  await go(page, 'Synkronisering');
  await page.getByRole('button', {name: 'Handlinger for Andre'}).click();
  await page.getByRole('menuitem', {name: 'Slett import', exact: true}).click();
  await page.getByRole('dialog', {name: 'Slett import'}).getByRole('button', {name: 'Slett'}).click();
  await expect(page.locator('#import-list > *')).toHaveCount(0);
  await expect(page.locator('#add-import')).toBeFocused();
  expect(JSON.parse(list())).toEqual({version: 1, imports: {}});
  mock.sharePut(other, '/Delta.cho', '{t: Delta}\n[E]Ord');
  await synchronize(page);
  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText(['Gamma']);
  expect(mock.find('/Songbooks/Standard/Import/Andre/Gamma.cho')).toBeTruthy();
});

test('#108: Slett sangbok asks for a target for a songbook with an import, and the import follows it', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign(source, {files: {'/Alfa.cho': '{t: Alfa}\n[C]Ord'}});
  const empty = 'https://www.dropbox.com/scl/fo/tomt/Tomt?rlkey=t';
  mock.shareForeign(empty, {files: {}});
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const dialog = name => page.getByRole('dialog', {name: 'Slett sangbok', exact: true}).filter({hasText: name});
  const books = async () => {
    await go(page, 'Sangbøker');
    await expect(page.locator('#add-songbook')).toBeEnabled();
  };
  await books();
  for (const name of ['Band', 'Tom']) {
    await page.locator('#add-songbook').click();
    await page.getByLabel('Navn', {exact: true}).fill(name);
    await page.getByRole('dialog', {name: 'Ny sangbok'}).getByRole('button', {name: 'Lagre', exact: true}).click();
  }
  await synchronize(page);
  const cloudId = name =>
    Object.values(JSON.parse(mock.find('/.app/library.json').text).books).find(book => book.name === name).id;
  mock.put(
    '/.app/imports.json',
    JSON.stringify({
      version: 1,
      imports: {
        bandet: {name: 'Bandet', folder: source, songbookId: cloudId('Band')},
        tomt: {name: 'Tomt', folder: empty, songbookId: cloudId('Tom')},
      },
    }),
  );
  await synchronize(page);
  expect(mock.find('/Songbooks/Band/Import/Bandet/Alfa.cho')).toBeTruthy();

  // A songbook whose import has fetched nothing is not empty: a target is asked for.
  await books();
  const localId = name => page.locator('#songbook-list .row-choice', {hasText: name});
  await expect(localId('Tom')).toBeVisible();
  await page.locator('#songbook-list li', {hasText: 'Tom'}).locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  await expect(dialog('Tom')).toContainText('Slett «Tom» og overfør 1 import til en annen sangbok.');
  await expect(dialog('Tom')).not.toContainText('tomme sangboken');
  await expect(dialog('Tom').getByRole('button', {name: /^Sangbok:/})).toBeVisible();
  await expect(dialog('Tom').getByRole('button', {name: 'Slett', exact: true})).toBeDisabled();
  await page.keyboard.press('Escape');

  // The confirmation names the import beside the songs; the import follows to the target.
  await page.locator('#songbook-list li', {hasText: 'Band'}).locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  await expect(dialog('Band')).toContainText('Slett «Band» og overfør 1 sang og 1 import til en annen sangbok.');
  await dialog('Band')
    .getByRole('button', {name: /^Sangbok:/})
    .click();
  await page.getByRole('option', {name: 'Standard', exact: true}).click();
  await dialog('Band').getByRole('button', {name: 'Slett', exact: true}).click();
  await expect(dialog('Band')).toHaveCount(0);
  await synchronize(page);
  expect(mock.find('/Songbooks/Standard/Import/Bandet/Alfa.cho')).toBeTruthy();
  expect(mock.find('/Songbooks/Band/Import/Bandet/Alfa.cho')).toBeFalsy();
  expect(JSON.parse(mock.find('/.app/imports.json').text).imports.bandet.songbookId).toBe(cloudId('Standard'));
  // The row shows the target, and the import fetched without failing.
  await expect(page.locator('#import-list .list-row', {hasText: 'Bandet'}).locator('.row-metadata > span')).toHaveText([
    'Standard',
  ]);
});

test('#130: a received setlist shows in Setlister with only Visning, and Dupliser makes an own copy', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  const setlist = {
    version: 1,
    id: 'avsenderens',
    name: 'Konsert',
    createdAt: 1,
    items: [
      {id: 'i1', type: 'song', songId: 'avsenderens-sang', title: 'Alfa', key: 'G'},
      {id: 'i2', type: 'pause', minutes: 15},
      {id: 'i3', type: 'song', songId: 'privat', title: 'Privat sang', key: 'D'},
    ],
  };
  mock.shareForeign(source, {
    files: {'/Alfa.cho': '{t: Alfa}\n[C]Ord', '/Konserter/Konsert.setlist': JSON.stringify(setlist)},
  });
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  mock.put(
    '/.app/imports.json',
    JSON.stringify({version: 1, imports: {bandet: {name: 'Bandet', folder: source, songbookId: 'standard'}}}),
  );
  await synchronize(page);
  expect(JSON.parse(mock.find(`${base}/Konserter/Konsert.setlist`).text)).toEqual(setlist);

  // F07: the setlist is in Setlister, in the import's songbook.
  await go(page, 'Setlister');
  const rows = page.locator('#setlist-list .row-choice');
  await expect(rows).toHaveText(['KonsertStandard2 sanger']);
  // F08: the row menu has only Dupliser.
  await page.locator('#setlist-list .row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Dupliser']);
  await page.keyboard.press('Escape');

  // F08: the setlist opens in Visning without Rediger.
  await rows.click();
  await expect(page.locator('#page-title')).toHaveText('Konsert');
  await expect(page.locator('#setlist-mode')).toBeHidden();
  await expect(page.locator('#add-setlist-item')).toBeHidden();
  await expect(page.locator('#setlist-items .row-title')).toHaveText(['Alfa', 'Pause · 15 min', 'Privat sang']);
  // #131 (F12): the private song is missing, with the title and key in the setlist.
  await expect(page.locator('#setlist-row-i3 .row-metadata')).toHaveText('D');
  // #131 (F11): Alfa is linked to the imported song: it opens as a normal song, and the setlist steps on
  // from it and back to it.
  await page.locator('#setlist-row-i1').click();
  await expect(page.locator('#song-content h1')).toHaveText('Alfa');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#setlist-entry-title')).toHaveText('Pause · 15 min');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#setlist-entry-title')).toHaveText('Privat sang');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#song-content h1')).toHaveText('Alfa');
  await page.locator('#back').click();
  await page.locator('#back').click();

  // F08: Dupliser makes a normal own setlist in the same songbook, with Rediger and the full row menu.
  await page.locator('#setlist-list .row-menu').click();
  await page.getByRole('menuitem', {name: 'Dupliser', exact: true}).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveText('Konsert (kopi)Standard2 sanger');
  await rows.first().click();
  await expect(page.locator('#setlist-mode')).toHaveAccessibleName('Rediger');
  await page.locator('#back').click();
  await page.locator('#setlist-list .row-menu').first().click();
  await expect(page.getByRole('menuitem')).toHaveText(['Endre info', 'Dupliser', 'Publiser', 'Slett']);
  await page.keyboard.press('Escape');

  // The copy is uploaded to Private; the received setlist's file is still the source's.
  await synchronize(page);
  expect(mock.find('/Songbooks/Standard/Private/Konsert (kopi).setlist')).toBeTruthy();
  expect(JSON.parse(mock.find(`${base}/Konserter/Konsert.setlist`).text)).toEqual(setlist);
});

test('#303: an imported song deleted in another tab and kept with Behold is a private own song that Slett import og innhold does not delete', async ({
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
  mock.put(base, '', true);
  await synchronize(page);
  await goSongs(page);
  await page.locator('#song-list .row-choice', {hasText: 'Alfa'}).click();
  await page.getByRole('button', {name: 'Rediger', exact: true}).click();
  const [alfa] = await savedSongs(page);
  // Another tab deletes the song with its personal layer.
  await page.evaluate(
    id =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const tx = request.result.transaction(['songs', 'personal'], 'readwrite');
          tx.objectStore('songs').delete(id);
          tx.objectStore('personal').delete(id);
          tx.oncomplete = () => resolve(request.result.close());
        };
      }),
    alfa.id,
  );
  await page.locator('.edit-toolbar').getByRole('button', {name: 'Capo', exact: true}).click();
  await page.getByRole('button', {name: 'Øk capo', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Slettet i en annen fane', exact: true});
  await dialog.getByRole('button', {name: 'Behold', exact: true}).click();
  await expect.poll(async () => (await savedSongs(page)).filter(song => song.id !== alfa.id).length).toBe(1);
  const kept = (await savedSongs(page)).find(song => song.id !== alfa.id);
  expect(kept.origin.kind).toBe('local');
  await page.keyboard.press('Escape');
  await page.locator('#back').click();
  await expect(page.locator('#library')).toBeVisible();

  // The kept song is in the songbook's Private folder, and removing the import with its content leaves it.
  await synchronize(page);
  await expect.poll(() => Boolean(mock.find('/Songbooks/Standard/Private/Alfa.cho'))).toBe(true);
  await page.getByRole('button', {name: 'Handlinger for Bandet'}).click();
  await page.getByRole('menuitem', {name: 'Slett import og innhold'}).click();
  await page.getByRole('dialog', {name: 'Slett import og innhold'}).getByRole('button', {name: 'Slett'}).click();
  await expect(page.locator('#import-list > *')).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).not.toHaveAttribute('data-syncing');
  await synchronize(page);
  expect((await savedSongs(page)).map(song => song.id)).toContain(kept.id);
  expect(mock.find('/Songbooks/Standard/Private/Alfa.cho')).toBeTruthy();
});
