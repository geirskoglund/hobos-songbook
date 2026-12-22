import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {libraryTempo, setlistTempo, tempoPlayback} from '../src/ui/tempo-rules.ts';
import {songTempo} from '../src/domain/song-details.ts';

// #332: avspillerne på radene i Sanger og i setlisten og tempopillen i sangen, med falsk lyd og en klokke som
// står stille. Klikkene og pulsen i seg selv prøves i metronome.test.mjs.

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1000}));
afterEach(() => mock.timers.reset());

function app() {
  let planned = [],
    frames = [],
    heard = 0;
  const playback = tempoPlayback({
    sound: {
      now: () => Date.now(),
      play(at, ended) {
        planned.push(
          setTimeout(() => {
            heard++;
            ended?.();
          }, at - Date.now()),
        );
      },
      silence() {
        planned.forEach(clearTimeout);
        planned = [];
      },
    },
    clock: () => Date.now(),
    frame(run) {
      frames.push(run);
      return () => (frames = frames.filter(item => item !== run));
    },
  });
  /** Tegner én avspiller, og husker hva den viser. */
  function draw(place, id, bpm) {
    const shown = {playing: undefined, pulse: undefined};
    shown.tap = playback.add(place, id, bpm, {
      playing: on => (shown.playing = on),
      pulse: strength => (shown.pulse = strength),
    });
    return shown;
  }
  return {
    playback,
    draw,
    heard: () => heard,
    /** Tiden går, og skjermen tegner ett bilde. */
    pass(ms) {
      mock.timers.tick(ms);
      const now = frames;
      frames = [];
      now.forEach(run => run());
    },
  };
}

const own = {kind: 'local', filename: 't.cho', importedAt: '2026-01-01'},
  external = {kind: 'external'};
const song = (id, original, origin = own) => ({id, title: id, original, origin});

test('a song has a player when the tempo shown is above 0, by the same rule as the song view', () => {
  assert.equal(songTempo(song('a', '{tempo: 92}'), undefined), 92);
  assert.equal(songTempo(song('b', '{key: G}'), undefined), 0);
  assert.equal(songTempo(song('c', '{tempo: 0}'), undefined), 0);
  assert.equal(songTempo(song('d', '{key: G}', external), {tempo: 80}), 80);
  assert.equal(songTempo(song('e', '{tempo: 92}', external), {tempo: 80}), 92);
  assert.equal(songTempo(song('f', '{key: G}'), {tempo: 80}), 0);
});

test('in a setlist only songs in Visning have a player; missing songs, pauses and reminders have none', () => {
  const item = {id: 'x', type: 'song', songId: 'a', title: 'A', key: null},
    vise = song('a', '{tempo: 92}'),
    tempo = known => songTempo(known, undefined);
  assert.equal(setlistTempo(item, vise, false, tempo), 92);
  assert.equal(setlistTempo(item, vise, true, tempo), 0);
  assert.equal(setlistTempo(item, undefined, false, tempo), 0);
  assert.equal(setlistTempo({id: 'p', type: 'pause', minutes: 5}, undefined, false, tempo), 0);
  assert.equal(setlistTempo({id: 'r', type: 'reminder', text: 'Hei'}, undefined, false, tempo), 0);
});

test('a tap starts, and a tap on the same player stops at once', () => {
  const t = app(),
    row = t.draw('library', 'a', 60);
  assert.equal(row.playing, false);
  row.tap();
  assert.equal(row.playing, true);
  t.pass(10);
  assert.equal(row.pulse, 1);
  row.tap();
  assert.equal(row.playing, false);
  assert.equal(row.pulse, undefined);
  t.pass(60000);
  assert.equal(t.heard(), 1);
});

test('after 16 clicks the player goes back to play, and the last beat fades out', () => {
  const t = app(),
    row = t.draw('library', 'a', 60);
  row.tap();
  t.pass(15 * 1000 + 10);
  assert.equal(t.heard(), 16);
  assert.equal(row.playing, false);
  assert.ok(row.pulse > 0.9);
  t.pass(700);
  assert.equal(row.pulse, undefined);
});

test('only one plays at a time, on rows and in the song: a new one stops the first, its clicks and its pulse', () => {
  for (const place of ['library', 'setlist', 'reader']) {
    const t = app(),
      first = t.draw('library', 'a', 60),
      second = t.draw(place, 'b', 60);
    first.tap();
    t.pass(1010);
    assert.equal(t.heard(), 2);
    second.tap();
    assert.deepEqual([first.playing, first.pulse, second.playing], [false, undefined, true]);
    t.pass(60000);
    assert.equal(t.heard(), 2 + 16);
    assert.equal(second.playing, false);
  }
});

test('a new player also ends the last beat of one that has just finished', () => {
  const t = app(),
    first = t.draw('library', 'a', 60),
    second = t.draw('library', 'b', 60);
  first.tap();
  t.pass(15 * 1000 + 10);
  assert.ok(first.pulse > 0);
  second.tap();
  assert.equal(first.pulse, undefined);
  t.pass(10);
  assert.equal(first.pulse, undefined);
  assert.equal(second.pulse, 1);
});

test('playback stops when the user leaves the page it was started on, and the player in the song starts at rest', () => {
  for (const [place, next] of [
    ['library', 'reader'],
    ['library', 'search'],
    ['setlist', 'reader'],
    ['setlist', 'setlist-entry'],
    ['setlist', 'setlists'],
    ['reader', 'settings'],
  ]) {
    const t = app(),
      row = t.draw(place, 'a', 60);
    row.tap();
    t.pass(1010);
    t.playback.page(place);
    assert.equal(row.playing, true, place);
    const inSong = t.draw(next, 'a', 60);
    assert.equal(inSong.playing, false);
    t.playback.page(next);
    assert.deepEqual([row.playing, row.pulse, inSong.playing], [false, undefined, false], `${place} → ${next}`);
    // Tilbake igjen starter ingenting.
    t.playback.page(place);
    t.pass(60000);
    assert.equal(row.playing, false);
    assert.equal(t.heard(), 2);
  }
});

test('playback in Sanger stops when the row leaves the list or its tempo changes, and otherwise goes on', () => {
  const a = song('a', '{tempo: 60}'),
    b = song('b', '{tempo: 90}'),
    tempo = known => songTempo(known, undefined);
  for (const [name, listed, plays] of [
    ['samme liste', [a, b], true],
    ['en annen sang borte', [a], true],
    ['tittelen endret', [{...a, title: 'Ny'}, b], true],
    ['borte fra listen', [b], false],
    ['tom liste', [], false],
    ['nytt tempo', [{...a, original: '{tempo: 61}'}, b], false],
    ['uten tempo', [{...a, original: '{key: G}'}, b], false],
  ]) {
    const t = app(),
      row = t.draw('library', 'a', 60);
    row.tap();
    t.playback.shown('library', libraryTempo(listed, tempo));
    assert.equal(row.playing, plays, name);
  }
});

test('a personal tempo that changes stops playback', () => {
  const t = app(),
    a = song('a', '{key: G}', external),
    row = t.draw('library', 'a', 80);
  row.tap();
  t.playback.shown(
    'library',
    libraryTempo([a], known => songTempo(known, {tempo: 80})),
  );
  assert.equal(row.playing, true);
  t.playback.shown(
    'library',
    libraryTempo([a], known => songTempo(known, {tempo: 81})),
  );
  assert.equal(row.playing, false);
});

test('playback in a setlist stops when it goes to Rediger, and does not start again in Visning', () => {
  const t = app(),
    item = {id: 'x', type: 'song', songId: 'a', title: 'A', key: null},
    a = song('a', '{tempo: 60}'),
    show = editing =>
      t.playback.shown('setlist', () => setlistTempo(item, a, editing, known => songTempo(known, undefined)));
  const row = t.draw('setlist', 'x', 60);
  row.tap();
  show(false);
  assert.equal(row.playing, true);
  show(true);
  assert.equal(row.playing, false);
  show(false);
  assert.equal(t.draw('setlist', 'x', 60).playing, false);
});

test('what one list shows does not stop playback in another', () => {
  const t = app(),
    row = t.draw('setlist', 'x', 60);
  row.tap();
  t.playback.shown('library', () => 0);
  t.playback.shown('reader', () => 0);
  assert.equal(row.playing, true);
});

test('a row drawn again while it plays shows stop and pulse, and stops with a tap', () => {
  const t = app(),
    before = t.draw('library', 'a', 60);
  before.tap();
  t.pass(1010);
  const after = t.draw('library', 'a', 60);
  assert.equal(after.playing, true);
  t.pass(1000);
  assert.equal(after.pulse, 1);
  assert.equal(t.heard(), 3);
  after.tap();
  assert.deepEqual([after.playing, after.pulse], [false, undefined]);
  t.pass(60000);
  assert.equal(t.heard(), 3);
});

test('a row drawn again with another tempo does not take over the playback', () => {
  const t = app(),
    before = t.draw('library', 'a', 60);
  before.tap();
  const after = t.draw('library', 'a', 61);
  assert.deepEqual([before.playing, after.playing], [false, false]);
});

test('playback stops in the background and does not start again', () => {
  const t = app(),
    row = t.draw('library', 'a', 60);
  row.tap();
  t.pass(1010);
  t.playback.stop();
  assert.deepEqual([row.playing, row.pulse], [false, undefined]);
  t.pass(60000);
  assert.equal(t.heard(), 2);
});
