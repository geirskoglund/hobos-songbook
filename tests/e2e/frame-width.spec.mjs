import {test, expect} from './fixtures.mjs';
import {importAndOpenSong, editSong, rawEditor, openMenu, closeMenu} from './song-helpers.mjs';
const url = '/hobos-songbook/test/';
test.beforeEach(async ({page, request}) => {
  await request.post('/__test__/reset');
  await page.goto(url);
});

/** Horizontal extent of the app frame and of the given selectors, in CSS pixels. */
const extents = (page, selectors) =>
  page.evaluate(selectors => {
    const box = selector => {
      // The first rendered match; hidden pages keep their own copies of shared controls.
      const rect = [...document.querySelectorAll(selector)]
        .map(node => node.getBoundingClientRect())
        .find(r => r.width);
      return rect && {left: rect.left, right: rect.right, top: rect.top, height: rect.height};
    };
    return {
      viewport: document.documentElement.clientWidth,
      height: innerHeight,
      frame: box('#app'),
      ...Object.fromEntries(selectors.map(s => [s, box(s)])),
    };
  }, selectors);
const expectSpan = (actual, expected) => {
  expect(actual.left).toBeCloseTo(expected.left, 0);
  expect(actual.right).toBeCloseTo(expected.right, 0);
};

// #138: on wide windows the bars follow the 1360 px app frame; narrower windows are unchanged (full width).
for (const width of [390, 1024, 1440, 1920])
  test(`#138: top bar, tabs, toolbar and E01 share the app frame at ${width}px`, async ({page}) => {
    await page.setViewportSize({width, height: 900});
    await importAndOpenSong(page, 'ramme.cho', '{title: Ramme}\n[C]Kort linje\n');
    await editSong(page);
    const bars = ['.topbar', '.edit-toolbar'];
    const edit = await extents(page, [...bars, '.tab-switcher', 'main']);
    const frame = {
      left: Math.max(0, (edit.viewport - 1360) / 2),
      right: Math.min(edit.viewport, (edit.viewport + 1360) / 2),
    };
    expectSpan(edit.frame, frame);
    for (const bar of bars) expectSpan(edit[bar], frame);
    expect(edit['.tab-switcher'].left).toBeGreaterThanOrEqual(frame.left);
    expect(edit['.tab-switcher'].right).toBeLessThanOrEqual(frame.right);
    // The song text keeps its centred 1000 px column.
    expect(edit.main.left + edit.main.right).toBeCloseTo(edit.viewport, 0);
    expect(edit.main.right - edit.main.left).toBeCloseTo(Math.min(edit.viewport, 1000), 0);

    await rawEditor(page);
    const raw = await extents(page, ['.raw-editor']);
    expectSpan(raw['.raw-editor'], frame);
    expect(raw['.raw-editor'].top).toBe(0);
    expect(raw['.raw-editor'].height).toBeCloseTo(raw.height, 0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.raw-editor')).toHaveCount(0);

    for (const destination of ['Sanger', 'Setlister', 'Sangbøker', 'Synkronisering', 'Innstillinger']) {
      await openMenu(page);
      const menu = await extents(page, ['#main-menu']);
      expect(menu['#main-menu'].right).toBeCloseTo(frame.right, 0);
      await page.getByRole('button', {name: destination, exact: true}).click();
      await closeMenu(page);
      // H01 stands 24 px inside the frame's right edge on the list pages; in Sanger with songs it stands 12 px
      // before the alphabet strip, so it is not under it (#318).
      const listPage = ['Sanger', 'Setlister', 'Sangbøker'].includes(destination);
      if (listPage) await expect(page.locator('.floating-action').filter({visible: true})).toBeVisible();
      const shell = await extents(page, ['.topbar', '.floating-action', '.alphabet-strip']);
      expectSpan(shell['.topbar'], frame);
      if (destination === 'Sanger')
        expect(shell['.alphabet-strip'].left - shell['.floating-action'].right).toBeCloseTo(12, 0);
      else if (listPage) expect(frame.right - shell['.floating-action'].right).toBeCloseTo(24, 0);
    }

    await openMenu(page);
    await page.getByRole('button', {name: 'Setlister', exact: true}).click();
    await page.locator('#add-setlist').click();
    await page
      .getByRole('dialog', {name: 'Opprett i sangbok', exact: true})
      .getByRole('button', {name: 'Fortsett', exact: true})
      .click();
    await page.getByLabel('Navn', {exact: true}).fill('Ramme');
    await page.getByRole('button', {name: 'Lagre', exact: true}).click();
    await page.locator('#add-setlist-item').click();
    await page.getByRole('menuitem', {name: 'Sanger', exact: true}).click();
    await expect(page.getByRole('dialog', {name: 'Legg til sanger', exact: true})).toBeVisible();
    const add = await extents(page, ['.add-songs']);
    expectSpan(add['.add-songs'], frame);
    expect(add['.add-songs'].top).toBe(0);
    expect(add['.add-songs'].height).toBeCloseTo(add.height, 0);
  });
