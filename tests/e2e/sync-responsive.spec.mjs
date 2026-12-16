import {test, expect, devices} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {beginImport, closeMenu, goSongs, openMenu, importListChecked, savedSongs} from './song-helpers.mjs';

// #282: appen svarer på trykk og rulling mens 400 sanger synkes på en treg telefon. `npm run test:e2e`
// kjører filen alene etter de andre, så andre tester på samme maskin ikke gir stans i målingen. Sporing
// er av fordi den tar bilder av hele siden underveis.
test.use({trace: 'off', screenshot: 'off'});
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
const synced = page => expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /, {timeout: 60_000});

/** Måler på siden, i millisekunder, hvor lenge brukeren må vente på appen. */
function measuring() {
  window.measured = {task: 0, tap: 0, taps: 0, frame: 0};
  // Den lengste stansen i hovedtråden, som svarer på trykk og tegner.
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) window.measured.task = Math.max(window.measured.task, entry.duration);
  }).observe({type: 'longtask'});
  // Fra brukeren trykker til appen tar imot trykket.
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (entry.name === 'click') window.measured.taps++;
      if (entry.cancelable)
        window.measured.tap = Math.max(window.measured.tap, entry.processingStart - entry.startTime);
    }
  }).observe({type: 'event', durationThreshold: 16});
  // Mellom to bilder på skjermen, som når brukeren ruller.
  let last = performance.now();
  const frame = () => {
    const now = performance.now();
    window.measured.frame = Math.max(window.measured.frame, now - last);
    last = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** Etterlignet treg telefon: telefonstort vindu med berøring, og prosessoren bremset fire ganger. */
async function slowPhone(browser, run) {
  const context = await browser.newContext({...devices['Pixel 7'], serviceWorkers: 'block'});
  try {
    const page = await context.newPage(),
      input = await context.newCDPSession(page);
    await run({context, page, input});
  } finally {
    await context.close();
  }
}

/** Ruller i sanglisten og åpner og lukker hovedmenyen til `done` er sann, og gir det som er målt. */
async function useWhile(page, input, done) {
  let scrolled = 0;
  for (let round = 0; !(await done()); round++) {
    const from = round % 2 ? 300 : 600,
      to = round % 2 ? 600 : 300,
      point = y => [{x: 120, y}];
    const before = await page.evaluate(() => scrollY);
    await input.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: point(from)});
    for (let step = 1; step <= 12; step++) {
      await input.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: point(from + ((to - from) * Math.min(step, 6)) / 6),
      });
      // Fingeren hviler til slutt, så listen ligger stille når brukeren trykker på menyen.
      await page.waitForTimeout(16);
    }
    await input.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    if ((await page.evaluate(() => scrollY)) !== before) scrolled++;
    const menu = page.locator('#main-menu');
    await page.locator('#menu-button').tap();
    await expect(menu).toBeVisible();
    await page.locator('#menu-button').tap();
    await expect(menu).toBeHidden();
  }
  return {...(await page.evaluate(() => window.measured)), scrolled};
}

const songText = i => `{t: Sang ${i}}\n{key: G}\n` + `[G]En tekstlinje med [C]akkorder nummer ${i}\n`.repeat(40);

for (const direction of ['opplasting', 'henting'])
  test(`@måling #282: under synk av 400 sanger (${direction}) på en treg telefon stanser ikke appen over 200 ms`, async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    await slowPhone(browser, async ({context, page, input}) => {
      const mock = await dropboxMock(context);
      await page.addInitScript(measuring);
      await page.goto(url);
      await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
      const songs = Array.from({length: 400}, (_, i) => ({name: `Sang ${i}`, text: songText(i)}));
      // Sangene ligger i listen fra før ved opplasting; ved henting ligger de bare i Dropbox.
      if (direction === 'opplasting') await seedSongs(page, songs);
      else {
        await seedSongs(
          page,
          Array.from({length: 30}, (_, i) => ({name: `Egen ${i}`, text: songText(`egen ${i}`)})),
        );
        for (const song of songs) mock.put(`/Songbooks/Standard/Private/${song.name}.cho`, song.text);
      }
      await syncPage(page);
      // Dropbox svarer ikke straks, så synken varer mens brukeren trykker og blar.
      mock.latency(200);
      await input.send('Emulation.setCPUThrottlingRate', {rate: 4});
      // Testens egne hjelpere lastes på siden før målingen.
      await openMenu(page);
      await closeMenu(page);
      await page.evaluate(() => Object.assign(window.measured, {task: 0, tap: 0, taps: 0, frame: 0}));
      await page.locator('#dropbox-sync').tap();
      // Brukeren går til Sanger og blar i listen mens synken pågår.
      await goSongs(page);
      await expect(page.locator('#song-list .row-choice').first()).toBeVisible();
      const total = direction === 'opplasting' ? 400 : 430;
      const measured = await useWhile(
        page,
        input,
        async () =>
          !(await page
            .locator('#dropbox-sync')
            .getAttribute('data-syncing')
            .then(value => value !== null)) &&
          Object.keys(JSON.parse(mock.find('/.app/library.json').text).songs).length === total,
      );
      test.info().annotations.push({type: 'måling', description: JSON.stringify(measured)});
      console.log(`#282 måling, ${direction}`, JSON.stringify(measured));
      await synced(page);
      expect(await savedSongs(page)).toHaveLength(total);
      expect(measured.taps).toBeGreaterThan(0);
      expect(measured.scrolled).toBeGreaterThan(0);
      for (const wait of ['task', 'tap', 'frame']) expect(measured[wait], wait).toBeLessThanOrEqual(200);
    });
  });

/**
 * Følger raden med tittelen fra nå: `seen` er hva listen viste for hvert bilde, uten gjentakelser, som
 * [raden finnes, listen er full].
 */
const followRow = (page, title, total) =>
  page.evaluate(
    ([title, total]) => {
      window.seen = [];
      const look = () => {
        const rows = [...document.querySelectorAll('#song-list .row-choice')],
          now = [rows.some(row => row.textContent.startsWith(title)), rows.length >= total];
        if (String(window.seen.at(-1)) !== String(now)) window.seen.push(now);
        requestAnimationFrame(look);
      };
      look();
    },
    [title, total],
  );
/** Åpner appen med 30 egne sanger på en treg telefon, med 400 andre som venter i Dropbox. */
async function slowDownload(browser, run) {
  await slowPhone(browser, async ({context, page, input}) => {
    const mock = await dropboxMock(context);
    await page.goto(url);
    await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
    await seedSongs(
      page,
      Array.from({length: 30}, (_, i) => ({name: `Egen ${i}`, text: songText(`egen ${i}`)})),
    );
    for (let i = 0; i < 400; i++) mock.put(`/Songbooks/Standard/Private/Sang ${i}.cho`, songText(i));
    await syncPage(page);
    mock.latency(200);
    await page.locator('#dropbox-sync').tap();
    await goSongs(page);
    await expect(page.locator('#song-list .row-choice')).toHaveCount(30);
    await run({
      page,
      /** Hentede sanger har begynt å komme i listen, men den er ikke full. */
      filling: async () => {
        // Lengre mellom bildene, så listen fylles lenge nok til at brukeren rekker å gjøre noe.
        await page.evaluate(() => {
          const frame = requestAnimationFrame;
          window.requestAnimationFrame = run => frame(() => setTimeout(run, 80, performance.now()));
        });
        await input.send('Emulation.setCPUThrottlingRate', {rate: 4});
        await page.waitForFunction(() => document.querySelectorAll('#song-list .row-choice').length > 30, null, {
          timeout: 60_000,
        });
      },
    });
  });
}
test('@måling #282: en sang som slettes mens listen fylles fra en synk, kommer ikke tilbake', async ({browser}) => {
  test.setTimeout(120_000);
  await slowDownload(browser, async ({page, filling}) => {
    const row = page.locator('#song-list .list-row').filter({hasText: 'Egen 11'});
    await row.locator('.row-menu').click();
    await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
    const confirm = page.getByRole('dialog', {name: 'Slett sang'}).getByRole('button', {name: 'Slett', exact: true});
    await expect(confirm).toBeVisible();
    await filling();
    await followRow(page, 'Egen 11', 429);
    await confirm.click();
    await expect(page.locator('#song-list .row-choice')).toHaveCount(429, {timeout: 60_000});
    await synced(page);
    expect(await page.evaluate(() => window.seen)).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ]);
  });
});
test('@måling #282: en sang som importeres mens listen fylles fra en synk, vises straks og blir stående', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await slowDownload(browser, async ({page, filling}) => {
    const chooser = page.waitForEvent('filechooser');
    await beginImport(page);
    const files = await chooser;
    await filling();
    await followRow(page, 'Åpen vei', 431);
    await files.setFiles({name: 'ny.cho', mimeType: 'text/plain', buffer: Buffer.from('{t: Åpen vei}\nOrd')});
    await expect(page.locator('#song-list .row-choice')).toHaveCount(431, {timeout: 60_000});
    expect(await page.evaluate(() => window.seen)).toEqual([
      [false, false],
      [true, false],
      [true, true],
    ]);
  });
});

/** Legger sanger på enheten uten at appen får melding, så bare neste synk tar dem. */
function seedSongs(page, songs) {
  return page.evaluate(
    songs =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction(['songs', 'sync'], 'readwrite'),
            journal = tx.objectStore('sync').get('private-local-v1');
          journal.onsuccess = () => {
            const value = journal.result ?? {
              id: 'private-local-v1',
              version: 1,
              generation: 0,
              deletedBooks: {},
              sessions: {},
            };
            tx.objectStore('sync').put({...value, generation: value.generation + 1});
          };
          for (const {name, text} of songs)
            tx.objectStore('songs').put({
              id: name.toLowerCase().replace(' ', '-'),
              songbookId: 'standard',
              original: text,
              title: name,
              key: 'G',
              origin: {kind: 'local', filename: name + '.cho', importedAt: '2026-12-15'},
            });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
    songs,
  );
}
