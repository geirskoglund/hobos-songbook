import {test, expect} from './fixtures.mjs';
import {importAndOpenSong, openMenu, tool} from './song-helpers.mjs';
const url = '/hobos-songbook/test/';
test.use({hasTouch: true, isMobile: true, viewport: {width: 390, height: 800}});
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

async function openPause(page) {
  await openMenu(page);
  await page.getByRole('button', {name: 'Setlister', exact: true}).click();
  await page.locator('#add-setlist').click();
  await page.getByRole('button', {name: 'Fortsett', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Pause', exact: true}).click();
}
const popups = [
  {
    name: 'Capo',
    field: 'Capo',
    open: page => tool(page, 'Capo', true),
  },
  {
    name: 'Tempo',
    field: 'Tempo',
    open: page => tool(page, 'Tempo'),
  },
  {name: 'Pause', field: 'Varighet i minutter', open: openPause},
];

/** Ekte berøring gjennom nettleseren, og om nettleseren fortsatt fikk lov til å tolke hvert slipp selv. */
async function touching(page) {
  const cdp = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    window.__allowed = [];
    window.addEventListener('touchend', event => window.__allowed.push(!event.defaultPrevented));
  });
  const send = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints});
  return {
    send,
    async at(control) {
      const box = await control.boundingBox();
      return {x: box.x + box.width / 2, y: box.y + box.height / 2};
    },
    async taps(point, count) {
      for (let n = 0; n < count; n++) {
        await send('touchStart', point);
        await send('touchEnd');
      }
    },
    allowed: () => page.evaluate(() => window.__allowed.splice(0)),
  };
}

for (const {name, field, open} of popups)
  test(`#286: fast taps in ${name} change the value by one each and never let the phone zoom`, async ({page}) => {
    await page.goto(url);
    if (name !== 'Pause') await importAndOpenSong(page, 'trykk.txt', 'Ord');
    await open(page);
    const dialog = page.getByRole('dialog', {name, exact: true}),
      number = dialog.getByRole('spinbutton', {name: field, exact: true}),
      more = dialog.getByRole('button', {name: `Øk ${field.toLowerCase()}`, exact: true}),
      less = dialog.getByRole('button', {name: `Reduser ${field.toLowerCase()}`, exact: true}),
      touch = await touching(page),
      value = expected => expect(number).toHaveAttribute('aria-valuenow', String(expected));
    await value(0);

    await touch.taps(await touch.at(more), 5);
    await value(5);
    await touch.taps(await touch.at(less), 2);
    await value(3);
    await touch.taps(await touch.at(number), 2);
    await value(3);
    expect(await touch.allowed()).toEqual(Array(9).fill(false));

    // Past the minimum and the maximum, where the button is disabled.
    await touch.taps(await touch.at(less), 6);
    await value(0);
    await expect(less).toBeDisabled();
    const max = Number(await number.getAttribute('aria-valuemax'));
    await number.press('End');
    await number.press('ArrowLeft');
    await touch.taps(await touch.at(more), 4);
    await value(max);
    await expect(more).toBeDisabled();
    expect(await touch.allowed()).toEqual(Array(10).fill(false));

    // Zooming with two fingers is left to the browser.
    await number.press('ArrowLeft');
    await value(max - 1);
    await expect(number.locator('..')).toHaveCSS('touch-action', 'manipulation');
    const a = await touch.at(less),
      b = await touch.at(more);
    await touch.send('touchStart', a);
    await touch.send('touchStart', a, b);
    await touch.send('touchEnd', a);
    await touch.send('touchEnd');
    expect(await touch.allowed()).not.toContain(false);
    await value(max - 1);
  });

test('#286: a finger dragged off plus does not change the value', async ({page}) => {
  await page.goto(url);
  await importAndOpenSong(page, 'trykk.txt', 'Ord');
  await tool(page, 'Capo', true);
  const number = page.getByRole('spinbutton', {name: 'Capo', exact: true}),
    touch = await touching(page),
    point = await touch.at(page.getByRole('button', {name: 'Øk capo', exact: true}));
  await touch.send('touchStart', point);
  await touch.send('touchMove', {x: point.x, y: point.y + 60});
  await touch.send('touchEnd');
  await expect(number).toHaveText('0');
  // Also when the finger comes back before it is lifted, in a browser that does not cancel the touch itself.
  await page.getByRole('button', {name: 'Øk capo', exact: true}).evaluate(node => {
    const send = (type, y) => {
      const touch = new Touch({identifier: 1, target: node, clientX: 10, clientY: y}),
        touches = type === 'touchend' ? [] : [touch];
      node.dispatchEvent(new TouchEvent(type, {bubbles: true, cancelable: true, touches, changedTouches: [touch]}));
    };
    send('touchstart', 10);
    send('touchmove', 70);
    send('touchmove', 10);
    send('touchend', 10);
  });
  await expect(number).toHaveText('0');
  await touch.taps(point, 1);
  await expect(number).toHaveText('1');
});

/** Hvor tastaturet er etter hvert trykk: Enter og mellomrom skal virke på det man trykket på. */
for (const {name, field, open} of popups)
  test(`#286: the keyboard continues from what was tapped in ${name}`, async ({page}) => {
    await page.goto(url);
    if (name !== 'Pause') await importAndOpenSong(page, 'trykk.txt', 'Ord');
    await open(page);
    const dialog = page.getByRole('dialog', {name, exact: true}),
      number = dialog.getByRole('spinbutton', {name: field, exact: true}),
      more = dialog.getByRole('button', {name: `Øk ${field.toLowerCase()}`, exact: true}),
      less = dialog.getByRole('button', {name: `Reduser ${field.toLowerCase()}`, exact: true}),
      touch = await touching(page),
      value = expected => expect(number).toHaveAttribute('aria-valuenow', String(expected));
    await touch.taps(await touch.at(more), 2);
    await value(2);
    await expect(more).toBeFocused();
    await page.keyboard.press('Enter');
    await value(3);
    await page.keyboard.press('Space');
    await value(4);
    await less.focus();
    await touch.taps(await touch.at(more), 1);
    await page.keyboard.press('Enter');
    await value(6);
    await touch.taps(await touch.at(number), 1);
    await expect(number).toBeFocused();
    await expect(dialog).toBeVisible();

    // At the maximum, where the tapped button is disabled.
    await number.press('End');
    await number.press('ArrowLeft');
    const max = Number(await number.getAttribute('aria-valuemax'));
    await touch.taps(await touch.at(more), 3);
    await value(max);
    await expect(dialog).toBeFocused();
  });

test('#286: a second finger outside the control makes it no tap', async ({page}) => {
  await page.goto(url);
  await importAndOpenSong(page, 'trykk.txt', 'Ord');
  await tool(page, 'Capo', true);
  const number = page.getByRole('spinbutton', {name: 'Capo', exact: true}),
    touch = await touching(page),
    plus = await touch.at(page.getByRole('button', {name: 'Øk capo', exact: true})),
    outside = {x: 195, y: 700};
  for (const last of [plus, outside]) {
    await touch.send('touchStart', {...plus, id: 1});
    await touch.send('touchStart', {...plus, id: 1}, {...outside, id: 2});
    await touch.send('touchEnd', {...last, id: last === plus ? 1 : 2});
    await touch.send('touchEnd');
  }
  expect(await touch.allowed()).not.toContain(false);
  await expect(number).toHaveText('0');
  // The next tap with one finger counts as usual.
  await touch.taps(plus, 1);
  await expect(number).toHaveText('1');
});
