import {test, expect} from './fixtures.mjs';
import {dropboxMock, savedValue} from './dropbox-mock.mjs';
import {openMenu, importListChecked} from './song-helpers.mjs';

const url = '/hobos-songbook/test/';
async function syncPage(page) {
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#sync')).toBeVisible();
}
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('#281: a connection saved by an older version stays connected, moved where a worker reaches it', async ({
  page,
  context,
}) => {
  // The mock saves the connection where older versions kept it.
  const mock = await dropboxMock(context);
  await page.goto(url);
  await syncPage(page);
  await expect(page.locator('#dropbox-disconnect')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('hobos-songbook-test:dropbox-auth-v1'))).toBeNull();
  expect(await savedValue(page, 'auth')).toMatchObject({accountId: 'dbid:fixture', refreshToken: 'fixture-refresh'});
  expect(mock.calls.filter(call => call.endpoint === '/oauth2/token')).toHaveLength(0);

  await page.reload();
  await syncPage(page);
  await expect(page.locator('#dropbox-disconnect')).toBeVisible();
  await expect(page.locator('#dropbox-connect')).toBeHidden();
});

test('#281: disconnecting in one tab disconnects the other open tabs, as before', async ({page, context}) => {
  await dropboxMock(context);
  await page.goto(url);
  await syncPage(page);
  const other = await context.newPage();
  await other.goto(url);
  await syncPage(other);
  await expect(other.locator('#dropbox-disconnect')).toBeVisible();

  await page.locator('#dropbox-disconnect').click();
  await page
    .getByRole('dialog', {name: 'Koble fra Dropbox', exact: true})
    .getByRole('button', {name: 'Koble fra', exact: true})
    .click();
  await expect(page.locator('#dropbox-connect')).toBeVisible();
  await expect(other.locator('#dropbox-connect')).toBeVisible();
  await expect(other.locator('#dropbox-disconnect')).toBeHidden();
});
