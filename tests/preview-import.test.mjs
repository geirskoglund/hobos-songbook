import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {previewImport} from '../src/ui/preview-import.ts';
import {onlineSong} from '../src/domain/online-song.ts';
import {messageBoxes} from './message-boxes.mjs';

// #316: importen fra forhåndsvisningen: spørsmålene i rekkefølge, det som lagres, og meldingene.

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

const shown = onlineSong('Road.cho', new TextEncoder().encode('{title: Road}\n{key: G}\nHei'));
const imported = '«Road» er importert';

/** Appen rundt importen. `answers` er det brukeren svarer, og `steps` det som skjedde, i rekkefølge. */
function app(answers = {}) {
  const {boxes, messages, texts} = messageBoxes(),
    steps = [],
    songs = [],
    state = {here: true};
  const step = async (name, fallback) => {
    steps.push(name);
    const answer = answers[name];
    return typeof answer === 'function' ? answer() : (answer ?? fallback);
  };
  const importer = previewImport(messages, {
    read: () => step('read', true),
    unreadable: () => steps.push('unreadable'),
    existing: async () => [...songs],
    copy: filename => step(`copy ${filename}`, true),
    book: () => step('book', 'band'),
    async save(song) {
      const book = await step('save', song.songbookId);
      if (book) songs.push(song);
      return book;
    },
    importing: value => steps.push(value ? 'locked' : 'free'),
  });
  return {
    boxes,
    texts,
    steps,
    songs,
    state,
    answers,
    importer,
    run: () =>
      importer.run(
        shown,
        () => state.here,
        song => steps.push(`saved ${song.title}`),
        song => steps.push(`open ${song.title}`),
      ),
    /** Det som har skjedd siden sist. */
    since: () => steps.splice(0),
  };
}

test('a new song asks only for the songbook, is saved as it was shown, and is opened with a message', async () => {
  const {run, since, songs, texts, boxes} = app();
  await run();
  assert.deepEqual(since(), ['locked', 'read', 'read', 'book', 'save', 'saved Road', 'open Road', 'free']);
  const [{original, title, key, songbookId, origin, id}] = songs;
  assert.deepEqual(
    [original, title, key, songbookId, origin.kind, origin.filename],
    [shown.original, 'Road', 'G', 'band', 'local', 'Road.cho'],
  );
  assert.notEqual(id, shown.id);
  assert.deepEqual(texts(), [imported]);
  assert.equal(boxes[0].kind, 'info');
  assert.equal(boxes[0].button, undefined);
});

test('imported again, the copy question comes before the songbook, and the copy is a song of its own', async () => {
  const {run, since, songs} = app();
  await run();
  since();
  await run();
  assert.deepEqual(since().slice(0, 6), ['locked', 'read', 'copy Road.cho', 'read', 'book', 'save']);
  assert.equal(new Set(songs.map(({id}) => id)).size, 2);
});

test('Avbryt in any of the questions saves nothing and gives no message', async () => {
  const {run, since, songs, texts, answers} = app();
  songs.push({origin: {filename: 'Road.cho'}});
  answers['copy Road.cho'] = false;
  await run();
  assert.deepEqual(since(), ['locked', 'read', 'copy Road.cho', 'free']);
  delete answers['copy Road.cho'];
  answers.book = () => null;
  await run();
  assert.deepEqual(since(), ['locked', 'read', 'copy Road.cho', 'read', 'book', 'free']);
  // Sangboken var slettet, og brukeren avbrøt det nye valget.
  delete answers.book;
  answers.save = () => null;
  await run();
  assert.equal(since().at(-1), 'free');
  mock.timers.tick(5000);
  assert.equal(songs.length, 1);
  assert.deepEqual(texts(), []);
});

test('a second press while the first is going on does nothing', async () => {
  const {run, songs, since} = app();
  await Promise.all([run(), run()]);
  assert.equal(songs.length, 1);
  assert.equal(since().filter(step => step === 'book').length, 1);
});

test('songs that cannot be read stop the import before the question, and it can be tried again', async () => {
  const {run, since, songs, answers, state} = app({read: false});
  await run();
  assert.deepEqual(since(), ['locked', 'read', 'unreadable', 'free']);
  // Søk sier selv fra når brukeren er gått dit.
  state.here = false;
  await run();
  assert.deepEqual(since(), ['locked', 'read', 'free']);
  state.here = true;
  delete answers.read;
  await run();
  assert.equal(songs.length, 1);
});

test('a user who has left before the question is not asked, and nothing is saved', async () => {
  const {run, since, state, songs} = app();
  state.here = false;
  await run();
  assert.deepEqual(since(), ['locked', 'read', 'free']);
  assert.equal(songs.length, 0);
});

test('a user who leaves while the song is saved gets it imported with the message, and stays there', async () => {
  const {run, since, state, texts} = app({
    save: () => {
      state.here = false;
      return 'band';
    },
  });
  await run();
  assert.deepEqual(since().slice(-3), ['save', 'saved Road', 'free']);
  assert.deepEqual(texts(), [imported]);
});

test('the status counts from the saving, not from the questions, and the message follows it', async () => {
  let stored;
  const saving = new Promise(resolve => (stored = resolve));
  const {run, texts, steps, boxes} = app({
    book: () => {
      mock.timers.tick(60_000);
      assert.deepEqual(texts(), []);
      return 'band';
    },
    save: () => saving,
  });
  const done = run();
  while (!steps.includes('save')) await null;
  mock.timers.tick(499);
  assert.deepEqual(texts(), []);
  mock.timers.tick(1);
  assert.deepEqual(texts(), ['Leser og lagrer sangen…']);
  assert.equal(boxes[0].kind, 'status');
  stored('band');
  await done;
  mock.timers.tick(2000);
  assert.deepEqual(texts(), [imported]);
});

test('a failed save gives its own text or the general one, the preview stays, and a new try removes the error', async () => {
  let failure = new Error('Enheten er full.');
  const {run, texts, since, answers, boxes} = app({
    save: () => {
      throw failure;
    },
  });
  await run();
  assert.deepEqual(texts(), ['Enheten er full.']);
  assert.equal(boxes[0].kind, 'error');
  assert.equal(since().at(-1), 'free');
  failure = 'ukjent';
  await run();
  assert.deepEqual(texts(), ['Filen kunne ikke leses eller lagres. Prøv igjen.']);
  assert.ok(!since().includes('open Road'));
  delete answers.save;
  await run();
  assert.deepEqual(texts(), [imported]);
});

test('Tilbake to the search removes the message, also after a cancelled import and while a status stands', async () => {
  const {run, texts, importer, answers} = app();
  importer.returned();
  await run();
  importer.returned();
  assert.deepEqual(texts(), []);

  await run();
  answers.book = () => null;
  await run();
  assert.deepEqual(texts(), [imported]);
  importer.returned();
  assert.deepEqual(texts(), []);

  delete answers.book;
  answers.save = () => {
    mock.timers.tick(600);
    return 'band';
  };
  await run();
  importer.returned();
  mock.timers.tick(5000);
  assert.deepEqual(texts(), []);
});

test('an error stays when the user goes back', async () => {
  const {run, texts, importer} = app({
    save: () => {
      throw new Error('Enheten er full.');
    },
  });
  await run();
  importer.returned();
  assert.deepEqual(texts(), ['Enheten er full.']);
});

test('the song is being opened from it is saved until it is open, and only when the user is still there', async () => {
  const seen = [],
    look = name => seen.push([name, parts.importer.opening()]);
  const parts = app({
    read: () => (look('read'), true),
    book: () => (look('book'), 'band'),
    save: () => (look('save'), 'band'),
  });
  const run = open =>
    parts.importer.run(
      shown,
      () => parts.state.here,
      () => look('saved'),
      open,
    );
  look('before');
  await run(async () => {
    look('open');
    await null;
    look('still');
  });
  look('after');
  assert.deepEqual(seen.splice(0), [
    ['before', false],
    ['read', false],
    ['read', false],
    ['book', false],
    ['save', false],
    ['saved', true],
    ['open', true],
    ['still', true],
    ['after', false],
  ]);

  // Brukeren går videre mens sangen åpnes.
  await run(async () => {
    parts.state.here = false;
    look('gone');
  });
  assert.deepEqual(seen.splice(0).at(-1), ['gone', false]);
  // Brukeren var alt gått da sangen ble lagret.
  parts.answers.save = () => ((parts.state.here = false), 'band');
  parts.state.here = true;
  await run(() => assert.fail());
  assert.deepEqual(seen.splice(0).at(-1), ['saved', false]);
  // Sangen kunne ikke åpnes.
  delete parts.answers.save;
  parts.state.here = true;
  await run(() => Promise.reject(new Error('Feil')));
  assert.equal(parts.importer.opening(), false);
});
