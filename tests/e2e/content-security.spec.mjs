import {test, expect} from './fixtures.mjs';
import {syncWorker} from './sync-thread.mjs';

// #314: nettleseren stanser skript appen ikke har med, og forbindelser til adresser den ikke skal bruke.
const allowed = [
  'https://api.dropboxapi.com/2/prove',
  'https://content.dropboxapi.com/2/prove',
  'https://raw.githubusercontent.com/prove/sang.cho',
  'https://lrclib.net/api/search',
];
const unknown = [
  'https://ukjent.example/prove',
  'https://www.dropbox.com/prove',
  'https://api.github.com/prove',
  'https://gist.githubusercontent.com/prove',
  'http://lrclib.net/api/search',
];
const ready = page => expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
/** Alle adresser utenfor appen svarer, så bare vernet kan stanse dem. */
const openInternet = context =>
  context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route =>
    route.fulfill({
      headers: {'Access-Control-Allow-Origin': '*'},
      contentType: 'application/javascript',
      body: 'globalThis.smuggled = (globalThis.smuggled ?? []).concat("fremmed adresse")',
    }),
  );
const reached = addresses =>
  Promise.all(
    addresses.map(address =>
      fetch(address).then(
        () => 'svar',
        () => 'stanset',
      ),
    ),
  );
/** Prøver alle måtene et skript kan smugles inn på siden, og gir dem som kjørte. */
const smuggle = page =>
  page.evaluate(async () => {
    window.smuggled = [];
    const script = fill =>
      new Promise(resolve => {
        const element = document.createElement('script');
        element.onload = element.onerror = resolve;
        fill(element);
        document.body.append(element);
        setTimeout(resolve, 1000);
      });
    const code = name => `globalThis.smuggled.push(${JSON.stringify(name)})`;
    await Promise.all([
      script(element => (element.textContent = code('innebygd'))),
      script(element => (element.src = 'https://ukjent.example/skript.js')),
      script(element => (element.src = 'https://raw.githubusercontent.com/prove/skript.js')),
      script(element => (element.src = `data:text/javascript,${encodeURIComponent(code('data'))}`)),
      script(element => (element.src = URL.createObjectURL(new Blob([code('blob')], {type: 'text/javascript'})))),
      // Utenfor testens eget kall, der nettleseren kan tillate eval.
      new Promise(resolve =>
        setTimeout(() => {
          try {
            (0, eval)(code('eval'));
          } catch {
            // Stanset.
          }
          resolve();
        }),
      ),
    ]);
    const button = document.createElement('button');
    button.setAttribute('onclick', code('hendelse'));
    document.body.append(button);
    button.click();
    return window.smuggled;
  });

test.use({provokesPolicy: true});
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

for (const channel of ['app', 'test'])
  test(`#314: ${channel} kjører ikke innsmuglede skript og når ikke ukjente adresser, heller ikke uten nett`, async ({
    page,
    context,
  }) => {
    await openInternet(context);
    await page.goto(`/hobos-songbook/${channel}/`);
    await ready(page);
    expect(await smuggle(page)).toEqual([]);
    expect(await page.evaluate(reached, unknown)).toEqual(unknown.map(() => 'stanset'));
    expect(await page.evaluate(reached, allowed)).toEqual(allowed.map(() => 'svar'));

    await context.setOffline(true);
    await page.reload();
    await ready(page);
    expect(await smuggle(page)).toEqual([]);
    // Uten nett feiler hentingen uansett; vernets egen melding viser at det var det som stanset den.
    const blocked = await page.evaluate(async address => {
      const stopped = new Promise(resolve =>
        document.addEventListener('securitypolicyviolation', event => resolve(event.effectiveDirective), {once: true}),
      );
      await fetch(address).catch(() => {});
      return stopped;
    }, unknown[0]);
    expect(blocked).toBe('connect-src');
  });

test('#314: arbeidstråden for synk har det samme vernet som siden', async ({page, context, keepsPolicy}) => {
  await openInternet(context);
  await page.goto('/hobos-songbook/test/');
  await ready(page);
  await expect.poll(() => Boolean(syncWorker(page))).toBe(true);
  const worker = syncWorker(page);
  expect(await worker.evaluate(reached, unknown)).toEqual(unknown.map(() => 'stanset'));
  expect(await worker.evaluate(reached, allowed)).toEqual(allowed.map(() => 'svar'));
  expect(
    await worker.evaluate(
      () =>
        new Promise(resolve =>
          setTimeout(() => {
            try {
              resolve((0, eval)('"kjørte"'));
            } catch {
              resolve('stanset');
            }
          }),
        ),
    ),
  ).toBe('stanset');
  // Kontrollen alle testene har, ser også bruddene i arbeidstråden.
  await expect.poll(() => unknown.filter(address => !keepsPolicy.some(text => text.includes(address)))).toEqual([]);
});

test('#314: kontrollen av vernet gjelder også en nettleser testen starter selv', async ({
  playwright,
  browserName,
  baseURL,
  keepsPolicy,
}, testInfo) => {
  const context = await playwright[browserName].launchPersistentContext(testInfo.outputPath('profil'), {
    executablePath: testInfo.project.use.launchOptions.executablePath,
    args: ['--no-sandbox'],
    baseURL,
    headless: true,
  });
  const page = context.pages()[0];
  await page.goto('/hobos-songbook/test/');
  await page.evaluate(reached, [unknown[0]]);
  await expect.poll(() => keepsPolicy.some(text => text.includes(unknown[0]))).toBe(true);
  await context.close();
});
