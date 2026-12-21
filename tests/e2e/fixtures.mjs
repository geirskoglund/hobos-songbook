import {test as base, expect} from '@playwright/test';
import {e2eOrigin} from '../../scripts/e2e-ports.mjs';

export * from '@playwright/test';

/**
 * A test that reads the song storage without a version right after the page loads, waits until the app has
 * created it. The app reads its saved Dropbox connection first (#281); without the wait, the test's read
 * could create an empty storage before the app does, and then wait for it forever. Opens with a version,
 * as the app's own and a test's seeding of an older version, are not touched.
 */
function waitForSongStorage() {
  if (indexedDB.open.waitsForSongStorage) return;
  const open = indexedDB.open.bind(indexedDB);
  indexedDB.open = function (name, ...version) {
    if (version.length || !/^hobos-songbook-(test|production)$/.test(name)) return open(name, ...version);
    const pending = new EventTarget();
    pending.onsuccess = pending.onerror = pending.onupgradeneeded = pending.onblocked = null;
    (async () => {
      for (let tries = 0; tries < 100; tries++) {
        if ((await indexedDB.databases()).some(database => database.name === name)) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const request = open(name);
      for (const type of ['success', 'error', 'upgradeneeded', 'blocked'])
        request.addEventListener(type, event => {
          Object.defineProperty(pending, 'result', {configurable: true, get: () => request.result});
          Object.defineProperty(pending, 'error', {configurable: true, get: () => request.error});
          Object.defineProperty(pending, 'transaction', {configurable: true, get: () => request.transaction});
          pending[`on${type}`]?.call(pending, event);
          pending.dispatchEvent(new Event(type));
        });
    })();
    return pending;
  };
  indexedDB.open.waitsForSongStorage = true;
}

/** What the browser has stopped because of the app's Content Security Policy (#314), in the running test. */
const breaches = [],
  watched = new WeakSet();
/**
 * The browser reports a breach in the sync worker only to the worker itself. The worker's code is the only script
 * the app makes an address for, so the listener that passes it on is put first in it.
 */
function reportFromWorker() {
  const listen = `self.addEventListener('securitypolicyviolation', event =>
    console.error('Content Security Policy, ' + event.effectiveDirective + ': ' + event.blockedURI));\n`;
  const create = URL.createObjectURL.bind(URL);
  URL.createObjectURL = blob =>
    create(/javascript/.test(blob.type) ? new Blob([listen, blob], {type: blob.type}) : blob);
}
async function watchPolicy(context) {
  if (watched.has(context)) return;
  watched.add(context);
  // Testene spør aldri den ekte LRCLIB (#317). Uten noe annet svar finnes det ingen sangtekster; en test kan svare selv.
  await context.route('https://lrclib.net/**', route =>
    route.fulfill({contentType: 'application/json', headers: {'Access-Control-Allow-Origin': '*'}, body: '[]'}),
  );
  await context.addInitScript(reportFromWorker);
  context.on('console', message => {
    if (/Content Security Policy/i.test(message.text())) breaches.push(message.text());
  });
}

/** Points each worker at its own test server, so app version state is never shared. */
export const test = base.extend({
  baseURL: async ({}, use, testInfo) => {
    await use(e2eOrigin(testInfo.parallelIndex));
  },
  /** A test that breaks the policy on purpose, sets this. In all others the app must keep within it. */
  provokesPolicy: [false, {option: true}],
  keepsPolicy: [
    async ({provokesPolicy}, use) => {
      breaches.length = 0;
      await use(breaches);
      expect(provokesPolicy ? [] : breaches, 'Brudd på appens Content Security Policy').toEqual([]);
    },
    {auto: true},
  ],
  context: async ({context}, use) => {
    await watchPolicy(context);
    await context.addInitScript(waitForSongStorage);
    await use(context);
  },
  /** A browser a test starts itself, with a profile on disk, must keep within the policy too. */
  playwright: [
    async ({playwright, browserName}, use) => {
      const type = playwright[browserName],
        launch = type.launchPersistentContext.bind(type);
      type.launchPersistentContext = async (...options) => {
        const context = await launch(...options);
        await watchPolicy(context);
        return context;
      };
      await use(playwright);
    },
    {scope: 'worker'},
  ],
  /** Contexts a test makes itself, as for a phone with touch, wait for the song storage too. */
  browser: [
    async ({browser}, use) => {
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (...options) => {
        const context = await newContext(...options);
        await watchPolicy(context);
        await context.addInitScript(waitForSongStorage);
        return context;
      };
      await use(browser);
    },
    {scope: 'worker'},
  ],
});
