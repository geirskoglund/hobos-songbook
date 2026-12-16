import {test} from 'node:test';
import assert from 'node:assert/strict';
import {syncTiming} from '../src/sync/timing.ts';
import {environment} from '../src/environment.ts';

function withStorage(run) {
  const old = globalThis.localStorage,
    values = new Map();
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
  try {
    return run(values);
  } finally {
    globalThis.localStorage = old;
  }
}

test('production keeps the timing log as the test address does', () =>
  withStorage(values => {
    const timing = syncTiming(environment('production', 'a'.repeat(40)), () => 0);
    timing.begin(true, 'Synkroniser');
    timing.request({operation: 'files/download', status: 200, durationMs: 5});
    timing.end('ok');
    assert.equal(timing.has(), true);
    assert.deepEqual([...values.keys()], ['hobos-songbook-production:sync-timing-v1']);
    assert.match(timing.text(), /^Synklogg Hobo's Songbook aaaaaaa\n/);
    assert.match(timing.text(), /manuell ok: \d+ ms, 1 kall/);
  }));

test('each run shows what started it and why it was deferred', () =>
  withStorage(() => {
    const timing = syncTiming(environment('production', 'd'.repeat(40)), () => 0);
    timing.begin(false, 'lokal endring');
    timing.end('deferred', 'Flytting pågår hos Dropbox.');
    timing.begin(true, 'Synkroniser');
    timing.end('ok');
    const [, deferred, done] = timing.text().split('\n\n');
    assert.match(
      deferred,
      /^.* automatisk deferred: .*\n {2}Startet av: lokal endring\n {2}Utsatt: Flytting pågår hos Dropbox\.\n/,
    );
    assert.match(done, /\n {2}Startet av: Synkroniser\n/);
    assert.doesNotMatch(done, /Utsatt:/);
  }));

test('runs saved before the start was logged still show', () =>
  withStorage(values => {
    values.set(
      'hobos-songbook-test:sync-timing-v1',
      JSON.stringify([{started: '2026-12-01T10:00:00.000Z', manual: true, outcome: 'ok', totalMs: 5, steps: []}]),
    );
    const text = syncTiming(environment('test', 'e'.repeat(40)), () => 0).text();
    assert.match(text, /manuell ok: 5 ms/);
    assert.doesNotMatch(text, /Startet av|undefined/);
  }));

test('a successful run shows calls, phases and time outside calls; overlapping calls count once', () =>
  withStorage(() => {
    let clock = 0;
    const timing = syncTiming(environment('test', 'b'.repeat(40), '115'), () => clock);
    timing.begin(true, 'Synkroniser');
    timing.phase('venter');
    clock = 100;
    timing.phase('venter');
    clock = 400;
    timing.request({operation: 'files/list_folder', status: 200, durationMs: 300});
    clock = 1000;
    timing.request({operation: 'files/download', status: 200, durationMs: 250, resource: 'content'});
    timing.request({operation: 'files/download', status: 200, durationMs: 150, resource: 'content'});
    clock = 1200;
    timing.end('ok');
    const text = timing.text();
    assert.match(text, /PR 115/);
    assert.match(text, /manuell ok: 1200 ms, 3 kall, venter på Dropbox 550 ms, utenom kall 650 ms/);
    // The kind of file shows without its path.
    assert.match(text, /files\/download \(sang\): 2 kall, 400 ms/);
    assert.match(text, /^ {2}750 \+250 files\/download \(sang\) 200$/m);
    assert.match(text, /^ {2}0 \+100 \[venter\]$/m);
    assert.match(text, /^ {2}100 \+300 files\/list_folder 200$/m);
    assert.doesNotMatch(text, /Songbooks|\.cho/);
  }));

test('the log keeps the last ten runs across reloads', () =>
  withStorage(() => {
    const env = environment('test', 'c'.repeat(40));
    const first = syncTiming(env, () => 0);
    for (let run = 0; run < 12; run++) {
      first.begin(run % 2 === 0, 'oppstart');
      first.end(run === 11 ? 'failed' : 'ok');
    }
    const reloaded = syncTiming(env, () => 0);
    assert.equal(reloaded.has(), true);
    const text = reloaded.text();
    assert.equal(text.match(/ms, 0 kall,/g).length, 10);
    assert.match(text, /automatisk failed/);
  }));

test('a call made in the sync worker is placed by when it ended there, not by when the screen heard of it (#282)', () =>
  withStorage(values => {
    let time = 0;
    const timing = syncTiming(environment('test', 'f'.repeat(40)), () => time);
    timing.begin(true, 'Synkroniser');
    time = 500;
    timing.request({operation: 'files/download', status: 200, durationMs: 100}, 300);
    timing.end('ok');
    const [run] = JSON.parse(values.get('hobos-songbook-test:sync-timing-v1'));
    assert.deepEqual(run.steps, [{at: 200, ms: 100, name: 'files/download', status: 200}]);
  }));
