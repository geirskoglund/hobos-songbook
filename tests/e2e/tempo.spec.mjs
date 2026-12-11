import {test, expect} from './fixtures.mjs';
import {openMenu, editSong, rawEditor} from './song-helpers.mjs';
const url = '/hobos-songbook/test/';
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

const song = (id, title, original) => ({
  id,
  songbookId: 'standard',
  title,
  key: null,
  original,
  origin: {kind: 'local', filename: `${id}.cho`, importedAt: '2026-01-01'},
});
const songs = [
  song('rask', 'Rask', '{title: Rask}\n{key: Am}\n{time: 3/4}\n{tempo: 120}\n[Am]Ord\n'),
  song('rolig', 'Rolig', '{title: Rolig}\n{key: G}\n[G]Ord\n'),
];
const personal = [{songId: 'rask', version: 3, chorus: {}, capo: 2, tuning: 'Drop D'}];

async function seed(page) {
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await page.evaluate(
    ({songs, personal}) =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction(['songs', 'personal'], 'readwrite');
          for (const item of songs) tx.objectStore('songs').put(item);
          for (const state of personal) tx.objectStore('personal').put(state);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    {songs, personal},
  );
  await page.reload();
  await expect(page.locator('#add-song')).toBeEnabled();
}

const withTempo = ['Am', 'Capo 2: Gm', 'Stemming: Drop D', '3/4', '120 BPM'];

test('#213: tempo is shown last on song rows, setlist rows and pills; a song without tempo shows nothing', async ({
  page,
}) => {
  await seed(page);
  const library = page.locator('#song-list .list-row');
  await expect(library.filter({hasText: 'Rask'}).locator('.row-metadata span')).toHaveText(withTempo);
  await expect(library.filter({hasText: 'Rolig'}).locator('.row-metadata span')).toHaveText(['G', '4/4']);

  // A setlist row shows the same as the row in Sanger.
  await openMenu(page);
  await page.getByRole('button', {name: 'Setlister', exact: true}).click();
  await page.locator('#add-setlist').click();
  await page.getByRole('button', {name: 'Fortsett', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Sanger', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Legg til sanger', exact: true});
  const choices = dialog.getByRole('listbox', {name: 'Sanger'}).getByRole('option');
  for (const title of ['Rask', 'Rolig']) await choices.filter({hasText: title}).click();
  await dialog.getByRole('button', {name: 'Legg til', exact: true}).click();
  await expect(dialog).toHaveCount(0);
  const rows = page.locator('#setlist-items .list-row');
  await expect(rows.nth(0).locator('.row-metadata span')).toHaveText(withTempo);
  await expect(rows.nth(1).locator('.row-metadata span')).toHaveText(['G', '4/4']);

  // The pills in the song view follow the same order, in Visning and Rediger.
  await page.goto(url);
  await library.filter({hasText: 'Rask'}).locator('.row-choice').click();
  const pills = page.locator('.song-metadata > span');
  await expect(pills).toHaveText(withTempo.map(text => text.replace('Stemming: ', '')));
  await expect(pills.last()).toHaveAttribute('class', 'song-key');
  await editSong(page);
  await expect(pills).toHaveText(withTempo.map(text => text.replace('Stemming: ', '')));
  await page.locator('#back').click();
  await library.filter({hasText: 'Rolig'}).locator('.row-choice').click();
  await expect(pills).toHaveText(['G', '4/4']);
  await editSong(page);
  await expect(pills).toHaveText(['G', 'Uten capo', 'Standard stemming', '4/4']);
});

test('#213: Råtekst has {tempo: } after {time: }, inserted like the other tag buttons', async ({page}) => {
  await seed(page);
  await page.locator('#song-list .list-row').filter({hasText: 'Rolig'}).locator('.row-choice').click();
  const field = await rawEditor(page);
  const labels = await page.locator('.raw-tag-toolbar button').evaluateAll(nodes => nodes.map(n => n.textContent));
  expect(labels.indexOf('{tempo: }')).toBe(labels.indexOf('{time: }') + 1);
  await field.focus();
  await field.evaluate(f => f.setSelectionRange(0, 0));
  await page.getByRole('button', {name: 'Sett inn {tempo: }', exact: true}).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('{tempo: }' + songs[1].original);
  expect(await field.evaluate(f => f.selectionStart)).toBe('{tempo: '.length);
});
