import {test, expect} from './fixtures.mjs';
import {mkdir, appendFile} from 'node:fs/promises';
import {dropboxMock} from './dropbox-mock.mjs';
import {beginImport, openMenu, savedSongs} from './song-helpers.mjs';
test.use({serviceWorkers: 'block'});
const url = '/hobos-songbook/test/';
const box = (page, name) => page.getByRole('dialog', {name, exact: true});
const button = (scope, name) => scope.getByRole('button', {name, exact: true});
async function selectFile(page, name, text) {
  await page.locator('#song-file').setInputFiles({name, mimeType: 'text/plain', buffer: Buffer.from(text)});
  await expect(page.locator('#add-song')).toBeEnabled();
}
async function journal(page) {
  return page.evaluate(
    () =>
      new Promise(resolve => {
        const r = indexedDB.open('hobos-songbook-test');
        r.onsuccess = () => {
          const db = r.result,
            q = db.transaction('sync').objectStore('sync').get('private-local-v1');
          q.onsuccess = () => {
            db.close();
            resolve(q.result);
          };
        };
      }),
  );
}
const manifest = mock => JSON.parse(mock.find('/.app/library.json').text);
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
  await mkdir('work/import-flow', {recursive: true});
});

for (const width of [320, 768, 1440])
  test(`import returns to the chosen book, allows another import and uploads without a song session at ${width}px`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({width, height: 800});
    const mock = await dropboxMock(context);
    await page.goto(url);
    await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    await page.locator('#songbook-filter').click();
    await page.getByRole('option', {name: 'Standard', exact: true}).click();
    await page.locator('#add-song').click();
    await page.getByRole('menuitem', {name: 'Importer', exact: true}).click();
    const step = box(page, 'Importer i sangbok');
    await step.getByRole('button', {name: /^Sangbok:/}).click();
    await button(step, 'Ny sangbok').click();
    const name = 'Import ' + width;
    await page.getByLabel('Navn', {exact: true}).fill(name);
    await button(box(page, 'Ny sangbok'), 'Lagre').click();
    await expect(step.getByRole('button', {name: 'Sangbok: ' + name, exact: true})).toBeVisible();
    await expect(page.locator('#songbook-filter')).toHaveText('Standard');
    await button(step, 'Fortsett').click();
    const text = '\uFEFF{t: Første import}\r\n[C]Ord\r\n';
    await selectFile(page, 'første.txt', text);
    await expect(page.locator('#library')).toBeVisible();
    await expect(page.locator('#reader')).toBeHidden();
    await expect(page.locator('#songbook-filter')).toHaveText(name);
    await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
    await expect(page.locator('#song-list')).toContainText('Første import');
    expect((await journal(page)).sessions).toEqual({});
    await expect.poll(() => Object.keys(manifest(mock).songs).length).toBe(1);
    expect(mock.find(`/Songbooks/${name}/Private/første.cho`).text).toBe(text);
    // #262: no copy in Originals, and the new songbook has no Originals folder.
    expect(mock.find(`/Songbooks/${name}/Originals`)).toBeFalsy();
    await page.locator('#add-song').click();
    await page.getByRole('menuitem', {name: 'Importer', exact: true}).click();
    await expect(step.getByRole('button', {name: 'Sangbok: ' + name, exact: true})).toBeVisible();
    await button(step, 'Fortsett').click();
    await selectFile(page, 'andre.txt', '{t: Andre import}\nOrd');
    await expect(page.locator('#library')).toBeVisible();
    await expect(page.locator('#reader')).toBeHidden();
    await expect(page.locator('#song-list .row-choice')).toHaveCount(2);
    expect((await journal(page)).sessions).toEqual({});
    await expect.poll(() => Object.keys(manifest(mock).songs).length).toBe(2);
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    const songs = await savedSongs(page);
    expect(new Set(songs.map(song => song.songbookId)).size).toBe(1);
    await page.reload();
    await expect(page.locator('#songbook-filter')).toHaveText(name);
    await expect(page.locator('#song-list .row-choice')).toHaveCount(2);
    const visual = await page.evaluate(() => {
      const read = id => {
        const e = document.getElementById(id),
          s = getComputedStyle(e),
          r = e.getBoundingClientRect();
        return {
          id,
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          font: s.fontSize,
          color: s.color,
          background: s.backgroundColor,
          outline: s.outlineStyle,
        };
      };
      return {
        viewport: innerWidth,
        overflow: document.documentElement.scrollWidth > innerWidth,
        header: read('page-title'),
        filter: read('songbook-filter'),
        add: read('add-song'),
        rows: [...document.querySelectorAll('#song-list .row-choice')].map(e => ({
          height: e.getBoundingClientRect().height,
          font: getComputedStyle(e).fontSize,
        })),
      };
    });
    expect(visual.overflow).toBe(false);
    expect(visual.filter.height).toBeGreaterThanOrEqual(44);
    expect(visual.add.height).toBeGreaterThanOrEqual(44);
    expect(visual.rows.every(row => row.height >= 44)).toBe(true);
    await appendFile('work/import-flow/visual.jsonl', JSON.stringify(visual) + '\n');
    await page.screenshot({path: `work/import-flow/list-${width}.png`, fullPage: true});
    await page.locator(`[data-song-id="${songs[0].id}"]`).click();
    await expect(page.locator('#reader')).toBeVisible();
    expect(Object.values((await journal(page)).sessions).some(session => session.songId === songs[0].id)).toBe(true);
  });

test('offline import errors and cancellation keep the filter; retry returns to the target list exactly once', async ({
  page,
  context,
}) => {
  await dropboxMock(context, {connected: false});
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await openMenu(page);
  await button(page, 'Sangbøker').click();
  await page.locator('#add-songbook').click();
  await page.getByLabel('Navn', {exact: true}).fill('Band');
  await button(box(page, 'Ny sangbok'), 'Lagre').click();
  await openMenu(page);
  await button(page, 'Sanger').click();
  await page.locator('#songbook-filter').click();
  await page.getByRole('option', {name: 'Standard', exact: true}).click();
  await context.setOffline(true);
  await beginImport(page, 'Band');
  await selectFile(page, 'feil.txt', Buffer.from([0xff, 0xfe]));
  await expect(page.locator('#library-status')).toBeVisible();
  await expect(page.locator('#library-status')).toHaveText('Innholdet i feil.txt kunne ikke leses');
  await expect(page.locator('#library-status')).toHaveAttribute('data-error', 'true');
  await expect(page.locator('#songbook-filter')).toHaveText('Standard');
  expect(await savedSongs(page)).toEqual([]);
  await beginImport(page, 'Band');
  await page.locator('#song-file').setInputFiles([]);
  await expect(page.locator('#songbook-filter')).toHaveText('Standard');
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const r = add.apply(this, args);
      if (this.name === 'songs') this.transaction.abort();
      return r;
    };
    window.restoreImport = () => (IDBObjectStore.prototype.add = add);
  });
  await beginImport(page, 'Band');
  await selectFile(page, 'gyldig.txt', '{t: Lagret etter feil}\nOrd');
  await expect(page.locator('#library-status')).toBeVisible();
  await expect(page.locator('#library-status')).toHaveAttribute('data-error', 'true');
  await expect(page.locator('#songbook-filter')).toHaveText('Standard');
  expect(await savedSongs(page)).toEqual([]);
  await page.evaluate(() => window.restoreImport());
  await beginImport(page, 'Band');
  await selectFile(page, 'gyldig.txt', '{t: Lagret etter feil}\nOrd');
  await expect(page.locator('#library')).toBeVisible();
  await expect(page.locator('#reader')).toBeHidden();
  await expect(page.locator('#songbook-filter')).toHaveText('Band');
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
  expect((await journal(page)).sessions).toEqual({});
  expect(await savedSongs(page)).toHaveLength(1);
  await context.setOffline(false);
  await page.reload();
  await expect(page.locator('#songbook-filter')).toHaveText('Band');
  await expect(page.locator('#song-list .row-choice')).toHaveCount(1);
});

const files = list =>
  list.map(([name, text]) => ({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.isBuffer(text) ? text : Buffer.from(text),
  }));

test('#190: several files are imported in order with one dialog per problem, and the upload waits for the end', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  await beginImport(page);
  await page.locator('#song-file').setInputFiles(files([['Kopi.cho', '{t: Første}\nOrd']]));
  await expect.poll(async () => (await savedSongs(page)).length).toBe(1);
  await expect.poll(() => Object.keys(manifest(mock).songs).length).toBe(1);
  await beginImport(page);
  await page.locator('#song-file').setInputFiles(
    files([
      ['Uten tittel.txt', '\uFEFFOrd\r\n'],
      ['tom.cho', ' \n'],
      ['Kopi.cho', '{t: Kopi}\nOrd'],
      ['bilde.png', 'ikke tekst'],
      ['Kopi.cho', '{t: Kopi igjen}\nOrd'],
      ['Siste.cho', '{t: Siste}\nOrd'],
    ]),
  );
  const problem = box(page, 'Importer');
  await expect(problem).toContainText('Innholdet i tom.cho kunne ikke leses');
  await expect(page.locator('#library-status')).toHaveText('Importerer 2 av 6…');
  expect(await problem.locator('footer button').allTextContents()).toEqual(['Avslutt', 'Fortsett']);
  expect(Object.keys(manifest(mock).songs)).toHaveLength(1);
  await button(problem, 'Fortsett').click();
  const copy = box(page, 'Importer kopi');
  await expect(copy).toContainText('Fil Kopi.cho er allerede importert. Vil du importere en kopi?');
  expect(await copy.locator('footer button').allTextContents()).toEqual(['Avslutt', 'Hopp over', 'Importer']);
  await expect(copy.locator('footer')).toHaveAttribute('data-count', '3');
  await button(copy, 'Importer').click();
  await expect(problem).toContainText('Innholdet i bilde.png kunne ikke leses');
  await button(problem, 'Fortsett').click();
  await expect(copy).toBeVisible();
  await button(copy, 'Hopp over').click();
  await expect(copy).toBeHidden();
  await expect(page.locator('#library')).toBeVisible();
  await expect(page.locator('#songbook-filter')).toHaveText('Standard');
  await expect
    .poll(async () => (await savedSongs(page)).map(song => song.title).sort())
    .toEqual(['Første', 'Kopi', 'Siste', 'Uten tittel']);
  expect((await savedSongs(page)).find(song => song.title === 'Uten tittel').original).toBe(
    '\uFEFF{title: Uten tittel}\r\nOrd\r\n',
  );
  await expect.poll(() => Object.keys(manifest(mock).songs).length).toBe(4);
  expect(mock.find('/Songbooks/Standard/Private/Uten tittel.cho').text).toBe('\uFEFF{title: Uten tittel}\r\nOrd\r\n');
  expect([...mock.entries.values()].filter(entry => /\/Originals(\/|$)/i.test(entry.path_display ?? ''))).toEqual([]);
  expect(mock.find('/Songbooks/Standard/Private/Kopi (2).cho').text).toBe('{t: Kopi}\nOrd');
});

test('#190: Avslutt stops the import, keeps the songs already imported, and a too large file is not read', async ({
  page,
  context,
}) => {
  await dropboxMock(context, {connected: false});
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await beginImport(page);
  await page.locator('#song-file').setInputFiles(
    files([
      ['Først.cho', '{t: Først}'],
      ['Stor.cho', Buffer.alloc(10_000_001, 65)],
      ['Etter.cho', '{t: Etter}'],
    ]),
  );
  const problem = box(page, 'Importer');
  await expect(problem).toContainText('Stor.cho er større enn 10 MB');
  await button(problem, 'Avslutt').click();
  await expect(problem).toBeHidden();
  await expect(page.locator('#add-song')).toBeEnabled();
  expect((await savedSongs(page)).map(song => song.title)).toEqual(['Først']);
  await beginImport(page);
  await page.locator('#song-file').setInputFiles(
    files([
      ['Først.cho', '{t: Igjen}'],
      ['Etter.cho', '{t: Etter}'],
    ]),
  );
  const copy = box(page, 'Importer kopi');
  await expect(copy).toContainText('Fil Først.cho er allerede importert.');
  await page.keyboard.press('Escape');
  await expect(copy).toBeHidden();
  await expect(page.locator('#add-song')).toBeEnabled();
  expect(await savedSongs(page)).toHaveLength(1);
  await beginImport(page);
  await page.locator('#song-file').setInputFiles(files([['Stor.cho', Buffer.alloc(10_000_001, 65)]]));
  await expect(page.locator('#library-status')).toHaveText('Stor.cho er større enn 10 MB');
  await expect(page.locator('#library-status')).toHaveAttribute('data-error', 'true');
  await beginImport(page);
  await page.locator('#song-file').setInputFiles(files([['Først.cho', '{t: Igjen}']]));
  const single = box(page, 'Importer kopi');
  await expect(single).toContainText('Fil Først.cho er allerede importert. Vil du importere en kopi?');
  expect(await single.locator('footer button').allTextContents()).toEqual(['Avbryt', 'Importer']);
  await button(single, 'Avbryt').click();
  expect(await savedSongs(page)).toHaveLength(1);
});

test('#190: a failed save stops the import with the error and keeps the songs already saved', async ({
  page,
  context,
}) => {
  await dropboxMock(context, {connected: false});
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    let songs = 0;
    IDBObjectStore.prototype.add = function (...args) {
      const r = add.apply(this, args);
      if (this.name === 'songs' && ++songs === 2) this.transaction.abort();
      return r;
    };
  });
  await beginImport(page);
  await page.locator('#song-file').setInputFiles(
    files([
      ['En.cho', '{t: En}'],
      ['To.cho', '{t: To}'],
      ['Tre.cho', '{t: Tre}'],
    ]),
  );
  await expect(page.locator('#library-status')).toHaveAttribute('data-error', 'true');
  await expect(page.locator('#library-status')).toContainText('Kunne ikke lagre sangen.');
  await expect(page.locator('#add-song')).toBeEnabled();
  expect((await savedSongs(page)).map(song => song.title)).toEqual(['En']);
});

test('#191: Word and LibreOffice files are imported without network to .cho files, with no copy in Originals', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  expect((await page.locator('#song-file').getAttribute('accept')).split(',')).toEqual(
    expect.arrayContaining(['.txt', '.cho', '.docx', '.odt']),
  );
  await context.setOffline(true);
  await beginImport(page);
  // Prøvefilene er laget med Word; .odt-filen er lagret av Word som OpenDocument-tekst.
  const fixture = name => `tests/fixtures/documents/${name}`;
  await page
    .locator('#song-file')
    .setInputFiles([fixture('tittel.docx'), fixture('utelatt.word.odt'), fixture('skadet.docx')]);
  const problem = box(page, 'Importer');
  await expect(problem).toContainText('Innholdet i skadet.docx kunne ikke leses');
  await button(problem, 'Fortsett').click();
  await expect
    .poll(async () => (await savedSongs(page)).map(song => song.title).sort())
    .toEqual(['Nordlys', 'utelatt.word']);
  const songs = await savedSongs(page);
  expect(songs.find(song => song.title === 'utelatt.word').original).toBe(
    '{title: utelatt.word}\nSangen\nFørste linje\nAndre linje\n',
  );
  await context.setOffline(false);
  await openMenu(page);
  await button(page, 'Synkronisering').click();
  await page.locator('#dropbox-sync').click();
  await expect.poll(() => Object.keys(manifest(mock).songs).length).toBe(2);
  expect(mock.find('/Songbooks/Standard/Private/tittel.cho').text).toMatch(/^\{title: Nordlys\}\nC {7}G\/B {5}Am\n/);
  expect(mock.find('/Songbooks/Standard/Private/utelatt.word.cho').text).toBe(
    songs.find(s => s.title === 'utelatt.word').original,
  );
  expect([...mock.entries.values()].filter(entry => /\/Originals\//i.test(entry.path_display ?? ''))).toEqual([]);
});

test('#192: RTF files are imported without network to .cho files, with no copy in Originals', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  await expect(page.locator('#dropbox-sync')).toBeEnabled();
  expect((await page.locator('#song-file').getAttribute('accept')).split(',')).toContain('.rtf');
  await context.setOffline(true);
  await beginImport(page);
  // tittel.rtf og skadet.rtf er laget med Word; textedit-etterligning.rtf er håndlaget etter TextEdits RTF.
  const fixture = name => `tests/fixtures/documents/${name}`;
  await page
    .locator('#song-file')
    .setInputFiles([fixture('tittel.rtf'), fixture('textedit-etterligning.rtf'), fixture('skadet.rtf')]);
  const problem = box(page, 'Importer');
  await expect(problem).toContainText('Innholdet i skadet.rtf kunne ikke leses');
  await button(problem, 'Fortsett').click();
  await expect
    .poll(async () => (await savedSongs(page)).map(song => song.title).sort())
    .toEqual(['Nordlys', 'textedit-etterligning']);
  const songs = await savedSongs(page);
  expect(songs.find(song => song.title === 'textedit-etterligning').original).toMatch(
    /^\{title: textedit-etterligning\}\nBlåbærsyltetøy\n\nG {7}D {7}Em\nOver fjellet\nbrenner lyset\n/,
  );
  await context.setOffline(false);
  await openMenu(page);
  await button(page, 'Synkronisering').click();
  await page.locator('#dropbox-sync').click();
  await expect.poll(() => Object.keys(manifest(mock).songs).length).toBe(2);
  expect(mock.find('/Songbooks/Standard/Private/tittel.cho').text).toMatch(/^\{title: Nordlys\}\nC {7}G\/B {5}Am\n/);
  expect(mock.find('/Songbooks/Standard/Private/textedit-etterligning.cho').text).toBe(
    songs.find(song => song.title === 'textedit-etterligning').original,
  );
  expect([...mock.entries.values()].filter(entry => /\/Originals\//i.test(entry.path_display ?? ''))).toEqual([]);
});

test.describe('#193 PDF', () => {
  test.use({serviceWorkers: 'allow'});
  test('PDF files are imported without network, and the PDF reader is fetched only when a PDF is imported', async ({
    page,
    context,
  }) => {
    await page.goto(url);
    await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
    expect((await page.locator('#song-file').getAttribute('accept')).split(',')).toContain('.pdf');
    const pdfReader = () =>
      page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .map(entry => new URL(entry.name).pathname)
          .filter(path => /\/assets\/pdf/.test(path)),
      );
    expect(await pdfReader()).toEqual([]);
    await context.setOffline(true);
    await beginImport(page);
    // Prøvefilene er laget med Word; skannet.pdf har bare et bilde av tekst.
    const fixture = name => `tests/fixtures/documents/${name}`;
    await page.locator('#song-file').setInputFiles([fixture('en-spalte.pdf'), fixture('skannet.pdf')]);
    const problem = box(page, 'Importer');
    await expect(problem).toContainText('Innholdet i skannet.pdf kunne ikke leses');
    await button(problem, 'Fortsett').click();
    await expect.poll(async () => (await savedSongs(page)).map(song => song.title)).toEqual(['Nordlys']);
    expect((await savedSongs(page))[0].original).toMatch(
      /^\{title: Nordlys\}\nC {12}G {7}Am\nOver fjellet brenner lyset\n\n/,
    );
    expect((await pdfReader()).length).toBeGreaterThan(0);
  });
});
