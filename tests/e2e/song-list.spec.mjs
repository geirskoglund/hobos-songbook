import {test, expect} from './fixtures.mjs';
import {
  importAndOpenSong,
  savedSongs,
  openMenu,
  goSongs,
  setCapo,
  tool,
  fillValue,
  updateButton,
  errorMessages,
  returnToApp,
  unreadable,
} from './song-helpers.mjs';
const url = '/hobos-songbook/test/';
const legacy = {
  id: 'stable-song',
  original: '\uFEFF{title: Behold meg}\r\n{key: Am}\r\nTekst\r\n',
  title: 'Behold meg',
  key: 'Am',
  origin: {
    kind: 'external',
    filename: 'behold.cho',
    importedAt: '2026-01-01',
    provider: 'future',
    fileId: 'external-id',
  },
};
const personal = {
  songId: legacy.id,
  version: 3,
  capo: 3,
  tuning: 'DADGAD',
  chorus: {},
  notes: {one: {line: 0, text: 'Husk dette'}},
  chordGrid: '| Am |',
};
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

async function seed(page, version = 1) {
  await page.goto('/__test__/ready');
  await page.evaluate(
    ({version, song, personal}) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('hobos-songbook-test', version);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('songs', {keyPath: 'id'}).add(song);
          db.createObjectStore('personal', {keyPath: 'songId'}).add(personal);
          if (version === 2) {
            const books = db.createObjectStore('songbooks', {keyPath: 'id'});
            books.add({id: 'standard', name: 'Standard'});
            books.add({id: 'band', name: 'Band'});
            books.add({id: 'empty', name: 'Tom sangbok'});
          }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
      }),
    {version, song: version === 1 ? legacy : {...legacy, songbookId: 'band'}, personal},
  );
}
async function snapshot(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction([...db.objectStoreNames]),
            data = {version: db.version};
          for (const name of db.objectStoreNames) {
            const get = tx.objectStore(name).getAll();
            get.onsuccess = () => {
              data[name] = get.result;
            };
          }
          tx.oncomplete = () => {
            db.close();
            resolve(data);
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
}
async function chooseBook(page, name) {
  await page.locator('#songbook-filter').click();
  await page.getByRole('option', {name, exact: true}).click();
}

test('v1 upgrades atomically, preserves every stored field and remains stable offline', async ({page, context}) => {
  await seed(page);
  await page.goto(url);
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
  const state = await snapshot(page);
  expect(state).toEqual({
    version: 5,
    sync: [],
    songs: [{...legacy, songbookId: 'standard'}],
    personal: [personal],
    songbooks: [{id: 'standard', name: 'Standard'}],
    setlists: [],
  });
  await expect(page.locator('.row-metadata')).toHaveText('AmCapo 3: F#mStemming: DADGAD4/4');
  await chooseBook(page, 'Standard');
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await page.reload();
  await expect(page.locator('#songbook-filter')).toHaveText('Standard');
  expect(await snapshot(page)).toEqual(state);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#songbook-filter')).toHaveText('Standard');
  await page.locator('#song-list .row-choice').click();
  await expect(page.locator('#song-title')).toHaveText('Behold meg');
  expect(await savedSongs(page)).toEqual(state.songs);
});

test('an aborted upgrade rolls back new store and song changes; retry migrates once', async ({page}) => {
  await seed(page);
  await page.addInitScript(() => {
    const update = IDBCursor.prototype.update;
    IDBCursor.prototype.update = function (...args) {
      const request = update.apply(this, args);
      this.source.transaction.abort();
      return request;
    };
    window.restoreMigration = () => {
      IDBCursor.prototype.update = update;
    };
  });
  await page.goto(url);
  await expect(page.locator('#library-status')).toHaveText(unreadable.other);
  expect(await snapshot(page)).toEqual({version: 1, songs: [legacy], personal: [personal]});
  await page.evaluate(() => window.restoreMigration());
  await returnToApp(page);
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
  const state = await snapshot(page);
  expect(state.songbooks).toEqual([{id: 'standard', name: 'Standard'}]);
  expect(state.songs).toEqual([{...legacy, songbookId: 'standard'}]);
  expect(state.personal).toEqual([personal]);
});

test('an old open connection reports blocked upgrade, and the app tries again by itself when it is closed', async ({
  page,
  context,
}) => {
  await seed(page);
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test', 1);
        request.onsuccess = () => {
          window.blocker = request.result;
          resolve();
        };
      }),
  );
  const app = await context.newPage();
  await app.goto(url);
  await expect(app.locator('#library-status')).toHaveText(unreadable.blocked);
  // Still blocked: the same text on every page, and the app can be used to go between them.
  await returnToApp(app);
  for (const [name, status] of [
    ['Setlister', '#setlists-status'],
    ['Sangbøker', '#songbooks-status'],
    ['Sanger', '#library-status'],
  ]) {
    await openMenu(app);
    await app.getByRole('button', {name, exact: true}).click();
    await expect(app.locator(status)).toHaveText(unreadable.blocked);
  }
  await page.evaluate(() => window.blocker.close());
  await expect(app.locator('#song-list .row-choice')).toHaveCount(1);
  expect((await snapshot(app)).songbooks).toHaveLength(1);
  await app.close();
});

test('book choices filter real songs, preserve membership and persist separately from production', async ({
  page,
  context,
}) => {
  await seed(page, 2);
  await page.goto(url);
  // A v2 database keeps its books, the song's book and the personal layer; no Standard is added.
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
  expect(await snapshot(page)).toEqual({
    version: 5,
    sync: [],
    songs: [{...legacy, songbookId: 'band'}],
    personal: [personal],
    songbooks: [
      {id: 'band', name: 'Band'},
      {id: 'empty', name: 'Tom sangbok'},
      {id: 'standard', name: 'Standard'},
    ],
    setlists: [],
  });
  await importAndOpenSong(page, 'local.txt', '{t: Lokal}\nTekst');
  await goSongs(page);
  await page.locator('#songbook-filter').click();
  await expect(page.getByRole('option')).toHaveText(['Alle', 'Band', 'Standard', 'Tom sangbok']);
  await page.getByRole('option', {name: 'Band', exact: true}).click();
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
  await expect(page.locator('#song-list .row-choice')).toContainText('Behold meg');
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await goSongs(page);
  await expect(page.locator('#songbook-filter')).toHaveText('Band');
  await page.reload();
  await expect(page.locator('#songbook-filter')).toHaveText('Band');
  expect((await snapshot(page)).songs.find(s => s.id === legacy.id).songbookId).toBe('band');
  await chooseBook(page, 'Tom sangbok');
  await expect(page.locator('#library-status')).toContainText('Ingen sanger i Tom sangbok');
  await expect(page.locator('#add-song')).toBeEnabled();
  await chooseBook(page, 'Alle');
  await expect(page.locator('#song-list .row-choice')).toHaveCount(2);
  const prod = await context.newPage();
  await prod.goto('/hobos-songbook/app/');
  await expect(prod.locator('#songbook-filter')).toHaveText('Alle');
  await expect(prod.locator('#song-list .row-choice')).toHaveCount(0);
  await prod.close();
  await page.evaluate(() => localStorage.setItem('hobos-songbook-test:songbook-filter', 'missing'));
  await page.reload();
  await expect(page.locator('#songbook-filter')).toHaveText('Alle');
  await expect(page.locator('#song-list .row-choice')).toHaveCount(2);
});

test('menu and picker use real keyboard/touch entrypoints, focus return and native file selection', async ({page}) => {
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await expect(page.locator('#new-song,.song-actions,.import-panel')).toHaveCount(0);
  await page.locator('#add-song').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Opprett', 'Importer']);
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', {name: 'Importer', exact: true})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#add-song')).toBeFocused();
  await expect(page.locator('#add-song')).toHaveAttribute('aria-expanded', 'false');
  await page.locator('#add-song').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', {name: 'Importer', exact: true}).click();
  await page
    .getByRole('dialog', {name: 'Importer i sangbok', exact: true})
    .getByRole('button', {name: 'Fortsett', exact: true})
    .click();
  await (
    await chooser
  ).setFiles({name: 'valgt.txt', mimeType: 'text/plain', buffer: Buffer.from('{t: Valgt sang}\nTekst')});
  await expect(page.locator('#add-song')).toBeEnabled();
  await expect(page.locator('#library')).toBeVisible();
  await expect(page.locator('#reader')).toBeHidden();
  await expect(page.locator('#songbook-filter')).toHaveText('Standard');
  await expect(page.locator('#song-list')).toContainText('Valgt sang');
  await page.locator('#song-list .row-choice').click();
  await expect(page.locator('#song-title')).toHaveText('Valgt sang');
  await page.locator('#back').click();
  await page.locator('#songbook-filter').click();
  await page.keyboard.press('End');
  await expect(page.getByRole('option', {name: 'Standard', exact: true})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#songbook-filter')).toHaveText('Standard');
  await expect(page.locator('#songbook-filter')).toBeFocused();
  await page.locator('#songbook-filter').click();
  await page.mouse.click(2, page.viewportSize().height - 2);
  await expect(page.getByRole('dialog', {name: 'Sangbok', exact: true})).toHaveCount(0);
  await expect(page.locator('#songbook-filter')).toHaveText('Standard');
});

test('rows reflect autosaved personal metadata and undone values without changing song identity', async ({page}) => {
  await page.goto(url);
  await importAndOpenSong(page, 'meta.txt', '{t: Metadata}\n{key: Am}\nTekst');
  await setCapo(page, 3);
  await page.locator('#back').click();
  await expect(page.locator('.row-metadata')).toHaveText('AmCapo 3: F#m4/4');
  await page.locator('#song-list .row-choice').click();
  await setCapo(page, 7);
  await page.getByRole('button', {name: 'Angre', exact: true}).click();
  await goSongs(page);
  await expect(page.locator('.row-metadata')).toContainText('Capo 3: F#m');
  await importAndOpenSong(page, 'uten.txt', '{t: Uten toneart}\nTekst');
  await setCapo(page, 2);
  await page.locator('#back').click();
  await expect(page.locator('#song-list .row-choice').filter({hasText: 'Uten toneart'})).toContainText('Capo 2');
  await expect(page.locator('#song-list .row-choice').filter({hasText: 'Uten toneart'})).not.toContainText('Capo 2:');
});

test('metadata read and filter storage errors remain truthful and retry keeps stored data', async ({page}) => {
  await seed(page, 2);
  await page.addInitScript(() => {
    const cursor = IDBObjectStore.prototype.openCursor;
    IDBObjectStore.prototype.openCursor = function (...args) {
      const result = cursor.apply(this, args);
      if (this.name === 'personal') this.transaction.abort();
      return result;
    };
    window.restoreListRead = () => {
      IDBObjectStore.prototype.openCursor = cursor;
    };
  });
  await page.goto(url);
  await expect(page.locator('#library-status')).toHaveText(unreadable.other);
  await expect(page.locator('#song-list .row-choice')).toHaveCount(0);
  await page.evaluate(() => window.restoreListRead());
  await returnToApp(page);
  await expect(page.locator('#song-list .row-metadata')).toContainText('Capo 3: F#m');
  const before = await snapshot(page);
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, ...args) {
      if (key.endsWith(':songbook-filter')) throw new Error('QuotaExceeded');
      return set.call(this, key, ...args);
    };
  });
  await chooseBook(page, 'Band');
  await expect(page.locator('#songbook-filter')).toHaveText('Band');
  await expect(errorMessages(page)).toHaveText(
    'Filteret er endret, men sangbokvalget kunne ikke lagres til neste oppstart.',
  );
  expect(await snapshot(page)).toEqual(before);
});

/** Makes the next `times` reads of the library fail, until `window.restoreReads()`. */
const failReads = times => {
  const getAll = IDBObjectStore.prototype.getAll;
  window.failedReads = 0;
  IDBObjectStore.prototype.getAll = function (...args) {
    const request = getAll.apply(this, args);
    if (this.name === 'setlists' && this.transaction.mode === 'readonly' && window.failedReads < times) {
      window.failedReads++;
      this.transaction.abort();
    }
    return request;
  };
  window.restoreReads = () => (IDBObjectStore.prototype.getAll = getAll);
};
/** Every text the list's place has shown, from the moment the page is made. */
const recordStatus = () => {
  window.statusTexts = [];
  new MutationObserver(() => {
    const node = document.getElementById('library-status');
    if (node && node.textContent !== window.statusTexts.at(-1)) window.statusTexts.push(node.textContent);
  }).observe(document, {childList: true, subtree: true, characterData: true});
};

test('#295: the app reads the library again by itself before it says that it cannot be opened', async ({page}) => {
  await seed(page, 2);
  await page.addInitScript(recordStatus);
  await page.addInitScript(failReads, 2);
  await page.goto(url);
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
  expect(await page.evaluate(() => window.failedReads)).toBe(2);
  expect(await page.evaluate(() => window.statusTexts)).toEqual(['Åpner sanglageret…', '']);
});

test('#295: an unreadable library looks the same on Sanger, Setlister and Sangbøker, stays until the read succeeds and has no buttons', async ({
  page,
}) => {
  await seed(page, 2);
  await page.goto(url);
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
  await page.evaluate(failReads, Infinity);
  for (const [name, section, status, list] of [
    ['Sangbøker', '#songbooks', '#songbooks-status', '#songbook-list'],
    ['Setlister', '#setlists', '#setlists-status', '#setlist-list'],
    ['Sanger', '#library', '#library-status', '#song-list'],
  ]) {
    await openMenu(page);
    await page.getByRole('button', {name, exact: true}).click();
    await expect(page.locator(status)).toHaveText(unreadable.other);
    await expect(page.locator(status)).toHaveCSS('text-align', 'center');
    await expect(page.locator(status)).toHaveCSS('color', 'rgb(199, 186, 169)');
    await expect(page.locator(list).locator('li')).toHaveCount(0);
    await expect(page.locator(section).getByRole('button', {name: /Prøv|Lukk/})).toHaveCount(0);
    await expect(page.locator(section).locator('.floating-action')).toBeDisabled();
  }
  await expect(page.locator('.message')).toHaveCount(0);
  // While the app tries again, the text stays.
  await page.evaluate(() => {
    window.statusTexts = [];
    new MutationObserver(() => window.statusTexts.push(document.getElementById('library-status').textContent)).observe(
      document.getElementById('library-status'),
      {childList: true, subtree: true, characterData: true},
    );
  });
  await page.evaluate(() => window.restoreReads());
  await returnToApp(page);
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
  expect(await page.evaluate(() => window.statusTexts)).toEqual(['']);
  await expect(page.locator('#add-song')).toBeEnabled();
  for (const [name, status] of [
    ['Setlister', 'Ingen setlister ennå. Bruk plussknappen for å opprette en setliste.'],
    ['Sangbøker', ''],
  ]) {
    await openMenu(page);
    await page.getByRole('button', {name, exact: true}).click();
    await expect(page.locator(name === 'Setlister' ? '#setlists-status' : '#songbooks-status')).toHaveText(status);
  }
  await expect(page.locator('#songbook-list li')).toHaveCount(3);
  await expect(page.locator('#add-songbook')).toBeEnabled();
});

for (const open of ['Sanger', 'Setlister', 'Sangbøker', 'Innstillinger'])
  test(`#295: once the library is read with ${open} open, the error is gone from all three pages`, async ({page}) => {
    await seed(page, 2);
    await page.goto(url);
    await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
    await page.evaluate(failReads, Infinity);
    const texts = () =>
      page.evaluate(() =>
        ['library', 'setlists', 'songbooks'].map(id => document.getElementById(`${id}-status`).textContent),
      );
    const visit = async name => {
      await openMenu(page);
      await page.getByRole('button', {name, exact: true}).click();
    };
    await visit('Sangbøker');
    await expect(page.locator('#songbooks-status')).toHaveText(unreadable.other);
    // Innstillinger is opened over Sangbøker, and Tilbake goes there without reading again.
    if (open !== 'Sangbøker') await visit(open);
    expect(await texts()).toEqual([unreadable.other, unreadable.other, unreadable.other]);
    await page.evaluate(() => window.restoreReads());
    await returnToApp(page);
    await expect(page.locator('#add-song')).toBeEnabled();
    const read = ['', 'Ingen setlister ennå. Bruk plussknappen for å opprette en setliste.', ''];
    expect(await texts()).toEqual(read);
    // From here on no page shows the error, not even for a moment while it is opened.
    await page.evaluate(error => {
      window.errorShown = false;
      new MutationObserver(() => {
        for (const id of ['library', 'setlists', 'songbooks'])
          if (document.getElementById(`${id}-status`).textContent === error) window.errorShown = true;
      }).observe(document.body, {childList: true, subtree: true, characterData: true, attributes: true});
    }, unreadable.other);
    if (open === 'Innstillinger') {
      await page.locator('#back').click();
      await expect(page.locator('#songbooks')).toBeVisible();
      await expect(page.locator('#songbook-list li')).toHaveCount(3);
      await expect(page.locator('#add-songbook')).toBeEnabled();
    }
    for (const [name, id] of [
      ['Sangbøker', 'songbooks'],
      ['Setlister', 'setlists'],
      ['Sanger', 'library'],
    ]) {
      await visit(name);
      await expect(page.locator(`#${id}`)).toBeVisible();
    }
    await visit('Sangbøker');
    await expect(page.locator('#songbook-list li')).toHaveCount(3);
    expect(await texts()).toEqual(read);
    expect(await page.evaluate(() => window.errorShown)).toBe(false);
  });

test('#295: a book choice that cannot be read shows in the message box', async ({page}) => {
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key.endsWith(':songbook-filter')) throw new Error('Denied');
      return get.call(this, key);
    };
  });
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await expect(errorMessages(page)).toHaveText('Sangbokvalget kunne ikke hentes. Viser alle sanger.');
});

test('touch controls wait for release and cancelled outside gestures keep the picker', async ({browser}) => {
  const context = await browser.newContext({viewport: {width: 390, height: 800}, hasTouch: true, isMobile: true}),
    page = await context.newPage();
  try {
    await page.goto(url);
    await expect(page.locator('#add-song')).toBeEnabled();
    const fab = await page.locator('#add-song').boundingBox(),
      cdp = await context.newCDPSession(page);
    expect(fab.width).toBeGreaterThanOrEqual(44);
    expect(fab.height).toBeGreaterThanOrEqual(44);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{x: fab.x + fab.width / 2, y: fab.y + fab.height / 2}],
    });
    await expect(page.getByRole('menuitem')).toHaveCount(0);
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    await expect(page.getByRole('menuitem', {name: 'Opprett', exact: true})).toBeVisible();
    await page.getByRole('menuitem', {name: 'Opprett', exact: true}).tap();
    await page.getByRole('button', {name: 'Avbryt', exact: true}).tap();
    await expect(page.locator('#library')).toBeVisible();
    expect(await savedSongs(page)).toEqual([]);
    await page.locator('#songbook-filter').tap();
    const box = page.getByRole('dialog', {name: 'Sangbok', exact: true});
    await box.dispatchEvent('pointerdown', {clientX: 2, clientY: 700, pointerId: 7, pointerType: 'touch'});
    await box.dispatchEvent('pointercancel', {pointerId: 7, pointerType: 'touch'});
    await box.dispatchEvent('click', {clientX: 2, clientY: 700});
    await expect(box).toBeVisible();
    await page.getByRole('option', {name: 'Standard', exact: true}).tap();
    await expect(page.locator('#songbook-filter')).toHaveText('Standard');
  } finally {
    await context.close();
  }
});

test('a real worker update preserves chosen songbook and active song', async ({page, request}) => {
  await seed(page, 2);
  await page.goto(url);
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await chooseBook(page, 'Band');
  await page.locator('#song-list .row-choice').click();
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration()).update();
  });
  await updateButton(page).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#song-title')).toHaveText('Behold meg');
  await page.locator('#back').click();
  await expect(page.locator('#songbook-filter')).toHaveText('Band');
  // Tilbake går til sangens rad også etter oppdateringen (#180).
  await expect(page.locator('[data-song-id="stable-song"]')).toBeFocused();
  expect((await snapshot(page)).songs[0].songbookId).toBe('band');
});

test('header stays centered and long rows, picker and final row fit mobile/tablet/desktop', async ({page}) => {
  await seed(page, 2);
  await page.goto(url);
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction(['songs', 'songbooks'], 'readwrite');
          tx.objectStore('songbooks').put({id: 'band', name: 'Veldig lang sangbok med norske tegn æøå og mange ord'});
          for (let i = 0; i < 24; i++)
            tx.objectStore('songs').put({
              id: `song-${i}`,
              songbookId: 'band',
              original: `{t: Lang tittel ${'Veldiglangtord'.repeat(10)} ${i}}\nTekst`,
              title: `Lang tittel ${'Veldiglangtord'.repeat(10)} ${i}`,
              key: null,
              origin: {kind: 'local', filename: `${i}.txt`, importedAt: String(i)},
            });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
  );
  await page.reload();
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({width, height: 800});
    await chooseBook(page, 'Veldig lang sangbok med norske tegn æøå og mange ord');
    const button = await page.locator('#songbook-filter').boundingBox(),
      header = await page.locator('.topbar').boundingBox();
    expect(Math.abs(button.x + button.width / 2 - (header.x + header.width / 2))).toBeLessThan(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    const last = await page.locator('#song-list .row-choice').last().boundingBox(),
      fab = await page.locator('#add-song').boundingBox();
    expect(last.y + last.height).toBeLessThanOrEqual(fab.y);
    await page.locator('#songbook-filter').click();
    const picker = await page.getByRole('dialog', {name: 'Sangbok', exact: true}).boundingBox();
    expect(picker.x).toBeGreaterThanOrEqual(0);
    expect(picker.x + picker.width).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
  }
});

/** #180: Tilbake fra en sang og fra en setliste går til raden den ble åpnet fra, i en lang liste. */
for (const kind of ['sang', 'setliste'])
  test(`Tilbake fra en ${kind} viser raden i fokus der listen sto`, async ({page}) => {
    await page.goto(url);
    await expect(page.locator('#add-song')).toBeEnabled();
    await page.evaluate(
      () =>
        new Promise(resolve => {
          const request = indexedDB.open('hobos-songbook-test');
          request.onsuccess = () => {
            const db = request.result,
              tx = db.transaction(['songs', 'setlists'], 'readwrite');
            for (let i = 10; i < 40; i++) {
              tx.objectStore('songs').put({
                id: `song-${i}`,
                songbookId: 'standard',
                original: `{t: Sang ${i}}\nTekst`,
                title: `Sang ${i}`,
                key: null,
                origin: {kind: 'local', filename: `${i}.txt`, importedAt: '2026-01-01'},
              });
              tx.objectStore('setlists').put({
                id: `liste-${i}`,
                name: `Liste ${i}`,
                createdAt: i,
                songbookId: 'standard',
                items: [],
              });
            }
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
          };
        }),
    );
    await page.reload();
    await expect(page.locator('#add-song')).toBeEnabled();
    if (kind === 'setliste') {
      await openMenu(page);
      await page.getByRole('button', {name: 'Setlister', exact: true}).click();
      await expect(page.locator('#add-setlist')).toBeEnabled();
    }
    const rows = page.locator(kind === 'sang' ? '#song-list .row-choice' : '#setlist-list .row-choice');
    await expect(rows).toHaveCount(30);
    const row = rows.nth(24);
    const id = await row.getAttribute(kind === 'sang' ? 'data-song-id' : 'data-setlist-id');
    await row.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => scrollY);
    expect(before).toBeGreaterThan(200);
    await row.click();
    if (kind === 'sang') {
      await expect(page.locator('#song-title')).toHaveText('Sang 34');
      // En endring i sangen, også et nytt navn, vises i listen.
      await tool(page, 'Tittel');
      await fillValue(page, 'Tittel', 'Sang 34 endret');
      await expect(page.locator('#song-title')).toHaveText('Sang 34 endret');
    } else await expect(page.locator('#setlist')).toBeVisible();
    await page.locator('#back').click();
    const back = page.locator(kind === 'sang' ? `[data-song-id="${id}"]` : `[data-setlist-id="${id}"]`);
    await expect(back).toBeFocused();
    await expect(back).toBeInViewport();
    if (kind === 'sang') await expect(back).toContainText('Sang 34 endret');
    expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThan(2);
  });
