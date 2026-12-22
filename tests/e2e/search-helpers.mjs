import {expect} from '@playwright/test';
import {openMenu} from './song-helpers.mjs';

const url = '/hobos-songbook/test/';

export const song = (id, title, text = '', extra = {}) => ({
  id,
  songbookId: 'standard',
  title,
  key: 'G',
  original: `{title: ${title}}\n{key: G}\n${text}\n`,
  origin: {kind: 'local', filename: `${id}.cho`, importedAt: '2026-01-01'},
  ...extra,
});
/** Legger sangene rett i lageret, og åpner appen med dem. */
export async function seed(page, songs) {
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await page.evaluate(
    songs =>
      new Promise(resolve => {
        const request = indexedDB.open('hobos-songbook-test');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction(['songs', 'songbooks'], 'readwrite');
          tx.objectStore('songbooks').put({id: 'band', name: 'Band'});
          for (const item of songs) tx.objectStore('songs').put(item);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    songs,
  );
  await page.reload();
  await expect(page.locator('#add-song')).toBeEnabled();
}
export async function goSearch(page) {
  await openMenu(page);
  await page.locator('#main-menu').getByRole('button', {name: 'Søk', exact: true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-page', 'search');
}
export const field = page => page.getByRole('searchbox', {name: 'Søk etter tittel, artist eller tekst'}),
  /** Treffene i Mine sangbøker og i Sanger på nettet. */
  hits = page => page.locator('#search-own .row-choice'),
  onlineHits = page => page.locator('#search-online .row-choice');
