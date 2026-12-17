import {test, expect} from './fixtures.mjs';
import {appendFile, mkdir} from 'node:fs/promises';
import {dropboxMock} from './dropbox-mock.mjs';
import {
  openMenu,
  importAndOpenSong,
  goSongs,
  savedSongs,
  tool,
  fillValue,
  setCapo,
  importListChecked,
} from './song-helpers.mjs';
test.use({serviceWorkers: 'block'});
const url = '/hobos-songbook/test/';
async function syncPage(page) {
  await openMenu(page);
  await page.locator('#main-menu').getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#sync')).toBeVisible();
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
            out = {};
          for (const name of ['songs', 'personal', 'songbooks', 'sync']) {
            const q = tx.objectStore(name).getAll();
            q.onsuccess = () => (out[name] = q.result);
          }
          tx.oncomplete = () => {
            db.close();
            resolve(out);
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
}
const account = data => data.sync.find(s => s.id.startsWith('private-account-v1:'));
async function setup(page, context, titles = ['Alpha'], options) {
  const mock = await dropboxMock(context, options);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  for (const [i, title] of titles.entries()) {
    await importAndOpenSong(page, title + '.cho', '{t: ' + title + '}\nText');
    await goSongs(page);
    await expect
      .poll(() => Object.keys(JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}').songs).length)
      .toBe(i + 1);
  }
  await syncPage(page);
  return mock;
}
async function editTitle(page, title, next) {
  await goSongs(page);
  await page.locator('#song-list .row-choice').filter({hasText: title}).click();
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', next);
  await goSongs(page);
}
/** `timeout` gives runs over many files a longer fixed limit than the default, for a slow machine. */
async function synchronize(page, timeout) {
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled({timeout});
}
/** Waits until automatic sync has taken up every local change; an enabled button alone can precede the run. */
async function synced(page, timeout) {
  await expect
    .poll(
      async () => {
        const data = await state(page),
          journal = data.sync.find(s => s.id === 'private-local-v1');
        return account(data)?.localGeneration === journal?.generation && !account(data).pending;
      },
      {timeout},
    )
    .toBe(true);
  await expect(page.locator('#dropbox-sync')).toBeEnabled({timeout});
}
async function mutate(page, changes, notify = true) {
  await page.evaluate(
    ({personal, originals, seed, notify}) =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction(['songs', 'personal', 'songbooks', 'sync'], 'readwrite'),
            journal = tx.objectStore('sync').get('private-local-v1');
          journal.onsuccess = () => {
            const j = journal.result ?? {
              id: 'private-local-v1',
              version: 1,
              generation: 0,
              deletedBooks: {},
              sessions: {},
            };
            j.generation++;
            tx.objectStore('sync').put(j);
          };
          if (seed)
            for (let i = 0; i < seed; i++) {
              const id = 'bulk-' + i;
              tx.objectStore('songs').put({
                id,
                songbookId: 'standard',
                original: '{t: Bulk ' + i + '}\nText',
                title: 'Bulk ' + i,
                key: null,
                origin: {kind: 'local', filename: id + '.cho', importedAt: '2026-11-16'},
              });
              tx.objectStore('personal').put({songId: id, version: 3, chorus: {}});
            }
          if (personal)
            for (const [id, capo] of Object.entries(personal)) {
              const q = tx.objectStore('personal').get(id);
              q.onsuccess = () =>
                tx
                  .objectStore('personal')
                  .put({...q.result, songId: id, version: 3, chorus: q.result?.chorus ?? {}, capo});
            }
          if (originals)
            for (const id of originals) {
              const q = tx.objectStore('songs').get(id);
              q.onsuccess = () => tx.objectStore('songs').put({...q.result, original: q.result.original + '\nChanged'});
            }
          tx.oncomplete = () => {
            db.close();
            if (notify) document.dispatchEvent(new Event('library-local-change'));
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
    {...changes, notify},
  );
}
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('F25/F39: only agreed status states and offline disables the action', async ({page, context}) => {
  const mock = await setup(page, context);
  await expect(page.locator('#sync-status')).toHaveText('Ikke synkronisert');
  const release = mock.hold('/list_folder/continue');
  try {
    await page.locator('#dropbox-sync').click();
    await expect(page.locator('#sync-status')).toHaveText('Synkroniserer…');
    await expect(page.locator('#dropbox-sync')).toBeDisabled();
    await expect(page.locator('#dropbox-sync svg')).toHaveCSS('animation-name', 'sync-rotation');
    await expect(page.locator('#header-sync')).toHaveCSS('opacity', '0.65');
  } finally {
    release();
  }
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(page.locator('#dropbox-sync svg')).toHaveCSS('animation-name', 'none');
  await expect(page.locator('#sync-status')).toContainText('Sist synkronisert:');
  const before = await page.locator('#sync-status').textContent();
  await context.setOffline(true);
  await expect(page.locator('#dropbox-sync')).toBeDisabled();
  await expect(page.locator('#sync-status')).toHaveText(before);
  await context.setOffline(false);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await expect(page.locator('#sync-status')).toHaveText(before);
});
test('#292: losing the network during a sync replaces the sync icon in the top bar', async ({page, context}) => {
  const mock = await setup(page, context);
  const release = mock.hold('/list_folder/continue');
  try {
    await page.locator('#dropbox-sync').click();
    await expect(page.locator('#header-sync')).toHaveCSS('opacity', '0.65');
    await expect(page.locator('#header-sync-status')).toHaveText('Synkroniserer…');
    await context.setOffline(true);
    await expect(page.locator('#header-offline')).toHaveCSS('opacity', '0.65');
    await expect(page.locator('#header-sync')).toHaveCSS('opacity', '0');
    await expect(page.locator('#header-sync-status')).toHaveText('Uten nett');
    // The sync is still running behind the icon.
    await expect(page.locator('#sync-status')).toHaveText('Synkroniserer…');
    await context.setOffline(false);
    await expect(page.locator('#header-sync')).toHaveCSS('opacity', '0.65');
    await expect(page.locator('#header-offline')).toHaveCSS('opacity', '0');
  } finally {
    release();
  }
});
test('F60: actual adapter with 100 songs, delayed responses and bounded parallel transfers', async ({
  page,
  context,
}) => {
  // A run over 100 songs took 3-4 s in CI against Playwright's 5 s default; every wait for a run gets a fixed 30 s.
  const slow = 30000,
    mock = await setup(page, context, []);
  await mutate(page, {seed: 100});
  await expect
    .poll(() => Object.keys(JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}').songs).length, {
      timeout: slow,
    })
    .toBe(100);
  await expect(page.locator('#dropbox-sync')).toBeEnabled({timeout: slow});
  const measured = [];
  mock.latency(150);
  let start = mock.calls.length,
    time = Date.now();
  await synchronize(page, slow);
  let calls = mock.calls.slice(start);
  expect(calls.map(c => c.endpoint)).toEqual(['/2/files/list_folder/continue']);
  measured.push({case: '100 unchanged', calls: calls.length, elapsedMs: Date.now() - time, latencyMs: 150});
  start = mock.calls.length;
  time = Date.now();
  await mutate(page, {personal: {'bulk-37': 4}});
  await synced(page, slow);
  calls = mock.calls.slice(start);
  expect(
    calls.filter(c => !['/.app/mutation.json', '/.app/library.json'].includes(c.args?.path)).map(c => c.endpoint),
  ).toEqual(['/2/files/list_folder/continue', '/2/files/upload']);
  expect(calls.find(c => c.endpoint.endsWith('/upload') && c.args.path !== '/.app/mutation.json').args.path).toBe(
    '/.app/songs/bulk-37.json',
  );
  measured.push({
    case: 'one personal change among 100',
    calls: calls.length,
    elapsedMs: Date.now() - time,
    latencyMs: 150,
  });
  mock.latency(50);
  start = mock.calls.length;
  time = Date.now();
  await mutate(page, {originals: Array.from({length: 20}, (_, i) => 'bulk-' + i)});
  await synced(page, slow);
  calls = mock.calls.slice(start);
  expect(
    calls.filter(
      c => c.endpoint.endsWith('/download') && !['/.app/mutation.json', '/.app/library.json'].includes(c.args.path),
    ),
  ).toHaveLength(0);
  expect(calls.filter(c => c.endpoint.endsWith('/upload') && c.args.path !== '/.app/mutation.json')).toHaveLength(0);
  expect(calls.filter(c => c.endpoint.endsWith('/upload_session/start'))).toHaveLength(0);
  const starts = calls.filter(c => c.endpoint.endsWith('/start_batch')),
    appends = calls.filter(c => c.endpoint.endsWith('/append_batch')),
    batches = calls.filter(c => c.endpoint.endsWith('/finish_batch_v2'));
  expect(starts.map(c => c.args.num_sessions)).toEqual([20, 20]);
  expect(appends.map(c => c.args.entries.length)).toEqual([20, 20]);
  expect(batches.map(c => c.args.entries.length)).toEqual([20, 20]);
  expect(mock.maximum()).toBeLessThanOrEqual(4);
  measured.push({
    case: '20 originals changed among 100',
    calls: calls.length,
    sessionCalls: starts.length + appends.length,
    namespaceCommits: batches.length,
    elapsedMs: Date.now() - time,
    latencyMs: 50,
    maxConcurrent: mock.maximum(),
  });
  await mkdir('work/effective-sync', {recursive: true});
  await appendFile('work/effective-sync/performance.jsonl', JSON.stringify(measured) + '\n');
  console.log(JSON.stringify(measured));
});
test('F60: a local change right after a manual sync is synchronized automatically', async ({page, context}) => {
  const mock = await setup(page, context),
    song = (await savedSongs(page))[0];
  await synchronize(page);
  const start = mock.calls.length;
  // Change the library in the same moment the button returns, while the controller checks for conflicts.
  await page.evaluate(
    songId =>
      new Promise((resolve, reject) => {
        const button = document.getElementById('dropbox-sync');
        const observer = new MutationObserver(() => {
          if (button.disabled) return;
          observer.disconnect();
          const r = indexedDB.open('hobos-songbook-test');
          r.onsuccess = () => {
            const db = r.result,
              tx = db.transaction(['personal', 'sync'], 'readwrite');
            tx.objectStore('sync').get('private-local-v1').onsuccess = event => {
              const journal = event.target.result ?? {
                id: 'private-local-v1',
                version: 1,
                generation: 0,
                deletedBooks: {},
                sessions: {},
              };
              journal.generation++;
              tx.objectStore('sync').put(journal);
            };
            tx.objectStore('personal').get(songId).onsuccess = event =>
              tx.objectStore('personal').put({songId, version: 3, chorus: {}, ...event.target.result, capo: 7});
            tx.oncomplete = () => {
              db.close();
              document.dispatchEvent(new Event('library-local-change'));
              resolve();
            };
            tx.onabort = () => reject(tx.error);
          };
        });
        observer.observe(button, {attributes: true, attributeFilter: ['disabled']});
        button.click();
      }),
    song.id,
  );
  await expect
    .poll(() => mock.calls.slice(start).some(c => c.endpoint.endsWith('/upload') && c.args.path.includes(song.id)))
    .toBe(true);
  await expect.poll(async () => account(await state(page)).pending).toBe(false);
});
test('F21/F31: an automatic conflict choice never imports another changed song or updates manual time', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context, ['Alpha', 'Beta']),
    songs = await savedSongs(page),
    a = songs.find(s => s.title === 'Alpha'),
    b = songs.find(s => s.title === 'Beta'),
    manifest = JSON.parse(mock.find('/.app/library.json').text);
  mock.put(manifest.songs[a.id].path, '{t: Remote Alpha}\nText');
  mock.put(manifest.songs[b.id].path, '{t: Remote Beta}\nText');
  await editTitle(page, 'Alpha', 'Local Alpha');
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect.poll(() => mock.find(manifest.songs[a.id].path).text).toContain('Local Alpha');
  await expect.poll(async () => account(await state(page)).conflicts.length).toBe(0);
  expect((await savedSongs(page)).find(s => s.id === b.id).title).toBe('Beta');
  expect(account(await state(page)).lastManual).toBeUndefined();
  await syncPage(page);
  await expect(page.locator('#sync-status')).toHaveText('Ikke synkronisert');
});
test('F26: postponing an existing conflict allows independent manual downloads', async ({page, context}) => {
  const mock = await setup(page, context, ['Alpha', 'Beta']),
    songs = await savedSongs(page),
    a = songs.find(s => s.title === 'Alpha'),
    b = songs.find(s => s.title === 'Beta'),
    manifest = JSON.parse(mock.find('/.app/library.json').text);
  mock.put(manifest.songs[a.id].path, '{t: Remote Alpha}\nText');
  await editTitle(page, 'Alpha', 'Local Alpha');
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  mock.put(manifest.songs[b.id].path, '{t: Remote Beta}\nText');
  await syncPage(page);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await savedSongs(page)).find(s => s.id === b.id).title).toBe('Remote Beta');
  expect(account(await state(page)).conflicts).toHaveLength(1);
  expect(account(await state(page)).lastManual).toBeUndefined();
});
test('F25/F28: manual copy completion advances the manual timestamp after the copy is uploaded', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context);
  await synchronize(page);
  const before = account(await state(page)).lastManual,
    song = (await savedSongs(page))[0],
    manifest = JSON.parse(mock.find('/.app/library.json').text);
  mock.put(manifest.songs[song.id].path, '{t: Remote Alpha}\nText');
  await editTitle(page, 'Alpha', 'Local Alpha');
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await syncPage(page);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Opprett ny fil', exact: true}).click();
  await expect.poll(() => Object.keys(JSON.parse(mock.find('/.app/library.json').text).songs).length).toBe(2);
  await expect.poll(async () => account(await state(page)).pending).toBe(false);
  await expect.poll(async () => account(await state(page)).lastManual).not.toBe(before);
  expect((await savedSongs(page)).map(s => s.title).sort()).toEqual(['Local Alpha', 'Remote Alpha']);
});
test('F23: a revision race is rechecked as an ordinary conflict without a false failure', async ({page, context}) => {
  const mock = await setup(page, context),
    song = (await savedSongs(page))[0];
  await goSongs(page);
  await page.locator('#song-list .row-choice').click();
  await setCapo(page, 4);
  const release = mock.hold('/upload', false, '/.app/songs/' + song.id + '.json');
  try {
    const start = mock.calls.length;
    await goSongs(page);
    await expect.poll(() => mock.calls.slice(start).some(c => c.endpoint.endsWith('/upload'))).toBe(true);
    const path = '/.app/songs/' + song.id + '.json',
      remote = JSON.parse(mock.find(path).text);
    remote.data.capo = 7;
    mock.put(path, JSON.stringify(remote));
  } finally {
    release();
  }
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Personlige tilpasninger');
  expect(mock.find('/.app/sync-errors.json')).toBeUndefined();
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect.poll(() => JSON.parse(mock.find('/.app/songs/' + song.id + '.json').text).data.capo).toBe(4);
  expect(account(await state(page)).lastManual).toBeUndefined();
});
test('F57: deleting the last master book leaves an empty library without recreating Standard', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context),
    book = JSON.parse(mock.find('/.app/library.json').text).books.standard;
  for (const [key, e] of [...mock.entries])
    if (e.path_display === book.path || e.path_display.startsWith(book.path + '/')) mock.entries.delete(key);
  await synchronize(page);
  await expect.poll(async () => (await state(page)).songbooks.length).toBe(0);
  expect(await savedSongs(page)).toHaveLength(0);
  await page.reload();
  await syncPage(page);
  expect((await state(page)).songbooks).toHaveLength(0);
  expect(mock.find('/Songbooks/Standard')).toBeUndefined();
  await goSongs(page);
  await expect(page.locator('#songbook-filter')).toContainText('Alle');
  await expect(page.locator('#song-list .row-choice')).toHaveCount(0);
});
test('F56/F23: deletion during an upload cannot recreate the file or produce a false failure', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context),
    song = (await savedSongs(page))[0],
    link = JSON.parse(mock.find('/.app/library.json').text).songs[song.id];
  await goSongs(page);
  await page.locator('#song-list .row-choice').click();
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', 'Unsent Alpha');
  const release = mock.hold('/upload', false, link.path);
  try {
    const start = mock.calls.length;
    await goSongs(page);
    await expect
      .poll(() => mock.calls.slice(start).some(c => c.endpoint.endsWith('/upload') && c.args.path === link.path))
      .toBe(true);
    mock.entries.delete(link.path.toLowerCase());
  } finally {
    release();
  }
  await syncPage(page);
  expect(mock.find(link.path)).toBeUndefined();
  await expect(page.locator('#sync-status')).not.toContainText('feilet');
  expect(mock.find('/.app/sync-errors.json')).toBeUndefined();
  await synchronize(page);
  await expect.poll(async () => (await savedSongs(page)).length).toBe(0);
  expect(mock.find(link.path)).toBeUndefined();
});
test('automatic content-copy and personal choices continue in sequence without downloading an unrelated song', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context, ['Alpha', 'Beta']),
    songs = await savedSongs(page),
    a = songs.find(s => s.title === 'Alpha'),
    b = songs.find(s => s.title === 'Beta'),
    manifest = JSON.parse(mock.find('/.app/library.json').text),
    personal = '/.app/songs/' + a.id + '.json';
  mock.put(manifest.songs[a.id].path, '{t: Remote Alpha}\nText');
  mock.put(manifest.songs[b.id].path, '{t: Remote Beta}\nText');
  const remote = JSON.parse(mock.find(personal).text);
  remote.data.capo = 7;
  mock.put(personal, JSON.stringify(remote));
  await goSongs(page);
  await page.locator('#song-list .row-choice').filter({hasText: 'Alpha'}).click();
  await setCapo(page, 4);
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', 'Local Alpha');
  await goSongs(page);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: 'Opprett ny fil', exact: true}).click();
  await expect(dialog.locator('button')).toHaveText(['Lokal versjon', 'Dropbox']);
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect.poll(() => Object.keys(JSON.parse(mock.find('/.app/library.json').text).songs).length).toBe(3);
  await syncPage(page);
  expect((await savedSongs(page)).find(s => s.id === b.id).title).toBe('Beta');
  expect(account(await state(page)).lastManual).toBeUndefined();
  await expect(page.locator('#sync-status')).toHaveText('Ikke synkronisert');
});
test('parallel incoming responses respect a newly opened song session and resume only after real exit', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context, ['Alpha', 'Beta']),
    songs = await savedSongs(page),
    manifest = JSON.parse(mock.find('/.app/library.json').text);
  for (const song of songs) mock.put(manifest.songs[song.id].path, '{t: Remote ' + song.title + '}\nNew text');
  const release = mock.hold('/download', true, manifest.songs[songs[0].id].fileId);
  try {
    const start = mock.calls.length;
    await page.locator('#dropbox-sync').click();
    await expect
      .poll(() => mock.calls.slice(start).filter(c => c.endpoint.endsWith('/download')).length)
      .toBeGreaterThanOrEqual(2);
    await goSongs(page);
    await page.locator('#song-list .row-choice').filter({hasText: 'Alpha'}).click();
    await expect(page.locator('#song-title')).toHaveText('Alpha');
  } finally {
    release();
  }
  await expect.poll(async () => account(await state(page)).pending).toBe(true);
  await expect(page.locator('#song-title')).toHaveText('Alpha');
  expect((await savedSongs(page)).find(s => s.title === 'Alpha')).toBeTruthy();
  await goSongs(page);
  await expect
    .poll(async () => (await savedSongs(page)).map(s => s.title).sort())
    .toEqual(['Remote Alpha', 'Remote Beta']);
  await syncPage(page);
  await expect(page.locator('#sync-status')).toContainText('Sist synkronisert:');
});
test('first explicit OAuth coordination counts as a successful manual synchronization', async ({
  page,
  context,
  request,
}) => {
  await dropboxMock(context, {connected: false});
  await context.addInitScript(() =>
    sessionStorage.setItem(
      'hobos-songbook-test:dropbox-pkce-v1',
      JSON.stringify({
        state: 'accepted-first-connect',
        verifier: 'fixture-verifier',
        redirect: 'https://geirskoglund.github.io/hobos-songbook/test/',
        created: Date.now(),
      }),
    ),
  );
  await context.route('https://geirskoglund.github.io/hobos-songbook/**', async route => {
    const source = new URL(route.request().url());
    const response = await request.get(source.pathname);
    await route.fulfill({response});
  });
  await page.goto('https://geirskoglund.github.io/hobos-songbook/test/?code=accepted&state=accepted-first-connect');
  await expect(page.locator('#sync')).toBeVisible();
  await expect(page.locator('#sync-status')).toContainText('Sist synkronisert:');
  expect(account(await state(page)).lastManual).toBeTruthy();
  expect(page.url()).not.toContain('code=');
});

test('bulk: opening a song during commit pauses receipts and dependent uploads until real exit', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context, []),
    release = mock.hold('/finish_batch_v2');
  try {
    await mutate(page, {seed: 20});
    await expect.poll(() => mock.calls.some(c => c.endpoint.endsWith('/finish_batch_v2'))).toBe(true);
    await goSongs(page);
    await page.locator('#song-list .row-choice').filter({hasText: 'Bulk 0'}).click();
    await expect(page.locator('#song-title')).toHaveText('Bulk 0');
  } finally {
    release();
  }
  await expect.poll(() => [...mock.entries.values()].filter(e => e.path_display.endsWith('.cho')).length).toBe(20);
  expect(mock.find('/.app/songs/bulk-0.json')).toBeUndefined();
  expect(Object.keys(JSON.parse(mock.find('/.app/library.json').text).songs)).toHaveLength(0);
  const data = await state(page);
  expect(Object.values(account(data).uploads).some(j => j.status === 'committing')).toBe(true);
  await goSongs(page);
  await expect
    .poll(() => Object.keys(JSON.parse(mock.find('/.app/library.json').text).songs).length, {timeout: 15000})
    .toBe(20);
  await syncPage(page);
  expect(mock.find('/.app/sync-errors.json')).toBeUndefined();
  expect(await savedSongs(page)).toHaveLength(20);
});

test('#123: a sync under way when a setlist is opened waits while a row is dragged, and the song it removes keeps its row and the move', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context, ['Alpha', 'Beta']);
  const openSetlists = async () => {
    await openMenu(page);
    await page.locator('#main-menu').getByRole('button', {name: 'Setlister', exact: true}).click();
    await expect(page.locator('#add-setlist')).toBeEnabled();
  };
  await openSetlists();
  await page.locator('#add-setlist').click();
  await page.getByRole('button', {name: 'Fortsett', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Sanger', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Legg til sanger', exact: true});
  for (const title of ['Alpha', 'Beta']) await dialog.getByRole('option').filter({hasText: title}).click();
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  const alpha = (await savedSongs(page)).find(song => song.title === 'Alpha');
  mock.entries.delete(JSON.parse(mock.find('/.app/library.json').text).songs[alpha.id].path.toLowerCase());

  await syncPage(page);
  const release = mock.hold('/list_folder/continue');
  try {
    await page.locator('#dropbox-sync').click();
    await expect(page.locator('#sync-status')).toHaveText('Synkroniserer…');
    await openSetlists();
    await page.locator('#setlist-list .row-choice').click();
    await page.locator('#setlist-mode').click();
    const rows = page.locator('#setlist-items .list-row');
    await expect(rows.locator('.row-title')).toHaveText(['Alpha', 'Beta']);
    const handle = rows.nth(1).locator('.row-handle'),
      box = await handle.boundingBox(),
      height = (await rows.nth(1).boundingBox()).height;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - height * 1.3, {steps: 8});
    await expect(rows.nth(1)).toHaveClass(/row-dragging/);
    release();
    // #180: the sync waits while the setlist is open, as while a song is open.
    await page.waitForTimeout(500);
    expect(await savedSongs(page)).toHaveLength(2);
    await expect(rows.nth(1)).toHaveClass(/row-dragging/);
    await page.mouse.up();
    await expect(page.locator('#setlist-items')).not.toHaveClass(/list-dragging/);
    await expect(rows.locator('.row-title')).toHaveText(['Beta', 'Alpha']);
    // Leaving the setlist lets the sync finish, and it removes the song.
    await page.locator('#back').click();
    await expect.poll(async () => (await savedSongs(page)).length).toBe(1);
    await expect(page.locator('#header-sync-status')).not.toHaveText('Synkroniserer…');
    await page.locator('#setlist-list .row-choice').click();
    await page.locator('#setlist-mode').click();
    await expect(rows.locator('.row-title')).toHaveText(['Beta', 'Alpha']);
    // The missing song keeps its row.
    await expect(rows.nth(1).locator('.row-handle')).toHaveAccessibleName('Flytt Alpha, plass 2 av 2');
  } finally {
    release();
  }
});

// #170: spørsmålet om innhold i en slettet sangbok.
/** A song and a setlist in Band, uploaded, and Band then deleted in Dropbox by another device without a target. */
async function contentInDeletedBand(page, context, titles = []) {
  const mock = await setup(page, context, titles);
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction(['songs', 'personal', 'songbooks', 'setlists', 'sync'], 'readwrite'),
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
          tx.objectStore('songbooks').put({id: 'band', name: 'Band'});
          tx.objectStore('songs').put({
            id: 'band-song',
            songbookId: 'band',
            original: '{t: Bandsang}\nText',
            title: 'Bandsang',
            key: null,
            origin: {kind: 'local', filename: 'bandsang.cho', importedAt: '2026-12-07'},
          });
          tx.objectStore('personal').put({songId: 'band-song', version: 3, chorus: {}});
          tx.objectStore('setlists').put({id: 'band-list', name: 'Øving', createdAt: 1, songbookId: 'band', items: []});
          tx.oncomplete = () => {
            db.close();
            document.dispatchEvent(new Event('library-local-change'));
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
  await synchronize(page);
  const library = () => JSON.parse(mock.find('/.app/library.json').text);
  await expect
    .poll(() => Boolean(library().songs['band-song']?.fileId && library().setlists?.['band-list']))
    .toBe(true);
  const value = library();
  value.books.band.deleted = true;
  mock.put('/.app/library.json', JSON.stringify(value));
  return {mock, library, song: value.songs['band-song'], setlist: value.setlists['band-list']};
}
async function setlistsOf(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            q = db.transaction('setlists').objectStore('setlists').getAll();
          q.onsuccess = () => {
            db.close();
            resolve(q.result);
          };
          q.onerror = () => reject(q.error);
        };
      }),
  );
}
const question =
  '1 sang og 1 setliste er lagt til sangboken "Band", som er slettet. Skal de slettes eller legges i en annen sangbok?';

test('#170 11: the question about content in a deleted songbook can be postponed, and Flytt moves the content to the chosen songbook', async ({
  page,
  context,
}) => {
  const {library} = await contentInDeletedBand(page, context);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(question);
  await expect(dialog.getByRole('heading', {name: 'Synkroniseringskonflikt'})).toBeFocused();
  const move = dialog.getByRole('button', {name: 'Flytt', exact: true});
  await expect(move).toBeDisabled();
  // As in the other conflict dialogs, the footer has no icons.
  await expect(dialog.locator('.dialog-footer button')).toHaveText(['Slett', 'Flytt']);
  await expect(dialog.locator('.dialog-footer svg')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  // Escape postpones; the next Synkroniser asks again.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  expect(library().books.band.target).toBeUndefined();
  expect((await savedSongs(page)).find(s => s.id === 'band-song').songbookId).toBe('band');
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name: /^Sangbok:/}).click();
  await expect(page.getByRole('option')).toHaveText(['Standard']);
  await page.getByRole('option', {name: 'Standard', exact: true}).click();
  await expect(move).toBeEnabled();
  await move.click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => library().books.band.target).toBe('standard');
  await expect.poll(async () => (await savedSongs(page)).find(s => s.id === 'band-song')?.songbookId).toBe('standard');
  await synchronize(page);
  await expect.poll(async () => (await setlistsOf(page)).find(s => s.id === 'band-list')?.songbookId).toBe('standard');
  expect(library().songs['band-song'].path).toMatch(/^\/Songbooks\/Standard\/Private\//);
  expect(library().setlists['band-list'].path).toMatch(/^\/Songbooks\/Standard\/Private\//);
  await synchronize(page);
  await expect(dialog).toHaveCount(0);
  expect(account(await state(page)).conflicts).toEqual([]);
});

test('#170 11: Slett in the question removes the content from the lists and leaves its files in Deleted', async ({
  page,
  context,
}) => {
  const {mock, library, song, setlist} = await contentInDeletedBand(page, context);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toContainText(question);
  await dialog.getByRole('button', {name: 'Slett', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => Boolean(library().deletedSongs?.['band-song'] && library().deletedSetlists?.['band-list']))
    .toBe(true);
  await synchronize(page);
  await expect.poll(async () => (await savedSongs(page)).some(s => s.id === 'band-song')).toBe(false);
  expect((await setlistsOf(page)).some(s => s.id === 'band-list')).toBe(false);
  const fileOf = id => [...mock.entries.values()].find(entry => entry.id === id)?.path_display;
  await expect.poll(() => fileOf(song.fileId)).toMatch(/\/Deleted\/bandsang\.cho$/);
  expect(fileOf(setlist.fileId)).toMatch(/\/Deleted\/Øving\.setlist$/);
  await expect(dialog).toHaveCount(0);
});

test('#170 11: Flytt puts a setlist never uploaded in the chosen songbook in the run with the answer', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context, []);
  const library = () => JSON.parse(mock.find('/.app/library.json').text);
  const put = (store, value) =>
    page.evaluate(
      ([store, value]) =>
        new Promise((resolve, reject) => {
          const r = indexedDB.open('hobos-songbook-test');
          r.onsuccess = () => {
            const db = r.result,
              tx = db.transaction([store, 'sync'], 'readwrite'),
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
            tx.objectStore(store).put(value);
            tx.oncomplete = () => {
              db.close();
              document.dispatchEvent(new Event('library-local-change'));
              resolve();
            };
            tx.onabort = () => reject(tx.error);
          };
        }),
      [store, value],
    );
  await put('songbooks', {id: 'band', name: 'Band'});
  await synchronize(page);
  await expect.poll(() => Boolean(library().books.band?.folderId)).toBe(true);
  // Another device deletes Band without a target; then a setlist is made in Band here.
  const value = library();
  value.books.band.deleted = true;
  mock.put('/.app/library.json', JSON.stringify(value));
  await put('setlists', {id: 'band-list', name: 'Øving', createdAt: 1, songbookId: 'band', items: []});
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toContainText(
    '1 setliste er lagt til sangboken "Band", som er slettet. Skal den slettes eller legges i en annen sangbok?',
  );
  await dialog.getByRole('button', {name: /^Sangbok:/}).click();
  await page.getByRole('option', {name: 'Standard', exact: true}).click();
  await dialog.getByRole('button', {name: 'Flytt', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  // No further Synkroniser.
  await expect.poll(async () => (await setlistsOf(page)).find(s => s.id === 'band-list')?.songbookId).toBe('standard');
  await expect.poll(() => library().setlists?.['band-list']?.path).toBe('/Songbooks/Standard/Private/Øving.setlist');
  expect(account(await state(page)).conflicts).toEqual([]);
  expect((await state(page)).songbooks.map(book => book.name)).toEqual(['Standard']);
});

test('#170 10: a songbook with another local ID than in Dropbox is still left out of the choices', async ({
  page,
  context,
}) => {
  const {library} = await contentInDeletedBand(page, context);
  // As after a first connection that joined a local Band with the one in Dropbox.
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction(['songs', 'songbooks', 'setlists', 'sync'], 'readwrite'),
            sync = tx.objectStore('sync'),
            all = sync.getAll();
          all.onsuccess = () => {
            const state = all.result.find(item => item.id.startsWith('private-account-v1:'));
            sync.put({...state, bindings: {books: {'local-band': 'band'}, songs: {}}});
          };
          tx.objectStore('songbooks').delete('band');
          tx.objectStore('songbooks').put({id: 'local-band', name: 'Band'});
          const song = tx.objectStore('songs').get('band-song');
          song.onsuccess = () => tx.objectStore('songs').put({...song.result, songbookId: 'local-band'});
          const setlist = tx.objectStore('setlists').get('band-list');
          setlist.onsuccess = () => tx.objectStore('setlists').put({...setlist.result, songbookId: 'local-band'});
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await syncPage(page);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toContainText(question);
  await dialog.getByRole('button', {name: /^Sangbok:/}).click();
  await expect(page.getByRole('option')).toHaveText(['Standard']);
  await page.getByRole('option', {name: 'Standard', exact: true}).click();
  await dialog.getByRole('button', {name: 'Flytt', exact: true}).click();
  await expect.poll(() => library().books.band.target).toBe('standard');
});

test('#170 8: a postponed question opens again only at Synkroniser, not after an automatic run', async ({
  page,
  context,
}) => {
  const {mock} = await contentInDeletedBand(page, context, ['Alpha']);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toContainText(question);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  // A change in another song is uploaded by an automatic run, which opens no question.
  await editTitle(page, 'Alpha', 'Local Alpha');
  const alpha = (await savedSongs(page)).find(song => song.title === 'Local Alpha');
  const library = () => JSON.parse(mock.find('/.app/library.json').text);
  await expect.poll(() => mock.find(library().songs[alpha.id].path)?.text).toContain('Local Alpha');
  await expect(page.locator('#header-sync-status')).not.toHaveText('Synkroniserer…');
  await page.waitForTimeout(500);
  await expect(dialog).toHaveCount(0);
  await syncPage(page);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toContainText(question);
});

/** #134: the song Alpha and the setlist Øving, each changed both in Dropbox and here. */
async function songAndSetlistConflict(page, context, titles = ['Alpha']) {
  const mock = await setup(page, context, titles);
  const setlistPath = '/Songbooks/Standard/Private/Øving.setlist';
  const putSetlist = name =>
    page.evaluate(
      name =>
        new Promise((resolve, reject) => {
          const r = indexedDB.open('hobos-songbook-test');
          r.onsuccess = () => {
            const db = r.result,
              tx = db.transaction(['setlists', 'sync'], 'readwrite'),
              journal = tx.objectStore('sync').get('private-local-v1');
            journal.onsuccess = () =>
              tx.objectStore('sync').put({...journal.result, generation: journal.result.generation + 1});
            tx.objectStore('setlists').put({id: 'liste', name, createdAt: 1, songbookId: 'standard', items: []});
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onabort = () => reject(tx.error);
          };
        }),
      name,
    );
  await putSetlist('Øving');
  await synchronize(page);
  await expect.poll(() => Boolean(mock.find(setlistPath))).toBe(true);
  const alpha = (await savedSongs(page)).find(s => s.title === 'Alpha'),
    library = JSON.parse(mock.find('/.app/library.json').text);
  mock.put(library.songs[alpha.id].path, '{t: Alpha}\nFra Dropbox');
  mock.put(setlistPath, JSON.stringify({...JSON.parse(mock.find(setlistPath).text), name: 'Fra Dropbox'}));
  await mutate(page, {originals: [alpha.id]}, false);
  await putSetlist('Lokal');
  return {mock, alpha, setlistFile: () => JSON.parse(mock.find(setlistPath).text)};
}
const songText = 'Sangen "Alpha" er endret både i Dropbox og her lokalt. Hvilken versjon skal gjelde?',
  setlistText = 'Setlisten "Lokal" er endret både i Dropbox og her lokalt. Hvilken versjon skal gjelde?';

test('#134: Synkroniser opens a song conflict and a setlist conflict one at a time, in the order of the list', async ({
  page,
  context,
}) => {
  const {setlistFile} = await songAndSetlistConflict(page, context);
  const dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toContainText(songText);
  expect(account(await state(page)).conflicts.map(c => c.kind)).toEqual(['content', 'setlist']);
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  // The next conflict in the list opens after the first is decided.
  await expect(dialog).toContainText(setlistText);
  await expect(dialog).toHaveCount(1);
  // A click outside postpones the setlist conflict without a change.
  await page.mouse.click(2, page.viewportSize().height - 2);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  expect(setlistFile().name).toBe('Fra Dropbox');
  expect(account(await state(page)).conflicts.map(c => c.kind)).toEqual(['setlist']);
  await page.locator('#dropbox-sync').click();
  await expect(dialog).toContainText(setlistText);
});
