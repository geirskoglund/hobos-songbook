import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {lastKnownDetails, rowTempo, searchDetails, songDetails, songRowDetails} from '../src/domain/song-details.ts';
import {libraryTempo, setlistTempo} from '../src/ui/tempo-rules.ts';
import {defaultPreferences, readPreferences, savePreferences} from '../src/storage/preferences.ts';
import {displayChoices} from '../src/ui/display-rules.ts';
import {messageRules} from '../src/ui/message-rules.ts';

// #333: hva sangradene viser i Sanger og i setlister, og hvordan valgene lagres.

const namespace = 'hobos-songbook-test',
  key = `${namespace}:display`;
let stored;
beforeEach(() => {
  stored = new Map();
  globalThis.localStorage = {
    getItem: name => stored.get(name) ?? null,
    setItem: (name, value) => void stored.set(name, value),
    removeItem: name => void stored.delete(name),
  };
});

const vise = {
    id: 'vise',
    title: 'Vise',
    original: '{key: Am}\n{time: 3/4}\n{tempo: 92}',
    origin: {kind: 'local', filename: 'vise.cho', importedAt: '2026-01-01'},
  },
  personal = {capo: 2, tuning: 'DADGAD'},
  all = defaultPreferences.rows;
const inLibrary = (off = {}, book = null) => {
  const choices = {...all.library, ...off};
  return songRowDetails(songDetails(vise, personal, choices), book, choices.book ? 'Viser' : undefined);
};
const inSetlist = (off = {}) => songDetails(vise, personal, {...all.setlist, ...off});

test('with everything on, the rows show what they did before', () => {
  assert.deepEqual(inLibrary(), ['Viser', 'Am', 'Capo 2: Gm', 'Stemming: DADGAD', '3/4']);
  assert.deepEqual(inSetlist(), ['Am', 'Capo 2: Gm', 'Stemming: DADGAD', '3/4']);
});

for (const [name, without] of [
  ['key', ['Capo 2: Gm', 'Stemming: DADGAD', '3/4']],
  ['capo', ['Am', 'Stemming: DADGAD', '3/4']],
  ['tuning', ['Am', 'Capo 2: Gm', '3/4']],
  ['time', ['Am', 'Capo 2: Gm', 'Stemming: DADGAD']],
])
  test(`${name} off takes only that away, in Sanger and in setlists`, () => {
    assert.deepEqual(inLibrary({[name]: false}), ['Viser', ...without]);
    assert.deepEqual(inSetlist({[name]: false}), without);
  });

test('the songbook goes when its switch is off, and is never shown with one songbook chosen', () => {
  assert.deepEqual(inLibrary({book: false, time: false}), ['Am', 'Capo 2: Gm', 'Stemming: DADGAD']);
  assert.deepEqual(inLibrary({}, 'viser'), inSetlist());
  assert.deepEqual(inLibrary({book: false}, 'viser'), inSetlist());
});

test('tempo off takes the player away, and nothing else', () => {
  assert.equal(rowTempo(vise, personal, all.library), 92);
  assert.equal(rowTempo(vise, personal, all.setlist), 92);
  assert.deepEqual(inLibrary({tempo: false}), inLibrary());
  const silent = song => rowTempo(song, personal, {...all.setlist, tempo: false});
  assert.equal(silent(vise), 0);
  assert.equal(libraryTempo([vise], silent)('vise'), 0);
  assert.equal(setlistTempo({id: 'x', type: 'song', songId: 'vise', title: 'Vise', key: 'Am'}, vise, false, silent), 0);
});

test('with everything off only the title is left', () => {
  const off = {book: false, key: false, capo: false, tuning: false, time: false, tempo: false};
  assert.deepEqual(inLibrary(off), []);
  assert.deepEqual(inSetlist(off), []);
  assert.equal(rowTempo(vise, personal, off), 0);
});

test('the last known key of a song missing from a setlist follows Vis toneart', () => {
  assert.deepEqual(lastKnownDetails('Am', all.setlist), ['Am']);
  assert.deepEqual(lastKnownDetails(null, all.setlist), []);
  assert.deepEqual(lastKnownDetails('Am', {...all.setlist, key: false}), []);
});

test('Søk shows everything, whatever is chosen', () => {
  assert.deepEqual(searchDetails(vise, personal), ['Am', 'Capo 2: Gm', 'Stemming: DADGAD', '3/4', '92 BPM']);
});

test('choices that are not saved are on, and the other settings are kept', () => {
  assert.deepEqual(readPreferences(namespace).rows, {
    library: {book: true, key: true, capo: true, tuning: true, time: true, tempo: true},
    setlist: {key: true, capo: true, tuning: true, time: true, tempo: true},
  });
  // Lagret av en versjon uten Listevisning.
  stored.set(
    key,
    JSON.stringify({theme: 'dark', fontSize: 30, showGrids: false, showDynamics: false, keepAwake: false}),
  );
  const old = readPreferences(namespace);
  assert.deepEqual(old.rows, all);
  assert.deepEqual([old.fontSize, old.showGrids, old.showDynamics, old.keepAwake], [30, false, false, false]);
  stored.set(key, JSON.stringify({rows: {library: {key: false}}}));
  assert.deepEqual(readPreferences(namespace).rows, {library: {...all.library, key: false}, setlist: all.setlist});
});

test('the two lists are saved and read independently', () => {
  const rows = {library: {...all.library, book: false}, setlist: {...all.setlist, tempo: false}};
  savePreferences(namespace, {...defaultPreferences, rows});
  assert.deepEqual(readPreferences(namespace).rows, rows);
});

/** Valgene slik appen har dem etter oppstart, og feilene som vises. */
function start({read = () => readPreferences(namespace), save = value => savePreferences(namespace, value)} = {}) {
  const shown = [];
  const messages = messageRules(
    (close, gone) => {
      const box = {
        leaving: false,
        show(kind, text) {
          box.text = `${kind}: ${text}`;
          if (!shown.includes(box)) shown.push(box);
        },
        setText() {},
        leave() {
          shown.splice(shown.indexOf(box), 1);
          gone();
        },
      };
      return box;
    },
    () => 0,
  );
  return {choices: displayChoices({read, save}, messages), texts: () => shown.map(box => box.text)};
}
const quiet = {...defaultPreferences, rows: {...all, library: {...all.library, key: false}}};

test('a choice that cannot be saved applies until the app closes, with an error; one that is saved removes it', () => {
  let full = true;
  const app = start({
    save(value) {
      if (full) throw new Error('QuotaExceeded');
      savePreferences(namespace, value);
    },
  });
  app.choices.opened();
  assert.deepEqual(app.texts(), []);
  app.choices.set(quiet);
  assert.equal(app.choices.current().rows.library.key, false);
  assert.deepEqual(app.texts(), ['error: Visningen er endret, men valget kunne ikke lagres til neste oppstart.']);
  assert.equal(start().choices.current().rows.library.key, true);
  full = false;
  app.choices.set(quiet);
  assert.deepEqual(app.texts(), []);
  assert.equal(start().choices.current().rows.library.key, false);
});

test('choices that cannot be read are all on, and the error comes the first time Innstillinger opens', () => {
  stored.set(key, 'ikke JSON');
  const app = start();
  assert.deepEqual(app.choices.current(), defaultPreferences);
  assert.deepEqual(app.texts(), []);
  app.choices.opened();
  const text = 'error: Visningsvalg kunne ikke hentes. Endringer gjelder nå, men kan ikke loves husket.';
  assert.deepEqual(app.texts(), [text]);
  app.choices.set(quiet);
  assert.deepEqual(app.texts(), []);
  app.choices.opened();
  assert.deepEqual(app.texts(), []);
});
