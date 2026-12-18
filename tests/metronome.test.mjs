import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMetronome, metronomeClicks} from '../src/domain/metronome.ts';

/** Så lenge varer ett klikk i den falske lydkilden. */
const clickLength = 30;

/**
 * Falsk klokke og falsk lydkilde. Lydkildens tid står stille de første `lag` ms, som når lyden kommer
 * sent i gang. Et klikk er hørt når det er spilt ferdig; stilnes det mens det spilles, er det kuttet.
 * Lyden høres `latency` ms etter lydkildens tid, som i en trådløs høyttaler.
 * Med `dead` står lydkildens tid stille for godt, og med `mute` blir klikkene aldri spilt ferdig.
 */
function fake({lag = 0, dead = false, mute = false, latency = 0} = {}) {
  let now = 1000,
    next = 1;
  const timers = new Map(),
    clicks = [],
    changes = [];
  let silenced = 0,
    cut = 0;
  let frozen;
  const audio = () => frozen ?? (dead ? 1000 : Math.max(1000, now - lag));
  const later = (run, ms) => {
    const id = next++;
    timers.set(id, {at: now + ms, run});
    return id;
  };
  const sound = {
    now: audio,
    heard: () => audio() - latency,
    play(at, ended) {
      const click = {at, done: false};
      if (dead || mute) {
        clicks.push(click);
        return;
      }
      click.timer = later(
        () => {
          click.done = true;
          ended?.();
          // Klikket er ferdig når lydens tid har nådd slutten av det.
        },
        at + clickLength + lag - now,
      );
      clicks.push(click);
    },
    silence: () => {
      silenced++;
      for (let i = clicks.length - 1; i >= 0; i--) {
        const click = clicks[i];
        if (click.done) continue;
        timers.delete(click.timer);
        if (click.at <= audio()) cut++;
        clicks.splice(i, 1);
      }
    },
  };
  const wait = (run, ms) => {
    const id = later(run, ms);
    return () => timers.delete(id);
  };
  const metronome = createMetronome({sound, changed: playing => changes.push(playing), wait, clock: () => now});
  return {
    metronome,
    clicks,
    changes,
    silenced: () => silenced,
    cut: () => cut,
    /** Forsinkelsen ut til høyttaleren endres mens klikkene spilles. */
    setLatency: ms => (latency = ms),
    /** Lydkildens tid stanser her. */
    freeze: () => (frozen = audio()),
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
    heard: () => clicks.filter(click => click.done).map(click => click.at),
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
  assert.ok(t.clicks[0].at >= 1000 && t.clicks[0].at - 1000 <= 50);
});

for (const bpm of [1, 40, 60, 97, 120, 180, 333, 1200])
  test(`the clicks are 60000 / ${bpm} ms apart`, () => {
    const t = fake();
    t.metronome.start('a', bpm);
    t.advance(16 * 60000);
    assert.equal(t.clicks.length, 16);
    for (let i = 1; i < t.clicks.length; i++)
      assert.ok(Math.abs(t.clicks[i].at - t.clicks[i - 1].at - 60000 / bpm) <= 5, `klikk ${i}`);
  });

test('playback stops by itself after 16 clicks, when the last click has been played in full', () => {
  const t = fake();
  t.metronome.start('a', 120);
  t.advance(15 * 500);
  assert.equal(t.metronome.playing(), true);
  t.advance(1000);
  assert.equal(t.metronome.playing(), false);
  assert.deepEqual(t.changes, [true, false]);
  assert.equal(t.heard().length, 16);
  assert.equal(t.cut(), 0);
  t.advance(60000);
  assert.equal(t.clicks.length, 16);
  assert.equal(t.metronome.playing(), false);
});

test('when the sound starts late, all 16 clicks are still heard in full before play returns', () => {
  const t = fake({lag: 400});
  // Lyden kommer i gang 400 ms etter trykket.
  t.metronome.start('a', 1200);
  // Etter klokken på skjermen er siste klikk ferdig, men lyden er ikke kommet så langt.
  t.advance(15 * 50 + 10 + clickLength);
  assert.equal(t.metronome.playing(), true);
  assert.equal(t.heard().length, 8);
  t.advance(400);
  assert.equal(t.metronome.playing(), false);
  assert.equal(t.heard().length, 16);
  assert.equal(t.cut(), 0);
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

test('when the sound stands still, as after the phone has closed it, play returns after the time the 16 clicks take', () => {
  const t = fake({dead: true});
  t.metronome.start('a', 120);
  t.advance(15 * 500 + 10);
  assert.equal(t.metronome.playing(), true);
  t.advance(1000);
  assert.equal(t.metronome.playing(), false);
  assert.deepEqual(t.changes, [true, false]);
  t.advance(60000);
  assert.deepEqual(t.changes, [true, false]);
});

test('when the clicks are never played to the end, play returns after the time the 16 clicks take', () => {
  const t = fake({mute: true});
  t.metronome.start('a', 120);
  t.advance(15 * 500 + 10);
  assert.equal(t.metronome.playing(), true);
  t.advance(1000);
  assert.equal(t.metronome.playing(), false);
  assert.deepEqual(t.changes, [true, false]);
});

test('a stopped run that never finished does not stop the next run', () => {
  const t = fake({mute: true});
  t.metronome.start('a', 120);
  t.advance(4000);
  t.metronome.stop();
  t.metronome.start('a', 120);
  t.advance(15 * 500 + 10);
  assert.equal(t.metronome.playing(), true);
  t.advance(1000);
  assert.equal(t.metronome.playing(), false);
  assert.deepEqual(t.changes, [true, false, true, false]);
});

/** Styrken på pulsen så mange millisekunder etter et slag, med et slag hvert `gap` ms. */
const near = (actual, expected, text) =>
  assert.ok(Math.abs(actual - expected) < 0.01, `${text}: ${actual}, ventet ${expected}`);

test('#307: the pulse has full strength at each click, with no difference between the beats, and is gone before the next', () => {
  for (const [bpm, fade] of [
    [60, 700],
    [120, 400],
    [240, 200],
  ]) {
    const t = fake();
    t.metronome.start('a', bpm);
    assert.equal(t.metronome.pulse(), 0, 'før første klikk');
    const gap = 60000 / bpm;
    t.advance(t.clicks[0].at - 1000);
    for (let beat = 0; beat < 16; beat++) {
      near(t.metronome.pulse(), 1, `${bpm} BPM, slag ${beat + 1}`);
      t.advance(fade / 2);
      near(t.metronome.pulse(), 0.5, `${bpm} BPM, halvveis i slag ${beat + 1}`);
      t.advance(fade / 2 - 1);
      assert.ok(t.metronome.pulse() > 0, `${bpm} BPM, nesten ferdig`);
      t.advance(2);
      near(t.metronome.pulse() ?? 0, 0, `${bpm} BPM, uttonet`);
      t.advance(gap - fade - 1);
    }
  }
});

test('#307: above 240 BPM there is no pulse, but the clicks are as before', () => {
  const t = fake();
  t.metronome.start('a', 241);
  t.advance(10);
  assert.equal(t.metronome.pulse(), undefined);
  t.advance(60000);
  assert.equal(t.heard().length, 16);
});

test('#307: the pulse comes when the click is heard, also when the sound starts late or is heard late', () => {
  for (const options of [{lag: 400}, {latency: 400}]) {
    const t = fake(options);
    t.metronome.start('a', 60);
    t.advance(405);
    assert.equal(t.metronome.pulse(), 0);
    t.advance(5);
    near(t.metronome.pulse(), 1, 'første slag');
  }
});

test('#307: stop removes the pulse at once, also while the last beat fades', () => {
  const ways = {
    stop: t => t.metronome.stop(),
    'ny sang': t => t.metronome.shown('b', 60),
    'nytt tempo': t => t.metronome.shown('a', 61),
  };
  for (const [name, end] of Object.entries(ways))
    for (const ms of [100, 15 * 1000 + 100]) {
      const t = fake();
      t.metronome.start('a', 60);
      t.advance(ms);
      assert.ok(t.metronome.pulse() > 0, name);
      end(t);
      assert.equal(t.metronome.pulse(), undefined, name);
    }
});

test('#307: when playback stops by itself the last beat fades out in full, and no more beats come', () => {
  // Også når lydkilden ikke melder at siste klikk er spilt ferdig.
  for (const options of [{}, {mute: true}]) {
    const t = fake(options);
    t.metronome.start('a', 60);
    t.advance(10 + 15 * 1000 + 350);
    assert.equal(t.metronome.playing(), false);
    near(t.metronome.pulse(), 0.5, 'halvveis i siste slag');
    t.metronome.shown('a', 60);
    near(t.metronome.pulse(), 0.5, 'samme sang tegnet på nytt');
    t.advance(351);
    assert.equal(t.metronome.pulse(), undefined);
    t.advance(1000);
    assert.equal(t.metronome.pulse(), undefined);
  }
});

test('#307: when the sound stands still, the pulse ends with the playback', () => {
  const t = fake({dead: true});
  t.metronome.start('a', 60);
  t.advance(60000);
  assert.equal(t.metronome.playing(), false);
  assert.equal(t.metronome.pulse(), undefined);
});

test('#307: the first beat lights up once, also when the delay to the speaker is known only after it', () => {
  for (const latency of [40, 250]) {
    const t = fake();
    t.metronome.start('a', 120);
    t.advance(20);
    let before = t.metronome.pulse();
    assert.ok(before > 0.9);
    t.setLatency(latency);
    // Mykt ned til hvile, uten å lyse opp igjen før andre slag høres.
    for (let ms = 20; ms < 10 + 500 + latency - 10; ms += 10) {
      const strength = t.metronome.pulse();
      assert.ok(strength <= before, `${ms} ms: ${strength} etter ${before}`);
      before = strength;
      t.advance(10);
    }
    assert.equal(before, 0);
    t.advance(10);
    near(t.metronome.pulse(), 1, 'andre slag');
  }
});

test('#307: when the sound stops in the middle of a beat, the beat still fades out', () => {
  const t = fake({mute: true});
  t.metronome.start('a', 60);
  t.advance(10 + 2000 + 100);
  assert.ok(t.metronome.pulse() > 0.9);
  t.freeze();
  t.advance(250);
  near(t.metronome.pulse(), 0.5, 'halvveis');
  t.advance(351);
  assert.equal(t.metronome.pulse(), 0);
  assert.equal(t.metronome.playing(), true);
});
