import {test, expect} from './fixtures.mjs';
import {importAndOpenSong, openSettings, openMenu, editSong, tool, fillValue, updateButton} from './song-helpers.mjs';

// #319: loggen «Hva er nytt» og meldingen etter en oppdatering. Innholdet i loggen her er fast og står i
// scripts/prepare-e2e.mjs; reglene for datoer og rekkefølge prøves i tests/whats-new.test.mjs.
const url = '/hobos-songbook/test/';
const ready = page => expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
const updated = page => page.locator('.message').filter({hasText: 'Appen er oppdatert.'});
const openLog = page => page.locator('#settings').getByRole('button', {name: 'Hva er nytt', exact: true});
const back = page => page.locator('#back');
const long = '{t: Lang sang}\n' + 'Tekst på en linje\n'.repeat(120);
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});
async function update(page, request) {
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await updateButton(page).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
}

test('the log opens from Innstillinger, also without network, and Tilbake goes back there and on to the song', async ({
  page,
  context,
}) => {
  await page.goto(url);
  await ready(page);
  await importAndOpenSong(page, 'lang.txt', long);
  await context.setOffline(true);
  await page.evaluate(() => scrollTo(0, 700));
  await openSettings(page);
  await openLog(page).click();
  await expect(page.locator('#page-title')).toHaveText('Hva er nytt');
  await expect(page.locator('#whats-new h2')).toHaveText(['18. desember 2026', '16. desember 2026']);
  await expect(page.locator('#whats-new ul').first().getByRole('listitem')).toHaveText([
    'Meldinger vises i en egen boks nederst på skjermen',
    'Et ikon viser når du er uten nett',
    'Tekniske forbedringer',
  ]);
  await expect(page.locator('#settings')).toBeHidden();
  await back(page).click();
  await expect(page.locator('#settings')).toBeVisible();
  await expect(openLog(page)).toBeFocused();
  await back(page).click();
  await expect(page.locator('#song-title')).toHaveText('Lang sang');
  await expect.poll(() => page.evaluate(() => Math.abs(scrollY - 700))).toBeLessThanOrEqual(1);
});

test('Innstillinger opened from the log and the log from there again still lead back to the song', async ({page}) => {
  await page.goto(url);
  await importAndOpenSong(page);
  await openSettings(page);
  await openLog(page).click();
  await openSettings(page);
  await back(page).click();
  await expect(page.locator('#whats-new')).toBeVisible();
  await openSettings(page);
  await openLog(page).click();
  await back(page).click();
  await expect(page.locator('#settings')).toBeVisible();
  await back(page).click();
  await expect(page.locator('#reader')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Rediger', exact: true})).toBeVisible();
});

test('the button is beside Se etter oppdatering, and below it when there is no room', async ({page}) => {
  await page.goto(url);
  await openSettings(page);
  const boxes = async () => [await page.locator('#update').boundingBox(), await openLog(page).boundingBox()];
  let [first, second] = await boxes();
  expect(second.y).toBe(first.y);
  expect(second.x).toBeGreaterThan(first.x + first.width);
  await page.setViewportSize({width: 320, height: 700});
  [first, second] = await boxes();
  expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  expect(second.x).toBe(first.x);
});

test('the message after an update opens the log and leads back to the place in the song, once per version', async ({
  page,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  await importAndOpenSong(page, 'lang.txt', long);
  await expect(page.locator('.message')).toHaveCount(0);
  await page.evaluate(() => scrollTo(0, 700));
  await update(page, request);
  await expect(updated(page).getByRole('button', {name: 'Lukk', exact: true})).toBeVisible();
  await updated(page).getByRole('button', {name: 'Hva er nytt', exact: true}).click();
  await expect(page.locator('#whats-new h2').first()).toHaveText('19. desember 2026');
  await expect(page.locator('.message')).toHaveCount(0);
  await back(page).click();
  await expect(page.locator('#song-title')).toHaveText('Lang sang');
  await expect.poll(() => page.evaluate(() => Math.abs(scrollY - 700))).toBeLessThanOrEqual(1);
  await page.reload();
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
  await expect(page.locator('.message')).toHaveCount(0);
});

test('the message stays until the log is opened from Innstillinger, and an update keeps the open log', async ({
  page,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  await importAndOpenSong(page);
  await openSettings(page);
  await openLog(page).click();
  await update(page, request);
  await expect(updated(page)).toBeVisible();
  await expect(page.locator('#whats-new h2').first()).toHaveText('19. desember 2026');
  await back(page).click();
  await expect(page.locator('#settings')).toBeVisible();
  await expect(updated(page)).toBeVisible();
  await openLog(page).click();
  await expect(page.locator('.message')).toHaveCount(0);
  await back(page).click();
  await back(page).click();
  await expect(page.locator('#reader')).toBeVisible();
});

test('a device in use before the app remembered its version gets the message, also when the app was closed', async ({
  page,
  context,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  await page.evaluate(() => localStorage.removeItem('hobos-songbook-test:app-versions'));
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update();
    await new Promise(resolve => {
      const wait = () => (registration.waiting ? resolve() : setTimeout(wait, 50));
      wait();
    });
  });
  // Uten åpne sider tar nettleseren den nye versjonen i bruk selv.
  await page.close();
  const reopened = await context.newPage();
  await expect(async () => {
    await reopened.goto(url);
    await expect(reopened.locator('.build')).toContainText('ccccccc', {timeout: 500});
  }).toPass();
  await expect(updated(reopened)).toBeVisible();
});

test('the log opened from the message while editing loses nothing, and Tilbake goes to the editing', async ({
  page,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  await importAndOpenSong(page);
  await editSong(page);
  await update(page, request);
  await expect(page.locator('.edit-toolbar')).toBeVisible();
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', 'Ny tittel');
  await updated(page).getByRole('button', {name: 'Hva er nytt', exact: true}).click();
  await expect(page.locator('#whats-new')).toBeVisible();
  await expect(page.locator('.edit-toolbar')).toBeHidden();
  await back(page).click();
  await expect(page.locator('.edit-toolbar')).toBeVisible();
  await expect(page.locator('#song-title')).toHaveText('Ny tittel');
  await page.getByRole('button', {name: 'Angre', exact: true}).click();
  await expect(page.locator('#song-title')).toHaveText('Samme tittel');
});

test('Oppdater always ends with the message, also for a version the device has had', async ({page, request}) => {
  await page.goto(url);
  await ready(page);
  await update(page, request);
  await updated(page).getByRole('button', {name: 'Lukk', exact: true}).click();
  await request.post('/__test__/reset');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await updateButton(page).click();
  await expect(page.locator('.build')).toContainText('bbbbbbb');
  await expect(updated(page)).toBeVisible();
  await page.reload();
  await expect(page.locator('#library-status')).not.toHaveText('Åpner sanglageret…');
  await expect(page.locator('.message')).toHaveCount(0);
});

test('the message closes the open menu when it opens the log', async ({page, request}) => {
  await page.goto(url);
  await ready(page);
  await update(page, request);
  await openMenu(page);
  await updated(page).getByRole('button', {name: 'Hva er nytt', exact: true}).click();
  await expect(page.locator('#whats-new')).toBeVisible();
  await expect(page.locator('#main-menu')).toBeHidden();
  await back(page).click();
  await expect(page.locator('#library')).toBeVisible();
  await expect(page.locator('#main-menu')).toBeHidden();
});
