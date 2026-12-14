import {appendFile, writeFile} from 'node:fs/promises';
import {test, expect} from './fixtures.mjs';
import {
  openMenu,
  importAndOpenSong,
  goSongs,
  setCapo,
  openSettings,
  closeSettings,
  savedSongs,
  importListChecked,
  beginImport,
  outlastJob,
} from './song-helpers.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
const url = '/hobos-songbook/test/';
async function syncPage(page) {
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#sync')).toBeVisible();
}
async function synchronize(page) {
  await syncPage(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
}
async function state(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction(['songs', 'personal', 'songbooks', 'sync']),
            result = {};
          for (const name of ['songs', 'personal', 'songbooks', 'sync']) {
            const q = tx.objectStore(name).getAll();
            q.onsuccess = () => (result[name] = q.result);
          }
          tx.oncomplete = () => {
            db.close();
            resolve(result);
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
}
test.beforeAll(async () => {
  await writeFile('work/ui-quality.jsonl', '');
});
async function quality(page, kind, dialog) {
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({width, height: 800});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (dialog)
      await expect
        .poll(() =>
          page.locator('dialog[open]').evaluate(e => {
            const r = e.getBoundingClientRect();
            return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
          }),
        )
        .toBe(true);
    const data = await page.evaluate(
      ({kind, width}) => {
        const style = e => {
          const s = getComputedStyle(e),
            r = e.getBoundingClientRect();
          return {
            width: r.width,
            height: r.height,
            left: r.left,
            top: r.top,
            font: s.fontFamily,
            size: s.fontSize,
            color: s.color,
            background: s.backgroundColor,
            radius: s.borderRadius,
            padding: s.padding,
            gap: s.gap,
            border: s.borderColor,
            outline: s.outlineColor,
          };
        };
        const box = document.querySelector('dialog[open]');
        return {
          kind,
          width,
          header: style(document.querySelector('.topbar')),
          title: style(document.querySelector('#page-title')),
          button: style(document.querySelector('#dropbox-sync')),
          panel: style(document.querySelector('#sync .display-settings')),
          account: style(document.querySelector('#sync .app-info')),
          dialog: box && style(box),
          footer: box && style(box.querySelector('footer')),
          actions: box && [...box.querySelectorAll('footer button')].map(style),
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      },
      {kind, width},
    );
    expect(data.overflow).toBe(false);
    if (dialog) {
      expect(data.dialog.radius).toBe('24px');
      expect(data.dialog.padding).toBe('32px 32px 0px');
      expect(data.actions.at(-1).background).toBe('rgb(226, 192, 151)');
      for (const action of data.actions) {
        expect(action.size).toBe('18px');
        expect(action.height).toBeGreaterThanOrEqual(80);
      }
    }
    expect(data.panel.radius).toBe('12px');
    expect(data.panel.background).toBe('rgb(50, 46, 42)');
    await appendFile('work/ui-quality.jsonl', JSON.stringify(data) + '\n');
    await page.screenshot({path: `work/quality-${kind}-${width}.png`, fullPage: true});
  }
  if (dialog) {
    await page.setViewportSize({width: 320, height: 420});
    for (const action of await page.locator('dialog[open] footer button').all()) await expect(action).toBeInViewport();
    await page.screenshot({path: `work/quality-${kind}-320x420.png`});
    await page.setViewportSize({width: 1440, height: 800});
  }
}
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});
test('AK37-01/10: local/no account, centered connect, no OAuth before click; N01 keeps long title on one line', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {connected: false});
  await page.goto(url);
  await syncPage(page);
  expect(mock.calls).toHaveLength(0);
  await expect(page.locator('#import-list')).toBeHidden();
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({width, height: 800});
    await expect(page.locator('#dropbox-connect')).toBeVisible();
    const m = await page.locator('#page-title').evaluate(e => ({
      height: e.getBoundingClientRect().height,
      font: parseFloat(getComputedStyle(e).fontSize),
      text: e.textContent,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(m.text).toBe('Synkronisering');
    expect(m.height).toBeLessThan(m.font * 1.8);
    expect(m.scroll).toBeLessThanOrEqual(width);
    const button = await page.locator('#dropbox-connect').boundingBox();
    expect(Math.abs(button.x + button.width / 2 - width / 2)).toBeLessThan(2);
  }
  await page.screenshot({path: 'work/quality-disconnected-1440.png'});
  await page.locator('#dropbox-connect').click();
  // #160: a wrong app address is logged locally, but nothing is shown under Koble til Dropbox.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('hobos-songbook-test:sync-diagnostics-v1')))
    .toContain('SYNC-021');
  await expect(page.locator('.sync-connect > :not(#dropbox-connect)')).toHaveCount(0);
  expect(mock.calls).toHaveLength(0);
});
test('AK37-02/04/07: real IndexedDB outbox, view/edit/settings pause, auto upload only on real exit', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await importAndOpenSong(
    page,
    'privat.txt',
    '\uFEFF{t: Privat}\r\n[C]Ord\r\n{soc}\r\nRefreng\r\n{eoc}\r\n{chorus}\r\n',
  );
  const imported = Object.keys(JSON.parse(mock.find('/.app/library.json').text).songs)[0],
    initialPersonal = mock.find(`/.app/songs/${imported}.json`).text;
  await setCapo(page, 3);
  await openSettings(page);
  await page.waitForTimeout(100);
  expect(mock.find(`/.app/songs/${imported}.json`).text).toBe(initialPersonal);
  await closeSettings(page);
  await page.locator('#edit-song').click();
  await page.waitForTimeout(50);
  expect(mock.find(`/.app/songs/${imported}.json`).text).toBe(initialPersonal);
  await goSongs(page);
  await expect.poll(() => JSON.parse(mock.find(`/.app/songs/${imported}.json`).text).data.capo).toBe(3);
  const manifest = JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}'),
    id = Object.keys(manifest.songs)[0];
  expect(mock.find(manifest.songs[id].path).text).toContain('\uFEFF{t: Privat}\r\n');
  expect(JSON.parse(mock.find(`/.app/songs/${id}.json`).text).data.capo).toBe(3);
  await syncPage(page);
  await quality(page, 'connected', false);
  await expect(page.locator('#sync-status')).not.toContainText('Sist synkronisert:');
  await synchronize(page);
  await expect(page.locator('#sync-status')).toContainText('Sist synkronisert:');
  const version = mock.find(manifest.songs[id].path);
  mock.put(version.path_display, '{t: Fra annen enhet}\nNy tekst');
  await page.reload();
  await expect(page.locator('#song-list .row-choice')).toContainText('Privat');
  await syncPage(page);
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await page.waitForTimeout(100);
  expect((await savedSongs(page))[0].title).toBe('Privat');
  await synchronize(page);
  await expect(page.locator('#sync-status')).not.toContainText('venter på opplasting');
  await goSongs(page);
  await expect(page.locator('#song-list .row-choice')).toContainText('Fra annen enhet');
});
test('#104: one page with sync panel, import list and account panel in that order', async ({page, context}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await syncPage(page);
  await expect(page.locator('#dropbox-sync')).toBeVisible();
  expect(await page.locator('#sync [role=tab], #sync [role=tablist]').count()).toBe(0);
  await expect(page.locator('#import-list > li')).toHaveCount(0);
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({width, height: 800});
    const layout = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const panel = box('#sync .display-settings'),
        list = box('#import-list'),
        account = box('#sync .app-info'),
        disconnect = box('#dropbox-disconnect');
      return {
        order: [...document.querySelector('#import-list').parentElement.children].map(e => e.className),
        listBelowPanel: list.top >= panel.bottom,
        accountBelowList: account.top >= list.bottom,
        disconnect: disconnect.height,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(layout.order).toEqual(['display-settings', 'song-list import-list', 'app-info', 'floating-action']);
    expect(layout.listBelowPanel && layout.accountBelowList).toBe(true);
    expect(layout.disconnect).toBeGreaterThanOrEqual(44);
    expect(layout.overflow).toBe(false);
  }
  await page.locator('#dropbox-disconnect').click();
  await expect(page.locator('dialog[open] h2')).toHaveText('Koble fra Dropbox');
  await expect(page.locator('dialog[open] footer button').first()).toBeFocused();
});
test('AK37-06/10: E04/E03 conflict decisions, safe Enter, Escape, both conflicts and safe disconnect', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await importAndOpenSong(page, 'sang.cho', '{t: Konflikt}\nOrd');
  await goSongs(page);
  await expect
    .poll(() => Object.keys(JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}').songs).length)
    .toBe(1);
  const manifest = JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}'),
    id = Object.keys(manifest.songs)[0];
  mock.put(manifest.songs[id].path, '{t: Dropbox}\nSky');
  const p = JSON.parse(mock.find(`/.app/songs/${id}.json`).text);
  p.data.capo = 6;
  mock.put(`/.app/songs/${id}.json`, JSON.stringify(p));
  await page.locator('#song-list .row-choice').click();
  await setCapo(page, 2);
  const {tool, fillValue} = await import('./song-helpers.mjs');
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', 'Lokal');
  await goSongs(page);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('button')).toHaveText(['Lokal versjon', 'Dropbox', 'Opprett ny fil']);
  await expect(dialog.locator('h2')).toBeFocused();
  await quality(page, 'E04', true);
  const before = mock.find(manifest.songs[id].path).text;
  await page.keyboard.press('Enter');
  expect(mock.find(manifest.songs[id].path).text).toBe(before);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#library-title')).toBeFocused();
  await synchronize(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Dropbox', exact: true}).click();
  await expect(dialog.locator('button')).toHaveText(['Lokal versjon', 'Dropbox']);
  await quality(page, 'E03-conflict', true);
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#sync-status')).not.toContainText('uløste konflikter');
  expect((await state(page)).personal[0].capo).toBe(2);
  await expect.poll(async () => (await savedSongs(page))[0].title).toBe('Dropbox');
  await page.locator('#dropbox-disconnect').click();
  const confirm = page.getByRole('dialog', {name: 'Koble fra Dropbox', exact: true});
  await expect(confirm.getByRole('button', {name: 'Avbryt', exact: true})).toBeFocused();
  await expect(confirm).toContainText('Lokale sanger og tilpasninger beholdes.');
  await quality(page, 'E03-disconnect', true);
  await confirm.getByRole('button', {name: 'Koble fra', exact: true}).click();
  await expect(page.locator('#dropbox-connect')).toBeVisible();
  await expect(page.locator('#dropbox-connect')).toBeFocused();
  expect((await savedSongs(page))[0].id).toBe(id);
  expect((await state(page)).personal[0].capo).toBe(2);
});
test('AK37-05/07: in-flight response after song opening cannot change song or personal data', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await importAndOpenSong(page, 'sang.cho', '{t: Behold}\nOrd');
  await goSongs(page);
  await expect
    .poll(() => Object.keys(JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}').songs).length)
    .toBe(1);
  const manifest = JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}'),
    id = Object.keys(manifest.songs)[0];
  mock.put(manifest.songs[id].path, '{t: Ny}\nFjerntekst');
  const release = mock.hold('/download');
  await syncPage(page);
  await page.locator('#dropbox-sync').click();
  await goSongs(page);
  await page.locator('#song-list .row-choice').click();
  release();
  await expect(page.locator('#song-title')).toHaveText('Behold');
  await page.waitForTimeout(100);
  expect((await savedSongs(page))[0].title).toBe('Behold');
});
test('AK37-01/F61: a rejected OAuth return leaves the connected sync status and saves its technical report', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url + '?code=wrong&state=wrong');
  await expect.poll(() => page.url().includes('code=')).toBe(false);
  await syncPage(page);
  await expect(page.locator('#sync-status')).toHaveText('Ikke synkronisert');
  await expect(page.locator('#dropbox-connect')).toBeHidden();
  const logs = () => page.evaluate(() => JSON.parse(localStorage.getItem('hobos-songbook-test:sync-diagnostics-v1')));
  await expect.poll(async () => (await logs())?.entries[0]?.failure.code).toBe('SYNC-019');
  expect((await logs()).active).toBeNull();
  expect(
    mock.calls.filter(call => call.endpoint === '/oauth2/token' || call.endpoint.endsWith('/get_current_account')),
  ).toHaveLength(0);

  // The same report can already be active in a browser upgraded from an older build.
  await page.evaluate(() => {
    const key = 'hobos-songbook-test:sync-diagnostics-v1',
      legacy = JSON.parse(localStorage.getItem(key));
    legacy.active = legacy.entries[0].id;
    localStorage.setItem(key, JSON.stringify(legacy));
  });
  await page.reload();
  await syncPage(page);
  await expect(page.locator('#sync-status')).toHaveText('Ikke synkronisert');
  await expect.poll(async () => (await logs()).active).toBeNull();
  expect((await logs()).entries[0].failure.code).toBe('SYNC-019');
  await synchronize(page);
  await expect(page.locator('#sync-status')).toContainText('Sist synkronisert:');
});

test('AK37-01: an invalid OAuth return without a saved account provides the visible login action', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {connected: false});
  await page.goto(url + '?code=wrong&state=wrong');
  await syncPage(page);
  await expect(page.locator('#dropbox-connect')).toBeVisible();
  // #160: nothing is shown under Koble til Dropbox; the failed return is logged locally.
  await expect(page.locator('.sync-connect > :not(#dropbox-connect)')).toHaveCount(0);
  const log = await page.evaluate(() => JSON.parse(localStorage.getItem('hobos-songbook-test:sync-diagnostics-v1')));
  expect(log.entries.map(entry => entry.failure.code)).toContain('SYNC-019');
  expect(mock.calls).toHaveLength(0);
});

test('AK37-05/07: interrupted edit survives reload, and failed data write cannot commit its outbox', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await importAndOpenSong(page, 'sang.cho', '{t: Avbrutt}\nOrd');
  const imported = Object.keys(JSON.parse(mock.find('/.app/library.json').text).songs)[0],
    initialPersonal = mock.find(`/.app/songs/${imported}.json`).text;
  await setCapo(page, 3);
  await page.reload();
  await syncPage(page);
  await expect(page.locator('#sync-status')).toHaveText('Ikke synkronisert');
  expect((await state(page)).sync.find(s => s.id === 'private-local-v1').recoveryRequired).toBe(true);
  expect(mock.find(`/.app/songs/${imported}.json`).text).toBe(initialPersonal);
  await goSongs(page);
  await page.locator('#song-list .row-choice').click();
  await expect(page.locator('#song-title')).toBeVisible();
  await goSongs(page);
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await page.waitForTimeout(100);
  expect(mock.find(`/.app/songs/${imported}.json`).text).toBe(initialPersonal);
  await synchronize(page);
  await expect.poll(() => JSON.parse(mock.find(`/.app/songs/${imported}.json`).text).data.capo).toBe(3);
  expect(Object.keys(JSON.parse(mock.find('/.app/library.json').text).songs)).toHaveLength(1);
  expect((await state(page)).sync.find(s => s.id === 'private-local-v1').recoveryRequired).toBe(false);
  await goSongs(page);
  await page.locator('#song-list .row-choice').click();
  await page.getByRole('button', {name: 'Rediger', exact: true}).click();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const r = put.apply(this, args);
      if (this.name === 'personal') this.transaction.abort();
      return r;
    };
    window.restoreSyncWrite = () => {
      IDBObjectStore.prototype.put = put;
    };
  });
  const before = await state(page);
  const {tool, fillValue} = await import('./song-helpers.mjs');
  await tool(page, 'Stemming', true);
  await fillValue(page, 'Stemming', 'DADGAD');
  await expect(page.locator('#song-status')).toContainText('Kunne ikke lagre');
  const after = await state(page);
  expect(after.personal).toEqual(before.personal);
  expect(after.sync.find(s => s.id === 'private-local-v1').sessions).not.toEqual({});
  await page.evaluate(() => window.restoreSyncWrite());
  await page.getByRole('button', {name: 'Prøv lagring igjen', exact: true}).click();
  await goSongs(page);
  await expect
    .poll(() => JSON.parse(mock.find(`/.app/songs/${after.songs[0].id}.json`).text).data.tuning)
    .toBe('DADGAD');
});
test('AK37-01: local songs remain usable without the browser capability used to serialize Dropbox', async ({
  page,
  context,
}) => {
  await dropboxMock(context, {connected: false});
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', {value: undefined}));
  await page.goto(url);
  await importAndOpenSong(page, 'lokal.cho', '{t: Bare lokalt}\nOrd');
  await setCapo(page, 2);
  await goSongs(page);
  await page.locator('#song-list .row-choice').click();
  await expect(page.locator('#song-title')).toHaveText('Bare lokalt');
  await expect(page.locator('.song-metadata')).toContainText('Capo 2');
});

/**
 * #171 2: another device has named Standard «Band A» in Dropbox (the folder and the library, as its run
 * leaves them), and the book is named «Band B» here. The automatic run after the rename here shows no
 * dialog and no failure.
 */
async function twoBookNames(page, context, {clock = false} = {}) {
  const mock = await dropboxMock(context);
  if (clock) await page.clock.install();
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await syncPage(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  const library = JSON.parse(mock.find('/.app/library.json').text),
    book = library.books.standard;
  mock.rename(book.folderId, '/Songbooks/Band A');
  book.name = 'Band A';
  book.path = '/Songbooks/Band A';
  mock.put('/.app/library.json', JSON.stringify(library));
  // The other device took the lock and released it with the library it wrote.
  mock.put(
    '/.app/mutation.json',
    JSON.stringify({version: 1, owner: null, libraryRev: mock.find('/.app/library.json').rev}),
  );
  await openMenu(page);
  await page.getByRole('button', {name: 'Sangbøker', exact: true}).click();
  await page.locator('#songbook-menu-standard').click();
  await page.getByRole('menuitem', {name: 'Endre navn', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Band B');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  const account = async () => (await state(page)).sync.find(record => record.id.startsWith('private-account-v1'));
  await expect
    .poll(async () => (await account()).conflicts.map(({kind, local, remote}) => [kind, local, remote]))
    .toEqual([['book-name', 'Band B', 'Band A']]);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toHaveCount(0);
  await syncPage(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(page.locator('#sync-status')).not.toContainText('Feilkode');
  expect(JSON.parse(mock.find('/.app/library.json').text).books.standard.name).toBe('Band A');
  return {mock, dialog};
}
const bookNameText = 'Sangboken "Standard" heter "Band A" i Dropbox og "Band B" her lokalt. Hvilket navn skal gjelde?';

test('#171 9/11/12/13: Synkroniser asks which name a songbook named on two devices gets; Escape postpones, and Lokal versjon names the Dropbox folder', async ({
  page,
  context,
}) => {
  const {mock, dialog} = await twoBookNames(page, context);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(bookNameText);
  await expect(dialog.getByRole('heading', {name: 'Synkroniseringskonflikt'})).toBeFocused();
  await expect(dialog.locator('.dialog-footer button')).toHaveText(['Lokal versjon', 'Dropbox']);
  await expect(dialog.getByRole('button')).toHaveCount(2);
  await expect(dialog.getByRole('button', {name: 'Dropbox', exact: true})).toHaveClass('primary');
  await expect(dialog.getByRole('button', {name: 'Lokal versjon', exact: true})).toHaveClass('secondary');
  // Escape postpones without a change and without a failure; Synkroniser asks again.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(page.locator('#sync-status')).not.toContainText('Feilkode');
  expect(JSON.parse(mock.find('/.app/library.json').text).books.standard.name).toBe('Band A');
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(bookNameText);
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => JSON.parse(mock.find('/.app/library.json').text).books.standard.name).toBe('Band B');
  expect(mock.find('/Songbooks/Band B')).toBeTruthy();
  expect(mock.find('/Songbooks/Band A')).toBeUndefined();
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(page.locator('#sync-status')).not.toContainText('Feilkode');
  expect((await state(page)).songbooks.find(book => book.id === 'standard').name).toBe('Band B');
});

test('#171 10: Dropbox in the songbook name conflict gives the book the name from Dropbox here', async ({
  page,
  context,
}) => {
  const {mock, dialog} = await twoBookNames(page, context);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(bookNameText);
  await dialog.getByRole('button', {name: 'Dropbox', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect.poll(async () => (await state(page)).songbooks.find(book => book.id === 'standard').name).toBe('Band A');
  await expect(page.locator('#sync-status')).toContainText('Sist synkronisert:');
  expect(JSON.parse(mock.find('/.app/library.json').text).books.standard.name).toBe('Band A');
  expect(mock.find('/Songbooks/Band A')).toBeTruthy();
});

/**
 * #171 4: another device uploaded a new song to staging for the songbook at `bookPath`, released the lock
 * when the move failed, and never came back: its claim in the upload index names it as owner.
 */
function abandonedUpload(mock, bookPath = '/Songbooks/Standard') {
  const id = '22222222-2222-4222-8222-222222222222',
    stagePath = `/.app/uploads/${id}.cho`,
    target = `${bookPath}/Private/Annen.cho`,
    staged = mock.put(stagePath, '{t: Annen}\nOrd'),
    claims = () => Object.keys(JSON.parse(mock.find('/.app/upload-index.json')?.text ?? '{"entries":{}}').entries);
  mock.put(
    '/.app/upload-index.json',
    JSON.stringify({
      version: 1,
      entries: {
        [id]: {
          operationId: id,
          field: 'songs',
          role: 'content',
          song: {
            id: 'annen',
            songbookId: 'standard',
            path: target,
            origin: {kind: 'local', filename: 'Annen.cho', importedAt: ''},
            fileId: staged.id,
          },
          book: {
            id: 'standard',
            name: bookPath.split('/').at(-1),
            path: bookPath,
            folderId: mock.find(bookPath).id,
          },
          stagePath,
          target,
          fileId: staged.id,
          rev: staged.rev,
          owner: '00000000-0000-4000-8000-0000000000aa',
        },
      },
    }),
  );
  return {id, stagePath, target, staged, claims};
}

const takeoverText =
  'En annen enhet startet en synkronisering som ikke ble fullført. Ta over hvis den enheten ikke kommer tilbake.';

test('#171 18/19: Synkroniser waits for a stalled device without a dialog, then offers «Avbryt» and «Ta over» after 3 minutes, and «Ta over» finishes', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.clock.install();
  await page.goto(url);
  await importAndOpenSong(page, 'en.cho', '{t: Første}\nOrd');
  await goSongs(page);
  const library = () => JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}');
  await expect.poll(() => Object.keys(library().songs).length).toBe(1);
  const lock = () => JSON.parse(mock.find('/.app/mutation.json').text);
  await expect.poll(() => lock().owner).toBe(null);
  // Another device started a synchronisation and never came back.
  mock.put(
    '/.app/mutation.json',
    JSON.stringify({version: 1, owner: '00000000-0000-4000-8000-0000000000aa', libraryRev: lock().libraryRev}),
  );
  await importAndOpenSong(page, 'to.cho', '{t: Andre}\nOrd');
  await goSongs(page);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await syncPage(page);
  // #171 18: less than 3 minutes: Synkroniser waits without a dialog and without a failure.
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#sync-status')).not.toContainText('Feilkode');
  await page.clock.fastForward(2 * 60_000);
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  // #171 19: after 3 minutes Synkroniser offers to take over.
  await page.clock.fastForward(60_000);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(takeoverText);
  await expect(dialog.getByRole('heading', {name: 'Synkroniseringskonflikt'})).toBeFocused();
  await expect(dialog.locator('.dialog-footer button')).toHaveText(['Avbryt', 'Ta over']);
  await expect(dialog.getByRole('button')).toHaveCount(2);
  await expect(dialog.getByRole('button', {name: 'Ta over', exact: true})).toHaveClass('primary');
  // Avbryt changes nothing; an automatic synchronisation shows no dialog.
  await dialog.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  expect(lock().owner).toBe('00000000-0000-4000-8000-0000000000aa');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  // #260: the timing log tells why the automatic run waited.
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem('hobos-songbook-test:sync-timing-v1') ?? '[]').some(
          run =>
            run.trigger === 'nett tilbake' &&
            run.outcome === 'deferred' &&
            run.reason === 'En annen enhet startet en synkronisering som ikke ble fullført.',
        ),
      ),
    )
    .toBe(true);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(takeoverText);
  await dialog.getByRole('button', {name: 'Ta over', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#sync-status')).toContainText('Sist synkronisert:');
  await expect(page.locator('#sync-status')).not.toContainText('Feilkode');
  expect(lock().owner).toBe(null);
  expect(Object.keys(library().songs)).toHaveLength(2);
});

test('#171 18/19/23: Synkroniser waits for another device’s unfinished first upload without a dialog, then offers «Avbryt» and «Ta over» after 3 minutes, and «Ta over» places the song and finishes', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.clock.install();
  await page.goto(url);
  await importAndOpenSong(page, 'en.cho', '{t: Første}\nOrd');
  await goSongs(page);
  const library = () => JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}');
  await expect.poll(() => Object.keys(library().songs).length).toBe(1);
  await expect.poll(() => JSON.parse(mock.find('/.app/mutation.json').text).owner).toBe(null);
  // Another device uploaded a new song to staging, released the lock when the move failed, and never came back.
  const {id, stagePath, target, staged, claims} = abandonedUpload(mock);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await syncPage(page);
  // #171 18: less than 3 minutes: Synkroniser waits without a dialog and without a failure.
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#sync-status')).not.toContainText('Feilkode');
  await page.clock.fastForward(2 * 60_000);
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  // #171 19: after 3 minutes Synkroniser offers to take over, with the same dialog as for a stalled lock.
  await page.clock.fastForward(60_000);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(takeoverText);
  await expect(dialog.locator('.dialog-footer button')).toHaveText(['Avbryt', 'Ta over']);
  await expect(dialog.getByRole('button')).toHaveCount(2);
  // Avbryt changes nothing; an automatic synchronisation shows no dialog.
  await dialog.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  expect(claims()).toEqual([id]);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  // #171 23: «Ta over» places the song where the claim says, and the synchronisation finishes.
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Ta over', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#sync-status')).toContainText('Sist synkronisert:');
  await expect(page.locator('#sync-status')).not.toContainText('Feilkode');
  expect(claims()).toEqual([]);
  expect(mock.find(stagePath)).toBeFalsy();
  expect(mock.find(target)?.id).toBe(staged.id);
  expect(Object.values(library().songs).filter(link => link.fileId === staged.id)).toHaveLength(1);
});

test('#171 19: a Synkroniser that finishes everything else and offers another device’s first upload over clears an earlier failure and refreshes the import list', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign('https://www.dropbox.com/scl/fo/kilde/Bandet?rlkey=a', {files: {'/Alfa.cho': '{t: Alfa}\nOrd'}});
  await page.clock.install();
  await page.goto(url);
  await importAndOpenSong(page, 'en.cho', '{t: Første}\nOrd');
  await goSongs(page);
  const library = () => JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}');
  await expect.poll(() => Object.keys(library().songs).length).toBe(1);
  await expect.poll(() => JSON.parse(mock.find('/.app/mutation.json').text).owner).toBe(null);
  const {id, claims} = abandonedUpload(mock);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await syncPage(page);
  // Synkroniser notes the other device's unfinished first upload, without a dialog.
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  const status = await page.locator('#sync-status').textContent();
  // A Synkroniser fails on the network.
  mock.fault('/list_folder/continue', 0);
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#sync-status')).toContainText('Synkronisering feilet (Feilkode SYNC-002)');
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  // Another device registers an import meanwhile.
  mock.put(
    '/.app/imports.json',
    JSON.stringify({
      version: 1,
      imports: {
        bandet: {
          name: 'Bandet',
          folder: 'https://www.dropbox.com/scl/fo/kilde/Bandet?rlkey=a',
          songbookId: 'standard',
        },
      },
    }),
  );
  // After 3 minutes the next Synkroniser goes well and offers to take over.
  await page.clock.fastForward(3 * 60_000);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(takeoverText);
  await dialog.getByRole('button', {name: 'Avbryt', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  // The run is finished apart from the offer: the earlier failure is gone, the status is as after the
  // Synkroniser before 3 minutes, and the import list is refreshed.
  await expect(page.locator('#sync-status')).toHaveText(status);
  await expect(page.locator('#import-list .row-title')).toHaveText(['Bandet']);
  expect(claims()).toEqual([id]);
});

test('#171 2/19: «Avbryt» in the takeover dialog is followed by a postponed songbook name question', async ({
  page,
  context,
}) => {
  const {mock, dialog} = await twoBookNames(page, context, {clock: true});
  const {id, claims} = abandonedUpload(mock, '/Songbooks/Band A');
  // An automatic run notes the other device's unfinished first upload, without a dialog.
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  await page.clock.fastForward(3 * 60_000);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(takeoverText);
  await dialog.getByRole('button', {name: 'Avbryt', exact: true}).click();
  // The postponed question is asked as at every Synkroniser.
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(bookNameText);
  await expect(dialog.locator('.dialog-footer button')).toHaveText(['Lokal versjon', 'Dropbox']);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(claims()).toEqual([id]);
  await expect(page.locator('#sync-status')).not.toContainText('Feilkode');
});

/**
 * #264: a run that stops while this device holds the lock and waits for a job at Dropbox. The new song's
 * placement is a job Dropbox does not finish; the run asks about it for about two minutes (#263) and stops.
 */
const waitingText = 'Synkroniserer… Venter på Dropbox';
async function waitingForDropbox(page, context) {
  const mock = await dropboxMock(context);
  await page.clock.install();
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await synchronize(page);
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /);
  const before = await page.locator('#sync-status').textContent();
  mock.asyncMove(1_000_000);
  await beginImport(page);
  await page
    .locator('#song-file')
    .setInputFiles({name: 'en.cho', mimeType: '', buffer: Buffer.from('{t: Første}\nOrd')});
  await expect.poll(async () => (await savedSongs(page)).length).toBe(1);
  await syncPage(page);
  const status = page.locator('#sync-status');
  await outlastJob(page, async () => (await status.textContent()) === waitingText);
  const lock = () => JSON.parse(mock.find('/.app/mutation.json').text);
  expect(lock().owner).not.toBe(null);
  const library = () => JSON.parse(mock.find('/.app/library.json').text);
  expect(Object.keys(library().songs)).toHaveLength(0);
  return {mock, before, lock, library};
}
const finishJobs = mock => {
  for (const job of mock.moveJobs.values()) job.checks = 0;
};

test('#264: a device that waits for a job at Dropbox shows «Synkroniserer… Venter på Dropbox» with the spinner, runs again after about a minute, and no other run is started by the timer', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const {mock, before, lock, library} = await waitingForDropbox(page, context);
  const status = page.locator('#sync-status'),
    button = page.locator('#dropbox-sync');
  await expect(button).toHaveAttribute('data-syncing', '');
  // Nothing is asked of Dropbox until about a minute has passed.
  let calls = mock.calls.length;
  await page.clock.runFor(50_000);
  expect(mock.calls.length).toBe(calls);
  await expect(status).toHaveText(waitingText);
  // Still not finished at Dropbox: the device asks again after about a minute and goes on waiting.
  await page.clock.runFor(15_000);
  await expect.poll(() => mock.calls.length).toBeGreaterThan(calls);
  await outlastJob(
    page,
    async () =>
      (await status.textContent()) === waitingText &&
      !(await page.evaluate(() => document.querySelector('#header-sync').parentElement.hasAttribute('data-syncing'))),
  );
  await expect(button).toHaveAttribute('data-syncing', '');
  // Dropbox finishes the job: the next run about a minute later completes the work.
  finishJobs(mock);
  calls = mock.calls.length;
  await outlastJob(page, async () => (await status.textContent()) === before);
  expect(mock.calls.length).toBeGreaterThan(calls);
  await expect(button).not.toHaveAttribute('data-syncing', /.*/);
  expect(Object.keys(library().songs)).toHaveLength(1);
  expect(lock().owner).toBe(null);
  // No other run is started by a timer.
  calls = mock.calls.length;
  await page.clock.runFor(5 * 60_000);
  expect(mock.calls.length).toBe(calls);
  await expect(status).toHaveText(before);
});

test('#264: a device that waits for a job at Dropbox runs again when the app becomes visible', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const {mock, before, lock, library} = await waitingForDropbox(page, context);
  finishJobs(mock);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true});
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', {value: 'visible', configurable: true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#sync-status')).toHaveText(before);
  expect(Object.keys(library().songs)).toHaveLength(1);
  expect(lock().owner).toBe(null);
});

test('#264: without network the waiting status stays until the network is back and the work is finished', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const {mock, before, lock, library} = await waitingForDropbox(page, context);
  const status = page.locator('#sync-status');
  await context.setOffline(true);
  finishJobs(mock);
  await page.clock.runFor(3 * 60_000);
  await expect(status).toHaveText(waitingText);
  expect(Object.keys(library().songs)).toHaveLength(0);
  await context.setOffline(false);
  await expect(status).toHaveText(before);
  expect(Object.keys(library().songs)).toHaveLength(1);
  expect(lock().owner).toBe(null);
});
