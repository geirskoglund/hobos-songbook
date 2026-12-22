import {test, expect} from './fixtures.mjs';
import {
  addStyle,
  openMenu,
  editSong,
  rawEditor,
  savedSongs,
  savedPersonal,
  tool,
  setDisplay,
  openSettings,
  closeSettings,
  selectElement,
} from './song-helpers.mjs';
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
/** #326: i Sanger med Alle valgt står sangboknavnet først. */
const inSanger = details => ['Standard', ...details];
/** #332: radene i Sanger og i setlister viser tempoet i avspilleren, ikke i underteksten. */
const rowTempo = row => row.locator('.row-tempo');

test('#213, #332: song rows and setlist rows show the tempo in the player, and the pills show it last; a song without tempo shows nothing', async ({
  page,
}) => {
  await seed(page);
  const library = page.locator('#song-list .list-row');
  await expect(library.filter({hasText: 'Rask'}).locator('.row-metadata span')).toHaveText(
    inSanger(withTempo.slice(0, -1)),
  );
  await expect(rowTempo(library.filter({hasText: 'Rask'}))).toHaveText('120');
  await expect(library.filter({hasText: 'Rolig'}).locator('.row-metadata span')).toHaveText(inSanger(['G', '4/4']));
  await expect(rowTempo(library.filter({hasText: 'Rolig'}))).toHaveCount(0);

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
  await expect(rows.nth(0).locator('.row-metadata span')).toHaveText(withTempo.slice(0, -1));
  await expect(rows.nth(1).locator('.row-metadata span')).toHaveText(['G', '4/4']);
  // Rediger has the row menu; Visning has the player with its middle in the same place.
  await expect(rowTempo(rows)).toHaveCount(0);
  const middle = box => box.x + box.width / 2,
    menu = await rows.nth(0).locator('.row-menu').boundingBox();
  await page.getByRole('button', {name: 'Visning', exact: true}).click();
  await expect(rowTempo(rows)).toHaveText(['120']);
  expect(middle(await rowTempo(rows).boundingBox())).toBeCloseTo(middle(menu), 0);

  // The pills in the song view follow the same order, in Visning and Rediger.
  await page.goto(url);
  await library.filter({hasText: 'Rask'}).locator('.row-choice').click();
  const pills = page.locator('.song-metadata > *');
  await expect(pills).toHaveText(withTempo.map(text => text.replace('Stemming: ', '')));
  await expect(pills.last()).toHaveClass(/(^| )song-key( |$)/);
  await editSong(page);
  await expect(pills).toHaveText(withTempo.map(text => text.replace('Stemming: ', '')));
  await page.locator('#back').click();
  await library.filter({hasText: 'Rolig'}).locator('.row-choice').click();
  await expect(pills).toHaveText(['G', '4/4']);
  await editSong(page);
  await expect(pills).toHaveText(['G', 'Uten capo', 'Standard stemming', '4/4', 'Uten tempo']);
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

test('#214: Tempo in Filinnhold: tap a tempo, adjust with plus, see it on the song row, remove it with a long press', async ({
  page,
}) => {
  await page.clock.install();
  await seed(page);
  const library = page.locator('#song-list .list-row');
  const saved = async () => (await savedSongs(page)).find(item => item.id === 'rolig').original;
  await library.filter({hasText: 'Rolig'}).locator('.row-choice').click();
  await editSong(page);
  const labels = await page
    .locator('#edit-panel-file button')
    .evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
  expect(labels.indexOf('Tempo')).toBe(labels.indexOf('Takt') + 1);
  await tool(page, 'Tempo');
  const dialog = page.getByRole('dialog', {name: 'Tempo', exact: true}),
    value = dialog.getByRole('spinbutton', {name: 'Tempo', exact: true}),
    pad = dialog.getByText('Trykk takten', {exact: true});
  await expect(value).toHaveText('Uten tempo');
  await expect(dialog.getByRole('button', {name: 'Reduser tempo', exact: true})).toBeDisabled();
  const box = await pad.boundingBox();
  expect(Math.abs(box.height - box.width)).toBeLessThan(1);
  // Four taps half a second apart: 120 BPM from the second tap, saved 2 seconds after the last.
  await page.clock.pauseAt(Date.now() + 60_000);
  for (const [i, shown] of ['Uten tempo', '120 BPM', '120 BPM', '120 BPM'].entries()) {
    if (i) await page.clock.runFor(500);
    await pad.hover();
    await page.mouse.down();
    await page.mouse.up();
    await expect(value).toHaveText(shown);
  }
  expect(await saved()).toBe(songs[1].original);
  await page.clock.runFor(2000);
  await page.clock.resume();
  await expect.poll(saved).toBe('{tempo: 120}\n' + songs[1].original);

  await dialog.getByRole('button', {name: 'Øk tempo', exact: true}).click();
  await expect(value).toHaveText('121 BPM');
  await expect.poll(saved).toBe('{tempo: 121}\n' + songs[1].original);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const pills = page.locator('.song-metadata > *');
  await expect(pills).toHaveText(['G', 'Uten capo', 'Standard stemming', '4/4', '121 BPM']);
  await page.locator('#back').click();
  await expect(rowTempo(library.filter({hasText: 'Rolig'}))).toHaveText('121');

  // A long press on the value removes the tempo at once.
  await library.filter({hasText: 'Rolig'}).locator('.row-choice').click();
  await tool(page, 'Tempo');
  await expect(value).toHaveText('121 BPM');
  await value.hover();
  await page.mouse.down();
  await page.clock.runFor(600);
  await page.mouse.up();
  await expect(value).toHaveText('Uten tempo');
  await expect.poll(saved).toBe(songs[1].original);
  await page.keyboard.press('Escape');
  await expect(pills).toHaveText(['G', 'Uten capo', 'Standard stemming', '4/4', 'Uten tempo']);
  await page.locator('#back').click();
  await expect(library.filter({hasText: 'Rolig'}).locator('.row-metadata span')).toHaveText(inSanger(['G', '4/4']));
  await expect(rowTempo(library.filter({hasText: 'Rolig'}))).toHaveCount(0);
});

test('#214 7: leaving the song or Rediger during a measurement saves it like closing the control, without asking', async ({
  page,
}) => {
  await page.clock.install();
  await seed(page);
  const library = page.locator('#song-list .list-row');
  const saved = async () => (await savedSongs(page)).find(item => item.id === 'rolig').original;
  const pad = page.getByText('Trykk takten', {exact: true});
  const measure = async () => {
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 60_000);
    for (const i of [0, 1]) {
      if (i) await page.clock.runFor(500);
      await pad.hover();
      await page.mouse.down();
      await page.mouse.up();
    }
    await expect(page.getByRole('spinbutton', {name: 'Tempo', exact: true})).toHaveText('120 BPM');
  };
  // The user leaves while the control is still open, within 2 seconds of the last tap.
  await library.filter({hasText: 'Rolig'}).locator('.row-choice').click();
  await tool(page, 'Tempo');
  await measure();
  await page.locator('#back').evaluate(button => button.click());
  await page.clock.resume();
  await expect(page.locator('#library')).toBeVisible();
  await expect(page.getByRole('dialog', {name: 'Ulagrede endringer'})).toHaveCount(0);
  await expect.poll(saved).toBe('{tempo: 120}\n' + songs[1].original);

  // Visning during a measurement saves it too.
  await library.filter({hasText: 'Rolig'}).locator('.row-choice').click();
  await tool(page, 'Tempo');
  await page.getByRole('button', {name: 'Øk tempo', exact: true}).click();
  await expect.poll(saved).toBe('{tempo: 121}\n' + songs[1].original);
  await measure();
  await page.locator('#edit-song').evaluate(button => button.click());
  await page.clock.resume();
  await expect(page.locator('.edit-toolbar')).toHaveCount(0);
  await expect(page.getByRole('dialog', {name: 'Ulagrede endringer'})).toHaveCount(0);
  await expect.poll(saved).toBe('{tempo: 120}\n' + songs[1].original);
});

test('#214: the tempo value sits inside the middle cell, centred between minus and plus, which stay put, also on two lines', async ({
  page,
}, testInfo) => {
  await seed(page);
  const library = page.locator('#song-list .list-row'),
    widen = await page.evaluateHandle(addStyle, '');
  // letter-spacing stands in for wider device fonts: 3px makes «Uten tempo» wider than the old fixed cell, 14px forces two lines.
  for (const [spacing, fontSize] of [
    [3, 22],
    [3, 36],
    [14, 36],
  ]) {
    await setDisplay(page, {fontSize});
    await widen.evaluate((sheet, spacing) => {
      sheet.replaceSync(`.tempo-control [role=spinbutton] { letter-spacing: ${spacing}px; }`);
    }, spacing);
    const positions = [];
    for (const [title, shown, name] of [
      ['Rolig', 'Uten tempo', 'uten'],
      ['Rask', '120 BPM', 'tall'],
    ]) {
      await library.filter({hasText: title}).locator('.row-choice').click();
      await editSong(page);
      await tool(page, 'Tempo');
      const dialog = page.getByRole('dialog', {name: 'Tempo', exact: true}),
        value = dialog.getByRole('spinbutton', {name: 'Tempo', exact: true});
      await expect(value).toHaveText(shown);
      const [less, more, cell, pad, lines, signs] = await Promise.all([
        dialog.getByRole('button', {name: 'Reduser tempo', exact: true}).boundingBox(),
        dialog.getByRole('button', {name: 'Øk tempo', exact: true}).boundingBox(),
        value.boundingBox(),
        dialog.getByText('Trykk takten', {exact: true}).boundingBox(),
        value.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const rects = [...range.getClientRects()],
            all = range.getBoundingClientRect();
          return {
            count: new Set(rects.map(r => Math.round(r.top))).size,
            left: all.left,
            right: all.right,
            top: all.top,
            bottom: all.bottom,
          };
        }),
        // The minus and plus signs themselves: a range around the text node in each button.
        dialog.evaluate(node =>
          ['Reduser tempo', 'Øk tempo'].map(label => {
            const button = node.querySelector(`button[aria-label="${label}"]`),
              range = document.createRange();
            range.selectNodeContents(button);
            const sign = range.getBoundingClientRect(),
              box = button.getBoundingClientRect();
            return {
              left: sign.left,
              right: sign.right,
              centre: (sign.left + sign.right) / 2,
              button: (box.left + box.right) / 2,
            };
          }),
        ),
      ]);
      expect(lines.count).toBe(spacing > 10 ? 2 : 1);
      // The whole text lies inside the middle cell, which lies between the buttons.
      expect(lines.left).toBeGreaterThanOrEqual(cell.x - 0.5);
      expect(lines.right).toBeLessThanOrEqual(cell.x + cell.width + 0.5);
      expect(lines.top).toBeGreaterThanOrEqual(cell.y - 0.5);
      expect(lines.bottom).toBeLessThanOrEqual(cell.y + cell.height + 0.5);
      expect(cell.x).toBeGreaterThanOrEqual(less.x + less.width - 0.5);
      expect(cell.x + cell.width).toBeLessThanOrEqual(more.x + 0.5);
      // Centred between minus and plus, across and in height.
      expect(Math.abs(lines.left - (less.x + less.width) - (more.x - lines.right))).toBeLessThan(1.5);
      // The signs stand in the middle of their buttons, so the sign-to-text gaps are equal on both sides.
      for (const sign of signs) expect(Math.abs(sign.centre - sign.button)).toBeLessThan(1);
      expect(Math.abs(lines.left - signs[0].right - (signs[1].left - lines.right))).toBeLessThan(1.5);
      expect(Math.abs((lines.top + lines.bottom) / 2 - (less.y + less.height / 2))).toBeLessThan(1.5);
      expect(Math.abs(more.y + more.height / 2 - (less.y + less.height / 2))).toBeLessThan(0.5);
      // The row does not run into the tap pad.
      expect(Math.max(cell.y + cell.height, less.y + less.height)).toBeLessThanOrEqual(pad.y + 0.5);
      positions.push([less.x, more.x]);
      await page.screenshot({
        path: testInfo.outputPath(`tempo-${fontSize}-${spacing > 10 ? 'to-linjer' : 'en-linje'}-${name}.png`),
        clip: await dialog.boundingBox(),
      });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await page.locator('#back').click();
      await expect(page.locator('#song-list')).toBeVisible();
    }
    expect(positions[1]).toEqual(positions[0]);
  }
});

test('#223 4: a personal tempo on an imported song without tempo is shown on the song row and in the song view, and never changes the file', async ({
  page,
}) => {
  const imported = {
    ...song('delt', 'Delt', '{title: Delt}\n{key: D}\n[D]Ord\n'),
    origin: {kind: 'external', filename: 'delt.cho', importedAt: '2026-01-01'},
  };
  songs.push(imported);
  try {
    await page.clock.install();
    await seed(page);
  } finally {
    songs.pop();
  }
  const library = page.locator('#song-list .list-row'),
    row = library.filter({hasText: 'Delt'}).locator('.row-metadata span'),
    pills = page.locator('.song-metadata > *');
  const tempo = async () => (await savedPersonal(page)).find(item => item.songId === 'delt')?.tempo;
  const file = async () => (await savedSongs(page)).find(item => item.id === 'delt').original;
  await expect(row).toHaveText(inSanger(['D', '4/4']));

  // Egentilpasning has Tempo after Stemming; the control shows only the personal tempo.
  await library.filter({hasText: 'Delt'}).locator('.row-choice').click();
  await editSong(page);
  const labels = await page
    .locator('#edit-panel-personal button')
    .evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
  expect(labels.indexOf('Tempo')).toBe(labels.indexOf('Stemming') + 1);
  await page.locator('#edit-panel-personal').getByRole('button', {name: 'Tempo', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Tempo', exact: true}),
    value = dialog.getByRole('spinbutton', {name: 'Tempo', exact: true}),
    pad = dialog.getByText('Trykk takten', {exact: true});
  await expect(value).toHaveText('Uten tempo');
  await page.clock.pauseAt(Date.now() + 60_000);
  for (const i of [0, 1, 2, 3]) {
    if (i) await page.clock.runFor(600);
    await pad.hover();
    await page.mouse.down();
    await page.mouse.up();
  }
  await expect(value).toHaveText('100 BPM');
  await page.clock.runFor(2000);
  await page.clock.resume();
  await expect.poll(tempo).toBe(100);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(pills).toHaveText(['D', 'Uten capo', 'Standard stemming', '4/4', '100 BPM']);
  expect(await file()).toBe(imported.original);

  // Visning and the song row show the personal tempo, without their own marking.
  await editSong(page);
  await page.getByRole('button', {name: 'Visning', exact: true}).click();
  await expect(pills).toHaveText(['D', '4/4', '100 BPM']);
  await expect(pills.last()).toHaveClass(/(^| )song-key( |$)/);
  await page.locator('#back').click();
  await expect(row).toHaveText(inSanger(['D', '4/4']));
  await expect(rowTempo(library.filter({hasText: 'Delt'}))).toHaveText('100');

  // «Uten tempo» removes the personal tempo, and the song has no tempo again.
  await library.filter({hasText: 'Delt'}).locator('.row-choice').click();
  await editSong(page);
  await page.locator('#edit-panel-personal').getByRole('button', {name: 'Tempo', exact: true}).click();
  await expect(value).toHaveText('100 BPM');
  await value.hover();
  await page.mouse.down();
  await page.clock.runFor(600);
  await page.mouse.up();
  await expect(value).toHaveText('Uten tempo');
  await expect.poll(tempo).toBe(0);
  await page.keyboard.press('Escape');
  await expect(pills).toHaveText(['D', 'Uten capo', 'Standard stemming', '4/4', 'Uten tempo']);
  await page.locator('#back').click();
  await expect(row).toHaveText(inSanger(['D', '4/4']));
  await expect(rowTempo(library.filter({hasText: 'Delt'}))).toHaveCount(0);
  expect(await file()).toBe(imported.original);
});

test('#223 2, 3: Tempo in Egentilpasning is disabled in own songs and in imported songs with tempo, where the song tempo wins', async ({
  page,
}) => {
  const imported = {
    ...song('delt', 'Delt', '{title: Delt}\n{key: D}\n{tempo: 120}\n[D]Ord\n'),
    origin: {kind: 'external', filename: 'delt.cho', importedAt: '2026-01-01'},
  };
  songs.push(imported);
  // Personal tempi set earlier, on an own song with tempo, an own song without, and the imported song.
  personal.push({songId: 'delt', version: 3, chorus: {}, tempo: 96});
  personal.push({songId: 'rolig', version: 3, chorus: {}, tempo: 80});
  personal[0] = {...personal[0], tempo: 90};
  try {
    await seed(page);
  } finally {
    songs.pop();
    personal.splice(1);
    delete personal[0].tempo;
  }
  const library = page.locator('#song-list .list-row'),
    pills = page.locator('.song-metadata > *'),
    personalTempo = page.locator('#edit-panel-personal').getByRole('button', {name: 'Tempo', exact: true});
  await expect(rowTempo(library.filter({hasText: 'Delt'}))).toHaveText('120');
  await expect(rowTempo(library.filter({hasText: 'Rask'}))).toHaveText('120');
  await expect(rowTempo(library.filter({hasText: 'Rolig'}))).toHaveCount(0);

  for (const [title, shown] of [
    ['Delt', ['D', '4/4', '120 BPM']],
    ['Rask', withTempo.map(text => text.replace('Stemming: ', ''))],
    ['Rolig', ['G', '4/4']],
  ]) {
    await library.filter({hasText: title}).locator('.row-choice').click();
    await expect(pills).toHaveText(shown);
    await editSong(page);
    // An imported song has only Egentilpasning, without tabs.
    if (title !== 'Delt') await page.getByRole('tab', {name: 'Egentilpasning', exact: true}).click();
    await expect(personalTempo).toBeVisible();
    await expect(personalTempo).toBeDisabled();
    // Tempo in Filinnhold stays available in own songs.
    if (title !== 'Delt') {
      await page.getByRole('tab', {name: 'Filinnhold', exact: true}).click();
      await expect(page.locator('#edit-panel-file').getByRole('button', {name: 'Tempo', exact: true})).toBeEnabled();
    }
    await page.getByRole('button', {name: 'Visning', exact: true}).click();
    await page.locator('#back').click();
  }
});

test('#216, #224: the tempo pill plays the tempo and toggles to stop; only a button with a tempo', async ({page}) => {
  await seed(page);
  const library = page.locator('#song-list .list-row');
  const play = page.locator('#reader').getByRole('button', {name: /^Spill av tempo, \d+ BPM$/}),
    stop = page.locator('#reader').getByRole('button', {name: /^Stopp tempo, \d+ BPM$/});

  // Without tempo there is no button, in Visning or Rediger.
  await library.filter({hasText: 'Rolig'}).locator('.row-choice').click();
  await expect(page.locator('#song-title')).toHaveText('Rolig');
  await expect(play).toHaveCount(0);
  await editSong(page);
  await expect(play).toHaveCount(0);
  await page.locator('#back').click();

  // #224: with tempo the tempo pill itself is the button, last in the pill row; there is no separate play button.
  await library.filter({hasText: 'Rask'}).locator('.row-choice').click();
  const pill = page.locator('.song-metadata > :last-child');
  await expect(pill).toHaveAccessibleName('Spill av tempo, 120 BPM');
  await expect(pill).toHaveText('120 BPM');
  await expect(page.locator('.song-metadata button')).toHaveCount(1);
  await expect(play).toHaveCount(1);

  // It looks like the other pills: same height, and the gaps in the row are unchanged.
  const time = page.locator('.song-metadata > :nth-last-child(2)');
  const [pillBox, timeBox, beforeBox] = await Promise.all([
    pill.boundingBox(),
    time.boundingBox(),
    page.locator('.song-metadata > :nth-last-child(3)').boundingBox(),
  ]);
  expect(Math.abs(pillBox.height - timeBox.height)).toBeLessThan(0.5);
  expect(Math.abs(pillBox.y - timeBox.y)).toBeLessThan(0.5);
  expect(
    Math.abs(pillBox.x - (timeBox.x + timeBox.width) - (timeBox.x - (beforeBox.x + beforeBox.width))),
  ).toBeLessThan(0.5);

  // A tap on the text or on the field plays and stops; play becomes stop, and stop becomes play again.
  const text = pill.getByText('120 BPM', {exact: true}),
    field = pill.locator('.tempo-pill-field');
  await text.click();
  await expect(pill).toHaveAccessibleName('Stopp tempo, 120 BPM');
  await expect(stop).toBeVisible();
  await expect(play).toHaveCount(0);
  await field.click();
  await expect(pill).toHaveAccessibleName('Spill av tempo, 120 BPM');
  await field.click();
  await expect(stop).toBeVisible();
  await text.click();
  await expect(play).toBeVisible();

  // At least 44 px to tap in height, without looking bigger.
  for (const dy of [-5, pillBox.height + 5]) {
    await page.mouse.click(pillBox.x + pillBox.width / 2, pillBox.y + dy);
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(play).toBeVisible();
  }

  // Enter and space act like a tap.
  await pill.focus();
  await page.keyboard.press('Enter');
  await expect(stop).toBeVisible();
  await page.keyboard.press(' ');
  await expect(play).toBeVisible();

  // In Rediger it works whatever tool is chosen, and leaves the choice alone.
  await editSong(page);
  await page.getByRole('tab', {name: 'Filinnhold', exact: true}).click();
  const chord = page.getByRole('button', {name: 'Akkorder', exact: true});
  await chord.click();
  await expect(chord).toHaveAttribute('aria-pressed', 'true');
  await play.click();
  await expect(stop).toBeVisible();
  await expect(chord).toHaveAttribute('aria-pressed', 'true');
  await stop.click();
  await expect(play).toBeVisible();
  await expect(chord).toHaveAttribute('aria-pressed', 'true');
  // A chosen element stays chosen.
  await chord.click();
  await expect(chord).toHaveAttribute('aria-pressed', 'false');
  await selectElement(page, page.locator('#song-body .chord[data-chord-start]').first());
  await play.click();
  await expect(stop).toBeVisible();
  await expect(page.locator('[data-element-selected]')).toHaveCount(1);
  await stop.click();
  await expect(play).toBeVisible();
  await expect(page.locator('[data-element-selected]')).toHaveCount(1);
});

test('#332: play on a row in Sanger starts the tempo without opening the song, and play on another row stops the first', async ({
  page,
}) => {
  songs.push(song('sein', 'Sein', '{title: Sein}\n{key: C}\n{tempo: 60}\n[C]Ord\n'));
  try {
    await seed(page);
  } finally {
    songs.pop();
  }
  const player = title => rowTempo(page.locator('#song-list .list-row').filter({hasText: title}));
  await player('Rask').click();
  await expect(player('Rask')).toHaveAccessibleName('Stopp tempo, 120 BPM');
  await expect(page.locator('#library')).toBeVisible();
  await expect(page.locator('#reader')).toBeHidden();
  await player('Sein').click();
  await expect(player('Sein')).toHaveAccessibleName('Stopp tempo, 60 BPM');
  await expect(player('Rask')).toHaveAccessibleName('Spill av tempo, 120 BPM');
  await player('Sein').click();
  await expect(player('Sein')).toHaveAccessibleName('Spill av tempo, 60 BPM');
});

test('#307: the tempo text pulses while the tempo plays, also with reduced motion, and is at rest after stop', async ({
  page,
}) => {
  await page.emulateMedia({reducedMotion: 'reduce'});
  await seed(page);
  await page.locator('#song-list .list-row').filter({hasText: 'Rask'}).locator('.row-choice').click();
  const pill = page.locator('.tempo-pill'),
    text = pill.locator('.tempo-pill-text'),
    background = () => text.evaluate(node => getComputedStyle(node).backgroundColor),
    field = () => pill.locator('.tempo-pill-field').evaluate(node => getComputedStyle(node).backgroundColor);
  const rest = await background(),
    fieldRest = await field(),
    box = await pill.boundingBox();
  // Every background the text has had during two beats.
  const seen = text.evaluate(
    node =>
      new Promise(resolve => {
        const colors = new Set(),
          started = performance.now();
        const look = () => {
          colors.add(getComputedStyle(node).backgroundColor);
          if (performance.now() - started < 1500) requestAnimationFrame(look);
          else resolve([...colors]);
        };
        look();
      }),
  );
  await pill.click();
  expect((await seen).length).toBeGreaterThan(5);
  expect(await field()).toBe(fieldRest);
  expect(await pill.boundingBox()).toEqual(box);
  await pill.click();
  await expect(pill).toHaveAccessibleName('Spill av tempo, 120 BPM');
  expect(await background()).toBe(rest);
});

test('#216 5: playback stops when the song is left, Innstillinger opens or the app is hidden, and does not start again', async ({
  page,
}) => {
  await seed(page);
  const library = page.locator('#song-list .list-row');
  const play = page.locator('#reader').getByRole('button', {name: /^Spill av tempo, \d+ BPM$/}),
    stop = page.locator('#reader').getByRole('button', {name: /^Stopp tempo, \d+ BPM$/});
  await library.filter({hasText: 'Rask'}).locator('.row-choice').click();

  // Innstillinger.
  await play.click();
  await expect(stop).toBeVisible();
  await openSettings(page);
  await closeSettings(page);
  await expect(play).toBeVisible();

  // The app is hidden, also when the screen locks.
  await play.click();
  await expect(stop).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true});
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', {value: 'visible', configurable: true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(play).toBeVisible();

  // Leaving the song: the song opened again shows play.
  await play.click();
  await expect(stop).toBeVisible();
  await page.locator('#back').click();
  await library.filter({hasText: 'Rask'}).locator('.row-choice').click();
  await expect(play).toBeVisible();
});

test('#216 6: changing the tempo during playback stops it', async ({page}) => {
  await seed(page);
  await page.locator('#song-list .list-row').filter({hasText: 'Rask'}).locator('.row-choice').click();
  await editSong(page);
  await page.locator('#reader').getByRole('button', {name: 'Spill av tempo, 120 BPM', exact: true}).click();
  await expect(page.locator('#reader').getByRole('button', {name: 'Stopp tempo, 120 BPM', exact: true})).toBeVisible();
  await tool(page, 'Tempo');
  const dialog = page.getByRole('dialog', {name: 'Tempo', exact: true});
  await dialog.getByRole('button', {name: 'Øk tempo', exact: true}).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.song-metadata > :last-child')).toHaveText('121 BPM');
  await expect(
    page.locator('#reader').getByRole('button', {name: 'Spill av tempo, 121 BPM', exact: true}),
  ).toBeVisible();
});

test('#216 14: fast taps on Trykk takten do not let the phone zoom', async ({page}) => {
  await seed(page);
  await page.locator('#song-list .list-row').filter({hasText: 'Rolig'}).locator('.row-choice').click();
  await tool(page, 'Tempo');
  const pad = page.getByRole('dialog', {name: 'Tempo', exact: true}).getByText('Trykk takten', {exact: true});
  await expect(pad).toBeVisible();
  // Mobile browsers zoom on a fast second tap unless the touch's default action is cancelled.
  const zoomAllowed = await pad.evaluate(node => {
    const touch = new Touch({identifier: 1, target: node, clientX: 10, clientY: 10});
    return node.dispatchEvent(
      new TouchEvent('touchend', {bubbles: true, cancelable: true, touches: [], changedTouches: [touch]}),
    );
  });
  expect(zoomAllowed).toBe(false);
});

/** Holder rede på lydkoblingene appen lager, og lar testen stenge dem slik telefonen gjør i bakgrunnen. */
async function recordAudio(page) {
  await page.addInitScript(() => {
    const Original = window.AudioContext;
    window.__audio = [];
    window.AudioContext = class extends Original {
      constructor(...args) {
        super(...args);
        window.__audio.push(this);
      }
    };
    // Telefonen stenger koblingen: tiden står stille, og å be den fortsette hjelper ikke.
    window.__closeAudio = () =>
      Promise.all(
        window.__audio.map(context => {
          context.resume = () => Promise.resolve();
          return context.state === 'closed' ? undefined : AudioContext.prototype.suspend.call(context);
        }),
      );
  });
}

test('#227 1: after the app has been in the background, play uses a sound connection that runs', async ({page}) => {
  await recordAudio(page);
  await seed(page);
  const play = page.locator('#reader').getByRole('button', {name: 'Spill av tempo, 120 BPM', exact: true}),
    stop = page.locator('#reader').getByRole('button', {name: 'Stopp tempo, 120 BPM', exact: true});
  await page.locator('#song-list .list-row').filter({hasText: 'Rask'}).locator('.row-choice').click();
  await play.click();
  await expect(stop).toBeVisible();
  await page.evaluate(async () => {
    Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true});
    document.dispatchEvent(new Event('visibilitychange'));
    await window.__closeAudio();
    Object.defineProperty(document, 'visibilityState', {value: 'visible', configurable: true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(play).toBeVisible();
  await play.click();
  await expect(stop).toBeVisible();
  const time = () => page.evaluate(() => window.__audio.at(-1).currentTime);
  const before = await time();
  await expect.poll(time).toBeGreaterThan(before + 0.2);
  expect(await page.evaluate(() => window.__audio.at(-1).state)).toBe('running');
});

test('#227 2: play returns after the 16 clicks also when the sound connection stands still', async ({page}) => {
  await recordAudio(page);
  await seed(page);
  const play = page.locator('#reader').getByRole('button', {name: 'Spill av tempo, 120 BPM', exact: true}),
    stop = page.locator('#reader').getByRole('button', {name: 'Stopp tempo, 120 BPM', exact: true});
  await page.locator('#song-list .list-row').filter({hasText: 'Rask'}).locator('.row-choice').click();
  await play.click();
  await stop.click();
  await page.evaluate(() => window.__closeAudio());
  await play.click();
  await expect(stop).toBeVisible();
  // 16 klikk i 120 BPM tar 7,5 sekunder.
  await page.waitForTimeout(6500);
  await expect(stop).toBeVisible();
  await expect(play).toBeVisible({timeout: 4000});
});
