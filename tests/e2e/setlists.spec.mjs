import {readFile} from 'node:fs/promises';
import {test, expect} from './fixtures.mjs';
import {
  openMenu,
  openSettings,
  closeSettings,
  importAndOpenSong,
  savedSongs,
  goSongs,
  importListChecked,
  tool,
  fillValue,
  beginCreate,
} from './song-helpers.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
const url = '/hobos-songbook/test/';
// The tests in this file are independent (own browser context, server reset before each test),
// so they are spread over all workers instead of running one after another on one.
test.describe.configure({mode: 'parallel'});
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});
async function goSetlists(page) {
  await openMenu(page);
  await page.getByRole('button', {name: 'Setlister', exact: true}).click();
  await expect(page.locator('#add-setlist')).toBeEnabled();
}
/** H01 åpner D10 «Opprett i sangbok»; med én sangbok er den forhåndsvalgt. */
async function chooseBook(page, book) {
  await page.locator('#add-setlist').click();
  const step = page.getByRole('dialog', {name: 'Opprett i sangbok', exact: true});
  if (book) {
    await step.getByRole('button', {name: /^Sangbok:/}).click();
    await page.getByRole('option', {name: book, exact: true}).click();
  }
  await step.getByRole('button', {name: 'Fortsett', exact: true}).click();
  await expect(step).toHaveCount(0);
}
async function create(page, name, book) {
  await chooseBook(page, book);
  await page.getByLabel('Navn', {exact: true}).fill(name);
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.getByRole('dialog', {name: 'Ny setliste', exact: true})).toHaveCount(0);
  await expect(page.locator('#setlist')).toBeVisible();
  await expect(page.locator('#page-title')).toHaveText(name);
  await page.locator('#back').click();
  await expect(page.locator('#setlist-list .row-choice').first()).toBeFocused();
}
async function menu(page, index = 0) {
  await page.locator('#setlist-list .row-menu').nth(index).click();
}
async function read(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction([...db.objectStoreNames]),
            result = {version: db.version};
          for (const name of db.objectStoreNames) {
            const get = tx.objectStore(name).getAll();
            get.onsuccess = () => (result[name] = get.result);
          }
          tx.oncomplete = () => {
            db.close();
            resolve(result);
          };
        };
      }),
  );
}
/**
 * Endre info and Slett close the setlist's edit session after the save has answered, while the overview
 * already shows the result (#180). Waits until the device has no open session.
 */
async function sessionClosed(page) {
  await expect
    .poll(async () => (await read(page)).sync?.find(record => record.id === 'private-local-v1')?.sessions ?? {})
    .toEqual({});
}
/**
 * Endre info ends its edit session after the save has answered (#180). Listens from now on; the
 * returned wait resolves when the session has ended, so the app has the change and asks for its run (#198).
 */
async function sessionEnded(page) {
  await page.evaluate(() => {
    window.sessionEnded = new Promise(resolve => {
      const channel = new BroadcastChannel('hobos-songbook-test:private-sync');
      channel.onmessage = event => {
        if (event.data !== 'session-ended') return;
        channel.close();
        resolve();
      };
    });
  });
  return () => page.evaluate(() => window.sessionEnded);
}
/**
 * The device's data without the journal's generation, which the edit session around Endre info and
 * Slett counts up as an open song's does (#180).
 */
async function stored(page) {
  const data = await read(page);
  for (const record of data.sync ?? []) if (record.id === 'private-local-v1') delete record.generation;
  return data;
}
async function injectAbort(page, method) {
  await page.evaluate(method => {
    const original = IDBObjectStore.prototype[method];
    IDBObjectStore.prototype[method] = function (...args) {
      const request = original.apply(this, args);
      if (this.name === 'setlists') this.transaction.abort();
      return request;
    };
    window.restoreSetlistStorage = () => {
      IDBObjectStore.prototype[method] = original;
    };
  }, method);
}

test('create, cancel, rename and confirmed deletion preserve IDs, order and unrelated data offline', async ({
  page,
  context,
}) => {
  await page.goto(url);
  await importAndOpenSong(page);
  const songs = await savedSongs(page);
  await goSetlists(page);
  await chooseBook(page);
  await expect(page.getByRole('button', {name: 'Lagre', exact: true})).toBeDisabled();
  await page.getByLabel('Navn', {exact: true}).fill('   ');
  await expect(page.getByRole('alert')).toContainText('Skriv inn');
  await page.keyboard.press('Escape');
  await expect(page.locator('#add-setlist')).toBeFocused();
  expect((await read(page)).setlists).toEqual([]);
  await create(page, 'Første');
  await create(page, 'Andre');
  await expect(page.locator('#setlist-list .row-choice')).toHaveText(['Andre0 sanger', 'Første0 sanger']);
  const baseline = await read(page);
  await menu(page, 1);
  // #185: without a Dropbox account the menu has neither Publiser nor Avpubliser.
  await expect(page.getByRole('menuitem')).toHaveText(['Endre info', 'Dupliser', 'Slett']);
  await expect(page.locator('#setlists')).toBeVisible();
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await expect(page.getByLabel('Navn', {exact: true})).toHaveValue('Første');
  await page.getByLabel('Navn', {exact: true}).fill('Andre');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.locator('#setlist-list .row-menu').nth(1)).toBeFocused();
  await sessionClosed(page);
  const renamed = await read(page);
  expect(renamed.setlists.map(x => ({...x, name: 'same'}))).toEqual(baseline.setlists.map(x => ({...x, name: 'same'})));
  await expect(page.locator('#setlist-list .row-choice')).toHaveText(['Andre0 sanger', 'Andre0 sanger']);
  await menu(page);
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Forkastes');
  await page.getByRole('button', {name: 'Avbryt', exact: true}).click();
  expect(await read(page)).toEqual(renamed);
  await menu(page);
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  await expect(page.getByRole('button', {name: 'Avbryt', exact: true})).toBeFocused();
  await page.keyboard.press('Escape');
  expect(await read(page)).toEqual(renamed);
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await context.setOffline(true);
  await page.reload();
  await goSetlists(page);
  await expect(page.locator('#setlist-list .row-choice')).toHaveCount(2);
  await create(page, 'Uten nett');
  await menu(page, 1);
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  await page.getByRole('button', {name: 'Slett', exact: true}).click();
  await expect(page.locator('#setlist-list .row-choice')).toHaveCount(2);
  expect(await savedSongs(page)).toEqual(songs);
  const after = await read(page);
  expect(after.personal).toEqual(baseline.personal);
  expect(after.songbooks).toEqual(baseline.songbooks);
  await context.setOffline(false);
  const prod = await context.newPage();
  await prod.goto('/hobos-songbook/app/');
  await goSetlists(prod);
  await expect(prod.locator('#setlist-list .row-choice')).toHaveCount(0);
  await prod.close();
});

test('aborted create, rename, delete and read keep drafts and committed data; retry creates once', async ({page}) => {
  await page.goto(url);
  await goSetlists(page);
  await injectAbort(page, 'add');
  await chooseBook(page);
  await page.getByLabel('Navn', {exact: true}).fill('Behold utkast');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.getByRole('alert')).toContainText('Kunne ikke lagre');
  await expect(page.getByLabel('Navn', {exact: true})).toHaveValue('Behold utkast');
  expect((await read(page)).setlists).toEqual([]);
  await page.evaluate(() => window.restoreSetlistStorage());
  await page.getByRole('button', {name: 'Lagre', exact: true}).dblclick();
  await expect(page.locator('#setlist')).toBeVisible();
  await page.locator('#back').click();
  await expect(page.locator('#setlist-list .row-choice')).toHaveCount(1);
  const before = await stored(page);
  await injectAbort(page, 'put');
  await menu(page);
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Nytt navn');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.getByRole('alert')).toContainText('Kunne ikke lagre');
  await sessionClosed(page);
  expect(await stored(page)).toEqual(before);
  await page.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await page.evaluate(() => window.restoreSetlistStorage());
  await injectAbort(page, 'delete');
  await menu(page);
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  await page.getByRole('button', {name: 'Slett', exact: true}).click();
  await expect(page.getByRole('alert')).toContainText('Kunne ikke lagre');
  await sessionClosed(page);
  expect(await stored(page)).toEqual(before);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.restoreSetlistStorage());
  await injectAbort(page, 'getAll');
  await goSongs(page);
  await goSetlistsWithoutReady(page);
  await expect(page.locator('#retry-setlists')).toBeVisible();
  await expect(page.locator('#setlists-status')).not.toContainText('Ingen setlister');
  await page.evaluate(() => window.restoreSetlistStorage());
  await page.locator('#retry-setlists').click();
  await expect(page.locator('#add-setlist')).toBeEnabled();
  expect(await stored(page)).toEqual(before);
});
async function goSetlistsWithoutReady(page) {
  await openMenu(page);
  await page.getByRole('button', {name: 'Setlister', exact: true}).click();
}

for (const version of [1, 2])
  test(`v${version} upgrade preserves original, personal and songbook data`, async ({page}) => {
    await page.goto('/__test__/ready');
    const original = {
      id: 'stable',
      original: '\uFEFF{t: Behold}\r\nTekst\r\n',
      title: 'Behold',
      key: null,
      origin: {kind: 'local', filename: 'behold.cho', importedAt: '2026'},
      ...(version === 2 ? {songbookId: 'band'} : {}),
    };
    await page.evaluate(
      ({version, song}) =>
        new Promise(resolve => {
          const r = indexedDB.open('hobos-songbook-test', version);
          r.onupgradeneeded = () => {
            r.result.createObjectStore('songs', {keyPath: 'id'}).add(song);
            r.result
              .createObjectStore('personal', {keyPath: 'songId'})
              .add({songId: song.id, version: 3, chorus: {}, capo: 3});
            if (version === 2) r.result.createObjectStore('songbooks', {keyPath: 'id'}).add({id: 'band', name: 'Band'});
          };
          r.onsuccess = () => {
            r.result.close();
            resolve();
          };
        }),
      {version, song: original},
    );
    await page.goto(url);
    await goSetlists(page);
    await create(page, 'Ny');
    const state = await read(page);
    expect(state.version).toBe(5);
    expect(state.songs).toEqual([{...original, songbookId: version === 1 ? 'standard' : 'band'}]);
    expect(state.personal).toEqual([{songId: 'stable', version: 3, chorus: {}, capo: 3}]);
    expect(state.songbooks).toEqual([version === 1 ? {id: 'standard', name: 'Standard'} : {id: 'band', name: 'Band'}]);
  });

test('detail, settings return, keyboard and list position survive a real worker update', async ({page, request}) => {
  await page.goto(url);
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await goSetlists(page);
  for (let i = 0; i < 12; i++) await create(page, `Setliste ${i}`);
  await page.locator('#setlist-list .row-choice').last().scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => scrollY);
  await page.locator('#setlist-list .row-choice').last().click();
  await expect(page.locator('#page-title')).toHaveText('Setliste 0');
  await expect(page.locator('#setlist-items li')).toHaveCount(0);
  await expect(page.locator('#setlist-mode')).toHaveAccessibleName('Visning');
  await expect(page.locator('#back')).toHaveAccessibleName('Tilbake til Setlister');
  await openSettings(page);
  await closeSettings(page);
  await expect(page.locator('#setlist')).toBeVisible();
  await openMenu(page);
  await expect(page.getByRole('button', {name: 'Setlister', exact: true})).toBeFocused();
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration()).update();
  });
  await page.getByRole('button', {name: 'Oppdater nå', exact: true}).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#setlist')).toBeVisible();
  await expect(page.locator('#main-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#back').click();
  await expect(page.locator('#setlist-list .row-choice').last()).toBeFocused();
  expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThan(2);
  await page.reload();
  await expect(page.locator('#library')).toBeVisible();
  await goSetlists(page);
  await expect(page.locator('#setlist-list .row-choice')).toHaveCount(12);
});

test('320px, long names, last row, dialog and field context controls remain usable', async ({page}) => {
  await page.setViewportSize({width: 320, height: 650});
  await page.goto(url);
  await goSetlists(page);
  await create(page, 'Æøå ' + 'Veldiglangtord'.repeat(15));
  for (let i = 0; i < 8; i++) await create(page, `Liste ${i}`);
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({width, height: 800});
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    const last = await page.locator('#setlist-list .row-choice').last().boundingBox(),
      fab = await page.locator('#add-setlist').boundingBox();
    expect(last.y + last.height).toBeLessThanOrEqual(fab.y);
    const more = await page.locator('#setlist-list .row-menu').last().boundingBox();
    expect(more.width).toBeGreaterThanOrEqual(44);
    expect(more.height).toBeGreaterThanOrEqual(44);
  }
  await page.setViewportSize({width: 320, height: 350});
  await chooseBook(page);
  const box = await page.getByRole('dialog', {name: 'Ny setliste', exact: true}).boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(box.y + box.height).toBeLessThanOrEqual(350);
  await page.getByLabel('Navn', {exact: true}).fill('Utvalg');
  await page.getByLabel('Navn', {exact: true}).click({button: 'right'});
  await expect(page.getByRole('menuitem', {name: 'Merk alt', exact: true})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
});

for (const mode of ['oversikt', 'innstillinger'])
  test(`worker update preserves ${mode} and the return context`, async ({page, request}) => {
    await page.goto(url);
    await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
    await goSetlists(page);
    for (let i = 0; i < 9; i++) await create(page, `Liste ${i}`);
    await page.locator('#setlist-list .row-choice').last().scrollIntoViewIfNeeded();
    const y = await page.evaluate(() => scrollY);
    if (mode === 'innstillinger') {
      await page.locator('#setlist-list .row-choice').last().click();
      await openSettings(page);
    }
    await request.post('/__test__/update?channel=test');
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration()).update();
    });
    await page.getByRole('button', {name: 'Oppdater nå', exact: true}).click();
    await expect(page.locator('.build')).toContainText('ccccccc');
    if (mode === 'innstillinger') {
      await expect(page.locator('#settings')).toBeVisible();
      await closeSettings(page);
      await expect(page.locator('#setlist')).toBeVisible();
      await page.locator('#back').click();
    }
    await expect(page.locator('#setlists')).toBeVisible();
    await expect.poll(async () => Math.abs((await page.evaluate(() => scrollY)) - y)).toBeLessThan(2);
  });

test('unsaved names block update reload and pending save prevents cancel/double submission', async ({
  page,
  request,
}) => {
  await page.goto(url);
  await goSetlists(page);
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await chooseBook(page);
  await page.getByLabel('Navn', {exact: true}).fill('Behold navnet');
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration()).update();
  });
  await expect(page.locator('#apply-update')).toBeVisible();
  // Native modal protects the background. Invoke the actual update action to exercise its reload guard too.
  await page.evaluate(() => document.getElementById('apply-update').click());
  await expect(page.locator('#update-notice-text')).toContainText('ulagret setlistenavn');
  await expect(page.getByLabel('Navn', {exact: true})).toHaveValue('Behold navnet');
  await expect(page.locator('.build')).toContainText('bbbbbbb');
  await page.evaluate(() => {
    const d = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
      ...d,
      set(callback) {
        d.set.call(
          this,
          this.objectStoreNames.contains('setlists')
            ? event => {
                window.finishSetlistSave = () => callback.call(this, event);
              }
            : callback,
        );
      },
    });
  });
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.getByRole('button', {name: 'Lagre', exact: true})).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', {name: 'Ny setliste', exact: true})).toBeVisible();
  await page.evaluate(() => document.querySelector('.name-dialog [data-action=save]').click());
  await expect.poll(() => page.evaluate(() => typeof window.finishSetlistSave)).toBe('function');
  await expect(page.locator('#setlists')).toBeVisible();
  await page.evaluate(() => window.finishSetlistSave());
  await expect(page.locator('#setlist')).toBeVisible();
  await expect(page.locator('#setlist-title')).toBeFocused();
  await page.getByRole('button', {name: 'Oppdater nå', exact: true}).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#setlist')).toBeVisible();
  await page.locator('#back').click();
  await expect(page.locator('#setlist-list .row-choice')).toHaveText('Behold navnet0 sanger');
});

test('rename retains song references and unknown fields on the current stored record', async ({page}) => {
  await page.goto(url);
  await goSetlists(page);
  await create(page, 'Min liste');
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction('setlists', 'readwrite'),
            store = tx.objectStore('setlists'),
            get = store.getAll();
          // An older record has only song IDs.
          get.onsuccess = () => {
            const {items: _items, ...older} = get.result[0];
            store.put({...older, songIds: ['first', 'second'], futureField: {keep: true}});
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
  );
  await goSongs(page);
  await goSetlists(page);
  await expect(page.locator('#setlist-list .row-choice')).toHaveText('Min liste2 sanger');
  const before = await read(page);
  await menu(page);
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Nytt navn');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.locator('#setlist-list .row-choice')).toHaveText('Nytt navn2 sanger');
  expect((await read(page)).setlists).toEqual(before.setlists.map(item => ({...item, name: 'Nytt navn'})));
});

test('aborted v2 upgrade rolls back setlist store and retries without changing existing stores', async ({page}) => {
  await page.goto('/__test__/ready');
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const r = indexedDB.open('hobos-songbook-test', 2);
        r.onupgradeneeded = () => {
          r.result.createObjectStore('songs', {keyPath: 'id'});
          r.result.createObjectStore('personal', {keyPath: 'songId'});
          r.result.createObjectStore('songbooks', {keyPath: 'id'}).add({id: 'standard', name: 'Standard'});
        };
        r.onsuccess = () => {
          r.result.close();
          resolve();
        };
      }),
  );
  await page.addInitScript(() => {
    const create = IDBDatabase.prototype.createObjectStore;
    IDBDatabase.prototype.createObjectStore = function (...args) {
      const store = create.apply(this, args);
      if (args[0] === 'setlists') store.transaction.abort();
      return store;
    };
    window.restoreUpgrade = () => {
      IDBDatabase.prototype.createObjectStore = create;
    };
  });
  await page.goto(url);
  await expect(page.locator('#retry-storage')).toBeVisible();
  expect(await read(page)).toEqual({
    version: 2,
    songs: [],
    personal: [],
    songbooks: [{id: 'standard', name: 'Standard'}],
  });
  await page.evaluate(() => window.restoreUpgrade());
  await page.locator('#retry-storage').click();
  await expect(page.locator('#add-song')).toBeEnabled();
  await goSetlists(page);
  await create(page, 'Trygt nytt forsøk');
  expect((await read(page)).version).toBe(5);
});

test('a modal raw draft protects song work and Cancel permits navigation to Setlister', async ({page}) => {
  await page.goto(url);
  await importAndOpenSong(page, 'behold.txt', '{t: Sang}\nTekst');
  await page.locator('#edit-song').click();
  await page.getByRole('button', {name: 'Råtekst', exact: true}).click();
  await page.locator('#original-text').fill('{t: Ulagret}\nTekst');
  await expect(page.getByRole('dialog', {name: 'Råtekst', exact: true})).toBeVisible();
  expect((await savedSongs(page))[0].title).toBe('Sang');
  await page.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await goSetlistsWithoutReady(page);
  await expect(page.locator('#setlists')).toBeVisible();
  expect((await savedSongs(page))[0].title).toBe('Sang');
});

test('saving a new setlist opens its own ID directly and returns to its new row', async ({page, request}) => {
  await page.goto(url);
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await goSetlists(page);
  await create(page, 'Samme navn');
  const old = (await read(page)).setlists[0];
  await chooseBook(page);
  await page.getByLabel('Navn', {exact: true}).fill('Samme navn');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.locator('#setlist')).toBeVisible();
  await expect(page.locator('#setlist-title')).toBeFocused();
  await expect(page.locator('#page-title')).toHaveText('Samme navn');
  const saved = (await read(page)).setlists.find(item => item.id !== old.id);
  expect(saved.name).toBe('Samme navn');
  await openSettings(page);
  await closeSettings(page);
  await expect(page.locator('#setlist')).toBeVisible();
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration()).update();
  });
  await page.getByRole('button', {name: 'Oppdater nå', exact: true}).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#setlist')).toBeVisible();
  await page.locator('#back').click();
  await expect(page.locator('#setlist-list .row-choice').first()).toBeFocused();
  await expect(page.locator('#setlist-list .row-choice').first()).toHaveAttribute('data-setlist-id', saved.id);
  await expect(page.locator('#setlist-list .row-choice').last()).toHaveAttribute('data-setlist-id', old.id);
});

/**
 * A store of the previous schema version (v4), as the app left it, with the given records. A song or
 * setlist stored before files belonged to a songbook has no `songbookId`.
 */
async function seedPrevious(page, {songs = [], songbooks = [], setlists = []}) {
  await page.goto('/__test__/ready');
  await page.evaluate(
    ({songs, songbooks, setlists}) =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('hobos-songbook-test', 4);
        r.onupgradeneeded = () => {
          const db = r.result,
            add = (name, keyPath, values) => {
              const store = db.createObjectStore(name, {keyPath});
              for (const value of values) store.add(value);
            };
          add('songs', 'id', songs);
          add('personal', 'songId', []);
          add('songbooks', 'id', songbooks);
          add('setlists', 'id', setlists);
          add('sync', 'id', []);
        };
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          r.result.close();
          resolve();
        };
      }),
    {songs, songbooks, setlists},
  );
}

test('#180 6: a v4 setlist without a songbook upgrades atomically, preserves every stored field and remains stable offline', async ({
  page,
  context,
}) => {
  const legacy = {id: 'stable-list', name: 'Behold meg', createdAt: 1, songIds: [], future: {keep: true}};
  await seedPrevious(page, {songbooks: [{id: 'standard', name: 'Standard'}], setlists: [legacy]});
  await page.goto(url);
  await goSetlists(page);
  await expect(page.locator('#setlist-list .row-choice')).toHaveCount(1);
  const state = await read(page);
  expect(state).toEqual({
    version: 5,
    sync: [],
    songs: [],
    personal: [],
    songbooks: [{id: 'standard', name: 'Standard'}],
    setlists: [{...legacy, songbookId: 'standard'}],
  });
  await page.locator('#setlist-songbook-filter').click();
  await page.getByRole('option', {name: 'Standard', exact: true}).click();
  await expect(page.locator('#setlist-list .row-choice')).toHaveText('Behold meg0 sanger');
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await page.reload();
  await goSetlists(page);
  await expect(page.locator('#setlist-songbook-filter')).toHaveText('Standard');
  expect(await read(page)).toEqual(state);
  await context.setOffline(true);
  await page.reload();
  await goSetlists(page);
  await expect(page.locator('#setlist-songbook-filter')).toHaveText('Standard');
  await page.locator('#setlist-list .row-choice').click();
  await expect(page.locator('#page-title')).toHaveText('Behold meg');
  expect((await read(page)).setlists).toEqual(state.setlists);
});

test('#180 6: an aborted upgrade rolls back setlist changes; retry migrates once', async ({page}) => {
  const legacy = {id: 'stable-list', name: 'Behold meg', createdAt: 1, songIds: [], future: {keep: true}};
  await seedPrevious(page, {songbooks: [{id: 'standard', name: 'Standard'}], setlists: [legacy]});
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
  await expect(page.locator('#retry-storage')).toBeVisible();
  expect(await read(page)).toEqual({
    version: 4,
    songs: [],
    personal: [],
    songbooks: [{id: 'standard', name: 'Standard'}],
    setlists: [legacy],
    sync: [],
  });
  await page.evaluate(() => window.restoreMigration());
  await page.locator('#retry-storage').click();
  await expect(page.locator('#add-song')).toBeEnabled();
  const state = await read(page);
  expect(state.version).toBe(5);
  expect(state.setlists).toEqual([{...legacy, songbookId: 'standard'}]);
  expect(state.songbooks).toEqual([{id: 'standard', name: 'Standard'}]);
});

test('#127: setlists belong to one songbook, share the D09 filter and follow a deleted book', async ({page}) => {
  const old = {id: 'old', name: 'Gammel', createdAt: 1, songIds: [], future: {keep: true}};
  await seedPrevious(page, {
    songbooks: [
      {id: 'standard', name: 'Standard'},
      {id: 'band', name: 'Turné'},
    ],
    setlists: [old],
  });
  await page.goto(url);
  await goSetlists(page);
  const rows = page.locator('#setlist-list .row-choice'),
    filter = page.locator('#setlist-songbook-filter');
  // F38 (#180 6): a setlist stored before setlists belonged to a songbook is in Standard after the
  // upgrade, also as stored, as a song without one; at Alle the row shows its songbook.
  await expect(filter).toHaveText('Alle');
  await expect(rows).toHaveText(['GammelStandard0 sanger']);
  expect((await read(page)).setlists).toEqual([{...old, songbookId: 'standard'}]);
  // F35: at Alle a book must be chosen before Fortsett.
  await page.locator('#add-setlist').click();
  const step = page.getByRole('dialog', {name: 'Opprett i sangbok', exact: true});
  await expect(step.getByRole('button', {name: 'Fortsett', exact: true})).toBeDisabled();
  await step.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(step).toHaveCount(0);
  expect((await read(page)).setlists).toHaveLength(1);
  await create(page, 'Konsert', 'Turné');
  expect((await read(page)).setlists.find(item => item.name === 'Konsert').songbookId).toBe('band');
  // The filter follows the chosen book, and Sanger shares the stored choice.
  await expect(filter).toHaveText('Turné');
  await expect(rows).toHaveText(['Konsert0 sanger']);
  await goSongs(page);
  await expect(page.locator('#songbook-filter')).toHaveText('Turné');
  await goSetlists(page);
  // With a book chosen it is preselected.
  await page.locator('#add-setlist').click();
  await expect(step.getByRole('button', {name: 'Sangbok: Turné'})).toBeVisible();
  await expect(step.getByRole('button', {name: 'Fortsett', exact: true})).toBeEnabled();
  await page.keyboard.press('Escape');
  // Endre info changes only the name.
  await menu(page);
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Konsert 2');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.getByRole('dialog', {name: 'Rediger setliste', exact: true})).toHaveCount(0);
  expect((await read(page)).setlists.find(item => item.id !== 'old')).toMatchObject({
    name: 'Konsert 2',
    songbookId: 'band',
  });
  // A book without setlists shows an empty state.
  await filter.click();
  await page.getByRole('option', {name: 'Standard', exact: true}).click();
  await expect(rows).toHaveText(['Gammel0 sanger']);
  await menu(page);
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  await page.getByRole('button', {name: 'Slett', exact: true}).click();
  await expect(rows).toHaveCount(0);
  await expect(page.locator('#setlists-status')).toHaveText(
    'Ingen setlister i Standard. Velg en annen sangbok, eller bruk plussknappen for å opprette en setliste.',
  );
  // F37: a book with only setlists is not empty; its setlists follow to the target.
  await openMenu(page);
  await page.getByRole('button', {name: 'Sangbøker', exact: true}).click();
  await page.locator('#songbook-menu-band').click();
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  const remove = page.getByRole('dialog', {name: 'Slett sangbok', exact: true});
  await expect(remove).toContainText('overfør 1 setliste til en annen sangbok');
  await expect(remove.getByRole('button', {name: 'Slett', exact: true})).toBeDisabled();
  await remove.getByRole('button', {name: /^Sangbok:/}).click();
  await page.getByRole('option', {name: 'Standard', exact: true}).click();
  await remove.getByRole('button', {name: 'Slett', exact: true}).click();
  await expect(remove).toHaveCount(0);
  const after = await read(page);
  expect(after.songbooks.map(book => book.id)).toEqual(['standard']);
  expect(after.setlists.map(item => [item.name, item.songbookId])).toEqual([['Konsert 2', 'standard']]);
  await goSetlists(page);
  await expect(filter).toHaveText('Standard');
  await expect(rows).toHaveText(['Konsert 20 sanger']);
});

/** Writes songbooks and setlists directly, then reloads the app. */
async function seedLists(page, books, lists, removeBooks = []) {
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await page.evaluate(
    ({books, lists, removeBooks}) =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction(['songbooks', 'setlists'], 'readwrite');
          for (const book of books) tx.objectStore('songbooks').put(book);
          for (const id of removeBooks) tx.objectStore('songbooks').delete(id);
          for (const list of lists) tx.objectStore('setlists').put(list);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    {books, lists, removeBooks},
  );
  await page.reload();
  await expect(page.locator('#add-song')).toBeEnabled();
}
const list = (id, name, createdAt, songbookId) => ({id, name, createdAt, songIds: [], songbookId});
async function pickFilter(page, book) {
  await page.locator('#setlist-songbook-filter').click();
  await page.getByRole('option', {name: book, exact: true}).click();
}

test('deleting under a book filter focuses the next visible row', async ({page}) => {
  await seedLists(
    page,
    [{id: 'band', name: 'Band'}],
    [
      list('a', 'A', 40, 'standard'),
      list('b', 'B', 30, 'band'),
      list('c', 'C', 20, 'band'),
      list('d', 'D', 10, 'band'),
    ],
  );
  await goSetlists(page);
  await pickFilter(page, 'Band');
  for (const [id, remaining] of [
    ['b', 2],
    ['d', 1],
  ]) {
    await page.locator(`#setlist-menu-${id}`).click();
    await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
    await page.getByRole('button', {name: 'Slett', exact: true}).click();
    await expect(page.locator('#setlist-list .row-choice')).toHaveCount(remaining);
    await expect(page.locator('#setlist-c')).toBeFocused();
  }
});

test('a read error stays visible when the book filter changes elsewhere', async ({page}) => {
  await seedLists(page, [{id: 'band', name: 'Band'}], [list('a', 'A', 1, 'standard')]);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      const request = original.apply(this, args);
      // #180 8: the setlists are read with the songs in the library's one read, without writing.
      if (this.name === 'setlists' && this.transaction.mode === 'readonly') this.transaction.abort();
      return request;
    };
  });
  await openMenu(page);
  await page.getByRole('button', {name: 'Setlister', exact: true}).click();
  await expect(page.locator('#retry-setlists')).toBeVisible();
  await expect(page.locator('#setlist-songbook-filter')).toBeDisabled();
  const message = await page.locator('#setlists-status').textContent();
  expect(message).toContain('Kunne ikke lese sanglisten');
  // #180 8: Sanger reads the same library, so its filter is closed and it shows the error too, as for
  // a song; the overview keeps the error when it is drawn again.
  await expect(page.locator('#songbook-filter')).toBeDisabled();
  await openMenu(page);
  await page.getByRole('button', {name: 'Sanger', exact: true}).click();
  await expect(page.locator('#retry-storage')).toBeVisible();
  await openMenu(page);
  await page.getByRole('button', {name: 'Setlister', exact: true}).click();
  await expect(page.locator('#setlists-status')).toHaveText(message);
  await expect(page.locator('#retry-setlists')).toBeVisible();
});

test('a book removed before the name is saved reopens the book choice and keeps the name', async ({page}) => {
  await seedLists(page, [{id: 'band', name: 'Band'}], []);
  await goSetlists(page);
  await chooseBook(page, 'Band');
  await page.getByLabel('Navn', {exact: true}).fill('Behold navnet');
  await page.evaluate(
    () =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const tx = request.result.transaction('songbooks', 'readwrite');
          tx.objectStore('songbooks').delete('band');
          tx.oncomplete = () => {
            request.result.close();
            resolve();
          };
        };
      }),
  );
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const recovery = page.getByRole('dialog', {name: 'Velg sangbok', exact: true});
  await expect(recovery).toBeVisible();
  await expect(page.getByLabel('Navn', {exact: true})).toHaveValue('Behold navnet');
  // Cancelling the choice leaves the name dialog with the error and nothing saved.
  await recovery.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(page.getByRole('dialog', {name: 'Ny setliste', exact: true}).getByRole('alert')).toContainText(
    'Sangboken finnes ikke lenger',
  );
  expect((await read(page)).setlists).toEqual([]);
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await recovery.getByRole('button', {name: 'Fortsett', exact: true}).click();
  await expect(page.locator('#setlist')).toBeVisible();
  const saved = (await read(page)).setlists;
  expect(saved.map(item => [item.name, item.songbookId])).toEqual([['Behold navnet', 'standard']]);
});

test('Ny sangbok in the book choice creates the setlist in the new book', async ({page}) => {
  await seedLists(page, [{id: 'band', name: 'Band'}], []);
  await goSetlists(page);
  await page.locator('#add-setlist').click();
  const step = page.getByRole('dialog', {name: 'Opprett i sangbok', exact: true});
  await step.getByRole('button', {name: /^Sangbok:/}).click();
  await page.getByRole('button', {name: 'Ny sangbok', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Nybok');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(step.getByRole('button', {name: 'Sangbok: Nybok'})).toBeVisible();
  await step.getByRole('button', {name: 'Fortsett', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Liste');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.locator('#setlist')).toBeVisible();
  const data = await read(page),
    book = data.songbooks.find(item => item.name === 'Nybok');
  expect(data.setlists.map(item => [item.name, item.songbookId])).toEqual([['Liste', book.id]]);
  await page.locator('#back').click();
  await expect(page.locator('#setlist-songbook-filter')).toHaveText('Nybok');
  await expect(page.locator('#setlist-list .row-choice')).toHaveText(['Liste0 sanger']);
});

/** Songs in two books, written directly like the other seeded tests. */
const seededSong = (id, title, songbookId, key) => ({
  id,
  songbookId,
  title,
  key,
  original: `{title: ${title}}\n${key ? `{key: ${key}}\n` : ''}[${key ?? 'C'}]Ord\n`,
  origin: {kind: 'local', filename: `${id}.cho`, importedAt: '2026-01-01'},
});
async function seedSongs(page, songs, books, personal = []) {
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await page.evaluate(
    ({songs, books, personal}) =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction(['songs', 'songbooks', 'personal'], 'readwrite');
          for (const book of books) tx.objectStore('songbooks').put(book);
          for (const item of songs) tx.objectStore('songs').put(item);
          for (const state of personal) tx.objectStore('personal').put(state);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    {songs, books, personal},
  );
  await page.reload();
  await expect(page.locator('#add-song')).toBeEnabled();
}

/** H01 → Sanger opens the full-screen Legg til sanger. */
async function openAddSongs(page) {
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Sanger', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Legg til sanger', exact: true});
  await expect(dialog).toBeVisible();
  return dialog;
}
/** The dialog's filter opens the ordinary D09 picker on top of it. */
async function pickBook(page, dialog, from, to) {
  await dialog.getByRole('button', {name: `Sangbok: ${from}`, exact: true}).click();
  const picker = page.getByRole('dialog', {name: 'Sangbok', exact: true});
  await picker.getByRole('option', {name: to, exact: true}).click();
  await expect(picker).toHaveCount(0);
  await expect(dialog.getByRole('button', {name: `Sangbok: ${to}`, exact: true})).toBeVisible();
}

test('#120: Visning and Rediger, and Legg til sanger adds chosen songs in the order they were chosen', async ({
  page,
  request,
}) => {
  await seedSongs(
    page,
    [
      seededSong('ola', 'Ola', 'standard', 'G'),
      seededSong('bronco', 'Bronco Billy', 'band', 'D'),
      seededSong('dust', 'Dust in the Corner', 'band', null),
      seededSong('hold', 'Hold On', 'standard', 'Am'),
    ],
    [{id: 'band', name: 'Band'}],
  );
  await goSetlists(page);
  await chooseBook(page, 'Standard');
  await page.getByLabel('Navn', {exact: true}).fill('Konsert');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  // F02: a new, empty setlist opens in Rediger, with its name in the header.
  const mode = page.locator('#setlist-mode'),
    add = page.locator('#add-setlist-item'),
    rows = page.locator('#setlist-items .row-title');
  await expect(page.locator('#page-title')).toHaveText('Konsert');
  await expect(mode).toHaveAccessibleName('Visning');
  await expect(add).toBeVisible();
  // F02: an existing setlist that is still empty also opens in Rediger.
  await page.locator('#back').click();
  const filter = page.locator('#setlist-songbook-filter');
  await filter.click();
  await page.getByRole('option', {name: 'Alle', exact: true}).click();
  await expect(filter).toHaveAccessibleName('Sangbok: Alle');
  await page.locator('#setlist-list .row-choice').click();
  await expect(page.locator('#page-title')).toHaveText('Konsert');
  await expect(mode).toHaveAccessibleName('Visning');
  await expect(add).toBeVisible();
  await expect(page.locator('#setlist-status')).toHaveText(
    'Setlisten er tom. Bruk plussknappen for å legge til sanger.',
  );
  // F07: H01 opens H04 with the three element types.
  await add.click();
  await expect(page.getByRole('menuitem')).toHaveText([/Sanger$/, /Pause$/, /Påminnelse$/]);
  await page.keyboard.press('Escape');
  let dialog = await openAddSongs(page);
  const choices = dialog.getByRole('listbox', {name: 'Sanger'}).getByRole('option');
  // F13: the filter starts on the setlist's own book, not on the stored Alle.
  await expect(dialog.getByRole('button', {name: 'Sangbok: Standard', exact: true})).toBeFocused();
  await expect(choices).toHaveText(['Hold On', 'Ola']);
  const confirm = dialog.getByRole('button', {name: 'Legg til', exact: true});
  await expect(confirm).toBeDisabled();
  // F15/F16: choices are kept across book changes, and the order chosen is remembered.
  await choices.filter({hasText: 'Hold On'}).click();
  await pickBook(page, dialog, 'Standard', 'Alle');
  // F14: at Alle the book stands under the title.
  await expect(choices).toHaveText(['Bronco BillyBand', 'Dust in the CornerBand', 'Hold OnStandard', 'OlaStandard']);
  await expect(choices.filter({hasText: 'Hold On'})).toHaveAttribute('aria-selected', 'true');
  await pickBook(page, dialog, 'Alle', 'Band');
  await expect(choices).toHaveText(['Bronco Billy', 'Dust in the Corner']);
  await choices.filter({hasText: 'Dust'}).click();
  await choices.filter({hasText: 'Bronco'}).click();
  await choices.filter({hasText: 'Bronco'}).click();
  await choices.filter({hasText: 'Bronco'}).click();
  await expect(choices.filter({hasText: 'Dust'})).toHaveAttribute('aria-selected', 'true');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(rows).toHaveText(['Hold On', 'Dust in the Corner', 'Bronco Billy']);
  const saved = (await read(page)).setlists[0];
  expect(saved.items.map(({type, songId, title, key}) => ({type, songId, title, key}))).toEqual([
    {type: 'song', songId: 'hold', title: 'Hold On', key: 'Am'},
    {type: 'song', songId: 'dust', title: 'Dust in the Corner', key: null},
    {type: 'song', songId: 'bronco', title: 'Bronco Billy', key: 'D'},
  ]);
  expect(saved.songIds).toBeUndefined();
  // F13: the dialog starts on the setlist's book again; Avbryt adds nothing.
  dialog = await openAddSongs(page);
  await expect(dialog.getByRole('button', {name: 'Sangbok: Standard', exact: true})).toBeVisible();
  // F14: songs already in the setlist are not offered again.
  await expect(choices).toHaveText(['Ola']);
  await choices.first().click();
  await dialog.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(rows).toHaveCount(3);
  // An app update keeps the setlist open in Rediger with its saved songs.
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration()).update();
  });
  await page.getByRole('button', {name: 'Oppdater nå', exact: true}).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#page-title')).toHaveText('Konsert');
  await expect(mode).toHaveAccessibleName('Visning');
  await expect(add).toBeVisible();
  await expect(rows).toHaveText(['Hold On', 'Dust in the Corner', 'Bronco Billy']);
  // F03/F04: rows are not buttons in Rediger, and Visning has no plus button.
  await expect(page.locator('#setlist-items button.row-choice')).toHaveCount(0);
  await mode.click();
  await expect(mode).toHaveAccessibleName('Rediger');
  await expect(add).toBeHidden();
  await expect(rows).toHaveText(['Hold On', 'Dust in the Corner', 'Bronco Billy']);
  // The dialog's book choice never changed the stored filter.
  await page.locator('#back').click();
  await expect(page.locator('#page-title')).toHaveText('Setlister');
  await expect(filter).toHaveAccessibleName('Sangbok: Alle');
  await expect(page.locator('#setlist-list .row-choice')).toHaveText(['KonsertStandard3 sanger']);
  // Saved at once: survives a reload, and a setlist with songs opens in Visning.
  await page.reload();
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice').click();
  await expect(mode).toHaveAccessibleName('Rediger');
  await expect(add).toBeHidden();
  await expect(rows).toHaveText(['Hold On', 'Dust in the Corner', 'Bronco Billy']);
});

test('#133: song rows show the same details as Sanger, and Fjern in Rediger removes only the row', async ({page}) => {
  const songs = [
    seededSong('ola', 'Ola', 'standard', 'G'),
    seededSong('hold', 'Hold On', 'standard', 'Am'),
    seededSong('dust', 'Dust in the Corner', 'standard', null),
  ];
  await seedSongs(
    page,
    songs,
    [],
    [
      {songId: 'hold', version: 3, chorus: {}, capo: 2, tuning: 'Drop D'},
      {songId: 'ola', version: 3, chorus: {}, capo: 0},
    ],
  );
  const library = await page.locator('#song-list .row-choice').allTextContents();
  await goSetlists(page);
  await chooseBook(page, 'Standard');
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const dialog = await openAddSongs(page);
  const choices = dialog.getByRole('listbox', {name: 'Sanger'}).getByRole('option');
  for (const title of ['Ola', 'Hold On', 'Dust in the Corner']) await choices.filter({hasText: title}).click();
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  // F08: title, then key, capo/grip, tuning only when it differs from standard, and time.
  const rows = page.locator('#setlist-items .list-row');
  await expect(rows.locator('.row-title')).toHaveText(['Ola', 'Hold On', 'Dust in the Corner']);
  await expect(rows.nth(0).locator('.row-metadata span')).toHaveText(['G', '4/4']);
  await expect(rows.nth(1).locator('.row-metadata span')).toHaveText(['Am', 'Capo 2: Gm', 'Stemming: Drop D', '4/4']);
  await expect(rows.nth(2).locator('.row-metadata span')).toHaveText(['4/4']);
  // The same text as the rows in Sanger.
  expect(library.toSorted()).toEqual((await rows.locator('.row-text').allTextContents()).toSorted());
  // F04: Rediger has an H04 row menu on every row.
  await expect(rows.locator('.row-menu')).toHaveCount(3);
  await page.locator('#setlist-item-menu-' + (await rows.nth(1).getAttribute('data-item-id'))).click();
  await expect(page.getByRole('menuitem')).toHaveText([/Fjern$/]);
  await page.getByRole('menuitem', {name: 'Fjern', exact: true}).click();
  await expect(rows.locator('.row-title')).toHaveText(['Ola', 'Dust in the Corner']);
  // Focus moves to the row that took its place.
  await expect(rows.nth(1).locator('.row-menu')).toBeFocused();
  const stored = await read(page);
  expect(stored.setlists[0].items.map(item => item.songId)).toEqual(['ola', 'dust']);
  // F10: the song, its file and its personal layer are untouched.
  expect(stored.songs.map(song => song.id).toSorted()).toEqual(['dust', 'hold', 'ola']);
  expect(stored.personal.find(state => state.songId === 'hold')).toMatchObject({capo: 2, tuning: 'Drop D'});
  // F03: Visning has no row menu or drag handle; the rows themselves open the element.
  await page.locator('#setlist-mode').click();
  await expect(page.locator('#setlist-mode')).toHaveAccessibleName('Rediger');
  await expect(rows.locator('.row-menu, .row-handle')).toHaveCount(0);
  await expect(page.locator('#setlist-items button')).toHaveCount(await rows.count());
  // The overview's song count follows Fjern.
  await page.locator('#back').click();
  await expect(page.locator('#setlist-list .row-choice')).toHaveText(['Øving2 sanger']);
  // The removed song is offered again, and the last row can be removed too.
  await page.locator('#setlist-list .row-choice').click();
  await page.locator('#setlist-mode').click();
  await page.locator('#setlist-items .row-menu').nth(1).click();
  await page.getByRole('menuitem', {name: 'Fjern', exact: true}).click();
  await expect(rows.locator('.row-title')).toHaveText(['Ola']);
  await expect(rows.nth(0).locator('.row-menu')).toBeFocused();
  await rows.nth(0).locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Fjern', exact: true}).click();
  await expect(rows).toHaveCount(0);
  await expect(page.locator('#add-setlist-item')).toBeFocused();
  await expect(page.locator('#setlist-status')).toHaveText(
    'Setlisten er tom. Bruk plussknappen for å legge til sanger.',
  );
  const again = await openAddSongs(page);
  await expect(again.getByRole('listbox', {name: 'Sanger'}).getByRole('option')).toHaveText([
    'Dust in the Corner',
    'Hold On',
    'Ola',
  ]);
  await again.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await page.locator('#back').click();
  await expect(page.locator('#setlist-list .row-choice')).toHaveText(['Øving0 sanger']);
});

for (const width of [390, 1024])
  test(`#120: Legg til sanger fills the screen and keeps its size with a real library at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({width, height: 800});
    const books = [
      {id: 'band', name: 'Band'},
      {id: 'jul', name: 'Julekonsert med et ganske langt navn'},
    ];
    const songs = Array.from({length: 45}, (_, index) =>
      seededSong(
        `song-${index}`,
        `Sang ${String(index + 1).padStart(2, '0')}${index % 7 ? '' : ' med en lang tittel som må brytes på smal skjerm'}`,
        ['standard', 'band', 'jul'][index % 3],
        'G',
      ),
    );
    await seedSongs(page, songs, books);
    await goSetlists(page);
    await chooseBook(page, 'Band');
    await page.getByLabel('Navn', {exact: true}).fill('Sommerturné med et langt navn i toppfeltet');
    await page.getByRole('button', {name: 'Lagre', exact: true}).click();
    await expect(page.locator('#page-title')).toHaveText('Sommerturné med et langt navn i toppfeltet');
    // The name stays on one line and uses the space up to the centered Visning.
    const title = await page.locator('#page-title').boundingBox(),
      header = await page.locator('.topbar').boundingBox(),
      center = await page.locator('#header-actions').boundingBox(),
      mode = await page.locator('#setlist-mode').boundingBox();
    expect(title.y + title.height).toBeLessThanOrEqual(header.y + header.height);
    expect(title.height).toBeLessThan(32);
    expect(center.x - (title.x + title.width)).toBeLessThanOrEqual(8);
    expect(mode.x + mode.width / 2).toBeCloseTo(header.x + header.width / 2, -1);
    expect(await page.locator('#page-title').evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const dialog = await openAddSongs(page);
    const list = dialog.getByRole('listbox', {name: 'Sanger'});
    const geometry = () =>
      dialog.evaluate(box => {
        const rect = element => element.getBoundingClientRect().toJSON();
        const scrollers = [box, ...box.querySelectorAll('*')].filter(
          element =>
            element.scrollHeight > element.clientHeight + 1 &&
            ['auto', 'scroll'].includes(getComputedStyle(element).overflowY),
        );
        return {
          box: rect(box),
          filter: rect(box.querySelector('.add-songs-filter')),
          list: rect(box.querySelector('[role=listbox]')),
          footer: rect(box.querySelector('.dialog-footer')),
          scrollers: scrollers.map(element => element.getAttribute('role') ?? element.className),
          scrollbar: getComputedStyle(box.querySelector('[role=listbox]')).scrollbarWidth,
        };
      });
    const before = await geometry();
    expect(before.box).toMatchObject({x: 0, y: 0, width, height: 800});
    // Only the song list scrolls, below the filter section with room between them, above the footer.
    expect(before.scrollers).toEqual(['listbox']);
    expect(before.list.y).toBeGreaterThanOrEqual(before.filter.y + before.filter.height + 8);
    expect(before.list.y + before.list.height).toBeLessThanOrEqual(before.footer.y);
    expect(before.footer.y + before.footer.height).toBeCloseTo(800, 0);
    expect(before.scrollbar).toBe('thin');
    const row = await list.getByRole('option').first().boundingBox();
    expect(row.height).toBeGreaterThanOrEqual(44);
    expect(row.height).toBeLessThan(52);
    for (const [from, to] of [
      ['Band', 'Alle'],
      ['Alle', 'Julekonsert med et ganske langt navn'],
      ['Julekonsert med et ganske langt navn', 'Standard'],
    ]) {
      await pickBook(page, dialog, from, to);
      expect(await geometry()).toEqual(before);
    }
    await list.getByRole('option').last().scrollIntoViewIfNeeded();
    await list.getByRole('option').last().click();
    await expect(dialog.getByRole('button', {name: 'Legg til', exact: true})).toBeEnabled();
  });

test('#121: Pause and Påminnelse are added last, shown muted with their icon, and changed with Endre', async ({
  page,
}) => {
  await seedSongs(page, [seededSong('ola', 'Ola', 'standard', 'G')], []);
  await goSetlists(page);
  await chooseBook(page, 'Standard');
  await page.getByLabel('Navn', {exact: true}).fill('Konsert');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const songs = await openAddSongs(page);
  await songs.getByRole('option', {name: 'Ola'}).click();
  await songs.getByRole('button', {name: 'Legg til', exact: true}).click();
  const rows = page.locator('#setlist-items .list-row');

  // F18: a pause without a duration, then one with 15 minutes set with the Capo control.
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
  let dialog = page.getByRole('dialog', {name: 'Pause', exact: true});
  await expect(dialog.locator('.control-heading')).toHaveText('Pause');
  const minutes = dialog.getByRole('spinbutton', {name: 'Varighet i minutter'});
  await expect(minutes).toBeFocused();
  await expect(minutes).toHaveText('0');
  await expect(minutes).toHaveAttribute('aria-valuetext', 'Ingen varighet');
  await expect(dialog.getByRole('button', {name: 'Reduser varighet i minutter'})).toBeDisabled();
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#add-setlist-item')).toBeFocused();

  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
  dialog = page.getByRole('dialog', {name: 'Pause', exact: true});
  for (let n = 0; n < 14; n++) await minutes.press('ArrowUp');
  await dialog.getByRole('button', {name: 'Øk varighet i minutter'}).click();
  await expect(minutes).toHaveText('15');
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();

  // F19: a reminder needs text; Avbryt adds nothing.
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Påminnelse', exact: true}).click();
  dialog = page.getByRole('dialog', {name: 'Påminnelse', exact: true});
  const text = dialog.getByLabel('Tekst', {exact: true});
  await expect(text).toBeFocused();
  const addButton = dialog.getByRole('button', {name: 'Legg til', exact: true});
  await expect(addButton).toBeDisabled();
  await text.fill('   ');
  await expect(addButton).toBeDisabled();
  await dialog.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(rows).toHaveCount(3);
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Påminnelse', exact: true}).click();
  await text.fill('Bytt til capo 3');
  await text.press('Enter');
  await expect(dialog).toHaveCount(0);

  // F09: icon and text, muted and distinct from song rows.
  await expect(rows.locator('.row-title')).toHaveText(['Ola', 'Pause', 'Pause · 15 min', 'Bytt til capo 3']);
  await expect(rows.locator('.row-choice > svg.icon')).toHaveCount(3);
  await expect(rows.nth(0)).not.toHaveClass(/note-row/);
  const color = row => row.locator('.row-title').evaluate(node => getComputedStyle(node).color);
  expect(await color(rows.nth(1))).not.toBe(await color(rows.nth(0)));
  expect(await color(rows.nth(3))).toBe(await color(rows.nth(1)));

  // F10/F20: Endre opens the same dialog with the current values and Lagre.
  await rows.nth(2).locator('.row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText([/Endre$/, /Fjern$/]);
  await page.getByRole('menuitem', {name: 'Endre', exact: true}).click();
  dialog = page.getByRole('dialog', {name: 'Pause', exact: true});
  await expect(minutes).toHaveText('15');
  await minutes.press('ArrowDown');
  await dialog.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(rows.nth(2).locator('.row-title')).toHaveText('Pause · 14 min');
  await expect(rows.nth(2).locator('.row-menu')).toBeFocused();

  await rows.nth(3).locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Endre', exact: true}).click();
  dialog = page.getByRole('dialog', {name: 'Påminnelse', exact: true});
  await expect(text).toHaveValue('Bytt til capo 3');
  await text.fill('');
  await expect(dialog.getByRole('button', {name: 'Lagre', exact: true})).toBeDisabled();
  await text.fill('Stem gitaren');
  await dialog.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(rows.locator('.row-title')).toHaveText(['Ola', 'Pause', 'Pause · 14 min', 'Stem gitaren']);

  // Song rows keep only Fjern, and Fjern removes a pause.
  await rows.nth(0).locator('.row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText([/Fjern$/]);
  await page.keyboard.press('Escape');
  await rows.nth(1).locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Fjern', exact: true}).click();
  await expect(rows.locator('.row-title')).toHaveText(['Ola', 'Pause · 14 min', 'Stem gitaren']);

  const stored = await read(page);
  expect(stored.setlists[0].items.map(({id, ...item}) => item)).toEqual([
    {type: 'song', songId: 'ola', title: 'Ola', key: 'G'},
    {type: 'pause', minutes: 14},
    {type: 'reminder', text: 'Stem gitaren'},
  ]);
  // Visning shows the rows without menus, and the overview counts only songs.
  await page.locator('#setlist-mode').click();
  await expect(rows.locator('.row-menu')).toHaveCount(0);
  await expect(rows.locator('.row-title')).toHaveText(['Ola', 'Pause · 14 min', 'Stem gitaren']);
  await page.locator('#back').click();
  await expect(page.locator('#setlist-list .row-choice')).toHaveText(['Konsert1 sang']);
});

test('#122: rows move with the drag handle, with the keyboard and with automatic scrolling', async ({page}) => {
  await page.setViewportSize({width: 400, height: 640});
  const reminders = Array.from({length: 20}, (_, n) => ({id: `r${n + 1}`, type: 'reminder', text: `Punkt ${n + 1}`}));
  await seedLists(page, [], [{id: 'kveld', name: 'Kveld', createdAt: 1, songbookId: 'standard', items: reminders}]);
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice').first().click();
  const rows = page.locator('#setlist-items .list-row'),
    handles = page.locator('#setlist-items .row-handle');
  const titles = () => rows.locator('.row-title').allTextContents();
  const stored = async () => (await read(page)).setlists[0].items.map(item => item.text);

  // F03/F04: no handle in Visning; in Rediger every row has one at the far left.
  await expect(rows).toHaveCount(20);
  await expect(handles).toHaveCount(0);
  await page.locator('#setlist-mode').click();
  await expect(handles).toHaveCount(20);
  const first = rows.first();
  expect(await first.evaluate(row => row.firstElementChild?.className)).toBe('row-handle');
  await expect(handles.first()).toHaveAccessibleName('Flytt Punkt 1, plass 1 av 20');
  // F21: the handle takes touch itself; the rest of the row scrolls as usual.
  expect(await handles.first().evaluate(node => getComputedStyle(node).touchAction)).toBe('none');
  expect(await first.locator('.row-choice').evaluate(node => getComputedStyle(node).touchAction)).toBe('auto');

  // F21: dragging starts at once; the row is lifted and the others make room while dragging.
  const box = await handles.first().boundingBox(),
    height = (await first.boundingBox()).height;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + height * 2.3, {steps: 8});
  await expect(first).toHaveClass(/row-dragging/);
  await expect(rows.nth(2)).toHaveCSS('transform', /matrix\(1, 0, 0, 1, 0, -\d/);
  await page.mouse.up();
  await expect(rows.locator('.row-dragging')).toHaveCount(0);
  await expect.poll(stored).toEqual(['Punkt 2', 'Punkt 3', 'Punkt 1', ...reminders.slice(3).map(item => item.text)]);
  expect((await titles()).slice(0, 3)).toEqual(['Punkt 2', 'Punkt 3', 'Punkt 1']);

  // F22: arrow keys on a focused handle move the row one place and keep focus on its handle.
  const handle = page.locator('#setlist-item-handle-r1');
  await handle.focus();
  await handle.press('ArrowUp');
  await expect.poll(async () => (await titles()).slice(0, 3)).toEqual(['Punkt 2', 'Punkt 1', 'Punkt 3']);
  await expect(handle).toBeFocused();
  await expect(handle).toHaveAccessibleName('Flytt Punkt 1, plass 2 av 20');
  await handle.press('ArrowUp');
  await handle.press('ArrowUp');
  await expect.poll(async () => (await stored()).slice(0, 2)).toEqual(['Punkt 1', 'Punkt 2']);

  // The list scrolls by itself while a row is held near the bottom edge, and the row lands there.
  await page.evaluate(() => window.scrollTo(0, 0));
  const start = await page.locator('#setlist-item-handle-r1').boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2, 630, {steps: 10});
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await page.waitForFunction(() => window.scrollY + innerHeight >= document.documentElement.scrollHeight - 1);
  await page.mouse.move(start.x + start.width / 2, 560, {steps: 2});
  await page.mouse.up();
  await expect.poll(async () => (await stored()).at(-1)).toBe('Punkt 1');

  // An item that moves is the same item: the order survives a reload.
  await page.reload();
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice').first().click();
  expect((await titles()).at(-1)).toBe('Punkt 1');
});

test.describe('#122 on a touch screen', () => {
  test.use({hasTouch: true, isMobile: true, viewport: {width: 390, height: 700}});
  test('a touch drag on the handle moves the row at once, without a long press', async ({page}) => {
    const reminders = ['A', 'B', 'C'].map(text => ({id: text, type: 'reminder', text}));
    await seedLists(page, [], [{id: 'kveld', name: 'Kveld', createdAt: 1, songbookId: 'standard', items: reminders}]);
    await goSetlists(page);
    await page.locator('#setlist-list .row-choice').first().click();
    await page.locator('#setlist-mode').click();
    const box = await page.locator('#setlist-item-handle-A').boundingBox(),
      height = (await page.locator('#setlist-items .list-row').first().boundingBox()).height;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, y) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{x: box.x + box.width / 2, y}],
      });
    const y = box.y + box.height / 2;
    await touch('touchStart', y);
    for (let step = 1; step <= 10; step++) await touch('touchMove', y + (height * 1.6 * step) / 10);
    await touch('touchEnd');
    await expect.poll(async () => (await read(page)).setlists[0].items.map(item => item.text)).toEqual(['B', 'A', 'C']);
  });
});

test('#122: a taller song row can be dragged past a lower pause or reminder at either end', async ({page}) => {
  await seedSongs(page, [seededSong('ola', 'Ola', 'standard', 'G'), seededSong('kari', 'Kari', 'standard', 'D')], []);
  const items = [
    {id: 'p', type: 'pause', minutes: null},
    {id: 'o', type: 'song', songId: 'ola', title: 'Ola', key: 'G'},
    {id: 'k', type: 'song', songId: 'kari', title: 'Kari', key: 'D'},
    {id: 'r', type: 'reminder', text: 'Stem'},
  ];
  await seedLists(page, [], [{id: 'kveld', name: 'Kveld', createdAt: 1, songbookId: 'standard', items}]);
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice').first().click();
  await page.locator('#setlist-mode').click();
  const rows = page.locator('#setlist-items .list-row');
  const song = (await rows.nth(1).boundingBox()).height,
    note = (await rows.nth(0).boundingBox()).height;
  expect(song).toBeGreaterThan(note);
  const order = async () => (await read(page)).setlists[0].items.map(item => item.id).join('');
  async function drag(id, by) {
    const box = await page.locator(`#setlist-item-handle-${id}`).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + by, {steps: 8});
    await page.mouse.up();
  }
  await drag('o', 600);
  await expect.poll(order).toBe('pkro');
  await drag('k', -600);
  await expect.poll(order).toBe('kpro');
});

/** Changes the stored songs directly, as a sync or import does, and reads the library again. */
async function replaceSongs(page, put, remove = []) {
  await page.evaluate(
    ({put, remove}) =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction('songs', 'readwrite');
          for (const song of put) tx.objectStore('songs').put(song);
          for (const id of remove) tx.objectStore('songs').delete(id);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    {put, remove},
  );
  await page.reload();
  await expect(page.locator('#add-song')).toBeEnabled();
}

test('#123: a missing song keeps its row with the last known title and key, and comes back', async ({page}) => {
  const hold = seededSong('hold', 'Hold On', 'standard', 'Am');
  await seedSongs(page, [seededSong('ola', 'Ola', 'standard', 'G'), hold], []);
  await goSetlists(page);
  await chooseBook(page, 'Standard');
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const dialog = await openAddSongs(page);
  const choices = dialog.getByRole('listbox', {name: 'Sanger'}).getByRole('option');
  for (const title of ['Hold On', 'Ola']) await choices.filter({hasText: title}).click();
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  // The song changes title and key before it disappears; the setlist remembers the last values.
  const changed = seededSong('hold', 'Hold On Tight', 'standard', 'Bm');
  await replaceSongs(page, [changed]);
  await expect
    .poll(async () => (await read(page)).setlists[0].items.find(item => item.songId === 'hold'))
    .toMatchObject({title: 'Hold On Tight', key: 'Bm'});
  const before = (await read(page)).setlists[0];
  await replaceSongs(page, [], ['hold']);
  // Deleting the song does not change the setlist.
  expect((await read(page)).setlists[0]).toEqual(before);
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice').click();
  const rows = page.locator('#setlist-items .list-row');
  await expect(rows.locator('.row-title')).toHaveText(['Hold On Tight', 'Ola']);
  await expect(rows.nth(0).locator('.row-metadata span')).toHaveText(['Bm']);
  // Rediger: the row can be moved and has Fjern.
  await page.locator('#setlist-mode').click();
  await expect(rows.nth(0).locator('.row-handle')).toBeVisible();
  await rows.nth(0).locator('.row-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText([/Fjern$/]);
  await page.keyboard.press('Escape');
  await rows.nth(0).locator('.row-handle').focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.locator('.row-title')).toHaveText(['Ola', 'Hold On Tight']);
  // Legg til sanger still does not offer the missing song.
  const again = await openAddSongs(page);
  await expect(again.getByRole('listbox', {name: 'Sanger'}).getByRole('option')).toHaveCount(0);
  await expect(again.locator('.add-songs-empty')).toHaveText('Alle sangene står allerede i setlisten.');
  await again.getByRole('button', {name: 'Avbryt', exact: true}).click();
  // The missing row is dragged back to the top with the pointer.
  const handle = rows.nth(1).locator('.row-handle'),
    box = await handle.boundingBox(),
    height = (await rows.nth(1).boundingBox()).height;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - height * 1.3, {steps: 8});
  await page.mouse.up();
  await expect(rows.locator('.row-title')).toHaveText(['Hold On Tight', 'Ola']);
  await expect.poll(async () => (await read(page)).setlists[0].items.map(item => item.songId)).toEqual(['hold', 'ola']);
  // F24: the song comes back with the same identity and is an ordinary song row again.
  await replaceSongs(page, [changed]);
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice').click();
  await expect(rows.locator('.row-title')).toHaveText(['Hold On Tight', 'Ola']);
  await expect(rows.nth(0).locator('.row-metadata span')).toHaveText(['Bm', '4/4']);
  // Fjern on a missing row takes out only the row.
  await replaceSongs(page, [], ['hold']);
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice').click();
  await page.locator('#setlist-mode').click();
  await rows.nth(0).locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Fjern', exact: true}).click();
  await expect(rows.locator('.row-title')).toHaveText(['Ola']);
  const stored = await read(page);
  expect(stored.setlists[0].items.map(item => item.songId)).toEqual(['ola']);
  expect(stored.songs.map(song => song.id)).toEqual(['ola']);
});

/** #124: a setlist with long songs, a pause, a reminder, a missing song and filler reminders. */
async function seedPlaylist(page) {
  const long = (id, title, key) => ({
    ...seededSong(id, title, 'standard', key),
    original: `{title: ${title}}\n{key: ${key}}\n${Array.from({length: 80}, (_, i) => `[${key}]Linje ${i + 1}`).join('\n')}\n`,
  });
  await seedSongs(page, [long('ola', 'Ola', 'G'), long('kari', 'Kari', 'D')], []);
  const items = [
    {id: 'i-ola', type: 'song', songId: 'ola', title: 'Ola', key: 'G'},
    {id: 'i-pause', type: 'pause', minutes: 15},
    {id: 'i-stem', type: 'reminder', text: 'Stemm gitaren'},
    {id: 'i-borte', type: 'song', songId: 'borte', title: 'Borte', key: 'Em'},
    {id: 'i-kari', type: 'song', songId: 'kari', title: 'Kari', key: 'D'},
    ...Array.from({length: 12}, (_, i) => ({id: `i-r${i + 1}`, type: 'reminder', text: `R${i + 1}`})),
  ];
  await seedLists(page, [], [{id: 'konsert', name: 'Konsert', createdAt: 1, songbookId: 'standard', items}]);
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice').first().click();
  await expect(page.locator('#setlist-mode')).toHaveText('Rediger');
}
const shown = page => page.locator('#song-content h1, #setlist-entry-title');
/** The marked row is close to vertical centre, within the list's natural limits. */
async function centreOffset(page, id) {
  return page.evaluate(id => {
    const rect = document.getElementById(id).getBoundingClientRect(),
      top = document.querySelector('.topbar').getBoundingClientRect().bottom,
      offset = rect.top + rect.height / 2 - (top + innerHeight) / 2,
      max = document.documentElement.scrollHeight - innerHeight;
    return (offset > 0 && scrollY >= max - 1) || (offset < 0 && scrollY <= 1) ? 0 : offset;
  }, id);
}

test('#124: rows open their element, arrow keys step through the setlist and Tilbake marks the last one', async ({
  page,
}) => {
  await seedPlaylist(page);
  await page.locator('#setlist-row-i-ola').click();
  await expect(page.locator('#reader')).toBeVisible();
  await expect(shown(page)).toHaveText('Ola');
  await expect(page.locator('#back')).toHaveAttribute('aria-label', 'Tilbake til setlisten');
  await expect(page.locator('[data-destination=setlists]')).toHaveAttribute('aria-current', 'page');
  // At the first element nothing happens.
  await page.keyboard.press('ArrowLeft');
  await expect(shown(page)).toHaveText('Ola');
  await page.evaluate(() => scrollTo(0, 600));
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#setlist-entry')).toBeVisible();
  await expect(page.locator('#setlist-entry-title')).toHaveText('Pause · 15 min');
  await expect(page.locator('#setlist-entry .icon')).toBeVisible();
  // Back to a song shown before: it starts at the top.
  await page.keyboard.press('ArrowLeft');
  await expect(shown(page)).toHaveText('Ola');
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#setlist-entry-title')).toHaveText('Stemm gitaren');
  await page.keyboard.press('ArrowRight');
  // A missing song shows its title and last known key.
  await expect(page.locator('#setlist-entry-title')).toHaveText('Borte');
  await expect(page.locator('.setlist-entry-detail')).toHaveText('Em');
  await expect(page.locator('#setlist-entry .icon')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(shown(page)).toHaveText('Kari');
  expect(await page.evaluate(() => scrollY)).toBe(0);

  // Rediger on the song works as usual, and the arrow keys do not step while editing.
  await page.locator('#edit-song').click();
  await expect(page.locator('body')).toHaveClass(/editing-active/);
  await page.locator('#song-content h1').focus();
  await page.keyboard.press('ArrowRight');
  await expect(shown(page)).toHaveText('Kari');
  await page.locator('#edit-song').click();
  await expect(page.locator('body')).not.toHaveClass(/editing-active/);

  // Tilbake: the setlist with Kari marked, focused and placed near the vertical centre.
  await page.locator('#back').click();
  await expect(page.locator('#setlist')).toBeVisible();
  const kari = page.locator('#setlist-row-i-kari');
  await expect(kari).toHaveAttribute('aria-current', 'true');
  await expect(kari).toHaveClass(/row-selected/);
  await expect(kari).toBeFocused();
  await expect(page.locator('#setlist-items [aria-current]')).toHaveCount(1);
  expect(Math.abs(await centreOffset(page, 'setlist-row-i-kari'))).toBeLessThan(2);
  await expect(page.locator('#back')).toHaveAttribute('aria-label', 'Tilbake til Setlister');

  // The last element: nothing happens. The first row returns to the top without artificial space.
  await page.locator('#setlist-row-i-r12').click();
  await expect(page.locator('#setlist-entry-title')).toHaveText('R12');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#setlist-entry-title')).toHaveText('R12');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#setlist-entry-title')).toHaveText('R11');
  await page.locator('#back').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#setlist-row-i-r11')).toBeFocused();
  await expect(page.locator('#setlist-items [aria-current]')).toHaveCount(1);
  expect(Math.abs(await centreOffset(page, 'setlist-row-i-r11'))).toBeLessThan(2);
  await page.locator('#setlist-row-i-ola').click();
  await page.locator('#back').click();
  await expect(page.locator('#setlist-row-i-ola')).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(0);

  // Rediger: rows do not open anything, and the mark is gone.
  await page.locator('#setlist-mode').click();
  await expect(page.locator('#setlist-items [aria-current]')).toHaveCount(0);
  await expect(page.locator('#setlist-items .row-choice').first()).not.toHaveRole('button');

  // The main menu leaves the setlist; a song opened from Sanger goes back to Sanger.
  await goSongs(page);
  await page.locator('#song-list .row-choice', {hasText: 'Ola'}).click();
  await expect(page.locator('#back')).toHaveAttribute('aria-label', '← Mine sanger');
  await page.keyboard.press('ArrowRight');
  await expect(shown(page)).toHaveText('Ola');
});

test('#145: a step slides the next element in from the right and the previous from the left', async ({page}) => {
  await seedPlaylist(page);
  // Every direction a step slides in, and the animations that moved the page, in order.
  await page.evaluate(() => {
    window.slides = [];
    window.moved = [];
    new MutationObserver(() => {
      const step = document.documentElement.dataset.setlistStep;
      if (step) window.slides.push(step);
    }).observe(document.documentElement, {attributes: true, attributeFilter: ['data-setlist-step']});
    const watch = () => {
      const names = document
        .getAnimations()
        .map(animation => animation.animationName)
        .filter(name => name.startsWith('setlist-'))
        .sort()
        .join(' ');
      if (names && names !== window.moved.at(-1)) window.moved.push(names);
      requestAnimationFrame(watch);
    };
    watch();
  });
  const slides = () => page.evaluate(() => window.slides);
  const html = page.locator('html');
  // Opening from the setlist has no transition.
  await page.locator('#setlist-row-i-ola').click();
  await expect(shown(page)).toHaveText('Ola');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#setlist-entry-title')).toHaveText('Pause · 15 min');
  await expect(html).not.toHaveAttribute('data-setlist-step');
  await page.keyboard.press('ArrowLeft');
  await expect(shown(page)).toHaveText('Ola');
  await expect(html).not.toHaveAttribute('data-setlist-step');
  expect(await page.evaluate(() => window.moved)).toEqual([
    'setlist-in-right setlist-out-left',
    'setlist-in-left setlist-out-right',
  ]);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  // At the first element nothing slides.
  await page.keyboard.press('ArrowLeft');
  // Quick steps each count.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#setlist-entry-title')).toHaveText('Stemm gitaren');
  await expect(html).not.toHaveAttribute('data-setlist-step');
  expect(await slides()).toEqual(['next', 'previous', 'next', 'next']);
  // Tilbake has no transition.
  await page.locator('#back').click();
  await expect(page.locator('#setlist')).toBeVisible();
  expect(await slides()).toHaveLength(4);

  // With reduced motion the element changes without movement.
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.locator('#setlist-row-i-ola').click();
  await expect(shown(page)).toHaveText('Ola');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#setlist-entry-title')).toHaveText('Pause · 15 min');
  expect(await slides()).toHaveLength(4);
});

test.describe('#124 on a touch screen', () => {
  test.use({hasTouch: true, isMobile: true, viewport: {width: 390, height: 700}});
  test('a sideways swipe steps through the setlist, a vertical one scrolls', async ({page}) => {
    await seedPlaylist(page);
    await page.locator('#setlist-row-i-ola').click();
    await expect(shown(page)).toHaveText('Ola');
    const cdp = await page.context().newCDPSession(page);
    async function swipe(dx, dy) {
      const x = 195 - dx / 2,
        y = 400 - dy / 2;
      await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x, y}]});
      for (let step = 1; step <= 6; step++)
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{x: x + (dx * step) / 6, y: y + (dy * step) / 6}],
        });
      await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    }
    await swipe(0, -300);
    await expect(shown(page)).toHaveText('Ola');
    await swipe(160, 0);
    await expect(shown(page)).toHaveText('Ola');
    await swipe(-160, 10);
    await expect(page.locator('#setlist-entry-title')).toHaveText('Pause · 15 min');
    await swipe(-160, 0);
    await expect(page.locator('#setlist-entry-title')).toHaveText('Stemm gitaren');
    await swipe(160, 0);
    await expect(page.locator('#setlist-entry-title')).toHaveText('Pause · 15 min');
    await swipe(160, 0);
    await expect(shown(page)).toHaveText('Ola');
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });
});

for (const where of ['sang', 'pause'])
  test(`#124: a worker update keeps the ${where} shown from the setlist and its position`, async ({page, request}) => {
    await seedPlaylist(page);
    await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
    await page.locator(where === 'sang' ? '#setlist-row-i-kari' : '#setlist-row-i-pause').click();
    if (where === 'sang') await page.evaluate(() => scrollTo(0, 500));
    const y = await page.evaluate(() => scrollY);
    await request.post('/__test__/update?channel=test');
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration()).update();
    });
    await page.getByRole('button', {name: 'Oppdater nå', exact: true}).click();
    await expect(page.locator('.build')).toContainText('ccccccc');
    await expect(shown(page)).toHaveText(where === 'sang' ? 'Kari' : 'Pause · 15 min');
    await expect.poll(async () => Math.abs((await page.evaluate(() => scrollY)) - y)).toBeLessThan(2);
    await expect(page.locator('#back')).toHaveAttribute('aria-label', 'Tilbake til setlisten');
    // The setlist is still behind it: the arrow keys step, and Tilbake marks the element.
    await page.locator('#back').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(shown(page)).toHaveText(where === 'sang' ? 'Borte' : 'Ola');
    await page.locator('#back').click();
    await expect(page.locator(where === 'sang' ? '#setlist-row-i-borte' : '#setlist-row-i-ola')).toBeFocused();
  });

test('#125: a setlist is uploaded when the user leaves it after a change, not while it is open', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    file = () => mock.find(path) && JSON.parse(mock.find(path).text);
  await goSetlists(page);
  // A new setlist opens in Rediger and is uploaded when the user leaves it.
  await create(page, 'Øving');
  await expect.poll(() => file()?.name).toBe('Øving');
  expect(file().items).toEqual([]);

  await page.locator('#setlist-list .row-choice').first().click();
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
  await page.getByRole('dialog', {name: 'Pause', exact: true}).getByRole('button', {name: 'Legg til'}).click();
  await page.waitForTimeout(200);
  expect(file().items).toEqual([]);
  // #180: leaving Rediger for Visning keeps the setlist open, and nothing is uploaded.
  await page.locator('#setlist-mode').click();
  await page.waitForTimeout(200);
  expect(file().items).toEqual([]);
  // Leaving the setlist uploads the change.
  await page.locator('#back').click();
  await expect.poll(() => file()?.items.map(item => item.type)).toEqual(['pause']);
  // Endre info in the overview is uploaded with the automatic run after the change, to the same file.
  await menu(page);
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Konsert');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect.poll(() => file()?.name).toBe('Konsert');
  expect([...mock.entries.values()].filter(entry => entry.path_display?.endsWith('.setlist')).length).toBe(1);
});

test('#147: Synkroniser fetches a setlist made on another device', async ({page, context}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  mock.put(
    '/Songbooks/Standard/Private/Konsert.setlist',
    JSON.stringify({
      version: 1,
      id: 'fra-annen-enhet',
      name: 'Konsert',
      createdAt: Date.now(),
      items: [
        {id: 'i1', type: 'song', songId: 'finnes-ikke', title: 'Borte', key: 'Dm'},
        {id: 'i2', type: 'pause', minutes: 10},
        {id: 'i3', type: 'reminder', text: 'Stem gitaren'},
      ],
    }),
  );
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice', {hasText: 'Konsert'}).click();
  await expect(page.locator('#page-title')).toHaveText('Konsert');
  await expect(page.locator('#setlist')).toContainText('Borte');
  await expect(page.locator('#setlist')).toContainText('Pause · 10 min');
  await expect(page.locator('#setlist')).toContainText('Stem gitaren');
});

// #176 3 (avgjørelse 6): en setliste endret bare i Dropbox venter som en sang.
/** The sync state stored on the device for the connected account. */
const syncState = page =>
  page.evaluate(
    () =>
      new Promise(resolve => {
        const open = indexedDB.open('hobos-songbook-test');
        open.onsuccess = () => {
          const db = open.result,
            all = db.transaction('sync').objectStore('sync').getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result.find(record => record.version === 1 && record.accountId));
          };
        };
      }),
  );
test('#176 3: a setlist changed and renamed only in Dropbox waits after an automatic run, the app does not sync it again on return, and Synkroniser fetches it', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    renamed = '/Songbooks/Standard/Private/Omdøpt.setlist';
  await goSetlists(page);
  await create(page, 'Øving');
  await expect.poll(() => mock.find(path) && JSON.parse(mock.find(path).text).name).toBe('Øving');
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /);
  const synced = await page.locator('#sync-status').textContent();
  await goSetlists(page);
  // Another device changes the setlist, and the file is renamed by hand.
  mock.put(path, JSON.stringify({...JSON.parse(mock.find(path).text), name: 'Fra Dropbox'}));
  mock.rename(path, renamed);
  // A change here makes the automatic run do work.
  await create(page, 'Konsert');
  await expect.poll(() => Boolean(mock.find('/Songbooks/Standard/Private/Konsert.setlist'))).toBe(true);
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  // The status is the one a song changed only in Dropbox gives: the last Synkroniser, and no failure.
  await expect(page.locator('#sync-status')).toHaveText(synced);
  await expect(page.getByRole('button', {name: 'Kopier feillogg', exact: true})).toHaveCount(0);
  // It waits in Dropbox as a song does: pending, awaiting download, and no local work for a new run.
  await expect
    .poll(async () => (({pending, awaitingDownload}) => ({pending, awaitingDownload}))(await syncState(page)))
    .toEqual({
      pending: true,
      awaitingDownload: true,
    });
  // The import list the Synkronisering page reads is not a sync run.
  const runs = () =>
    mock.calls.filter(call => call.endpoint.includes('/files/') && call.args?.path !== '/.app/imports.json');
  await page.waitForTimeout(300);
  const before = runs().length;
  // The user comes back to the app: no new run reaches Dropbox.
  await page.reload();
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await page.waitForTimeout(500);
  expect(runs().slice(before)).toEqual([]);
  await expect(page.locator('#sync-status')).toHaveText(synced);
  await goSetlists(page);
  await expect(page.locator('#setlist-list .row-choice')).toHaveText([/^Konsert/, /^Øving/]);
  // Synkroniser fetches the setlist from the renamed file.
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await goSetlists(page);
  await expect(page.locator('#setlist-list .row-choice')).toHaveText([/^Konsert/, /^Fra Dropbox/]);
  expect(JSON.parse(mock.find(renamed).text).name).toBe('Fra Dropbox');
});

test('#167: deleting a setlist moves its file to the songbook’s Deleted, and the library has the deletion mark', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    trashed = '/Songbooks/Standard/Deleted/Øving.setlist';
  await goSetlists(page);
  await create(page, 'Øving');
  await expect.poll(() => Boolean(mock.find(path))).toBe(true);
  const id = mock.find(path).id;
  await menu(page);
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  await page.getByRole('button', {name: 'Slett', exact: true}).click();
  await expect.poll(() => mock.find(trashed)?.id).toBe(id);
  expect(mock.find(path)).toBeFalsy();
  const library = JSON.parse(mock.find('/.app/library.json').text);
  expect(Object.values(library.deletedSetlists ?? {}).map(mark => mark.fileId)).toEqual([id]);
  expect(Object.keys(library.setlists ?? {})).toEqual([]);
});

/**
 * #134: Øving is uploaded, then changed in Dropbox to «Fra Dropbox» and here to «Lokal». Answers with
 * the conflict dialog, opened by Synkroniser. The dialog that opens after the automatic run following
 * the change here (#176 9) is postponed with Escape, as after an edited song (F26).
 */
async function setlistConflict(page, context) {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    file = () => JSON.parse(mock.find(path).text);
  await goSetlists(page);
  await create(page, 'Øving');
  await expect.poll(() => mock.find(path) && file().name).toBe('Øving');
  mock.put(path, JSON.stringify({...file(), name: 'Fra Dropbox'}));
  await menu(page);
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Lokal');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  return {mock, file, dialog};
}

test('#134: Synkroniser opens the setlist conflict, Escape postpones it, and Lokal versjon writes the app’s version', async ({
  page,
  context,
}) => {
  const {file, dialog} = await setlistConflict(page, context);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    'Setlisten "Lokal" er endret både i Dropbox og her lokalt. Hvilken versjon skal gjelde?',
  );
  await expect(dialog.getByRole('heading', {name: 'Synkroniseringskonflikt'})).toBeFocused();
  await expect(dialog.locator('.dialog-footer button')).toHaveText(['Lokal versjon', 'Dropbox']);
  await expect(dialog.getByRole('button')).toHaveCount(2);
  // Built as the personal conflict: Dropbox is the primary button.
  await expect(dialog.getByRole('button', {name: 'Dropbox', exact: true})).toHaveClass('primary');
  await expect(dialog.getByRole('button', {name: 'Lokal versjon', exact: true})).toHaveClass('secondary');
  // Enter decides nothing; Escape postpones without a change.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  expect(file().name).toBe('Fra Dropbox');
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => file().name).toBe('Lokal');
  await goSetlists(page);
  await expect(page.locator('#setlist-list .row-choice')).toHaveText([/^Lokal/]);
});

test('#134: Dropbox in the setlist conflict gives the overview the name from Dropbox', async ({page, context}) => {
  const {file, dialog} = await setlistConflict(page, context);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Dropbox', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  expect(file().name).toBe('Fra Dropbox');
  await goSetlists(page);
  await expect(page.locator('#setlist-list .row-choice')).toHaveText([/^Fra Dropbox/]);
});

test('#176 9: a setlist changed here and in Dropbox opens the conflict dialog after the automatic run, without Synkroniser, and the choice leaves the manual time unchanged', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    file = () => JSON.parse(mock.find(path).text);
  await goSetlists(page);
  await create(page, 'Øving');
  await expect.poll(() => mock.find(path) && file().name).toBe('Øving');
  mock.put(path, JSON.stringify({...file(), name: 'Fra Dropbox'}));
  await menu(page);
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Lokal');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    'Setlisten "Lokal" er endret både i Dropbox og her lokalt. Hvilken versjon skal gjelde?',
  );
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => file().name).toBe('Lokal');
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(page.locator('#sync-status')).toHaveText('Ikke synkronisert');
});

test('#176 9: a postponed setlist conflict is not opened again by an automatic run without a new change; a new change here opens it', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    file = () => JSON.parse(mock.find(path).text);
  await goSetlists(page);
  await create(page, 'Øving');
  await expect.poll(() => mock.find(path) && file().name).toBe('Øving');
  mock.put(path, JSON.stringify({...file(), name: 'Fra Dropbox'}));
  const rename = async name => {
    await menu(page);
    await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
    await page.getByLabel('Navn', {exact: true}).fill(name);
    await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  };
  await rename('Lokal');
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  // A change elsewhere on the device (the event a songbook change also sends) starts an automatic run,
  // which leaves the postponed conflict closed.
  const start = mock.calls.length;
  await page.evaluate(() => document.dispatchEvent(new Event('library-local-change')));
  await expect.poll(() => mock.calls.length).toBeGreaterThan(start);
  await expect(page.locator('#header-sync-status')).not.toHaveText('Synkroniserer…');
  await page.waitForTimeout(500);
  await expect(dialog).toHaveCount(0);
  await rename('Lokal igjen');
  await expect(dialog).toContainText(
    'Setlisten "Lokal igjen" er endret både i Dropbox og her lokalt. Hvilken versjon skal gjelde?',
  );
  expect(file().name).toBe('Fra Dropbox');
});

test('#176 9: a setlist changed in Rediger here and in Dropbox opens the conflict dialog when the setlist is left, without Synkroniser', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    file = () => JSON.parse(mock.find(path).text);
  await goSetlists(page);
  await create(page, 'Øving');
  await expect.poll(() => mock.find(path) && file().name).toBe('Øving');
  mock.put(path, JSON.stringify({...file(), name: 'Fra Dropbox'}));
  await page.locator('#setlist-list .row-choice').first().click();
  await expect(page.locator('#setlist')).toBeVisible();
  const mode = page.locator('#setlist-mode');
  if ((await mode.getAttribute('aria-label')) === 'Rediger') await mode.click();
  await expect(mode).toHaveAttribute('aria-label', 'Visning');
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
  await page.getByRole('dialog', {name: 'Pause', exact: true}).getByRole('button', {name: 'Legg til'}).click();
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await page.waitForTimeout(500);
  // Nothing is synchronized while the setlist is open, in Rediger or in Visning (#180).
  await expect(dialog).toHaveCount(0);
  await mode.click();
  await page.waitForTimeout(500);
  await expect(dialog).toHaveCount(0);
  await page.locator('#back').click();
  await expect(dialog).toContainText(
    'Setlisten "Øving" er endret både i Dropbox og her lokalt. Hvilken versjon skal gjelde?',
  );
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect.poll(() => file().items.length).toBe(1);
  expect(file().name).toBe('Øving');
});

test('#176 9: a setlist changed here while another run is under way opens its conflict dialog after the run that takes up the change', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const alpha = '/Songbooks/Standard/Private/Alfa.setlist',
    beta = '/Songbooks/Standard/Private/Beta.setlist',
    file = path => JSON.parse(mock.find(path).text);
  await goSetlists(page);
  await create(page, 'Alfa');
  await expect.poll(() => mock.find(alpha) && file(alpha).name).toBe('Alfa');
  await create(page, 'Beta');
  await expect.poll(() => mock.find(beta) && file(beta).name).toBe('Beta');
  mock.put(beta, JSON.stringify({...file(beta), name: 'Fra Dropbox'}));
  const rename = async (from, name) => {
    const names = await page.locator('#setlist-list .row-choice').allTextContents();
    await menu(
      page,
      names.findIndex(name => name.startsWith(from)),
    );
    await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
    await page.getByLabel('Navn', {exact: true}).fill(name);
    await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  };
  // The run that uploads Alfa is held in Dropbox while Beta is changed here.
  const start = mock.calls.length,
    release = mock.hold('/upload', false, alpha);
  await rename('Alfa', 'Alfa 2');
  await expect.poll(() => mock.calls.slice(start).some(c => c.args?.path === alpha)).toBe(true);
  // Dropbox answers slowly: the save is finished before the held answer comes (#198).
  const ended = await sessionEnded(page);
  await rename('Beta', 'Lokal');
  await ended();
  release();
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toContainText(
    'Setlisten "Lokal" er endret både i Dropbox og her lokalt. Hvilken versjon skal gjelde?',
  );
  expect(file(beta).name).toBe('Fra Dropbox');
});

test('#176 9: a setlist changed here while the run with a conflict choice is under way opens its own conflict dialog after the run that takes up the change', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const beta = '/Songbooks/Standard/Private/Beta.setlist',
    gamma = '/Songbooks/Standard/Private/Gamma.setlist',
    file = path => JSON.parse(mock.find(path).text);
  await goSetlists(page);
  await create(page, 'Beta');
  await expect.poll(() => mock.find(beta) && file(beta).name).toBe('Beta');
  await create(page, 'Gamma');
  await expect.poll(() => mock.find(gamma) && file(gamma).name).toBe('Gamma');
  mock.put(beta, JSON.stringify({...file(beta), name: 'Beta fra Dropbox'}));
  mock.put(gamma, JSON.stringify({...file(gamma), name: 'Gamma fra Dropbox'}));
  const rename = async (from, name) => {
    const names = await page.locator('#setlist-list .row-choice').allTextContents();
    await menu(
      page,
      names.findIndex(name => name.startsWith(from)),
    );
    await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
    await page.getByLabel('Navn', {exact: true}).fill(name);
    await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  };
  await rename('Beta', 'Beta lokal');
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toContainText('Setlisten "Beta lokal"');
  // The run with the choice is held in Dropbox while Gamma is changed here.
  const start = mock.calls.length,
    release = mock.hold('/upload', false, beta);
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => mock.calls.slice(start).some(c => c.args?.path === beta)).toBe(true);
  // Dropbox answers slowly: the save is finished before the held answer comes (#198).
  const ended = await sessionEnded(page);
  await rename('Gamma', 'Gamma lokal');
  await ended();
  release();
  await expect(dialog).toContainText(
    'Setlisten "Gamma lokal" er endret både i Dropbox og her lokalt. Hvilken versjon skal gjelde?',
  );
  expect(file(gamma).name).toBe('Gamma fra Dropbox');
  await expect.poll(() => file(beta).name).toBe('Beta lokal');
});

// #180: a setlist has the song's edit session. The same scenario is run for a song and a setlist.
/** The song file in Dropbox, from the library's link. */
const songFile = (mock, id) => {
  const path = JSON.parse(mock.find('/.app/library.json')?.text ?? '{}').songs?.[id]?.path;
  return path && mock.find(path)?.text;
};
/** A local change elsewhere on the device, the event every saved change sends. */
const otherChange = page => page.evaluate(() => document.dispatchEvent(new Event('library-local-change')));
/** Opens a song uploaded to Dropbox and changes its title in Rediger; gives a reader of the song file. */
async function editedSong(page, mock) {
  const song = await importAndOpenSong(page, 'alfa.cho', '{t: Alfa}\nOrd');
  await expect.poll(() => Boolean(mock.find('/.app/library.json') && songFile(mock, song.id))).toBe(true);
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', 'Lokal');
  await expect.poll(async () => (await savedSongs(page)).find(known => known.id === song.id)?.title).toBe('Lokal');
  return () => songFile(mock, song.id);
}
/** Opens a setlist uploaded to Dropbox and adds a Pause in Rediger; gives a reader of the setlist file. */
async function editedSetlist(page, mock) {
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    file = () => mock.find(path)?.text;
  await goSetlists(page);
  await create(page, 'Øving');
  await expect.poll(() => file() && JSON.parse(file()).name).toBe('Øving');
  await page.locator('#setlist-list .row-choice').first().click();
  await expect(page.locator('#setlist-mode')).toHaveAttribute('aria-label', 'Visning');
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
  await page.getByRole('dialog', {name: 'Pause', exact: true}).getByRole('button', {name: 'Legg til'}).click();
  await expect(page.locator('#setlist-items li')).toHaveCount(1);
  return file;
}
const kinds = {
  song: {
    edit: editedSong,
    changed: text => text.includes('{t: Lokal}') || text.includes('{title: Lokal}'),
    mode: page => page.locator('#edit-song'),
    leave: page => goSongs(page),
  },
  setlist: {
    edit: editedSetlist,
    changed: text => JSON.parse(text).items.length === 1,
    mode: page => page.locator('#setlist-mode'),
    leave: page => page.locator('#back').click(),
  },
};
for (const [kind, {edit, changed, mode, leave}] of Object.entries(kinds)) {
  test(`#180 1: an open ${kind} pauses the sync through Rediger and Visning, and its change is uploaded when the user leaves it`, async ({
    page,
    context,
  }) => {
    const mock = await dropboxMock(context);
    await page.goto(url);
    await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
    const file = await edit(page, mock);
    const uploads = () => mock.calls.filter(call => call.endpoint.includes('/upload')).length,
      before = uploads();
    // Rediger: a change elsewhere on the device does not start the sync either.
    await otherChange(page);
    await page.waitForTimeout(500);
    expect(changed(file())).toBe(false);
    // Visning: the file is still open.
    await mode(page).click();
    await expect(mode(page)).toHaveAttribute('aria-label', 'Rediger');
    await otherChange(page);
    await page.waitForTimeout(500);
    expect(changed(file())).toBe(false);
    expect(uploads()).toBe(before);
    await leave(page);
    await expect.poll(() => changed(file())).toBe(true);
  });

  test(`#180 1: two navigations straight after each other from an open ${kind} end on the first, and the second page is never shown`, async ({
    page,
  }) => {
    await page.goto(url);
    if (kind === 'song') await importAndOpenSong(page, 'alfa.cho', '{t: Alfa}\nOrd');
    else {
      await goSetlists(page);
      await create(page, 'Øving');
      await page.locator('#setlist-list .row-choice').first().click();
      await expect(page.locator('#setlist')).toBeVisible();
    }
    // The second choice comes while the first is leaving the file, as when access is lost during Publisering.
    await page.evaluate(() => {
      window.shownPages = [];
      new MutationObserver(() =>
        window.shownPages.push(...[...document.querySelectorAll('main > section:not([hidden])')].map(page => page.id)),
      ).observe(document.querySelector('main'), {subtree: true, attributes: true, attributeFilter: ['hidden']});
      for (const page of ['sync', 'library']) document.querySelector(`#main-menu [data-destination=${page}]`).click();
    });
    await expect(page.locator('#sync')).toBeVisible();
    await expect(page.locator('#library')).toBeHidden();
    expect(await page.evaluate(() => window.shownPages)).not.toContain('library');
  });

  test(`#180 2: an edit of a ${kind} interrupted by a reload is not uploaded automatically, and waits for Synkroniser`, async ({
    page,
    context,
  }) => {
    const mock = await dropboxMock(context);
    await page.goto(url);
    await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
    const file = await edit(page, mock);
    await page.reload();
    await openMenu(page);
    await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
    await importListChecked(page);
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await otherChange(page);
    await page.waitForTimeout(500);
    expect(changed(file())).toBe(false);
    await page.locator('#dropbox-sync').click();
    await expect.poll(() => changed(file())).toBe(true);
  });

  test(`#180 2: after an app update the edited ${kind} is open again, and its change is uploaded when the user leaves it`, async ({
    page,
    context,
    request,
  }) => {
    const mock = await dropboxMock(context);
    await page.goto(url);
    await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
    await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
    const file = await edit(page, mock);
    await request.post('/__test__/update?channel=test');
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration()).update();
    });
    await page.getByRole('button', {name: 'Oppdater nå', exact: true}).click();
    await expect(page.locator('.build')).toContainText('ccccccc');
    await expect(mode(page)).toHaveAttribute('aria-label', 'Visning');
    await otherChange(page);
    await page.waitForTimeout(500);
    expect(changed(file())).toBe(false);
    await leave(page);
    await expect.poll(() => changed(file())).toBe(true);
  });
}

// #180 8: the unsaved-change guard and the restore after an app update are the same for a song and a
// setlist. A change still being saved holds the update back; afterwards the file is open again in Rediger.
const savedDuringUpdate = {
  song: {
    store: 'songs',
    async open(page) {
      await importAndOpenSong(page, 'alfa.cho', '{t: Alfa}\nOrd');
      await tool(page, 'Tittel');
    },
    change: page => fillValue(page, 'Tittel', 'Lokal'),
    mode: page => page.locator('#edit-song'),
    changed: page => expect(page.locator('#song-title')).toHaveText('Lokal'),
  },
  setlist: {
    store: 'setlists',
    async open(page) {
      await goSetlists(page);
      await create(page, 'Øving');
      await page.locator('#setlist-list .row-choice').first().click();
      await expect(page.locator('#setlist-mode')).toHaveAttribute('aria-label', 'Visning');
      await page.locator('#add-setlist-item').click();
      await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
    },
    change: page =>
      page.getByRole('dialog', {name: 'Pause', exact: true}).getByRole('button', {name: 'Legg til'}).click(),
    mode: page => page.locator('#setlist-mode'),
    changed: page => expect(page.locator('#setlist-items li')).toHaveCount(1),
  },
};
for (const [kind, {store, open, change, mode, changed}] of Object.entries(savedDuringUpdate))
  test(`#180 8: an app update waits while a change to the open ${kind} is saved, and the ${kind} is open again in Rediger afterwards`, async ({
    page,
    request,
  }) => {
    await page.goto(url);
    await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
    await open(page);
    // The next write of the file type finishes only when the test says so.
    await page.evaluate(store => {
      const d = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
      Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
        ...d,
        set(callback) {
          const hold = this.mode === 'readwrite' && this.objectStoreNames.contains(store) && !window.finishSave;
          d.set.call(this, hold ? event => void (window.finishSave = () => callback.call(this, event)) : callback);
        },
      });
    }, store);
    await change(page);
    await expect.poll(() => page.evaluate(() => typeof window.finishSave)).toBe('function');
    await request.post('/__test__/update?channel=test');
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration()).update();
    });
    await expect(page.locator('#apply-update')).toBeVisible();
    await page.evaluate(() => document.getElementById('apply-update').click());
    await page.waitForTimeout(500);
    await expect(page.locator('.build')).toContainText('bbbbbbb');
    await page.evaluate(() => window.finishSave());
    await expect(page.locator('.build')).toContainText('ccccccc');
    await expect(mode(page)).toHaveAttribute('aria-label', 'Visning');
    await changed(page);
  });

// #180 4: the storage tells the sync about a saved change, for songs and setlists alike. A change made
// while Synkroniser is under way is taken up by the run that follows.
const changedDuringRun = {
  async song(page, mock) {
    const song = await importAndOpenSong(page, 'alfa.cho', '{t: Alfa}\nOrd');
    await goSongs(page);
    await expect.poll(() => Boolean(songFile(mock, song.id))).toBe(true);
    return {
      file: () => songFile(mock, song.id),
      change: async () => {
        await goSongs(page);
        await page.locator(`[data-song-id="${song.id}"]`).click();
        await tool(page, 'Tittel');
        await fillValue(page, 'Tittel', 'Lokal');
        await goSongs(page);
      },
    };
  },
  async setlist(page, mock) {
    const path = '/Songbooks/Standard/Private/Øving.setlist';
    await goSetlists(page);
    await create(page, 'Øving');
    await expect.poll(() => Boolean(mock.find(path))).toBe(true);
    return {
      file: () => mock.find(path)?.text,
      change: async () => {
        await goSetlists(page);
        await menu(page);
        await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
        await page.getByLabel('Navn', {exact: true}).fill('Lokal');
        await page.getByRole('button', {name: 'Lagre', exact: true}).click();
        await expect(page.getByRole('dialog', {name: 'Rediger setliste', exact: true})).toHaveCount(0);
      },
    };
  },
};
for (const [kind, prepare] of Object.entries(changedDuringRun))
  test(`#180 4: a ${kind} changed while Synkroniser is under way is uploaded by the run that follows`, async ({
    page,
    context,
  }) => {
    const mock = await dropboxMock(context);
    await page.goto(url);
    await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
    const {file, change} = await prepare(page, mock);
    await openMenu(page);
    await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
    await importListChecked(page);
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    const release = mock.hold('/list_folder/continue');
    try {
      await page.locator('#dropbox-sync').click();
      await expect(page.locator('#sync-status')).toHaveText('Synkroniserer…');
      await change();
      // The edit session has ended while the run is still held.
      await page.waitForTimeout(500);
      expect(file()).not.toContain('Lokal');
    } finally {
      release();
    }
    await expect.poll(() => file()).toContain('Lokal');
  });

// #180 5: the remembered title and key of a song in a setlist are written through the same storage as
// every other change of a file, and the write is counted in the journal. That it is no change of the
// setlist is the sync's comparison (F1 a).
test('#180 5: the remembered title and key in a setlist are written through the common storage, which counts the write in the journal', async ({
  page,
}) => {
  await seedSongs(page, [seededSong('hold', 'Hold On', 'standard', 'Am')], []);
  await goSetlists(page);
  await chooseBook(page, 'Standard');
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const dialog = await openAddSongs(page);
  await dialog.getByRole('listbox', {name: 'Sanger'}).getByRole('option').filter({hasText: 'Hold On'}).click();
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  const generation = async () =>
    (await read(page)).sync.find(record => record.id === 'private-local-v1')?.generation ?? 0;
  const before = await generation();
  await replaceSongs(page, [seededSong('hold', 'Hold On Tight', 'standard', 'Bm')]);
  await expect
    .poll(async () => (await read(page)).setlists[0].items[0])
    .toMatchObject({title: 'Hold On Tight', key: 'Bm'});
  await expect.poll(generation).toBeGreaterThan(before);
});

// #180 6: a file in a songbook another device has deleted stays in that songbook while it is in conflict,
// for songs and setlists alike, and reading it writes nothing. The answer takes it to the target.
/** Puts the values on the device as one saved change, the way the storage counts it. */
const seed = (page, values) =>
  page.evaluate(
    values =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction(['songs', 'songbooks', 'setlists', 'sync'], 'readwrite'),
            journal = tx.objectStore('sync').get('private-local-v1');
          journal.onsuccess = () => {
            const j = journal.result ?? {
              id: 'private-local-v1',
              version: 1,
              generation: 0,
              deletedBooks: {},
              sessions: {},
            };
            tx.objectStore('sync').put({...j, generation: j.generation + 1});
          };
          for (const [store, value] of values) tx.objectStore(store).put(value);
          tx.oncomplete = () => {
            db.close();
            document.dispatchEvent(new Event('library-local-change'));
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
    values,
  );
const inDeletedBook = {
  song: {
    store: 'songs',
    field: 'songs',
    item: text => ({
      id: 'band-song',
      songbookId: 'band',
      original: `{t: Bandsang}\n${text}`,
      title: 'Bandsang',
      key: null,
      origin: {kind: 'local', filename: 'bandsang.cho', importedAt: '2026-12-07'},
    }),
    remote: () => '{t: Bandsang}\nFra Dropbox',
    overview: page => goSongs(page),
  },
  setlist: {
    store: 'setlists',
    field: 'setlists',
    item: text => ({id: 'band-list', name: text, createdAt: 1, songbookId: 'band', items: []}),
    remote: text => JSON.stringify({...JSON.parse(text), name: 'Fra Dropbox'}),
    overview: page => goSetlists(page),
  },
};
for (const [kind, {store, field, item, remote, overview}] of Object.entries(inDeletedBook))
  test(`#180 6: a ${kind} in conflict in a songbook deleted on another device stays in that songbook, reading it writes nothing, and the answer takes it to the target`, async ({
    page,
    context,
  }) => {
    const mock = await dropboxMock(context);
    await page.goto(url);
    await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
    const library = () => JSON.parse(mock.find('/.app/library.json').text),
      id = item('').id,
      stored = async () => (await read(page))[store].find(known => known.id === id);
    // Akustisk is the first songbook alphabetically.
    await seed(page, [
      ['songbooks', {id: 'band', name: 'Band'}],
      ['songbooks', {id: 'akustisk', name: 'Akustisk'}],
      [store, item('Øving')],
    ]);
    await expect.poll(() => Boolean(library()[field]?.[id]?.fileId)).toBe(true);
    // Another device deletes Band with Standard as the target and changes the file; it changes here too.
    const value = library(),
      path = value[field][id].path;
    value.books.band.deleted = true;
    value.books.band.target = 'standard';
    mock.put('/.app/library.json', JSON.stringify(value));
    mock.put(path, remote(mock.find(path).text));
    await seed(page, [[store, item('Lokal')]]);
    const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
    await openMenu(page);
    await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
    await importListChecked(page);
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    await page.locator('#dropbox-sync').click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    expect((await read(page)).songbooks.map(book => book.id).sort()).toEqual(['akustisk', 'standard']);
    expect(await stored()).toEqual(item('Lokal'));
    // Reading the overview writes nothing: the file stays in Band, not in Akustisk.
    await overview(page);
    await page.waitForTimeout(300);
    expect(await stored()).toEqual(item('Lokal'));
    // The answer keeps the version here, and the file follows the target.
    await openMenu(page);
    await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
    await importListChecked(page);
    await page.locator('#dropbox-sync').click();
    await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    await expect.poll(async () => (await stored()).songbookId).toBe('standard');
    await expect.poll(() => library()[field][id].path).toMatch(/^\/Songbooks\/Standard\/Private\//);
  });

// #180 8: after a fetch, the overview and the open file show the new content, also after Tilbake. The
// same scenario is run for a song and a setlist: Synkroniser is under way when the file is opened, the
// sync waits while it is open, and Tilbake lets the run fetch the version another device made.
const fetchedWhileOpen = {
  async song(page, mock) {
    const song = await importAndOpenSong(page, 'alfa.cho', '{t: Alfa}\nOrd');
    await goSongs(page);
    await expect.poll(() => Boolean(songFile(mock, song.id))).toBe(true);
    const path = JSON.parse(mock.find('/.app/library.json').text).songs[song.id].path;
    return {
      change: () => mock.put(path, '{t: Fra Dropbox}\nOrd'),
      overview: () => goSongs(page),
      rows: page.locator('#song-list .row-choice'),
      title: page.locator('#song-title'),
    };
  },
  async setlist(page, mock) {
    const path = '/Songbooks/Standard/Private/Øving.setlist';
    await goSetlists(page);
    await create(page, 'Øving');
    await expect.poll(() => Boolean(mock.find(path))).toBe(true);
    return {
      change: () => mock.put(path, JSON.stringify({...JSON.parse(mock.find(path).text), name: 'Fra Dropbox'})),
      overview: () => goSetlists(page),
      rows: page.locator('#setlist-list .row-choice'),
      title: page.locator('#setlist-title'),
    };
  },
};
for (const [kind, prepare] of Object.entries(fetchedWhileOpen))
  test(`#180 8: a ${kind} fetched by Synkroniser is shown with the new content in the overview after Tilbake, and when it is opened again`, async ({
    page,
    context,
  }) => {
    const mock = await dropboxMock(context);
    await page.goto(url);
    await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
    const {change, overview, rows, title} = await prepare(page, mock);
    // Another device changes the file.
    change();
    await openMenu(page);
    await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
    await importListChecked(page);
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    const release = mock.hold('/list_folder/continue');
    try {
      await page.locator('#dropbox-sync').click();
      await expect(page.locator('#sync-status')).toHaveText('Synkroniserer…');
      await overview();
      await rows.first().click();
      await expect(title).toHaveText(/^(Alfa|Øving)$/);
    } finally {
      release();
    }
    await page.waitForTimeout(500);
    await page.locator('#back').click();
    await expect(rows).toHaveText([/^Fra Dropbox/]);
    await expect(page.locator('#header-sync-status')).not.toHaveText('Synkroniserer…');
    await rows.first().click();
    await expect(title).toHaveText('Fra Dropbox');
  });

// #180 7: a new file is open in the edit session from its first save, as a new song is. The same
// scenario is run for a song and a setlist.
const newFiles = {
  song: {
    async create(page) {
      await beginCreate(page);
      await page.locator('#original-text').fill('{title: Ny}\nOrd');
      await page
        .getByRole('dialog', {name: 'Råtekst', exact: true})
        .getByRole('button', {name: 'Lagre', exact: true})
        .click();
      await expect(page.locator('.raw-editor')).toHaveCount(0);
      await expect.poll(async () => (await savedSongs(page)).length).toBe(1);
    },
    leave: page => goSongs(page),
  },
  setlist: {
    async create(page) {
      await goSetlists(page);
      await chooseBook(page);
      await page.getByLabel('Navn', {exact: true}).fill('Ny');
      await page.getByRole('button', {name: 'Lagre', exact: true}).click();
      await expect(page.locator('#page-title')).toHaveText('Ny');
      await expect.poll(async () => (await read(page)).setlists.length).toBe(1);
    },
    leave: page => page.locator('#back').click(),
  },
};
for (const [kind, {create, leave}] of Object.entries(newFiles)) {
  test(`#180 7: a new ${kind} is not uploaded while it is open after its first save, and is uploaded when the user leaves it`, async ({
    page,
    context,
  }) => {
    const mock = await dropboxMock(context);
    await page.goto(url);
    await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
    // The sync lock is not counted: the first sync may still be releasing it when the library has
    // arrived. Every other upload is the file or follows from it.
    const uploads = () =>
        mock.calls.filter(call => call.endpoint.includes('/upload') && call.args?.path !== '/.app/mutation.json')
          .length,
      before = uploads();
    await create(page);
    await otherChange(page);
    await page.waitForTimeout(500);
    expect(uploads()).toBe(before);
    await leave(page);
    await expect.poll(uploads).toBeGreaterThan(before);
  });
}

// #180 5: a failed save leaves the change on the page, with the same message and Prøv lagring igjen,
// for a song and a setlist alike, because both pages save through the same saver.
/** The next write to `store` is aborted, once, or every write until `restoreWrites` is called. */
async function failNextWrite(page, store, always = false) {
  await page.evaluate(
    ({store, always}) => {
      const put = IDBObjectStore.prototype.put;
      window.restoreWrites = () => (IDBObjectStore.prototype.put = put);
      IDBObjectStore.prototype.put = function (...args) {
        const result = put.apply(this, args);
        if (this.name === store) {
          this.transaction.abort();
          if (!always) window.restoreWrites();
        }
        return result;
      };
    },
    {store, always},
  );
}
test('#180 5: a song whose save fails keeps the change, and Prøv lagring igjen saves it', async ({page}) => {
  await seedSongs(page, [seededSong('hold', 'Hold On', 'standard', 'Am')], []);
  await page.locator('#song-list .row-choice').click();
  await page.getByRole('button', {name: 'Rediger', exact: true}).click();
  await failNextWrite(page, 'personal');
  await tool(page, 'Capo', true);
  await page.getByRole('button', {name: 'Øk capo', exact: true}).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#song-status')).toContainText('Kunne ikke lagre');
  await expect(page.locator('#song-content').getByText('Capo 1: G#m', {exact: true})).toBeVisible();
  expect((await read(page)).personal.find(state => state.songId === 'hold')?.capo ?? 0).toBe(0);
  await page.getByRole('button', {name: 'Prøv lagring igjen', exact: true}).click();
  await expect.poll(async () => (await read(page)).personal.find(state => state.songId === 'hold')?.capo).toBe(1);
  await expect(page.getByRole('button', {name: 'Prøv lagring igjen', exact: true})).toBeHidden();
  await page.reload();
  await page.locator('#song-list .row-choice').click();
  await expect(page.locator('#song-content').getByText('Capo 1: G#m', {exact: true})).toBeVisible();
});
test('#180 5: a setlist whose save fails keeps the change, and Prøv lagring igjen saves it', async ({page}) => {
  await seedSongs(
    page,
    [seededSong('ola', 'Ola', 'standard', 'G'), seededSong('hold', 'Hold On', 'standard', 'Am')],
    [],
  );
  await goSetlists(page);
  await chooseBook(page, 'Standard');
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const dialog = await openAddSongs(page);
  const choices = dialog.getByRole('listbox', {name: 'Sanger'}).getByRole('option');
  for (const title of ['Ola', 'Hold On']) await choices.filter({hasText: title}).click();
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  const rows = page.locator('#setlist-items .row-title');
  await expect(rows).toHaveText(['Ola', 'Hold On']);
  await failNextWrite(page, 'setlists');
  await page.locator('#setlist-items .row-menu').first().click();
  await page.getByRole('menuitem', {name: 'Fjern', exact: true}).click();
  await expect(page.locator('#setlist-status')).toHaveText(
    'Kunne ikke lagre setlisten. Prøv igjen; endringen er beholdt.',
  );
  await expect(rows).toHaveText(['Hold On']);
  expect((await read(page)).setlists[0].items.map(item => item.songId)).toEqual(['ola', 'hold']);
  await page.getByRole('button', {name: 'Prøv lagring igjen', exact: true}).click();
  await expect.poll(async () => (await read(page)).setlists[0].items.map(item => item.songId)).toEqual(['hold']);
  await expect(page.getByRole('button', {name: 'Prøv lagring igjen', exact: true})).toBeHidden();
  await page.reload();
  await goSetlists(page);
  await page.locator('#setlist-list .row-choice').click();
  await expect(rows).toHaveText(['Hold On']);
});
test('#180 5: Tilbake from a song whose save keeps failing asks before leaving, and Lagre og gå ut saves it', async ({
  page,
}) => {
  await seedSongs(page, [seededSong('hold', 'Hold On', 'standard', 'Am')], []);
  await page.locator('#song-list .row-choice').click();
  await page.getByRole('button', {name: 'Rediger', exact: true}).click();
  await failNextWrite(page, 'personal', true);
  await tool(page, 'Capo', true);
  await page.getByRole('button', {name: 'Øk capo', exact: true}).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#song-status')).toContainText('Kunne ikke lagre');
  await page.locator('#back').click();
  const leave = page.getByRole('dialog', {name: 'Ulagrede endringer', exact: true});
  await expect(leave).toBeVisible();
  await page.evaluate(() => window.restoreWrites());
  await leave.getByRole('button', {name: 'Lagre og gå ut', exact: true}).click();
  await expect(page.locator('#library')).toBeVisible();
  expect((await read(page)).personal.find(state => state.songId === 'hold')?.capo).toBe(1);
});
test('#180 5: Tilbake from a setlist whose save keeps failing asks before leaving, and Lagre og gå ut saves it', async ({
  page,
}) => {
  await seedSongs(
    page,
    [seededSong('ola', 'Ola', 'standard', 'G'), seededSong('hold', 'Hold On', 'standard', 'Am')],
    [],
  );
  await goSetlists(page);
  await chooseBook(page, 'Standard');
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const dialog = await openAddSongs(page);
  const choices = dialog.getByRole('listbox', {name: 'Sanger'}).getByRole('option');
  for (const title of ['Ola', 'Hold On']) await choices.filter({hasText: title}).click();
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await failNextWrite(page, 'setlists', true);
  await page.locator('#setlist-items .row-menu').first().click();
  await page.getByRole('menuitem', {name: 'Fjern', exact: true}).click();
  await expect(page.locator('#setlist-status')).toContainText('Kunne ikke lagre');
  await page.locator('#back').click();
  const leave = page.getByRole('dialog', {name: 'Ulagrede endringer', exact: true});
  await expect(leave).toBeVisible();
  await page.evaluate(() => window.restoreWrites());
  await leave.getByRole('button', {name: 'Lagre og gå ut', exact: true}).click();
  await expect(page.locator('#setlists')).toBeVisible();
  expect((await read(page)).setlists[0].items.map(item => item.songId)).toEqual(['hold']);
});

// K13 (#180): after Dropbox is chosen in the conflict dialog that follows an automatic run, the app
// shows the Dropbox version, and the next change is made to it, so what the other device added stays.
// Song and setlist alike, because the view is read again after every run that fetched a file.
const conflictDialog = page => page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
test('#180 K13: Dropbox chosen for a setlist after an automatic run is shown, and the next change keeps what the other device added', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    file = () => JSON.parse(mock.find(path).text);
  await goSetlists(page);
  await create(page, 'Øving');
  await expect.poll(() => mock.find(path) && file().name).toBe('Øving');
  mock.put(
    path,
    JSON.stringify({...file(), name: 'Fra Dropbox', items: [{id: 'r1', type: 'reminder', text: 'Husk kapo'}]}),
  );
  await menu(page);
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Lokal');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const dialog = conflictDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Dropbox', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#setlist-list .row-choice')).toHaveText([/^Fra Dropbox/]);
  await page.locator('#setlist-list .row-choice').click();
  await expect(page.locator('#page-title')).toHaveText('Fra Dropbox');
  await expect(page.locator('#setlist-items .row-title')).toHaveCount(1);
  await page.locator('#setlist-mode').click();
  await expect(page.locator('#setlist-mode')).toHaveAccessibleName('Visning');
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
  await page.getByRole('dialog', {name: 'Pause', exact: true}).getByRole('button', {name: 'Legg til'}).click();
  await page.locator('#back').click();
  await expect
    .poll(() =>
      file()
        .items.map(item => item.type)
        .sort(),
    )
    .toEqual(['pause', 'reminder']);
  expect(file().name).toBe('Fra Dropbox');
  await expect(dialog).toHaveCount(0);
});
test('#180 K13: Dropbox chosen for a song after an automatic run is shown, and the next change keeps what the other device added', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await importAndOpenSong(page, 'Alpha.cho', '{t: Alpha}\nText');
  await goSongs(page);
  const library = () => JSON.parse(mock.find('/.app/library.json').text);
  await expect.poll(() => Object.keys(library().songs ?? {}).length).toBe(1);
  const [alpha] = await savedSongs(page),
    file = () => mock.find(library().songs[alpha.id].path)?.text;
  mock.put(library().songs[alpha.id].path, '{t: Fra Dropbox}\nText\nHusk kapo');
  await page.locator('#song-list .row-choice').click();
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', 'Lokal');
  await goSongs(page);
  const dialog = conflictDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Dropbox', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#song-list .row-choice')).toHaveText([/^Fra Dropbox/]);
  await page.locator('#song-list .row-choice').click();
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', 'Ny tittel');
  await goSongs(page);
  await expect.poll(file).toContain('Ny tittel');
  expect(file()).toContain('Husk kapo');
  await expect(dialog).toHaveCount(0);
});

// K13 (#180): a page never writes over a stored file other than the one it opened. The save is
// refused and the change stays on the page, for a song and a setlist alike.
async function replaceStored(page, store, value) {
  await page.evaluate(
    ({store, value}) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction(store, 'readwrite');
          tx.objectStore(store).put(value);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
    {store, value},
  );
}
test('#180 K13: a song stored anew while it is open is not written over by the page', async ({page}) => {
  await seedSongs(page, [seededSong('hold', 'Hold On', 'standard', 'Am')], []);
  await page.locator('#song-list .row-choice').click();
  await tool(page, 'Tittel');
  const [song] = (await read(page)).songs;
  await replaceStored(page, 'songs', {...song, original: `${song.original}Annen versjon\n`});
  await fillValue(page, 'Tittel', 'Ny tittel');
  await expect(page.locator('#song-status')).toHaveText(
    'Originalen er endret i en annen fane. Utkastet er beholdt; åpne sangen på nytt før videre lagring.',
  );
  await expect(page.getByRole('button', {name: 'Prøv lagring igjen', exact: true})).toBeVisible();
  expect((await read(page)).songs[0].original).toContain('Annen versjon');
  expect((await read(page)).songs[0].original).not.toContain('Ny tittel');
});
test('#180 K13: a setlist stored anew while it is open is not written over by the page', async ({page}) => {
  await seedSongs(page, [seededSong('hold', 'Hold On', 'standard', 'Am')], []);
  await goSetlists(page);
  await create(page, 'Øving');
  await page.locator('#setlist-list .row-choice').click();
  await expect(page.locator('#setlist-mode')).toHaveAccessibleName('Visning');
  const [setlist] = (await read(page)).setlists;
  await replaceStored(page, 'setlists', {...setlist, items: [{id: 'r1', type: 'reminder', text: 'Annen versjon'}]});
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
  await page.getByRole('dialog', {name: 'Pause', exact: true}).getByRole('button', {name: 'Legg til'}).click();
  await expect(page.locator('#setlist-status')).toHaveText(
    'Setlisten er endret i en annen fane. Utkastet er beholdt; åpne setlisten på nytt før videre lagring.',
  );
  await expect(page.getByRole('button', {name: 'Prøv lagring igjen', exact: true})).toBeVisible();
  expect((await read(page)).setlists[0].items.map(item => item.type)).toEqual(['reminder']);
});

test('#126: Dupliser makes a copy at the top with the same elements, and changing the copy leaves the original unchanged', async ({
  page,
}) => {
  const items = [
    {id: 'ola', type: 'song', songId: 'ola', title: 'Ola', key: 'G'},
    {id: 'p1', type: 'pause', minutes: 15},
    {id: 'r1', type: 'reminder', text: 'Stem gitaren'},
  ];
  const original = {id: 'konsert', name: 'Konsert', createdAt: 1, items, songbookId: 'band'};
  // Enough newer setlists that the original is below the first screen.
  const newer = Array.from({length: 30}, (_, n) => list(`n${n}`, `Nyere ${n}`, 100 + n, 'standard'));
  await seedLists(page, [{id: 'band', name: 'Band'}], [original, ...newer]);
  await goSetlists(page);
  const rows = page.locator('#setlist-list .row-choice');
  await expect(rows).toHaveCount(31);
  await page.locator('#setlist-menu-konsert').scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  // F32: the row menu has Dupliser with dupliser.svg, between Endre info and Slett.
  await page.locator('#setlist-menu-konsert').click();
  const menuItems = page.getByRole('menuitem');
  await expect(menuItems).toHaveText(['Endre info', 'Dupliser', 'Slett']);
  const duplicate = page.getByRole('menuitem', {name: 'Dupliser', exact: true});
  await expect(duplicate.locator('svg.icon path').first()).toHaveAttribute(
    'd',
    'M6.5 6H5a2.5 2.5 0 0 0-2.5 2.5v11A2.5 2.5 0 0 0 5 22h11a2.5 2.5 0 0 0 2.5-2.5v-1.8',
  );
  await duplicate.click();

  // The copy is at the top, the overview is scrolled to it and it has the focus.
  await expect(rows).toHaveCount(32);
  await expect(rows.first()).toHaveText('Konsert (kopi)Band1 sang');
  await expect(rows.first()).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.locator('#setlist')).toBeHidden();
  const copy = (await read(page)).setlists.find(item => item.name === 'Konsert (kopi)');
  expect(copy.id).not.toBe('konsert');
  expect(copy).toEqual({id: copy.id, name: 'Konsert (kopi)', createdAt: copy.createdAt, items, songbookId: 'band'});
  expect(copy.createdAt).toBeGreaterThan(129);
  await sessionClosed(page);

  // Changing and renaming the copy leaves the original unchanged.
  await rows.first().click();
  await expect(page.locator('#page-title')).toHaveText('Konsert (kopi)');
  // A setlist with elements opens in Visning.
  await expect(page.locator('#setlist-mode')).toHaveAccessibleName('Rediger');
  await page.locator('#setlist-mode').click();
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
  await page.getByRole('dialog', {name: 'Pause', exact: true}).getByRole('button', {name: 'Legg til'}).click();
  await page.locator('#back').click();
  await page.locator(`#setlist-menu-${copy.id}`).click();
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(rows.first()).toHaveText('ØvingBand1 sang');
  const after = (await read(page)).setlists;
  expect(after.find(item => item.id === copy.id).items.map(item => item.type)).toEqual([
    'song',
    'pause',
    'reminder',
    'pause',
  ]);
  expect(after.find(item => item.id === 'konsert')).toEqual(original);
});

test('#126: a copy is uploaded to Dropbox as its own setlist', async ({page, context}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  const file = path => mock.find(path) && JSON.parse(mock.find(path).text);
  await goSetlists(page);
  await create(page, 'Øving');
  await page.locator('#setlist-list .row-choice').first().click();
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
  await page.getByRole('dialog', {name: 'Pause', exact: true}).getByRole('button', {name: 'Legg til'}).click();
  await page.locator('#back').click();
  await expect.poll(() => file('/Songbooks/Standard/Private/Øving.setlist')?.items.length).toBe(1);

  await menu(page);
  await page.getByRole('menuitem', {name: 'Dupliser', exact: true}).click();
  await expect.poll(() => file('/Songbooks/Standard/Private/Øving (kopi).setlist')?.name).toBe('Øving (kopi)');
  expect(file('/Songbooks/Standard/Private/Øving (kopi).setlist').items).toEqual(
    file('/Songbooks/Standard/Private/Øving.setlist').items,
  );
  expect(file('/Songbooks/Standard/Private/Øving.setlist').name).toBe('Øving');
  expect([...mock.entries.values()].filter(entry => entry.path_display?.endsWith('.setlist')).length).toBe(2);
});

/** #185: the setlist files in Dropbox, wherever they are. */
const setlistFiles = mock => [...mock.entries.values()].filter(entry => entry.path_display?.endsWith('.setlist'));
async function syncNow(page) {
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /, {timeout: 12000});
}
/** Opens the row menu once the publication has ended, and checks that it has `action` among its actions. */
async function menuWith(page, action) {
  await expect(async () => {
    await page.keyboard.press('Escape');
    await menu(page);
    await expect(page.getByRole('menuitem', {name: action, exact: true})).toBeEnabled({timeout: 500});
  }).toPass();
  await expect(page.getByRole('menuitem')).toHaveText(['Endre info', 'Dupliser', action, 'Slett']);
}
/** Dropbox finishes the moves it had not confirmed, and says so at the next status check. */
function finishMoveJobs(mock) {
  for (const job of mock.moveJobs.values()) job.checks = 0;
}
async function publishedSetlist(page, context) {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await goSetlists(page);
  await create(page, 'Øving');
  await expect.poll(() => Boolean(mock.find('/Songbooks/Standard/Private/Øving.setlist'))).toBe(true);
  return mock;
}

test('#185: Publiser and Avpubliser in the row menu move the file at once, and the menu shows the opposite choice, also after an offline reload', async ({
  page,
  context,
}) => {
  const mock = await publishedSetlist(page, context);
  const shared = '/Songbooks/Standard/Shared/Øving.setlist',
    private_ = '/Songbooks/Standard/Private/Øving.setlist';
  const {id: fileId} = mock.find(private_);
  const row = page.locator('#setlist-list .row-choice').first();
  const rowText = await row.textContent();
  const iconPath = async name =>
    (await readFile(`assets/ui-icons/${name}.svg`, 'utf8')).match(/<path[^>]* d="([^"]+)"/)[1];

  // With a Dropbox account a private setlist has Publiser, with status-delt.svg, before Slett.
  await menu(page);
  await expect(page.getByRole('menuitem')).toHaveText(['Endre info', 'Dupliser', 'Publiser', 'Slett']);
  const publish = page.getByRole('menuitem', {name: 'Publiser', exact: true});
  await expect(publish).toBeEnabled();
  await expect(publish.locator('svg.icon path').first()).toHaveAttribute('d', await iconPath('status-delt'));
  const start = mock.calls.length;
  await publish.click();
  // At once, without confirmation: the file is moved to the songbook's Shared with the same identity.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => mock.find(shared)?.id).toBe(fileId);
  expect(mock.find(private_)).toBeFalsy();
  expect(setlistFiles(mock)).toHaveLength(1);
  // The same publication as Publisering: one batched move.
  expect(mock.calls.slice(start).filter(call => call.endpoint.endsWith('/move_batch_v2'))).toHaveLength(1);
  await menuWith(page, 'Avpubliser');
  await expect(
    page.getByRole('menuitem', {name: 'Avpubliser', exact: true}).locator('svg.icon path').first(),
  ).toHaveAttribute('d', await iconPath('status-privat'));
  await page.keyboard.press('Escape');
  // No notice about the songs and no mark on the row.
  await expect(page.locator('#setlists-status')).toHaveText('');
  await expect(row).toHaveText(rowText);
  await expect(page.locator('#setlist-list .row-statuses')).toHaveCount(0);

  // After a reload without network the menu still shows Avpubliser, disabled.
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await context.setOffline(true);
  await page.reload();
  await goSetlists(page);
  await menu(page);
  await expect(page.getByRole('menuitem')).toHaveText(['Endre info', 'Dupliser', 'Avpubliser', 'Slett']);
  await expect(page.getByRole('menuitem', {name: 'Avpubliser', exact: true})).toBeDisabled();
  await page.keyboard.press('Escape');

  await context.setOffline(false);
  await menu(page);
  await page.getByRole('menuitem', {name: 'Avpubliser', exact: true}).click();
  await expect.poll(() => mock.find(private_)?.id).toBe(fileId);
  expect(mock.find(shared)).toBeFalsy();
  expect(setlistFiles(mock)).toHaveLength(1);
  await menuWith(page, 'Publiser');
});

test('#185: a publication Dropbox has not confirmed shows the message in Setlister, and Publiser again finishes it without a second file', async ({
  page,
  context,
}) => {
  const mock = await publishedSetlist(page, context);
  const shared = '/Songbooks/Standard/Shared/Øving.setlist';
  const status = page.locator('#setlists-status');
  mock.asyncMove(100);
  const release = mock.hold('/move_batch_v2');
  await menu(page);
  await page.getByRole('menuitem', {name: 'Publiser', exact: true}).click();
  // While the publication runs, the choice is blocked in every row menu.
  await menu(page);
  await expect(page.getByRole('menuitem', {name: 'Publiser', exact: true})).toBeDisabled();
  await page.keyboard.press('Escape');
  release();
  await expect(status).toHaveText('Publisering feilet. Prøv senere.', {
    timeout: 12000,
  });
  // The block is released when the publication ends, also when it failed.
  await menu(page);
  await expect(page.getByRole('menuitem', {name: 'Publiser', exact: true})).toBeEnabled();
  finishMoveJobs(mock);
  await page.getByRole('menuitem', {name: 'Publiser', exact: true}).click();
  await expect(status).toHaveText('');
  await expect.poll(() => Boolean(mock.find(shared))).toBe(true);
  expect(setlistFiles(mock)).toHaveLength(1);
  await menuWith(page, 'Avpubliser');
});

test('#185: a publication Dropbox has not confirmed is finished by Synkroniser without a second file', async ({
  page,
  context,
}) => {
  const mock = await publishedSetlist(page, context);
  const shared = '/Songbooks/Standard/Shared/Øving.setlist';
  mock.asyncMove(100);
  await menu(page);
  await page.getByRole('menuitem', {name: 'Publiser', exact: true}).click();
  await expect(page.locator('#setlists-status')).toHaveText('Publisering feilet. Prøv senere.', {timeout: 12000});
  finishMoveJobs(mock);
  await syncNow(page);
  await expect.poll(() => Boolean(mock.find(shared))).toBe(true);
  expect(setlistFiles(mock)).toHaveLength(1);
  await goSetlists(page);
  // The message is gone once Synkroniser has finished what it was about.
  await expect(page.locator('#setlists-status')).toHaveText('');
  await menu(page);
  await expect(page.getByRole('menuitem')).toHaveText(['Endre info', 'Dupliser', 'Avpubliser', 'Slett']);
});

test('#185: without network Publiser is disabled, and an unreachable Dropbox gives a message that names no other page', async ({
  page,
  context,
}) => {
  const mock = await publishedSetlist(page, context);
  await context.setOffline(true);
  await menu(page);
  await expect(page.getByRole('menuitem', {name: 'Publiser', exact: true})).toBeDisabled();
  await page.keyboard.press('Escape');
  await context.setOffline(false);
  // Dropbox cannot be reached, though the browser has network.
  await page.route('**://*.dropboxapi.com/**', route => route.abort('failed'));
  await menu(page);
  await page.getByRole('menuitem', {name: 'Publiser', exact: true}).click();
  await expect(page.locator('#setlists-status')).toHaveText('Dropbox utilgjengelig. Prøv senere.', {timeout: 12000});
  expect(mock.find('/Songbooks/Standard/Private/Øving.setlist')).toBeTruthy();
  await menu(page);
  await expect(page.getByRole('menuitem', {name: 'Publiser', exact: true})).toBeEnabled();
});

test('#185: when the Dropbox connection must be renewed during Publiser, the message is shown and the menu has no publication choice', async ({
  page,
  context,
}) => {
  await publishedSetlist(page, context);
  await context.route('https://api.dropboxapi.com/2/files/move_batch_v2', route =>
    route.fulfill({status: 401, json: {error: {'.tag': 'expired_access_token'}}}),
  );
  await context.route('https://api.dropboxapi.com/oauth2/token', route =>
    route.fulfill({status: 400, json: {error: 'invalid_grant'}}),
  );
  await menu(page);
  await page.getByRole('menuitem', {name: 'Publiser', exact: true}).click();
  await expect(page.locator('#setlists-status')).toHaveText('Publisering feilet. Prøv senere.', {timeout: 12000});
  // The app knows the connection must be renewed, as without an account: no Publiser or Avpubliser.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await menu(page);
    await expect(page.getByRole('menuitem')).toHaveText(['Endre info', 'Dupliser', 'Slett'], {timeout: 500});
  }).toPass();
});

test('#185: a message about a setlist that is deleted goes away with it', async ({page, context}) => {
  const mock = await publishedSetlist(page, context);
  await create(page, 'Annen');
  await expect.poll(() => Boolean(mock.find('/Songbooks/Standard/Private/Annen.setlist'))).toBe(true);
  await page.route('**://*.dropboxapi.com/**', route => route.abort('failed'));
  const status = page.locator('#setlists-status');
  await page.locator('#setlist-list .row-choice', {hasText: 'Øving'}).locator('..').locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Publiser', exact: true}).click();
  await expect(status).toHaveText('Dropbox utilgjengelig. Prøv senere.', {timeout: 12000});
  await page.locator('#setlist-list .row-choice', {hasText: 'Øving'}).locator('..').locator('.row-menu').click();
  await page.getByRole('menuitem', {name: 'Slett', exact: true}).click();
  await page.getByRole('button', {name: 'Slett', exact: true}).click();
  await expect(page.locator('#setlist-list .row-choice')).toHaveText(['Annen0 sanger']);
  await expect(status).toHaveText('');
});
