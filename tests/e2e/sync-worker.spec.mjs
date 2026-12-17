import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {importAndOpenSong, beginImport, openMenu, importListChecked, savedSongs} from './song-helpers.mjs';
import {inSyncWorker} from './sync-thread.mjs';

// #282: den vanlige synken kjører i en egen arbeidstråd, så den ikke kan stoppe skjermen.
test.use({serviceWorkers: 'block'});
const url = '/hobos-songbook/test/';

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

async function syncPage(page) {
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
}
/** Kallene til Dropbox fra siden selv; motoren kaller Dropbox fra tråden den kjører i. */
const countPageCalls = page =>
  page.addInitScript(() => {
    const own = window.fetch.bind(window);
    window.pageCalls = [];
    window.fetch = (input, init) => {
      const address = String(input?.url ?? input);
      if (address.includes('dropboxapi.com')) window.pageCalls.push(new URL(address).pathname);
      return own(input, init);
    };
  });
const synced = page => expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /, {timeout: 60_000});

test('#282: Synkroniser og den automatiske synken kjører synkmotoren i arbeidstråden', async ({page, context}) => {
  const mock = await dropboxMock(context);
  await countPageCalls(page);
  await page.goto(url);
  const library = () => JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}');
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  // Automatisk: den nye sangen lastes opp når brukeren går ut av den.
  await importAndOpenSong(page, 'auto.cho', '{t: Auto}\nOrd');
  await syncPage(page);
  await expect.poll(() => Object.keys(library().songs).length).toBe(1);
  // Synkroniser: en ny sang i Dropbox hentes.
  mock.put('/Songbooks/Standard/Private/Hentet.cho', '{t: Hentet}\nOrd');
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await page.locator('#dropbox-sync').click();
  await expect.poll(async () => (await savedSongs(page)).length).toBe(2);
  await synced(page);
  expect(mock.calls.some(call => call.endpoint.endsWith('/upload_session/finish_batch_v2'))).toBe(true);
  // Bare siden leser om importlisten er endret; alt annet er motorens.
  const own = (await page.evaluate(() => window.pageCalls)).filter(path => !path.endsWith('/files/get_metadata'));
  expect(own).toEqual([]);
});

test('#283: publisering, visningen av hva som kan publiseres, og Kopier delingslenke kjører i arbeidstråden', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  await countPageCalls(page);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await importAndOpenSong(page, 'en.cho', '{t: Første}\nOrd');
  await syncPage(page);
  await page.locator('#dropbox-sync').click();
  await synced(page);
  await page.evaluate(() => (window.pageCalls.length = 0));
  const pageCalls = () => page.evaluate(() => window.pageCalls);
  // Visningen av hva som kan publiseres.
  const before = mock.calls.length;
  await openMenu(page);
  await page.getByRole('button', {name: 'Publisering', exact: true}).click();
  await page.getByRole('button', {name: 'Velg alle', exact: true}).click();
  expect(mock.calls.length).toBeGreaterThan(before);
  expect(await pageCalls()).toEqual([]);
  // Publisering.
  await page.getByRole('button', {name: 'Utfør', exact: true}).click();
  await expect(page.locator('.publication-actions p')).toHaveText('1 fil ble publisert');
  expect(mock.find('/Songbooks/Standard/Shared/en.cho')).toBeTruthy();
  expect(await pageCalls()).toEqual([]);
  // Kopier delingslenke.
  await openMenu(page);
  await page.getByRole('button', {name: 'Sangbøker', exact: true}).click();
  await page.getByRole('button', {name: 'Handlinger for Standard', exact: true}).click();
  await page.getByRole('menuitem', {name: 'Kopier delingslenke', exact: true}).click();
  await expect.poll(() => mock.links.size).toBe(1);
  // Lenken er kopiert, eller vises for manuell kopiering der nettleseren ikke gir tilgang til utklippstavlen.
  await expect(
    page.getByText('Delingslenken er kopiert.').or(page.getByRole('dialog', {name: 'Delingslenke', exact: true})),
  ).toBeVisible();
  expect(await pageCalls()).toEqual([]);
});

test('#282: en synk som står fast, låser ikke appen', async ({page, context}) => {
  const mock = await dropboxMock(context);
  // Når `stuck` er slått på, går tråden synken kjører i, i ring fra neste synk og svarer aldri.
  await inSyncWorker(context, () => {
    const channel = new BroadcastChannel('test:stuck');
    let stuck = false;
    channel.onmessage = () => {
      stuck = true;
      channel.postMessage('ready');
    };
    addEventListener('message', event => {
      if (stuck && event.data?.type === 'run') for (;;);
    });
  });
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await importAndOpenSong(page, 'en.cho', '{t: Første}\nOrd i første');
  await syncPage(page);
  await page.locator('#dropbox-sync').click();
  await synced(page);
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const channel = new BroadcastChannel('test:stuck');
        channel.onmessage = resolve;
        channel.postMessage('stick');
      }),
  );
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#sync-status')).toHaveText('Synkroniserer…');
  // Skjermen og navigasjonen.
  for (const name of ['Setlister', 'Sangbøker', 'Sanger']) {
    await openMenu(page);
    await page.getByRole('button', {name, exact: true}).click();
    await expect(page.getByRole('heading', {name, exact: true})).toBeVisible();
  }
  // Sangene: åpne, og legge til en ny.
  await page.locator('#song-list .row-choice').filter({hasText: 'Første'}).click();
  await expect(page.locator('#song-title')).toHaveText('Første');
  await page.getByRole('button', {name: '← Mine sanger'}).click();
  await beginImport(page);
  await page
    .locator('#song-file')
    .setInputFiles({name: 'to.cho', mimeType: '', buffer: Buffer.from('{t: Andre}\nOrd i andre')});
  await page.locator('#song-list .row-choice').filter({hasText: 'Andre'}).click();
  await expect(page.locator('#song-title')).toHaveText('Andre');
  expect(await savedSongs(page)).toHaveLength(2);
});
