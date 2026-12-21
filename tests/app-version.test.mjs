import {test} from 'node:test';
import assert from 'node:assert/strict';
import {takeNewVersion} from '../src/app-version.ts';
import {localSettings} from '../src/storage/local-settings.ts';

// #319: om enheten har fått en ny versjon siden sist.

const env = (sha, pr = null) => ({namespace: 'hobos-songbook-test', sha: sha.repeat(40), pr});
function device() {
  const values = new Map();
  return localSettings('hobos-songbook-test', {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  });
}

test('each new version is told once', () => {
  const settings = device();
  assert.equal(takeNewVersion(settings, env('a'), false), false, 'første gang');
  assert.equal(takeNewVersion(settings, env('a'), true), false, 'samme versjon');
  assert.equal(takeNewVersion(settings, env('b'), true), true);
  assert.equal(takeNewVersion(settings, env('b'), true), false);
  assert.equal(takeNewVersion(settings, env('b', 7), true), true, 'samme commit fra en PR');
});

test('a device that used the app before it remembered its version, is told', () => {
  const settings = device();
  assert.equal(takeNewVersion(settings, env('a'), true), true);
  assert.equal(takeNewVersion(settings, env('a'), true), false);
});

test('nothing is told when the version cannot be remembered, so it is not told every time', () => {
  const settings = {
    get: () => null,
    set: () => {
      throw new Error('full');
    },
  };
  assert.equal(takeNewVersion(settings, env('a'), true), false);
});
