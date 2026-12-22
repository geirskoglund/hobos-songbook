import {test, expect} from './fixtures.mjs';
import {
  closeSettings,
  errorMessages,
  goSongs,
  openMenu,
  openSettings,
  savedSongs,
  updateButton,
} from './song-helpers.mjs';
import {field, goSearch, hits, onlineHits, seed, song} from './search-helpers.mjs';

// #315: treffene fra registeret og forhåndsvisningen slik de henger sammen med resten av appen. Søkereglene, hentingen
// og kontrollen av filen prøves i enhetstester (song-search, online-song, search-rules og preview-rules).

const address = 'https://raw.githubusercontent.com/**',
  text = '{title: Prøvesang}\n{key: G}\n{tempo: 96}\n{soc}\n[G]Syng https://ond.example\n{eoc}\n{chorus}\n',
  title = page => page.locator('#song-title'),
  back = page => page.locator('#back');

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('#315: the register is read first in Søk, also offline, and a song that cannot be fetched gives one error', async ({
  page,
  context,
}) => {
  const read = [];
  page.on('request', request => {
    if (/\/register-[^/]+\.js$/.test(request.url())) read.push(request.url());
  });
  await seed(page, [song('a', 'Road song')]);
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  expect(read).toEqual([]);

  await goSearch(page);
  await page.keyboard.type('road');
  await expect(page.getByRole('heading', {level: 2})).toHaveText([
    /^Mine sangbøker \(1\)$/,
    /^Sanger på nettet \(\d+\)$/,
    'Sangtekster på nettet (0)',
  ]);
  await expect(onlineHits(page)).toHaveCount(5);
  expect(read).toHaveLength(1);
  await onlineHits(page).first().click();
  await expect(errorMessages(page)).toHaveText(['Kunne ikke hente sangen.']);
  await expect(page.locator('#page-title')).toHaveText('Forhåndsvisning');
  await expect(page.locator('#preview-content')).toBeEmpty();
  await expect(page.locator('.preview-origin')).toBeHidden();
  await back(page).click();
  await expect(errorMessages(page)).toHaveCount(0);
  await expect(onlineHits(page).first()).toBeFocused();
});

test('#315: a song from the net is shown as in the app, and Tilbake, Innstillinger and an update keep the search', async ({
  page,
  context,
  request,
}) => {
  const asked = [];
  await context.route(address, route => {
    asked.push(route.request());
    return route.fulfill({body: text});
  });
  await seed(page, [song('a', 'Road song')]);
  await goSearch(page);
  await field(page).fill('road');
  await page.locator('#search-more-online').click();
  await expect(onlineHits(page)).toHaveCount(25);
  await expect(onlineHits(page).nth(5)).toBeFocused();
  await expect(hits(page)).toHaveCount(1);

  const hit = onlineHits(page).nth(15);
  await hit.scrollIntoViewIfNeeded();
  const before = (await hit.boundingBox()).y,
    source = await hit.locator('.row-source').textContent();
  const atHit = async () => {
    await expect(hit).toBeFocused();
    await expect(onlineHits(page)).toHaveCount(25);
    await expect(field(page)).toHaveValue('road');
    expect(Math.abs((await hit.boundingBox()).y - before)).toBeLessThan(2);
  };
  await hit.click();
  await expect(title(page)).toHaveText('Prøvesang');
  await expect(title(page)).toBeFocused();
  await expect(page.locator('.preview-origin')).toContainText(source);
  await expect(page.locator('.song-metadata')).toHaveText('G4/496 BPM');
  await expect(page.locator('.song-metadata button')).toHaveCount(0);
  await expect(page.locator('#preview a')).toHaveCount(0);
  await expect(page.locator('#edit-song')).toBeHidden();
  await expect(back(page)).toHaveAttribute('aria-label', 'Tilbake til søket');
  await expect(page.locator('[data-destination=search]')).toHaveAttribute('aria-current', 'page');
  const chorus = page.locator('.reference button');
  await chorus.click();
  await expect(chorus).toHaveAttribute('aria-expanded', 'true');

  // Innstillinger beholder forhåndsvisningen slik den står, uten ny henting.
  await openSettings(page);
  await closeSettings(page);
  await expect(page.locator('#page-title')).toHaveText('Forhåndsvisning');
  await expect(chorus).toHaveAttribute('aria-expanded', 'true');
  expect(asked).toHaveLength(1);
  expect(asked[0].headers()).not.toHaveProperty('referer');
  await back(page).click();
  await atHit();
  expect((await savedSongs(page)).map(({id}) => id)).toEqual(['a']);

  // En oppdatering går til søket, og Søk i menyen gir et tomt felt.
  await hit.click();
  await expect(title(page)).toHaveText('Prøvesang');
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await updateButton(page).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await atHit();
  expect(asked).toHaveLength(2);
  await hit.click();
  await expect(title(page)).toHaveText('Prøvesang');
  await openMenu(page);
  await page.locator('[data-destination=search]').click();
  await expect(field(page)).toHaveValue('');
  await expect(field(page)).toBeFocused();
  await goSongs(page);
  await page.locator('#song-row-a').click();
  await expect(title(page)).toHaveText('Road song');
});

test("#316: Importer makes the shown song the user's own, also offline, and Tilbake goes past the preview to the search", async ({
  page,
  context,
  request,
}) => {
  let asked = 0;
  await context.route(address, route => {
    asked++;
    return route.fulfill({body: text});
  });
  await seed(
    page,
    Array.from({length: 6}, (_, i) => song(`s${i}`, `Road ${i}`)),
  );
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await goSearch(page);
  await field(page).fill('road');
  await page.locator('#search-more-online').click();
  const hit = onlineHits(page).nth(15);
  await hit.scrollIntoViewIfNeeded();
  const before = (await hit.boundingBox()).y;
  await hit.click();
  await expect(title(page)).toHaveText('Prøvesang');
  await context.setOffline(true);

  const importer = page.locator('.preview-origin').getByRole('button', {name: 'Importer', exact: true}),
    dialog = name => page.getByRole('dialog', {name, exact: true}),
    answer = (name, button) => dialog(name).getByRole('button', {name: button, exact: true}).click(),
    notice = page.locator('.message').filter({hasText: '«Prøvesang» er importert'});
  // Sangene kan ikke leses akkurat nå.
  await page.evaluate(() => {
    const {getAll} = IDBObjectStore.prototype;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'songs') throw new Error('Lesefeil');
      return getAll.apply(this, args);
    };
    window.readable = () => (IDBObjectStore.prototype.getAll = getAll);
  });
  await importer.click();
  await expect(errorMessages(page)).toHaveText(['Kunne ikke lese sangene. Start appen på nytt.']);
  await expect(importer).toBeEnabled();
  await page.evaluate(() => void window.readable());

  await importer.click();
  await answer('Importer i sangbok', 'Avbryt');
  await expect(importer).toBeFocused();
  await expect(errorMessages(page)).toHaveCount(0);
  expect(await savedSongs(page)).toHaveLength(6);
  await importer.dblclick();
  await answer('Importer i sangbok', 'Sangbok: Velg sangbok');
  await answer('Importer i sangbok', 'Ny sangbok');
  await page.getByLabel('Navn', {exact: true}).fill('Fra nettet');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await answer('Importer i sangbok', 'Fortsett');
  await expect(page.locator('html')).toHaveAttribute('data-page', 'reader');
  await expect(title(page)).toHaveText('Prøvesang');
  await expect(page.locator('#edit-song')).toBeVisible();
  await expect(notice).toBeVisible();
  await expect(page.locator('[data-destination=search]')).toHaveAttribute('aria-current', 'page');
  const added = (await savedSongs(page)).filter(({title}) => title === 'Prøvesang');
  expect(added.map(({original, origin}) => [original, origin.kind])).toEqual([[text, 'local']]);
  expect(asked).toBe(1);

  // En oppdatering beholder sangen, og Tilbake går fortsatt til søket.
  await request.post('/__test__/update?channel=test');
  await context.setOffline(false);
  await updateButton(page).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(title(page)).toHaveText('Prøvesang');
  const atHit = async () => {
    await expect(hit).toBeFocused();
    await expect(onlineHits(page)).toHaveCount(25);
    await expect(field(page)).toHaveValue('road');
    expect(Math.abs((await hit.boundingBox()).y - before)).toBeLessThan(2);
  };
  await back(page).click();
  await atHit();
  // Den nye sangen står først, selv om ordet ikke finnes i den, og de fem andre står som før.
  await expect(page.locator('#search-own .row-title')).toHaveText([
    'Prøvesang',
    ...Array.from({length: 5}, (_, i) => `Road ${i}`),
  ]);
  await expect(page.locator('#search-own h2')).toHaveText('Mine sangbøker (7)');

  // Treffet står som før. Importert på nytt spørres det om kopi først, og Tilbake fjerner meldingen.
  await hit.click();
  await expect(title(page)).toHaveText('Prøvesang');
  await importer.click();
  await answer('Importer kopi', 'Importer');
  await expect(dialog('Importer i sangbok')).toContainText('Fra nettet');
  await answer('Importer i sangbok', 'Fortsett');
  await expect(notice).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-page', 'reader');
  await back(page).click();
  await atHit();
  await expect(notice).toHaveCount(0);
  await expect(hits(page)).toHaveCount(7);
  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText(['Prøvesang', 'Prøvesang']);
});

test('#315: a register that cannot be read gives an error and no group, and the songs are still found', async ({
  browser,
}) => {
  const context = await browser.newContext({serviceWorkers: 'block'}),
    page = await context.newPage();
  const registerFile = /\/register-[^/]+\.js$/,
    cannotRead = 'Kunne ikke lese sangene. Start appen på nytt.';
  await context.route(registerFile, route => route.abort());
  await seed(page, [song('a', 'Road song')]);
  await goSearch(page);
  await expect(errorMessages(page)).toHaveText([cannotRead]);
  await field(page).fill('road');
  await expect(hits(page)).toHaveCount(1);
  await expect(page.locator('#search-online')).toHaveCount(0);

  // Appen starter rett på søket, som etter en oppdatering, også med tomt felt og med Innstillinger over.
  const start = async view => {
    await page.evaluate(view => history.replaceState({'hobos-songbook-test:update-view': view}, ''), view);
    await page.reload();
  };
  const searching = {
    version: 1,
    page: 'search',
    songId: null,
    scrollY: 0,
    chartReleased: false,
    menu: {open: false, scrollTop: 0, infoOpen: true},
    focusId: null,
  };
  await start({...searching, search: {query: 'road', shown: 5}});
  await expect(hits(page)).toHaveCount(1);
  await expect(errorMessages(page)).toHaveText([cannotRead]);
  await expect(page.locator('#search-online')).toHaveCount(0);
  await start(searching);
  await expect(errorMessages(page)).toHaveText([cannotRead]);
  await start({...searching, page: 'settings', settingsReturn: searching});
  await expect(page.locator('#settings')).toBeVisible();
  await expect(errorMessages(page)).toHaveCount(0);
  // Nå kan registeret leses.
  await context.unroute(registerFile);
  await closeSettings(page);
  await field(page).fill('road');
  await expect(onlineHits(page)).toHaveCount(5);
  await context.close();
});
