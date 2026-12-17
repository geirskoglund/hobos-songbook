import {test, expect} from './fixtures.mjs';
import {dropboxMock} from './dropbox-mock.mjs';
import {beginImport, goSongs, importAndOpenSong, importListChecked, openMenu, setCapo} from './song-helpers.mjs';

// #289: nettet kommer tilbake mens en synkronisering pågår, og den blir ikke fullført.
const url = '/hobos-songbook/test/',
  lockPath = '/.app/mutation.json',
  finish = '/upload_session/finish_batch_v2';

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

const runs = page =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem('hobos-songbook-test:sync-timing-v1') ?? '[]').map(
      ({trigger, outcome, reason, manual}) => ({trigger, outcome, reason, manual}),
    ),
  );
const library = mock => JSON.parse(mock.find('/.app/library.json')?.text ?? '{"songs":{}}');
const songs = mock => Object.keys(library(mock).songs).length;
const networkBack = page => page.evaluate(() => void window.dispatchEvent(new Event('online')));
const syncing = page => page.locator('#dropbox-sync[data-syncing]');

async function addSong(page, title) {
  await beginImport(page);
  await page
    .locator('#song-file')
    .setInputFiles({name: `${title}.cho`, mimeType: '', buffer: Buffer.from(`{t: ${title}}\nOrd`)});
  await expect(page.locator('#song-list .row-choice').filter({hasText: title})).toBeVisible();
}
/** Opens the app with everything synchronized, then adds a song whose upload is held at `endpoint`. */
async function heldRun(page, context, endpoint = finish) {
  const mock = await dropboxMock(context);
  await page.goto(url);
  await expect.poll(async () => (await runs(page)).length).toBe(1);
  await expect(syncing(page)).toHaveCount(0);
  mock.calls.length = 0;
  const release = mock.hold(endpoint);
  await addSong(page, 'Første');
  await expect.poll(() => mock.calls.some(call => call.endpoint.endsWith(endpoint))).toBe(true);
  expect(await runs(page)).toHaveLength(1);
  return {mock, release};
}
/** The runs after the first one, at start, when no more have come for a while. */
async function settled(page, count) {
  await expect.poll(async () => (await runs(page)).length).toBe(count + 1);
  await page.waitForTimeout(1000);
  await expect(syncing(page)).toHaveCount(0);
  return (await runs(page)).slice(1);
}

test('back before the failure shows: one new run sends the changes by itself', async ({page, context}) => {
  const {mock, release} = await heldRun(page, context);
  await networkBack(page);
  mock.fault(finish, 500);
  release();
  expect(await settled(page, 2)).toMatchObject([
    {trigger: 'lokal endring', outcome: 'failed'},
    {trigger: 'nett tilbake', outcome: 'ok'},
  ]);
  expect(songs(mock)).toBe(1);
});

test('back while the failed run cleans up, with the failure shown: one new run sends the changes by itself', async ({
  page,
  context,
}) => {
  const {mock, release} = await heldRun(page, context);
  // The lock is removed after the failure has been shown.
  const cleanup = mock.hold('/files/upload', false, lockPath);
  mock.fault(finish, 500);
  release();
  await openMenu(page);
  await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
  await expect(page.locator('#sync-status')).toContainText('Synkronisering feilet (Feilkode');
  await expect(syncing(page)).toHaveCount(1);
  await networkBack(page);
  cleanup();
  expect(await settled(page, 2)).toMatchObject([
    {trigger: 'lokal endring', outcome: 'failed'},
    {trigger: 'nett tilbake', outcome: 'ok'},
  ]);
  expect(songs(mock)).toBe(1);
  await expect(page.locator('#sync-status')).not.toContainText('Synkronisering feilet');
});

test('something else that tries to start afterwards does not make the app forget that the network came back', async ({
  page,
  context,
}) => {
  const {mock, release} = await heldRun(page, context);
  await networkBack(page);
  // Navigating tries to start a run too, and is the last to do so.
  await openMenu(page);
  await page.getByRole('button', {name: 'Setlister', exact: true}).click();
  await goSongs(page);
  mock.fault(finish, 500);
  release();
  expect(await settled(page, 2)).toMatchObject([
    {trigger: 'lokal endring', outcome: 'failed'},
    {trigger: 'nett tilbake', outcome: 'ok'},
  ]);
  expect(songs(mock)).toBe(1);
});

test('the new run fails too: no more start until the network comes back again', async ({page, context}) => {
  const {mock, release} = await heldRun(page, context);
  await networkBack(page);
  await networkBack(page);
  mock.fault(finish, 500, 0, {repeat: 2});
  release();
  expect(await settled(page, 2)).toMatchObject([
    {trigger: 'lokal endring', outcome: 'failed'},
    {trigger: 'nett tilbake', outcome: 'failed'},
  ]);
  await networkBack(page);
  expect((await settled(page, 3)).at(-1)).toMatchObject({trigger: 'nett tilbake', outcome: 'ok'});
  expect(songs(mock)).toBe(1);
});

test('back during a run that succeeds starts no extra run', async ({page, context}) => {
  const {mock, release} = await heldRun(page, context);
  await networkBack(page);
  release();
  expect(await settled(page, 1)).toMatchObject([{trigger: 'lokal endring', outcome: 'ok'}]);
  expect(songs(mock)).toBe(1);
});

test('a failed run without the network coming back starts no new run', async ({page, context}) => {
  const {mock, release} = await heldRun(page, context);
  mock.fault(finish, 500);
  release();
  expect(await settled(page, 1)).toMatchObject([{trigger: 'lokal endring', outcome: 'failed'}]);
  expect(songs(mock)).toBe(0);
});

for (const kind of ['song', 'setlist'])
  test(`a ${kind} open when the failed run is done: the new run waits until it is closed`, async ({page, context}) => {
    const mock = await dropboxMock(context),
      section = kind === 'song' ? 'Sanger' : 'Setlister',
      rows = page.locator(kind === 'song' ? '#song-list .row-choice' : '#setlist-list .row-choice'),
      content = page.locator(kind === 'song' ? '#song-title' : '#setlist');
    await page.goto(url);
    await expect.poll(async () => (await runs(page)).length).toBe(1);
    if (kind === 'setlist') {
      await openMenu(page);
      await page.getByRole('button', {name: 'Setlister', exact: true}).click();
      await page.locator('#add-setlist').click();
      await page.getByRole('button', {name: 'Fortsett', exact: true}).click();
      await page.getByLabel('Navn', {exact: true}).fill('Kveld');
      await page.getByRole('button', {name: 'Lagre', exact: true}).click();
      await expect(page.locator('#page-title')).toHaveText('Kveld');
      await page.locator('#back').click();
      await expect(rows).toHaveCount(1);
      await goSongs(page);
    }
    // Everything so far is synchronized.
    await page.waitForTimeout(1000);
    await expect(syncing(page)).toHaveCount(0);
    const release = mock.hold(finish);
    mock.calls.length = 0;
    await addSong(page, 'Første');
    await expect.poll(() => mock.calls.some(call => call.endpoint.endsWith(finish))).toBe(true);
    const before = (await runs(page)).length;
    // The run has failed, and cleans up until the song or setlist is open.
    const cleanup = mock.hold('/files/upload', false, lockPath);
    mock.fault(finish, 500);
    release();
    await expect(page.locator('#sync-status')).toContainText('Synkronisering feilet');
    await networkBack(page);
    await openMenu(page);
    await page.getByRole('button', {name: section, exact: true}).click();
    await rows.first().click();
    await expect(content).toBeVisible();
    cleanup();
    await expect.poll(async () => (await runs(page)).length).toBe(before + 1);
    await page.waitForTimeout(1000);
    expect((await runs(page)).slice(before)).toMatchObject([{outcome: 'failed'}]);
    expect(songs(mock)).toBe(0);
    await page.locator('#back').click();
    await expect.poll(() => songs(mock)).toBe(1);
  });

test('the network drops and returns, and the run is cut short without a failure: one new run sends the changes', async ({
  page,
  context,
}) => {
  const {mock, release} = await heldRun(page, context);
  await context.setOffline(true);
  await context.setOffline(false);
  release();
  expect(await settled(page, 2)).toMatchObject([
    {trigger: 'lokal endring', outcome: 'deferred', reason: 'Forespørselen er avbrutt.'},
    {trigger: 'nett tilbake', outcome: 'ok'},
  ]);
  expect(songs(mock)).toBe(1);
});

for (const ending of ['failed', 'deferred'])
  test(`Synkroniser ${ending === 'failed' ? 'fails' : 'is cut short by the network'}: the new run both sends and fetches`, async ({
    page,
    context,
  }) => {
    const mock = await dropboxMock(context);
    await page.goto(url);
    await importAndOpenSong(page, 'sang.cho', '{t: Avbrutt}\nOrd');
    const id = Object.keys(library(mock).songs)[0],
      capo = () => JSON.parse(mock.find(`/.app/songs/${id}.json`).text).data.capo;
    // A change saved before an interruption waits for Synkroniser.
    await setCapo(page, 3);
    await page.reload();
    await openMenu(page);
    await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
    await importListChecked(page);
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    expect(capo()).not.toBe(3);
    mock.put('/Songbooks/Standard/Private/Hentet.cho', '{t: Hentet}\nOrd');
    const before = (await runs(page)).length,
      release = mock.hold('/list_folder/continue');
    mock.calls.length = 0;
    await page.locator('#dropbox-sync').click();
    await expect.poll(() => mock.calls.some(call => call.endpoint.endsWith('/list_folder/continue'))).toBe(true);
    if (ending === 'failed') {
      await networkBack(page);
      mock.fault('/list_folder/continue', 500);
    } else {
      await context.setOffline(true);
      await context.setOffline(false);
    }
    release();
    await expect(page.locator('#sync-status')).toHaveText(/^Sist synkronisert: /);
    await page.waitForTimeout(1000);
    expect((await runs(page)).slice(before)).toMatchObject([
      {trigger: 'Synkroniser', outcome: ending},
      {trigger: 'nett tilbake', manual: true, outcome: 'ok'},
    ]);
    expect(capo()).toBe(3);
    await goSongs(page);
    await expect(page.locator('#song-list .row-choice').filter({hasText: 'Hentet'})).toBeVisible();
  });

test('Publisering opened while the failed run is under way: the new run starts when the page has been read', async ({
  page,
  context,
}) => {
  const {mock, release} = await heldRun(page, context);
  await networkBack(page);
  await openMenu(page);
  await page.getByRole('button', {name: 'Publisering', exact: true}).click();
  // The page waits its turn to read Dropbox.
  await page.waitForTimeout(300);
  mock.fault(finish, 500);
  release();
  expect(await settled(page, 2)).toMatchObject([
    {trigger: 'lokal endring', outcome: 'failed'},
    {trigger: 'nett tilbake', outcome: 'ok'},
  ]);
  expect(songs(mock)).toBe(1);
});

for (const again of ['no', 'the network', 'a local change'])
  test(`a conflict after a failed Synkroniser is shown when the new runs are done, and the choice is carried out (${again} further run)`, async ({
    page,
    context,
  }) => {
    const mock = await dropboxMock(context),
      path = '/Songbooks/Standard/Private/Øving.setlist',
      file = () => JSON.parse(mock.find(path).text),
      dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true});
    await page.goto(url);
    await expect.poll(async () => (await runs(page)).length).toBe(1);
    await openMenu(page);
    await page.getByRole('button', {name: 'Setlister', exact: true}).click();
    await page.locator('#add-setlist').click();
    await page.getByRole('button', {name: 'Fortsett', exact: true}).click();
    await page.getByLabel('Navn', {exact: true}).fill('Øving');
    await page.getByRole('button', {name: 'Lagre', exact: true}).click();
    await expect(page.locator('#page-title')).toHaveText('Øving');
    await page.locator('#back').click();
    await expect.poll(() => mock.find(path) && file().name).toBe('Øving');
    mock.put(path, JSON.stringify({...file(), name: 'Fra Dropbox'}));
    await page.locator('#setlist-list .row-menu').click();
    await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
    await page.getByLabel('Navn', {exact: true}).fill('Lokal');
    await page.getByRole('button', {name: 'Lagre', exact: true}).click();
    // Postponed, so the next Synkroniser asks again.
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await openMenu(page);
    await page.getByRole('button', {name: 'Synkronisering', exact: true}).click();
    await importListChecked(page);
    await expect(page.locator('#dropbox-sync')).toBeEnabled();
    const before = (await runs(page)).length,
      called = () => mock.calls.filter(call => call.endpoint.endsWith('/list_folder/continue')).length;
    let release = mock.hold('/list_folder/continue');
    mock.calls.length = 0;
    await page.locator('#dropbox-sync').click();
    await expect.poll(called).toBe(1);
    await networkBack(page);
    /** The held run fails, the next one is held, and the dialog is not shown meanwhile. */
    const failHeld = async count => {
      mock.fault('/list_folder/continue', 500);
      const next = mock.hold('/list_folder/continue');
      release();
      release = next;
      await expect.poll(called).toBe(count);
      await page.waitForTimeout(500);
      await expect(dialog).toHaveCount(0);
    };
    await failHeld(2);
    if (again !== 'no') {
      if (again === 'the network') await networkBack(page);
      else await page.evaluate(() => document.dispatchEvent(new Event('library-local-change')));
      await failHeld(3);
    }
    release();
    await expect(dialog).toBeVisible();
    const triggers = (await runs(page)).slice(before).map(run => run.trigger);
    expect(triggers).toEqual([
      'Synkroniser',
      'nett tilbake',
      ...(again === 'no' ? [] : [again === 'the network' ? 'nett tilbake' : 'lokal endring under forrige kjøring']),
    ]);
    await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
    await expect.poll(() => file().name).toBe('Lokal');
    await page.waitForTimeout(500);
    await expect(dialog).toHaveCount(0);
  });

test('a conflict found by an automatic run where a file failed is shown when the new run is done, and the choice is carried out', async ({
  page,
  context,
}) => {
  const mock = await dropboxMock(context),
    path = '/Songbooks/Standard/Private/Øving.setlist',
    file = () => JSON.parse(mock.find(path).text),
    dialog = page.getByRole('dialog', {name: 'Synkroniseringskonflikt', exact: true}),
    calls = endpoint => mock.calls.filter(call => call.endpoint.endsWith(endpoint)).length;
  await page.goto(url);
  await expect.poll(async () => (await runs(page)).length).toBe(1);
  await openMenu(page);
  await page.getByRole('button', {name: 'Setlister', exact: true}).click();
  await page.locator('#add-setlist').click();
  await page.getByRole('button', {name: 'Fortsett', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Øving');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect(page.locator('#page-title')).toHaveText('Øving');
  await page.locator('#back').click();
  await expect.poll(() => mock.find(path) && file().name).toBe('Øving');
  await goSongs(page);
  // A song whose upload fails until the conflict is there, so each run tries it again.
  mock.fault('/upload_session/start', 500, 0, {repeat: 1000});
  await addSong(page, 'Første');
  await expect.poll(async () => (await runs(page)).at(-1).outcome).toBe('failed');
  await openMenu(page);
  await page.getByRole('button', {name: 'Setlister', exact: true}).click();
  await page.waitForTimeout(1000);
  await expect(syncing(page)).toHaveCount(0);
  expect(songs(mock)).toBe(0);
  mock.put(path, JSON.stringify({...file(), name: 'Fra Dropbox'}));
  const before = (await runs(page)).length,
    first = mock.hold('/upload_session/start');
  mock.calls.length = 0;
  await page.locator('#setlist-list .row-menu').click();
  await page.getByRole('menuitem', {name: 'Endre info', exact: true}).click();
  await page.getByLabel('Navn', {exact: true}).fill('Lokal');
  await page.getByRole('button', {name: 'Lagre', exact: true}).click();
  await expect.poll(() => calls('/upload_session/start')).toBe(1);
  await networkBack(page);
  mock.fault('/upload_session/start', 500);
  const second = mock.hold('/upload_session/start');
  first();
  await expect.poll(() => calls('/upload_session/start')).toBe(2);
  await page.waitForTimeout(500);
  await expect(dialog).toHaveCount(0);
  second();
  await expect(dialog).toBeVisible();
  expect((await runs(page)).slice(before)).toMatchObject([{outcome: 'failed'}, {trigger: 'nett tilbake'}]);
  await dialog.getByRole('button', {name: 'Lokal versjon', exact: true}).click();
  await expect.poll(() => file().name).toBe('Lokal');
  await expect(dialog).toHaveCount(0);
});
