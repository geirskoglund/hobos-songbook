import {test} from 'node:test';
import assert from 'node:assert/strict';
import {screenWake, keepAwakeSwitch, savedKeepAwake} from '../src/core/screen-wake.ts';
import {readPreferences, savePreferences, defaultPreferences} from '../src/storage/preferences.ts';

const namespace = 'hobos-songbook-test';

/** Falsk skjermvåken-funksjon. Hver forespørsel venter til testen svarer ja eller nei. */
function fakeWakeLock() {
  const requests = [],
    held = [];
  const api = {
    request(type) {
      assert.equal(type, 'screen');
      return new Promise((resolve, reject) => {
        requests.push({
          grant() {
            const listeners = [];
            const sentinel = {
              released: false,
              release() {
                if (sentinel.released) return Promise.resolve();
                sentinel.released = true;
                held.splice(held.indexOf(sentinel), 1);
                for (const listener of listeners) listener();
                return Promise.resolve();
              },
              addEventListener(event, listener) {
                assert.equal(event, 'release');
                listeners.push(listener);
              },
            };
            held.push(sentinel);
            resolve(sentinel);
          },
          deny: () => reject(new DOMException('Nei', 'NotAllowedError')),
        });
      });
    },
  };
  return {api, requests, held, last: () => requests.at(-1)};
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
async function awake(fake, wake, state) {
  wake.update(state);
  if (fake.requests.length && !fake.requests.at(-1).answered) {
    fake.requests.at(-1).answered = true;
    fake.requests.at(-1).grant();
  }
  await settle();
}

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    map,
  };
}

test('hold skjermen våken er på som standard, også med eldre lagrede innstillinger', () => {
  globalThis.localStorage = memoryStorage();
  assert.equal(readPreferences(namespace).keepAwake, true);
  localStorage.setItem(`${namespace}:display`, JSON.stringify({fontSize: 30, showGrids: false, showDynamics: true}));
  const old = readPreferences(namespace);
  assert.equal(old.keepAwake, true);
  assert.equal(old.fontSize, 30);
  assert.equal(old.showGrids, false);
  assert.equal(defaultPreferences.keepAwake, true);
});

test('valget lagres og huskes som personlig innstilling i samme miljø', () => {
  globalThis.localStorage = memoryStorage();
  savePreferences(namespace, {...readPreferences(namespace), keepAwake: false});
  assert.equal(readPreferences(namespace).keepAwake, false);
  assert.equal(readPreferences('hobos-songbook-production').keepAwake, true);
});

test('en åpen sang holder skjermen våken, og andre skjermer slipper den', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  await awake(fake, wake, {enabled: true, visible: true, page: 'library'});
  assert.equal(fake.requests.length, 0);
  await awake(fake, wake, {page: 'reader'});
  assert.equal(fake.held.length, 1);
  for (const page of ['library', 'setlists', 'sync', 'songbooks', 'publication', 'settings', 'files']) {
    await awake(fake, wake, {page: 'reader'});
    assert.equal(fake.held.length, 1, page);
    await awake(fake, wake, {page});
    assert.equal(fake.held.length, 0, page);
  }
});

test('setlistens detaljside og sidene som åpnes fra den holder skjermen våken uten opphold', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  await awake(fake, wake, {enabled: true, visible: true, page: 'setlist'});
  assert.equal(fake.held.length, 1);
  for (const page of ['reader', 'setlist-entry', 'reader', 'setlist']) {
    await awake(fake, wake, {page});
    assert.equal(fake.held.length, 1);
  }
  assert.equal(fake.requests.length, 1, 'Bytte mellom sidene ber ikke på nytt.');
  await awake(fake, wake, {page: 'setlists'});
  assert.equal(fake.held.length, 0);
});

test('Innstillinger åpnet midlertidig fra en sang slipper skjermen, og retur ber om den igjen', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  await awake(fake, wake, {enabled: true, visible: true, page: 'reader'});
  await awake(fake, wake, {page: 'settings'});
  assert.equal(fake.held.length, 0);
  await awake(fake, wake, {page: 'reader'});
  assert.equal(fake.held.length, 1);
  assert.equal(fake.requests.length, 2);
});

test('av og på virker med en gang mens sangen er åpen', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  await awake(fake, wake, {enabled: false, visible: true, page: 'reader'});
  assert.equal(fake.requests.length, 0);
  await awake(fake, wake, {enabled: true});
  assert.equal(fake.held.length, 1);
  await awake(fake, wake, {enabled: false});
  assert.equal(fake.held.length, 0);
  await awake(fake, wake, {enabled: true});
  assert.equal(fake.held.length, 1);
});

test('når enheten slipper skjermen og appen blir synlig igjen, ber appen på nytt', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  await awake(fake, wake, {enabled: true, visible: true, page: 'reader'});
  await fake.held[0].release();
  await awake(fake, wake, {visible: false});
  assert.equal(fake.requests.length, 1);
  await awake(fake, wake, {visible: true});
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.held.length, 1);
});

test('avslag gir ingen feil, og appen prøver igjen neste gang sangen åpnes', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  wake.update({enabled: true, visible: true, page: 'reader'});
  fake.last().answered = true;
  fake.last().deny();
  await settle();
  assert.equal(fake.held.length, 0);
  wake.update({page: 'reader'});
  assert.equal(fake.requests.length, 1, 'Ingen ny forespørsel før sangen åpnes på nytt.');
  await awake(fake, wake, {page: 'library'});
  await awake(fake, wake, {page: 'reader'});
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.held.length, 1);
});

test('raske skjermbytter gir aldri mer enn én forespørsel om gangen', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  wake.update({enabled: true, visible: true, page: 'reader'});
  wake.update({page: 'library'});
  wake.update({page: 'reader'});
  wake.update({page: 'settings'});
  wake.update({page: 'setlist'});
  assert.equal(fake.requests.length, 1);
  fake.last().grant();
  await settle();
  assert.equal(fake.held.length, 1);
  wake.update({page: 'library'});
  wake.update({page: 'reader'});
  await settle();
  wake.update({page: 'library'});
  await settle();
  for (const request of fake.requests.slice(1)) request.grant();
  await settle();
  assert.equal(fake.held.length, 0, 'Svar som kommer etter at sangen er lukket, slippes.');
});

test('uten støtte gjør skjermvåkenheten ingenting og kaster ingen feil', () => {
  const wake = screenWake(undefined);
  assert.equal(wake.supported, false);
  assert.doesNotThrow(() => wake.update({enabled: true, visible: true, page: 'reader'}));
});

test('uten støtte er bryteren deaktivert og av, og det lagrede valget endres ikke', () => {
  assert.deepEqual(keepAwakeSwitch(false, true), {checked: false, disabled: true, unsupported: true});
  assert.deepEqual(keepAwakeSwitch(true, true), {checked: true, disabled: false, unsupported: false});
  assert.deepEqual(keepAwakeSwitch(true, false), {checked: false, disabled: false, unsupported: false});
  assert.equal(savedKeepAwake(false, false, true), true);
  assert.equal(savedKeepAwake(false, false, false), false);
  assert.equal(savedKeepAwake(true, false, true), false);
  assert.equal(savedKeepAwake(true, true, false), true);
});
