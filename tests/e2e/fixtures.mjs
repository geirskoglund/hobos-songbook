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
function watchPolicy(context) {
  if (watched.has(context)) return;
  watched.add(context);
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
      await use();
      expect(provokesPolicy ? [] : breaches, 'Brudd på appens Content Security Policy').toEqual([]);
    },
    {auto: true},
  ],
  context: async ({context}, use) => {
    watchPolicy(context);
    await context.addInitScript(waitForSongStorage);
    await use(context);
  },
  /** Contexts a test makes itself, as for a phone with touch, wait for the song storage too. */
  browser: [
    async ({browser}, use) => {
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (...options) => {
        const context = await newContext(...options);
        watchPolicy(context);
        await context.addInitScript(waitForSongStorage);
        return context;
      };
      await use(browser);
    },
    {scope: 'worker'},
  ],
});
