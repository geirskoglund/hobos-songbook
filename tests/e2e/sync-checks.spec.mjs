import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {inSyncWorker, syncWorker} from './sync-thread.mjs';
import {openMenu, importListChecked} from './song-helpers.mjs';

// #269: den lokale lagringen åpnes én gang per synkkjøring, og synken kontrollerer én gang før hvert steg
// som endrer noe i Dropbox. Målt ved synk av 51 sanger.
test.use({serviceWorkers: 'block'});
const url = '/hobos-songbook/test/',
  slow = 30000;

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

/** Teller åpninger av den lokale lagringen og kontroller: lesingene av journalen som avgjør om synken kan fortsette. */
function counting() {
  const counts = {opens: 0, checks: 0};
  globalThis.syncCounts = counts;
  const open = indexedDB.open.bind(indexedDB);
  indexedDB.open = (...args) => {
    const request = open(...args);
    counts.opens++;
    return request;
  };
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (key) {
    const tx = this.transaction;
    if (key === 'private-local-v1' && tx.mode === 'readonly' && tx.objectStoreNames.length === 1) counts.checks++;
    return get.call(this, key);
  };
}

async function seed(page, count) {
  await page.evaluate(
    count =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction(['songs', 'personal', 'sync'], 'readwrite'),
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
          for (let i = 0; i < count; i++) {
            const id = 'bulk-' + i;
            tx.objectStore('songs').put({
              id,
              songbookId: 'standard',
              original: '{t: Bulk ' + i + '}\n[C]Text ' + i,
              title: 'Bulk ' + i,
              key: null,
              origin: {kind: 'local', filename: id + '.cho', importedAt: '2026-11-16'},
            });
            tx.objectStore('personal').put({songId: id, version: 3, chorus: {}, capo: 2});
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
    count,
  );
}

test('#269: synk av 51 sanger åpner den lokale lagringen én gang og kontrollerer før hvert steg', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.addInitScript(counting);
  await inSyncWorker(context, counting);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  // Sangene legges inn uten melding til appen, så bare Synkroniser starter synken.
  await seed(page, 51);
  const threads = [page, syncWorker(page)];
  for (const thread of threads)
    await thread.evaluate(() => Object.assign(globalThis.syncCounts, {opens: 0, checks: 0}));
  const start = mock.calls.length;
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).not.toHaveAttribute('data-syncing', {timeout: slow});
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /, {timeout: slow});
  await expect
    .poll(() => Object.keys(JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}').songs).length)
    .toBe(51);
  const [screen, worker] = await Promise.all(
      threads.map(thread => thread.evaluate(() => ({...globalThis.syncCounts}))),
    ),
    calls = mock.calls.slice(start),
    // The steps that change Dropbox: an upload session's content goes with its start, in one step.
    changing = calls.filter(
      call =>
        ['/upload', '/finish_batch', '/move', '/delete', '/create_folder', '/copy'].some(part =>
          call.endpoint.includes(part),
        ) && !call.endpoint.endsWith('/append_batch'),
    );
  const measured = {screen, worker, calls: calls.length, changing: changing.length};
  test.info().annotations.push({type: 'måling', description: JSON.stringify(measured)});
  console.log('#269 måling', JSON.stringify(measured));
  // The screen and the worker the sync runs in (#282) each open the storage once.
  expect(screen.opens).toBe(1);
  expect(worker.opens).toBe(1);
  // One control when the run starts and one before each step that changes Dropbox.
  expect(worker.checks).toBeGreaterThan(0);
  expect(worker.checks).toBeLessThanOrEqual(changing.length + 1);
  // The screen reads the sync status four times: before the run, after it, and twice to see whether a
  // conflict waits.
  expect(screen.checks).toBeLessThanOrEqual(4);
});

test('#269: en sang som åpnes i en annen fane, stopper synken straks, også mens den henter sanger', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await seed(page, 1);
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /, {timeout: slow});
  const other = await context.newPage();
  await other.goto(url);
  await expect(other.locator('#song-list .row-choice').filter({hasText: 'Bulk 0'})).toBeVisible();
  // Nye sanger fra en annen enhet: synken henter dem én etter én.
  for (let i = 0; i < 12; i++) mock.put(`/Songbooks/Standard/Private/Ny ${i}.cho`, `{t: Ny ${i}}\n[C]Ord ${i}`);
  const start = mock.calls.length,
    release = mock.hold('/files/download', true);
  await page.locator('#dropbox-sync').click();
  await expect.poll(() => mock.calls.slice(start).some(call => call.endpoint.endsWith('/files/download'))).toBe(true);
  // Sangen åpnes i den andre fanen mens synken her venter på svar fra Dropbox.
  await other.locator('#song-list .row-choice').filter({hasText: 'Bulk 0'}).click();
  await expect(other.locator('#song-title')).toHaveText('Bulk 0');
  const opened = mock.calls.length;
  release();
  await expect(page.locator('#dropbox-sync')).not.toHaveAttribute('data-syncing', {timeout: slow});
  const after = mock.calls.slice(opened).map(call => call.endpoint + ' ' + (call.args?.path ?? ''));
  expect(after).toEqual([]);
  // Ingen av de nye sangene er tatt inn på enheten.
  const titles = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            get = db.transaction('songs').objectStore('songs').getAll();
          get.onsuccess = () => {
            db.close();
            resolve(get.result.map(song => song.title));
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );
  expect(titles).toEqual(['Bulk 0']);
});
