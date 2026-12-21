import {test, expect, devices} from './fixtures.mjs';
import {
  closeSettings,
  errorMessages,
  fillValue,
  goSongs,
  openMenu,
  openSettings,
  returnToApp,
  tool,
  updateButton,
} from './song-helpers.mjs';
import {field, goSearch, hits, seed, song} from './search-helpers.mjs';

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

const titles = page => page.locator('#search-own .row-title'),
  more = page => page.locator('#search-own').getByRole('button', {name: /^Vis flere/}),
  heading = page => page.getByRole('heading', {name: /^Mine sangbøker/}),
  hint = 'Skriv minst to tegn for å søke i sangbøkene dine og i sanger på nettet.';

test('#313: Søk stands above Innstillinger at the bottom of the menu, and finds songs from every songbook while typing', async ({
  page,
  context,
}) => {
  await seed(page, [
    song('a', 'Regn over Hobo', '[G]Kofferten er tom'),
    song('b', 'Pål sine høner', '', {songbookId: 'band', origin: {kind: 'external', importedAt: '2026-01-01'}}),
    song('c', 'Aften', 'Ko[C]ffert og høner'),
  ]);
  await page.locator('#songbook-filter').click();
  await page.getByRole('option', {name: 'Band', exact: true}).click();
  await openMenu(page);
  const box = async name => page.locator(`[data-destination=${name}]`).boundingBox();
  const [files, search, settings, menu] = [
    await box('files'),
    await box('search'),
    await box('settings'),
    await page.locator('#main-menu').boundingBox(),
  ];
  expect(search.y + search.height).toBeCloseTo(settings.y, 0);
  expect(settings.y + settings.height).toBeGreaterThan(menu.y + menu.height - 20);
  expect(search.y).toBeGreaterThan(files.y + files.height + 50);
  await goSearch(page);
  await expect(page.locator('#page-title')).toHaveText('Søk');
  await expect(field(page)).toBeFocused();
  await expect(page.getByText(hint)).toBeVisible();
  await context.setOffline(true);
  await page.keyboard.type('honer');
  await expect(page.getByText(hint)).toBeHidden();
  await expect(heading(page)).toHaveText('Mine sangbøker (2)');
  await expect(hits(page)).toHaveText(['Pål sine hønerBandG4/4', 'AftenStandardG4/4Treff i teksten']);
  await expect(hits(page).first()).toHaveAccessibleName('Pål sine høner, Band, G, 4/4, Importert');
  await page.keyboard.press('Enter');
  await expect(field(page)).toBeFocused();
});

test('#313: Vis flere, and Tilbake from a song to the same search at the hit, with songs as they are now', async ({
  page,
  request,
}) => {
  const number = i => String(i).padStart(2, '0');
  await seed(
    page,
    Array.from({length: 30}, (_, i) => song(`s${number(i)}`, `Vise ${number(i)}`, 'Tekst\n'.repeat(5))),
  );
  await goSearch(page);
  await field(page).fill('vise');
  await more(page).click();
  await expect(hits(page)).toHaveCount(25);
  await expect(hits(page).nth(5)).toBeFocused();

  const hit = page.locator('#search-hit-s15');
  await hit.scrollIntoViewIfNeeded();
  const before = (await hit.boundingBox()).y;
  await hit.click();
  await expect(page.locator('#song-title')).toHaveText('Vise 15');
  await expect(page.locator('#back')).toHaveAttribute('aria-label', 'Tilbake til søket');
  await expect(page.locator('[data-destination=search]')).toHaveAttribute('aria-current', 'page');
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', 'Vise 15 endret');
  await expect(page.locator('#song-title')).toHaveText('Vise 15 endret');
  await page.locator('#back').click();
  await expect(hit).toBeFocused();
  await expect(hit).toContainText('Vise 15 endret');
  await expect(hits(page)).toHaveCount(25);
  await expect(field(page)).toHaveValue('vise');
  expect(Math.abs((await hit.boundingBox()).y - before)).toBeLessThan(2);

  // Innstillinger og en oppdatering av appen beholder også søket, bak sangen som er åpen.
  await openSettings(page);
  await closeSettings(page);
  await expect(hits(page)).toHaveCount(25);
  await hit.click();
  await expect(page.locator('#song-title')).toBeVisible();
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await updateButton(page).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#song-title')).toHaveText('Vise 15 endret');
  await page.locator('#back').click();
  await expect(hit).toBeFocused();
  await expect(hits(page)).toHaveCount(25);
  await expect(field(page)).toHaveValue('vise');

  await goSongs(page);
  await page.locator('#song-row-s15').click();
  await expect(page.locator('#back')).toHaveAttribute('aria-label', '← Mine sanger');
});

test('#313: Søk in the menu always starts with an empty field, also after a search', async ({page}) => {
  await seed(page, [song('a', 'Regn')]);
  const empty = async () => {
    await expect(field(page)).toHaveValue('');
    await expect(field(page)).toBeFocused();
    await expect(page.getByText(hint)).toBeVisible();
    await expect(hits(page)).toHaveCount(0);
  };
  for (const between of [
    () => goSongs(page),
    () => openSettings(page),
    () => hits(page).click(),
    // Søk velges i menyen mens søket vises.
    () => {},
  ]) {
    await goSearch(page);
    await empty();
    await field(page).fill('regn');
    await expect(hits(page)).toHaveCount(1);
    await between();
    await goSearch(page);
    await empty();
  }
});

// Når feilen vises og ikke, prøves i tests/search-rules.test.mjs. Her: at den og søket følger lesingene i appen.
test('#313: the error and the search follow how the songs were last read, whichever way the user comes to Søk', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.failing = sessionStorage.getItem('failing') === 'true';
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (window.failing && this.name === 'songs') throw new Error('Lesefeil');
      return getAll.apply(this, args);
    };
  });
  await seed(page, [song('a', 'Regn')]);
  await page.evaluate(() => sessionStorage.setItem('failing', 'true'));
  await page.reload();
  await expect(page.locator('#library-status')).toHaveText(/./);
  // Fra menyen, mens sangene ikke kan leses.
  await goSearch(page);
  await expect(errorMessages(page)).toHaveCount(1);
  await field(page).fill('regn');
  await expect(page.locator('#search-own')).toHaveText('Mine sangbøker (0)Ingen treff');
  // Fra Innstillinger, der sangene ble lest.
  await openSettings(page);
  await page.evaluate(() => (window.failing = false));
  await returnToApp(page);
  await expect(errorMessages(page)).toHaveCount(0);
  await closeSettings(page);
  await expect(titles(page)).toHaveText(['Regn']);
  // Fra en sang, når lesingen på veien tilbake mislykkes.
  await hits(page).click();
  await expect(page.locator('#song-title')).toBeVisible();
  await page.evaluate(() => (window.failing = true));
  await page.locator('#back').click();
  await expect(page.locator('#search')).toBeVisible();
  await expect(errorMessages(page)).toHaveCount(1);
  await errorMessages(page).getByRole('button', {name: 'Lukk', exact: true}).click();
  // Fra Innstillinger, der en ny lesing mislyktes. Appen prøver selv på nytt i omtrent ett sekund først.
  await openSettings(page);
  await returnToApp(page);
  await page.waitForTimeout(2000);
  await expect(errorMessages(page)).toHaveCount(0);
  await closeSettings(page);
  await expect(errorMessages(page)).toHaveCount(1);
});

test('#313: songs saved by a newer version give Oppdater nå, which updates the app', async ({page, request}) => {
  await page.goto('/__test__/ready');
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test', 6);
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
      }),
  );
  await page.goto('/hobos-songbook/test/');
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await goSearch(page);
  await request.post('/__test__/update?channel=test');
  await errorMessages(page).getByRole('button', {name: 'Oppdater nå', exact: true}).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
});

test('#313: Enter closes the on-screen keyboard on a phone', async ({browser}) => {
  const context = await browser.newContext({...devices['Pixel 7']});
  const page = await context.newPage();
  await seed(page, [song('a', 'Regn')]);
  await goSearch(page);
  await field(page).fill('regn');
  await field(page).press('Enter');
  await expect(field(page)).not.toBeFocused();
  await expect(titles(page)).toHaveText(['Regn']);
  await context.close();
});

test('#313: a song and a search with markup and script are only text', async ({page}) => {
  const bad = '<img src=x onerror="window.injected=1"><script>window.injected=1</script>';
  await seed(page, [song('a', bad, `${bad}\n[G]${bad}`)]);
  await goSearch(page);
  await field(page).fill(bad);
  await expect(titles(page)).toHaveText([bad]);
  await hits(page).click();
  await expect(page.locator('#song-title')).toHaveText(bad);
  await expect(page.locator('#song-body')).toContainText(bad);
  await expect(page.locator(':is(#search, #library, #reader) :is(img, script)')).toHaveCount(0);
  expect(await page.evaluate(() => window.injected)).toBeUndefined();
});
