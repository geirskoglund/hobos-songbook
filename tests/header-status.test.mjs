import {test} from 'node:test';
import assert from 'node:assert/strict';
import {headerStatus} from '../src/ui/header-status.ts';

// #292: hva toppfeltet viser i synkroniseringsikonets plass. Hvor ikonet står og at det vises på hver side,
// prøves i tests/e2e/shell.spec.mjs.

test('without a network the top bar shows the lost network, also during a sync, which goes on behind it', () => {
  for (const syncing of [false, true])
    assert.deepEqual(headerStatus(false, syncing), {
      offline: true,
      syncing: false,
      hideEnvironment: true,
      text: 'Uten nett',
    });
});

test('with a network the top bar shows the sync while it runs, and otherwise nothing', () => {
  assert.deepEqual(headerStatus(true, true), {
    offline: false,
    syncing: true,
    hideEnvironment: true,
    text: 'Synkroniserer…',
  });
  assert.deepEqual(headerStatus(true, false), {offline: false, syncing: false, hideEnvironment: false, text: ''});
});
