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

test('skjermen holdes våken mens appen er åpen og synlig, uansett skjerm', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  await awake(fake, wake, {enabled: true, visible: true});
  assert.equal(fake.held.length, 1);
  for (let i = 0; i < 3; i++) await awake(fake, wake, {});
  assert.equal(fake.requests.length, 1, 'Nye oppdateringer uten endring ber ikke på nytt.');
  assert.equal(fake.held.length, 1);
});

test('av og på virker med en gang', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  await awake(fake, wake, {enabled: false, visible: true});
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
  await awake(fake, wake, {enabled: true, visible: true});
  await fake.held[0].release();
  await awake(fake, wake, {visible: false});
  assert.equal(fake.requests.length, 1);
  await awake(fake, wake, {visible: true});
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.held.length, 1);
});

test('avslag gir ingen feil, og appen prøver igjen neste gang den blir synlig', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  wake.update({enabled: true, visible: true});
  fake.last().answered = true;
  fake.last().deny();
  await settle();
  assert.equal(fake.held.length, 0);
  wake.update({});
  assert.equal(fake.requests.length, 1, 'Ingen ny forespørsel før appen blir synlig igjen.');
  await awake(fake, wake, {visible: false});
  await awake(fake, wake, {visible: true});
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.held.length, 1);
});

test('raske bytter gir aldri mer enn én forespørsel om gangen', async () => {
  const fake = fakeWakeLock(),
    wake = screenWake(fake.api);
  wake.update({enabled: true, visible: true});
  wake.update({visible: false});
  wake.update({visible: true});
  wake.update({enabled: false});
  wake.update({enabled: true});
  assert.equal(fake.requests.length, 1);
  fake.last().grant();
  await settle();
  assert.equal(fake.held.length, 1);
  wake.update({visible: false});
  wake.update({visible: true});
  await settle();
  wake.update({visible: false});
  await settle();
  for (const request of fake.requests.slice(1)) request.grant();
  await settle();
  assert.equal(fake.held.length, 0, 'Svar som kommer etter at appen er skjult, slippes.');
});

test('uten støtte gjør skjermvåkenheten ingenting og kaster ingen feil', () => {
  const wake = screenWake(undefined);
  assert.equal(wake.supported, false);
  assert.doesNotThrow(() => wake.update({enabled: true, visible: true}));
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
