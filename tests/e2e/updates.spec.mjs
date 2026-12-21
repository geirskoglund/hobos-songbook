import {test, expect} from './fixtures.mjs';
import {
  addStyle,
  importAndOpenSong,
  savedSongs,
  openSettings,
  closeSettings,
  openMenu,
  updateButton,
  updateMessage,
} from './song-helpers.mjs';
const url = '/hobos-songbook/test/';
const ready = page => expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
const closeMessage = page => updateMessage(page).getByRole('button', {name: 'Lukk', exact: true});
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('update on first visit activates and reloads without requiring an earlier page reload', async ({
  page,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  await importAndOpenSong(page);
  const before = await savedSongs(page);
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await openSettings(page);
  await page.getByRole('button', {name: 'Oppdater appen', exact: true}).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#settings')).toBeVisible();
  await expect(page.locator('#song-title')).toHaveText('Samme tittel');
  await expect(page.locator('#settings')).toBeVisible();
  await expect(page.locator('#update')).toBeFocused();
  expect(await savedSongs(page)).toEqual(before);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await openSettings(page);
  await page.getByRole('button', {name: 'Se etter oppdatering', exact: true}).click();
  await expect(page.locator('#update-status')).toHaveText('Du har siste tilgjengelige versjon.');
  await expect(updateMessage(page)).toHaveCount(0);
  await closeSettings(page);
  await page.reload();
  await expect(page.locator('#library')).toBeVisible();
  await expect(page.locator('#reader')).toBeHidden();
});

// #314: siden kan åpnes uten at appens offline-del følger den, som når nettleseren er bedt om å hente alt på nytt.
test('a new version waits for Oppdater, and Oppdater works, also when the page was opened past the offline part', async ({
  page,
  context,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  const devtools = await context.newCDPSession(page);
  const loaded = page.waitForEvent('load');
  await devtools.send('Page.reload', {ignoreCache: true});
  await loaded;
  await ready(page);
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect(updateMessage(page)).toBeVisible();
  // The browser would take a new version into use by itself after a second.
  await page.waitForTimeout(1500);
  expect(
    await page.evaluate(async () => {
      const {waiting} = await navigator.serviceWorker.getRegistration();
      return waiting?.state;
    }),
  ).toBe('installed');
  await updateButton(page).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
});

// #314: siden er hentet på nytt og alt den nyeste, mens offline-delen ennå er den gamle.
test('a page opened past the offline part on the latest version does not call the older offline part new', async ({
  page,
  context,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  await page.addInitScript(() => {
    window.announced = [];
    new MutationObserver(() => {
      for (const text of document.querySelectorAll('.message-text')) window.announced.push(text.textContent);
    }).observe(document, {childList: true, subtree: true});
  });
  await request.post('/__test__/update?channel=test');
  const devtools = await context.newCDPSession(page);
  const loaded = page.waitForEvent('load');
  await devtools.send('Page.reload', {ignoreCache: true});
  await loaded;
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).waiting?.state))
    .toBe('installed');
  await openSettings(page);
  await page.getByRole('button', {name: 'Se etter oppdatering', exact: true}).click();
  await expect(page.locator('#update-status')).toHaveText('Du har siste tilgjengelige versjon.');
  expect((await page.evaluate(() => window.announced)).filter(text => /ny versjon/.test(text))).toEqual([]);
});

test('long reading session gets an automatic visible notice; update still needs an explicit choice', async ({
  page,
  request,
}) => {
  await page.clock.install();
  await page.setViewportSize({width: 320, height: 700});
  await page.goto(url);
  await ready(page);
  await importAndOpenSong(
    page,
    'lang.txt',
    '{title: Lang sang}\n' + Array.from({length: 100}, (_, index) => `Linje ${index + 1}\n`).join(''),
  );
  const before = await savedSongs(page);

  await page.evaluate(addStyle, '.song-line {line-height:1.8; min-height:1.8em}');
  await page.evaluate(() => scrollTo(0, 1000));
  const navigations = [];
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) navigations.push(frame.url());
  });
  await request.post('/__test__/update?channel=test');
  await page.clock.fastForward(60_000);
  await expect(updateMessage(page)).toBeVisible();
  const box = await updateMessage(page).boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(700);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  await expect(page.locator('.build')).toContainText('bbbbbbb');
  expect(navigations).toHaveLength(0);
  expect(await savedSongs(page)).toEqual(before);
  const anchor = await page.locator('.song-line').evaluateAll(rows => {
    const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
    const row = rows.find(row => row.getBoundingClientRect().bottom > top);
    return {text: row.textContent, y: row.getBoundingClientRect().top, scroll: scrollY};
  });
  await updateButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#song-title')).toHaveText('Lang sang');
  await expect(page.locator('#reader')).toBeVisible();
  const restored = page.locator('.song-line').filter({hasText: new RegExp(`^${anchor.text}$`)});
  await expect.poll(async () => Math.abs((await restored.boundingBox()).y - anchor.y)).toBeLessThan(1);
  expect(await page.evaluate(() => scrollY)).toBeLessThan(anchor.scroll);
  await expect(page.locator('#settings')).toBeHidden();
  expect(await savedSongs(page)).toEqual(before);
});

for (const trigger of ['focus', 'online']) {
  test(`automatic update check when returning via ${trigger}`, async ({page, request, context}) => {
    await page.goto(url);
    await ready(page);
    if (trigger === 'online') await context.setOffline(true);
    await request.post('/__test__/update?channel=test');
    if (trigger === 'online') await context.setOffline(false);
    else await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(updateMessage(page)).toBeVisible();
    await expect(page.locator('.build')).toContainText('bbbbbbb');
    await updateButton(page).click();
    await expect(page.locator('.build')).toContainText('ccccccc');
  });
}

test('waiting update is announced after reopening; other tabs only reload by choice', async ({
  page,
  request,
  context,
}) => {
  await page.goto(url);
  await ready(page);
  await importAndOpenSong(page, 'første.txt', '{t: Første fane}\n' + 'Første tekst\n'.repeat(120));
  await page.evaluate(() => scrollTo(0, 800));
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect(updateMessage(page)).toBeVisible();
  const other = await context.newPage();
  await other.goto(url);
  await importAndOpenSong(other, 'andre.txt', '{t: Andre fane}\n' + 'Andre tekst\n'.repeat(120));
  await other.evaluate(() => scrollTo(0, 400));
  await expect(updateMessage(other)).toBeVisible();
  await expect(other.locator('.build')).toContainText('bbbbbbb');
  await updateButton(other).click();
  await expect(other.locator('.build')).toContainText('ccccccc');
  await expect(other.locator('#song-title')).toHaveText('Andre fane');
  await expect(other.locator('#reader')).toBeVisible();
  await expect.poll(() => other.evaluate(() => scrollY)).toBe(400);
  await expect(page.locator('.build')).toContainText('bbbbbbb');
  await expect(page.locator('#song-title')).toHaveText('Første fane');
  await updateButton(page).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#song-title')).toHaveText('Første fane');
  await expect(page.locator('#reader')).toBeVisible();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(800);
});

test('update restores library scroll, settings dialog and its scroll position', async ({page, request}) => {
  await page.setViewportSize({width: 320, height: 520});
  await page.goto(url);
  await ready(page);
  for (let index = 0; index < 6; index++) {
    await importAndOpenSong(page, `${index}.txt`, `{t: Sang ${index}}\nTekst`);
    await page.getByRole('button', {name: '← Mine sanger'}).click();
  }
  const before = await savedSongs(page);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  // Meldingen får dekke Innstillinger i den åpne menyen til den lukkes.
  await closeMessage(page).click();
  await openSettings(page);
  await page.locator('#update').scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => ({page: scrollY}));
  await page.getByRole('button', {name: 'Oppdater appen', exact: true}).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#library')).toBeHidden();
  await expect(page.locator('#settings')).toBeVisible();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(position.page);
  expect(await savedSongs(page)).toEqual(before);
  await closeSettings(page);
  await page.getByRole('button', {name: /^Sang 2/}).click();
  await expect(page.locator('#song-title')).toHaveText('Sang 2');
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

for (const sticky of [false, true])
  test(`update restores the selected song, expanded chorus and sticky ${sticky}`, async ({page, request}) => {
    await page.goto(url);
    await ready(page);
    const original =
      '{t: Samme navn}\n{start_of_grid}\n| C . | G . |\n{end_of_grid}\n{soc}\nRefrengtekst\n{eoc}\n{chorus}\n' +
      'Sangtekst\n'.repeat(120);
    await importAndOpenSong(page, 'første.cho', original);
    await page.getByRole('button', {name: '← Mine sanger'}).click();
    await importAndOpenSong(page, 'valgt.cho', original.replace('Refrengtekst', 'Valgt refrengtekst'));
    const before = await savedSongs(page);
    await page.getByRole('button', {name: 'Refreng', exact: true}).click();
    await expect(page.getByRole('button', {name: 'Refreng', exact: true})).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('button', {name: 'Frigjør akkordskjema'}).click();
    if (sticky) await page.getByRole('button', {name: 'Fest akkordskjema'}).click();
    await page.evaluate(() => scrollTo(0, 700));
    await request.post('/__test__/update?channel=test');
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    await updateButton(page).click();
    await expect(page.locator('.build')).toContainText('ccccccc');
    await expect(page.locator('#reader')).toBeVisible();
    await expect(page.locator('#song-content')).toContainText('Valgt refrengtekst');
    await expect(page.getByRole('button', {name: 'Refreng', exact: true})).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#chart-dock')).toHaveAttribute('data-sticky', String(sticky));
    await expect(page.locator('#chart-close')).toBeVisible();
    await expect(page.locator('#chart-close')).toBeEnabled();
    await expect(page.locator('#chart-close')).toHaveAttribute('aria-pressed', String(sticky));
    await expect(page.locator('#chart-close svg > g')).toHaveAttribute('opacity', sticky ? '1' : '.20');
    await expect.poll(() => page.evaluate(() => Math.abs(scrollY - 700))).toBeLessThanOrEqual(1);
    expect(await savedSongs(page)).toEqual(before);
    await page.getByRole('button', {name: '← Mine sanger'}).click();
    const selected = before.find(song => song.origin.filename === 'valgt.cho');
    await page.locator(`[data-song-id="${selected.id}"]`).click();
    await expect(page.locator('#chart-dock')).toHaveAttribute('data-sticky', 'true');
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });

test('update still completes without data loss when session history cannot be written', async ({page, request}) => {
  await page.goto(url);
  await ready(page);
  await importAndOpenSong(page);
  const before = await savedSongs(page);
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect(updateMessage(page)).toBeVisible();
  await page.evaluate(() => {
    History.prototype.replaceState = () => {
      throw new DOMException('History unavailable', 'SecurityError');
    };
  });
  await updateButton(page).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect(page.locator('#library')).toBeVisible();
  expect(await savedSongs(page)).toEqual(before);
});

test('same app build never announces a new version when its worker is repacked or takes control', async ({
  page,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await importAndOpenSong(page);
  const before = await savedSongs(page);
  await request.post('/__test__/update?channel=test&variant=same');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect
    .poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting)))
    .toBe(true);
  await openSettings(page);
  await page.getByRole('button', {name: 'Se etter oppdatering', exact: true}).click();
  await expect(page.locator('#update-status')).toHaveText('Du har siste tilgjengelige versjon.');
  await expect(page.locator('.message')).toHaveCount(0);
  await page.evaluate(async () => {
    await new Promise(resolve => {
      navigator.serviceWorker.addEventListener('controllerchange', resolve, {once: true});
      navigator.serviceWorker.getRegistration().then(reg => reg.waiting.postMessage({type: 'SKIP_WAITING'}));
    });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await openSettings(page);
  await page.getByRole('button', {name: 'Se etter oppdatering', exact: true}).click();
  await expect(page.locator('#update-status')).toHaveText('Du har siste tilgjengelige versjon.');
  await expect(page.locator('.message')).toHaveCount(0);
  expect(await savedSongs(page)).toEqual(before);
});

test('fresh page already on latest build does not announce its older controller or the matching waiting worker', async ({
  page,
  context,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const keeper = await context.newPage();
  await keeper.goto(url);
  await ready(keeper);
  await request.post('/__test__/update?channel=test');
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  // Reproduce fresh HTML arriving while an older worker still controls the page.
  await session.send('Network.setBypassServiceWorker', {bypass: true});
  await page.reload();
  await expect(page.locator('.build')).toContainText('ccccccc');
  await expect
    .poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting)))
    .toBe(true);
  await openSettings(page);
  await page.getByRole('button', {name: 'Se etter oppdatering', exact: true}).click();
  await expect(page.locator('#update-status')).toHaveText('Du har siste tilgjengelige versjon.');
  await expect(updateMessage(page)).toHaveCount(0);
  await session.send('Network.setBypassServiceWorker', {bypass: false});
  await page.evaluate(async () => {
    await new Promise(resolve => {
      navigator.serviceWorker.addEventListener('controllerchange', resolve, {once: true});
      navigator.serviceWorker.getRegistration().then(reg => reg.waiting.postMessage({type: 'SKIP_WAITING'}));
    });
  });
  await openSettings(page);
  await page.getByRole('button', {name: 'Se etter oppdatering', exact: true}).click();
  await expect(page.locator('#update-status')).toHaveText('Du har siste tilgjengelige versjon.');
  await expect(updateMessage(page)).toHaveCount(0);
  await expect(page.locator('.build')).toContainText('ccccccc');
});

test('manual check joins a background check and its result survives subsequent automatic checks', async ({page}) => {
  await page.goto(url);
  await ready(page);
  await openSettings(page);
  await page.locator('#update').click();
  await expect(page.locator('#update-status')).toHaveText('Du har siste tilgjengelige versjon.');
  await page.evaluate(() => {
    const original = ServiceWorkerRegistration.prototype.update;
    const gate = new Promise(resolve => {
      window.releaseUpdateCheck = resolve;
    });
    window.updateChecksStarted = 0;
    window.updateChecksCompleted = 0;
    ServiceWorkerRegistration.prototype.update = async function () {
      window.updateChecksStarted++;
      await gate;
      const result = await original.call(this);
      window.updateChecksCompleted++;
      return result;
    };
    window.dispatchEvent(new Event('focus'));
  });
  await expect.poll(() => page.evaluate(() => window.updateChecksStarted)).toBe(1);
  await openSettings(page);
  await page.locator('#update').click();
  await expect(page.locator('#update-status')).toHaveText('Ser etter oppdatering…');
  await page.evaluate(() => window.releaseUpdateCheck());
  await expect(page.locator('#update')).toBeEnabled();
  await expect(page.locator('#update-status')).toHaveText('Du har siste tilgjengelige versjon.');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => page.evaluate(() => window.updateChecksCompleted)).toBe(2);
  await expect(page.locator('#update-status')).toHaveText('Du har siste tilgjengelige versjon.');
  await expect(page.locator('.message')).toHaveCount(0);
});

async function publish(page, request) {
  await request.post('/__test__/update?channel=test');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
}
test('#294 a closed message comes back when the app starts again, and Innstillinger still updates', async ({
  page,
  request,
}) => {
  await page.goto(url);
  await ready(page);
  await publish(page, request);
  await closeMessage(page).click();
  await expect(page.locator('.message')).toHaveCount(0);
  await page.reload();
  await expect(updateMessage(page)).toBeVisible();
  await expect(page.locator('.build')).toContainText('bbbbbbb');
  await closeMessage(page).click();
  await openSettings(page);
  await page.getByRole('button', {name: 'Oppdater appen', exact: true}).click();
  await expect(page.locator('.build')).toContainText('ccccccc');
});

test('#294 nothing in the app moves when the message comes or goes, and Tab in the menu reaches it', async ({
  page,
  request,
}) => {
  await page.setViewportSize({width: 390, height: 600});
  await page.goto(url);
  await ready(page);
  // Feltets ekte klasse. Publisering selv krever en Dropbox-tilkobling og er ikke det som prøves her.
  await page.evaluate(() => {
    const field = document.createElement('div');
    field.className = 'publication-actions';
    field.innerHTML = '<p>Ingen valg</p><button type="button">Utfør</button>';
    document.querySelector('#app').append(field);
  });
  await openMenu(page);
  const places = () =>
    page.evaluate(() => [
      document.documentElement.scrollHeight,
      ...[...document.querySelectorAll('#app, .publication-actions, #add-song, #main-menu, #main-menu button')].map(
        node => JSON.stringify(node.getBoundingClientRect()),
      ),
    ]);
  const before = await places();
  await publish(page, request);
  await expect(updateMessage(page)).toBeVisible();
  expect(await places()).toEqual(before);

  await page.getByRole('button', {name: 'Innstillinger', exact: true}).focus();
  await page.keyboard.press('Tab');
  await expect(updateButton(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(closeMessage(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#menu-button')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator('.message')).toHaveCount(0);
  expect(await places()).toEqual(before);
  await page.keyboard.press('Tab');
  await expect(page.locator('#main-menu')).toBeVisible();
});
