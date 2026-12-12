import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {openMenu, importListChecked} from './song-helpers.mjs';
test.use({serviceWorkers: 'block'});
const url = '/hobos-songbook/test/';
async function state(page) {
  return page.evaluate(
    () =>
      new Promise(resolve => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction(['songs', 'personal', 'songbooks', 'sync']),
            data = {};
          for (const name of ['songs', 'personal', 'songbooks', 'sync']) {
            const q = tx.objectStore(name).getAll();
            q.onsuccess = () => (data[name] = q.result);
          }
          tx.oncomplete = () => {
            db.close();
            resolve(data);
          };
        };
      }),
  );
}
const account = data => data.sync.find(row => row.id.startsWith('private-account-v1:'));
async function syncPage(page) {
  await openMenu(page);
  await page.locator('#main-menu').getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await importListChecked(page);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
}
async function synchronize(page) {
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#dropbox-sync')).toBeEnabled({timeout: 30000});
}
async function setup(page, context) {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await syncPage(page);
  await expect.poll(async () => account(await state(page))?.pending).toBe(false);
  return mock;
}
async function mutate(page, mode, count = 12) {
  await page.evaluate(
    ({mode, count}) =>
      new Promise(resolve => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction(['songs', 'personal', 'songbooks', 'sync'], 'readwrite'),
            store = tx.objectStore('sync'),
            q = store.get('private-local-v1');
          q.onsuccess = () => {
            const j = q.result ?? {id: 'private-local-v1', version: 1, generation: 0, deletedBooks: {}, sessions: {}};
            j.generation++;
            if (mode === 'transfer') {
              j.deletedBooks.standard = {id: 'standard', name: 'Standard', deleted: true};
              tx.objectStore('songbooks').delete('standard');
            }
            store.put(j);
          };
          if (mode === 'seed') {
            for (let i = 0; i < 4; i++) tx.objectStore('songbooks').put({id: 'book-' + i, name: 'Book ' + i});
            for (let i = 0; i < count; i++) {
              const id = 'bulk-' + i;
              tx.objectStore('songs').put({
                id,
                songbookId: 'standard',
                title: 'Song ' + i,
                key: null,
                original: '{t: Song ' + i + '}\nText',
                origin: {kind: 'local', filename: 'Song ' + i + '.cho', importedAt: ''},
              });
              tx.objectStore('personal').put({songId: id, version: 3, chorus: {}, ...(i % 2 ? {capo: 3} : {})});
            }
          }
          if (mode === 'transfer') {
            const songs = tx.objectStore('songs').getAll();
            songs.onsuccess = () => {
              for (const song of songs.result) tx.objectStore('songs').put({...song, songbookId: 'book-0'});
            };
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    {mode, count},
  );
}
const manifest = mock => JSON.parse(mock.find('/.app/library.json').text);
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('a generation change after the sent journal commits but before folder launch persists an unsent job across reload', async ({
  page,
  context,
}) => {
  const mock = await setup(page, context);
  await mutate(page, 'seed', 1);
  await page.evaluate(() => {
    const transact = IDBDatabase.prototype.transaction,
      put = IDBObjectStore.prototype.put,
      interrupted = new WeakSet();
    let armed = true;
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transact.apply(this, args);
      if (tx.mode === 'readwrite' && tx.objectStoreNames.contains('sync'))
        tx.addEventListener(
          'complete',
          () => {
            if (!interrupted.has(tx)) return;
            window.preflightInterrupted = true;
            const next = transact.call(this, 'sync', 'readwrite'),
              q = next.objectStore('sync').get('private-local-v1');
            q.onsuccess = () =>
              put.call(next.objectStore('sync'), {
                ...q.result,
                generation: q.result.generation + 1,
                recoveryRequired: true,
              });
          },
          {once: true},
        );
      return tx;
    };
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (
        armed &&
        this.name === 'sync' &&
        value.namespaceJob?.kind === 'folders' &&
        value.namespaceJob.submitted &&
        value.namespaceJob.entries.some(entry => entry.path === '/Songbooks/Book 0/Private')
      ) {
        armed = false;
        interrupted.add(this.transaction);
      }
      return put.call(this, value, ...args);
    };
  });
  const start = mock.calls.length;
  await synchronize(page);
  expect(await page.evaluate(() => window.preflightInterrupted)).toBe(true);
  let data = await state(page);
  expect(account(data).namespaceJob.submitted).toBe(false);
  expect(account(data).pending).toBe(true);
  expect(mock.find('/Songbooks/Book 0/Private')).toBeUndefined();
  expect(
    mock.calls
      .slice(start)
      .filter(c => c.endpoint.endsWith('/create_folder_batch'))
      .some(c => c.args.paths.includes('/Songbooks/Book 0/Private')),
  ).toBe(false);
  await page.reload();
  await syncPage(page);
  data = await state(page);
  expect(account(data).namespaceJob.submitted).toBe(false);
  await synchronize(page);
  data = await state(page);
  expect(account(data).pending).toBe(false);
  expect(account(data).namespaceJob).toBeUndefined();
  expect(manifest(mock).songs['bulk-0']).toBeTruthy();
  expect(mock.find('/Songbooks/Book 0/Private')).toBeTruthy();
  expect(data.songs).toHaveLength(1);
});
