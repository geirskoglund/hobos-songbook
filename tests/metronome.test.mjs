import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMetronome, metronomeClicks} from '../src/domain/metronome.ts';

/** Falsk klokke og falsk lydkilde: lydkildens tid er klokkens tid, og avspilte klikk huskes. */
function fake() {
  let now = 1000,
    next = 1;
  const timers = new Map(),
    clicks = [],
    changes = [];
  let silenced = 0;
  const sound = {
    now: () => now,
    play: at => clicks.push(at),
    silence: () => {
      silenced++;
      // Klikk som ikke er spilt ennå, høres ikke.
      for (let i = clicks.length - 1; i >= 0; i--) if (clicks[i] > now) clicks.splice(i, 1);
    },
  };
  const later = (run, ms) => {
    const id = next++;
    timers.set(id, {at: now + ms, run});
    return () => timers.delete(id);
  };
  const metronome = createMetronome({sound, later, changed: playing => changes.push(playing)});
  return {
    metronome,
    clicks,
    changes,
    silenced: () => silenced,
    now: () => now,
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = end;
    },
    heard: () => clicks.filter(at => at <= now),
  };
}

test('play gives 16 equal clicks, the first within 50 ms', () => {
  const t = fake();
  t.metronome.start('a', 120);
  assert.equal(t.metronome.playing(), true);
  assert.deepEqual(t.changes, [true]);
  t.advance(60000);
  assert.equal(metronomeClicks, 16);
  assert.equal(t.clicks.length, 16);
  assert.ok(t.clicks[0] >= 1000 && t.clicks[0] - 1000 <= 50);
});

for (const bpm of [1, 40, 60, 97, 120, 180, 333, 1200])
  test(`the clicks are 60000 / ${bpm} ms apart`, () => {
    const t = fake();
    t.metronome.start('a', bpm);
    t.advance(16 * 60000);
    assert.equal(t.clicks.length, 16);
    for (let i = 1; i < t.clicks.length; i++)
      assert.ok(Math.abs(t.clicks[i] - t.clicks[i - 1] - 60000 / bpm) <= 5, `klikk ${i}`);
  });

test('playback stops by itself after 16 clicks', () => {
  const t = fake();
  t.metronome.start('a', 120);
  t.advance(15 * 500);
  assert.equal(t.metronome.playing(), true);
  t.advance(1000);
  assert.equal(t.metronome.playing(), false);
  assert.deepEqual(t.changes, [true, false]);
  assert.equal(t.heard().length, 16);
  t.advance(60000);
  assert.equal(t.clicks.length, 16);
  assert.equal(t.metronome.playing(), false);
});

test('stop ends at once; no more clicks are heard, and it does not start again', () => {
  const t = fake();
  t.metronome.start('a', 60);
  t.advance(2500);
  t.metronome.stop();
  assert.equal(t.metronome.playing(), false);
  assert.deepEqual(t.changes, [true, false]);
  assert.ok(t.silenced() >= 1);
  t.advance(60000);
  assert.equal(t.heard().length, 3);
  assert.equal(t.metronome.playing(), false);
  assert.deepEqual(t.changes, [true, false]);
});

test('stop when nothing plays changes nothing', () => {
  const t = fake();
  t.metronome.stop();
  assert.deepEqual(t.changes, []);
});

test('playback stops when another song is shown, but not when the same song is drawn again', () => {
  const t = fake();
  t.metronome.start('a', 120);
  t.metronome.shown('a', 120);
  assert.equal(t.metronome.playing(), true);
  t.advance(1000);
  t.metronome.shown('b', 120);
  assert.equal(t.metronome.playing(), false);
  t.advance(60000);
  assert.equal(t.heard().length, 2);
});

test('playback stops when the tempo changes, also to no tempo', () => {
  for (const next of [121, 0]) {
    const t = fake();
    t.metronome.start('a', 120);
    t.metronome.shown('a', next);
    assert.equal(t.metronome.playing(), false);
  }
});

test('playback stops when the app is hidden or the song is left', () => {
  const t = fake();
  t.metronome.start('a', 120);
  t.metronome.stop();
  assert.equal(t.metronome.playing(), false);
  t.metronome.start('a', 120);
  t.metronome.shown(null, 0);
  assert.equal(t.metronome.playing(), false);
});

test('play again starts a new run of 16 clicks', () => {
  const t = fake();
  t.metronome.start('a', 120);
  t.advance(1000);
  t.metronome.stop();
  t.metronome.start('a', 120);
  t.advance(60000);
  assert.equal(t.clicks.length, 2 + 16);
  assert.equal(t.metronome.playing(), false);
});
