import {test} from 'node:test';
import assert from 'node:assert/strict';
import {takeNewVersion, versionOf} from '../src/app-version.ts';
import {localSettings} from '../src/storage/local-settings.ts';

// #319: når «Appen er oppdatert.» vises.

const env = (sha, pr = null) => ({sha: sha.repeat(40), pr});
function device() {
  const values = new Map();
  return localSettings('hobos-songbook-test', {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  });
}
const from = (...version) => versionOf(env(...version));

test('each new version is told once', () => {
  const settings = device();
  assert.equal(takeNewVersion(settings, env('a'), false, null), false, 'første gang');
  assert.equal(takeNewVersion(settings, env('a'), true, null), false, 'samme versjon');
  assert.equal(takeNewVersion(settings, env('b'), true, null), true);
  assert.equal(takeNewVersion(settings, env('b'), true, null), false);
  assert.equal(takeNewVersion(settings, env('b', 7), true, null), true, 'samme commit fra en PR');
});

test('going back to an earlier version tells nothing, but Oppdater from there always does', () => {
  const settings = device();
  takeNewVersion(settings, env('a'), false, null);
  assert.equal(takeNewVersion(settings, env('b'), true, null), true, 'hentet rett fra nettet');
  assert.equal(takeNewVersion(settings, env('a'), true, null), false, 'tilbake på den gamle');
  assert.equal(takeNewVersion(settings, env('b'), true, from('a')), true, 'Oppdater');
  assert.equal(takeNewVersion(settings, env('b'), true, null), false);
});

test('Oppdater that ends with the same version tells nothing', () => {
  const settings = device();
  takeNewVersion(settings, env('a'), false, null);
  assert.equal(takeNewVersion(settings, env('a'), true, from('a')), false);
});

test('a device that used the app before it remembered its versions, is told', () => {
  const settings = device();
  assert.equal(takeNewVersion(settings, env('a'), true, null), true);
  assert.equal(takeNewVersion(settings, env('a'), true, null), false);
});

test('when versions cannot be remembered, only Oppdater tells, so it is not told every time', () => {
  const settings = {
    get: () => null,
    set: () => {
      throw new Error('full');
    },
  };
  assert.equal(takeNewVersion(settings, env('a'), true, null), false);
  assert.equal(takeNewVersion(settings, env('a'), true, from('b')), true);
});
