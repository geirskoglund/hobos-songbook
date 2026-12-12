import {test, expect} from './fixtures.mjs';
import {importAndOpenSong, savedSongs, savedPersonal, tool, editSong} from './song-helpers.mjs';
const url = '/hobos-songbook/test/';
const source =
  '﻿{title: Stille}\r\n{key: C}\r\n{time: 4/4}\r\n{tempo: 100}\r\n[C]Hei på [G]deg\r\n' +
  Array.from({length: 120}, (_, i) => `[C]Linje ${i}`).join('\r\n') +
  '\r\n';

test.beforeEach(async ({page, request}) => {
  await request.post('/__test__/reset');
  await page.goto(url);
});

/**
 * #220: sangflaten byttes ikke ut eller tømmes når en verdi endres i redigeringen. Vakten merker
 * sangflaten og teller alt som ville blinket: at den skjules, tømmes eller byttes ut, eller at
 * rulleposisjonen flytter seg.
 */
async function watchSurface(page) {
  await page.evaluate(() => {
    const article = document.getElementById('song-content'),
      body = document.getElementById('song-body'),
      reader = document.getElementById('reader');
    const seen = {hidden: 0, emptied: 0, replaced: 0, scroll: scrollY};
    new MutationObserver(() => {
      if (reader.style.visibility === 'hidden') seen.hidden++;
    }).observe(reader, {attributes: true, attributeFilter: ['style']});
    new MutationObserver(records => {
      for (const r of records)
        for (const node of r.removedNodes) if (node === body || node.id === 'song-title') seen.replaced++;
      if (!article.childElementCount) seen.emptied++;
    }).observe(article, {childList: true});
    new MutationObserver(() => {
      if (!body.childElementCount) seen.emptied++;
    }).observe(body, {childList: true});
    window.surface = {article, body, seen};
  });
}
async function expectStill(page) {
  // To bilderammer: en utsatt omtegning skal ha skjedd før vakten leses.
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const state = await page.evaluate(() => ({
    ...window.surface.seen,
    sameArticle: document.getElementById('song-content') === window.surface.article,
    sameBody: document.getElementById('song-body') === window.surface.body,
    scrollNow: scrollY,
  }));
  expect(state).toMatchObject({hidden: 0, emptied: 0, replaced: 0, sameArticle: true, sameBody: true});
  expect(state.scrollNow).toBe(state.scroll);
}
async function scrolledEditor(page) {
  await page.setViewportSize({width: 768, height: 700});
  await importAndOpenSong(page, 'stille.cho', source);
  await editSong(page);
  await page.evaluate(() => scrollTo(0, 900));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(900);
}

test('plus in Capo keeps the song surface, scroll and focused control while chords follow', async ({page}) => {
  await scrolledEditor(page);
  await tool(page, 'Capo', true);
  const dialog = page.getByRole('dialog', {name: 'Capo', exact: true});
  await watchSurface(page);
  await dialog.getByRole('button', {name: 'Øk capo', exact: true}).click();
  await expect.poll(async () => (await savedPersonal(page))[0]?.capo).toBe(1);
  await expectStill(page);
  await expect(page.locator('.song-metadata')).toContainText('Capo 1: B');
  await expect(page.locator('.chord[data-original=C]').first()).toHaveText('B');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', {name: 'Øk capo', exact: true})).toBeFocused();
});

test('plus in Tempo keeps the song surface, scroll and focused control while the pill follows', async ({page}) => {
  await scrolledEditor(page);
  await tool(page, 'Tempo');
  const dialog = page.getByRole('dialog', {name: 'Tempo', exact: true});
  await watchSurface(page);
  await dialog.getByRole('button', {name: 'Øk tempo', exact: true}).click();
  await expect.poll(async () => (await savedSongs(page))[0].original).toContain('{tempo: 101}');
  await expectStill(page);
  await expect(page.locator('.tempo-pill')).toContainText('101');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', {name: 'Øk tempo', exact: true})).toBeFocused();
});

test('saving Toneart and Takt keeps the song surface and scroll while chords and pills follow', async ({page}) => {
  await scrolledEditor(page);
  await tool(page, 'Toneart');
  await watchSurface(page);
  const key = page.getByRole('textbox', {name: 'Toneart', exact: true});
  await key.fill('D');
  await key.press('Enter');
  await expect.poll(async () => (await savedSongs(page))[0].key).toBe('D');
  await expectStill(page);
  await expect(page.locator('.chord[data-original=D]').first()).toHaveText('D');
  await tool(page, 'Takt');
  await watchSurface(page);
  const time = page.getByRole('textbox', {name: 'Takt', exact: true});
  await time.fill('3/4');
  await time.press('Enter');
  await expect.poll(async () => (await savedSongs(page))[0].original).toContain('{time: 3/4}');
  await expectStill(page);
  await expect(page.locator('.song-metadata')).toContainText('3/4');
});
