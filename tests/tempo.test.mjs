import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTempoMeter, tappedTempo} from '../src/domain/tempo.ts';
import {setTempo} from '../src/domain/source-edit.ts';
import {parseChordPro} from '../src/domain/chordpro.ts';
import {createEditSession} from '../src/domain/edit-session.ts';
import {withOriginal} from '../src/domain/original.ts';

/** Falsk klokke: tiden går bare når testen sier det, og ventende tidtakere kjøres da. */
function fakeClock() {
  let now = 0,
    next = 1;
  const timers = new Map();
  return {
    now: () => now,
    later(run, ms) {
      const id = next++;
      timers.set(id, {at: now + ms, run});
      return () => timers.delete(id);
    },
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
  };
}

function meter(value = 0) {
  const clock = fakeClock(),
    saved = [],
    shown = [];
  const control = createTempoMeter({
    value,
    clock,
    save: n => saved.push(n),
    show: n => shown.push(n),
  });
  /** Trykker med de gitte mellomrommene i millisekunder; første tall er ventetiden før første trykk. */
  const taps = (...gaps) => {
    for (const gap of gaps) {
      clock.advance(gap);
      control.tap();
    }
  };
  return {clock, saved, shown, control, taps};
}

test('BPM: two taps, many taps, only the last 8 intervals, rounded and held within 1–1200', () => {
  assert.equal(tappedTempo([0]), undefined);
  assert.equal(tappedTempo([0, 500]), 120);
  assert.equal(tappedTempo([0, 500, 1000, 1600]), 113); // 1600/3 ms → 112,5 → 113
  // Ten taps: the first interval (2000 ms) is outside the last eight and does not count.
  assert.equal(tappedTempo([0, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000]), 120);
  assert.equal(tappedTempo([0, 1000, 2000]), 60);
  assert.equal(tappedTempo([0, 2000 * 40]), 1);
  assert.equal(tappedTempo([0, 10]), 1200);
  assert.equal(tappedTempo([0, 0]), 1200);
});

test('a measurement shows BPM from the second tap and is saved 2 seconds after the last tap', () => {
  const {clock, saved, shown, control, taps} = meter(90);
  taps(0);
  assert.deepEqual(shown, []);
  assert.equal(control.value(), 90);
  taps(500);
  assert.deepEqual(shown, [120]);
  taps(500, 500);
  assert.equal(control.value(), 120);
  assert.equal(control.pending(), true);
  clock.advance(1999);
  assert.deepEqual(saved, []);
  clock.advance(1);
  assert.deepEqual(saved, [120]);
  assert.equal(control.pending(), false);
});

test('a pause over 2 seconds starts a new measurement; a single tap changes nothing', () => {
  const {clock, saved, control, taps} = meter(0);
  taps(0);
  clock.advance(5000);
  assert.deepEqual(saved, []);
  assert.equal(control.value(), 0);
  taps(0, 1000);
  assert.equal(control.value(), 60);
  taps(2001, 400);
  // The new measurement does not use the 2001 ms gap.
  assert.equal(control.value(), 150);
  clock.advance(2000);
  assert.deepEqual(saved, [60, 150]);
});

test('closing saves a running measurement at once', () => {
  const {saved, control, taps} = meter(0);
  taps(0, 500);
  control.close();
  assert.deepEqual(saved, [120]);
  assert.equal(control.pending(), false);
});

test('minus/plus during a measurement saves the measured value first, then the step', () => {
  const {clock, saved, control, taps} = meter(70);
  taps(0, 500);
  control.set(control.value() + 1);
  assert.deepEqual(saved, [120, 121]);
  clock.advance(5000);
  assert.deepEqual(saved, [120, 121]);
});

test('minus/plus is saved at once and counts from «Uten tempo» as 0', () => {
  const {saved, control} = meter(0);
  control.set(control.value() + 1);
  control.set(control.value() + 1);
  control.set(control.value() - 1);
  assert.deepEqual(saved, [1, 2, 1]);
});

test('a long press sets «Uten tempo» and is saved at once', () => {
  const {saved, shown, control} = meter(120);
  control.clear();
  assert.deepEqual(saved, [0]);
  assert.equal(control.value(), 0);
  assert.deepEqual(shown, [0]);
});

test('a long press during a measurement saves the measured value first, then «Uten tempo»', () => {
  const {clock, saved, control, taps} = meter(0);
  taps(0, 500);
  control.clear();
  assert.deepEqual(saved, [120, 0]);
  clock.advance(5000);
  assert.deepEqual(saved, [120, 0]);
});

test('a long press on the tap area does not count as a beat; its first tap is taken out of the measurement', () => {
  const {saved, control, taps} = meter(0);
  taps(0, 500, 300); // the last tap becomes a long press
  control.untap();
  control.clear();
  assert.deepEqual(saved, [120, 0]);

  const alone = meter(80);
  alone.taps(0);
  alone.control.untap();
  alone.control.clear();
  assert.deepEqual(alone.saved, [0]);

  const second = meter(80);
  second.taps(0, 500);
  second.control.untap();
  assert.equal(second.control.value(), 80);
  assert.equal(second.control.pending(), false);
  second.control.clear();
  assert.deepEqual(second.saved, [0]);
});

const song = original =>
  withOriginal(
    {
      id: 'stable',
      songbookId: 'standard',
      title: 'T',
      key: null,
      origin: {kind: 'local', filename: 'song.cho', importedAt: 'now'},
    },
    original,
  );

test('the tempo tag is changed where it stands, inserted after {time} or at the top, and removed by 0', () => {
  assert.equal(setTempo(song('{title: T}\n{tempo: 90}\nOrd'), 120).original, '{title: T}\n{tempo: 120}\nOrd');
  assert.equal(setTempo(song('{title: T}\r\n{tempo:90}\r\nOrd'), 96).original, '{title: T}\r\n{tempo:96}\r\nOrd');
  assert.equal(
    setTempo(song('{title: T}\n{time: 3/4}\nOrd\n{time: 4/4}\nMer'), 120).original,
    '{title: T}\n{time: 3/4}\n{tempo: 120}\nOrd\n{time: 4/4}\nMer',
  );
  assert.equal(setTempo(song('{title: T}\r\n{time: 3/4}'), 120).original, '{title: T}\r\n{time: 3/4}\r\n{tempo: 120}');
  assert.equal(setTempo(song('{title: T}\nOrd\n'), 120).original, '{tempo: 120}\n{title: T}\nOrd\n');
  assert.equal(setTempo(song('﻿Ord'), 60).original, '﻿{tempo: 60}\nOrd');
  assert.equal(setTempo(song('{title: T}\n{tempo: 90}\nOrd'), 0).original, '{title: T}\nOrd');
  assert.equal(setTempo(song('{title: T}\nOrd'), 0).original, '{title: T}\nOrd');
  assert.equal(parseChordPro(setTempo(song('Ord'), 1200).original, 'T').tempo, 1200);
});

test('an invalid tempo tag reads as «Uten tempo»; a new value replaces it and «Uten tempo» removes it', () => {
  for (const source of [
    '{title: T}\n{tempo: fort}\nOrd',
    '{title: T}\n{tempo: 1201}\nOrd',
    '{title: T}\n{tempo}\nOrd',
  ]) {
    assert.equal(parseChordPro(source, 'T').tempo, null);
    assert.equal(setTempo(song(source), 100).original, '{title: T}\n{tempo: 100}\nOrd');
    assert.equal(setTempo(song(source), 0).original, '{title: T}\nOrd');
  }
});

test('with several tempo tags the file is not changed, and you are asked to fix it in Råtekst', () => {
  const several = song('{tempo: 90}\nOrd\n{tempo: 120}');
  for (const value of [0, 100]) assert.throws(() => setTempo(several, value), /Råtekst/);
});

test('everything changed from opening to closing the control is one undo step', () => {
  const initial = song('{title: T}\n{time: 3/4}\nOrd'),
    session = createEditSession(initial, {songId: 'stable', chorus: {}, version: 3});
  const clock = fakeClock();
  session.beginGroup();
  const control = createTempoMeter({
    value: 0,
    clock,
    save: n => session.replaceOriginal(setTempo(session.song, n)),
    show: () => {},
  });
  for (const gap of [0, 500, 500]) {
    clock.advance(gap);
    control.tap();
  }
  clock.advance(2000);
  control.set(control.value() + 1);
  assert.equal(parseChordPro(session.song.original, 'T').tempo, 121);
  control.close();
  session.endGroup();
  assert.equal(session.undo(), true);
  assert.equal(session.song.original, initial.original);
  assert.equal(session.canUndo(), false);
});

test('#215: a personal tempo on an imported song is one undo step, is autosaved like capo and never changes the file', () => {
  const initial = {
      ...song('{title: T}\n{tempo: 120}\nOrd'),
      origin: {kind: 'external', filename: 'T.cho', importedAt: 'now'},
    },
    session = createEditSession(initial, {songId: 'stable', chorus: {}, version: 3, capo: 2});
  const clock = fakeClock();
  session.beginGroup();
  const control = createTempoMeter({
    value: session.personal.tempo ?? 0,
    clock,
    save: n => session.update(s => ({...s, tempo: n})),
    show: () => {},
  });
  for (const gap of [0, 600, 600]) {
    clock.advance(gap);
    control.tap();
  }
  clock.advance(2000);
  control.set(control.value() + 1);
  control.close();
  session.endGroup();
  assert.equal(session.personal.tempo, 101);
  assert.equal(session.personal.capo, 2);
  assert.equal(session.song.original, initial.original);
  // The change is pending for autosave, and its saved state is the personal layer only.
  assert.equal(session.dirty(), true);
  assert.equal(session.originalDirty(), false);
  assert.equal(session.undo(), true);
  assert.equal(session.personal.tempo ?? 0, 0);
  assert.equal(session.canUndo(), false);
  assert.equal(session.redo(), true);
  assert.equal(session.personal.tempo, 101);
  // «Uten tempo» removes the personal tempo, as its own undo step.
  session.update(s => ({...s, tempo: 0}));
  assert.equal(session.undo(), true);
  assert.equal(session.personal.tempo, 101);
  assert.equal(session.song.original, initial.original);
});
