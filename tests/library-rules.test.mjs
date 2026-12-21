import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {readLibrary, savedFilter, searchError, transfer, unreadable} from '../src/ui/library-rules.ts';
import {messageRules} from '../src/ui/message-rules.ts';
import {SyncFailure, failureCodes} from '../src/core/failure.ts';
import {NewerStorage} from '../src/storage/songs.ts';

// #295: lesingen av biblioteket, teksten når det ikke kan leses, sangbokvalget og feilene fra Flytt og Kopier
// til sangbok, med falskt lager, falske meldingsbokser og en klokke som står stille. Hvordan et uleselig
// bibliotek ser ut på sidene, prøves i tests/e2e/song-list.spec.mjs.

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

async function run(ms = 0) {
  for (let left = ms; ; left -= 10) {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    if (left <= 0) return;
    mock.timers.tick(Math.min(10, left));
  }
}
function boxes() {
  const shown = [];
  const messages = messageRules(
    (close, gone) => {
      const box = {
        leaving: false,
        close,
        show(kind, text) {
          box.leaving = false;
          Object.assign(box, {kind, text});
          if (!shown.includes(box)) shown.push(box);
        },
        setText(text) {
          box.text = text;
        },
        leave() {
          box.leaving = true;
          shown.splice(shown.indexOf(box), 1);
          gone();
        },
      };
      return box;
    },
    () => Date.now(),
  );
  return {messages, shown, texts: () => shown.map(box => box.text)};
}
const snapshot = {songs: [], songbooks: [], personal: [], setlists: []};

/** Et lager der de `failures` første lesingene mislykkes. Husker når hver lesing begynte. */
function store(failures) {
  const reads = [];
  return {
    reads,
    async library() {
      reads.push(Date.now());
      if (reads.length <= failures) throw new Error('Transaksjonen ble avbrutt.');
      return snapshot;
    },
  };
}

test('the app reads the library again by itself, after short pauses, before it gives up', async () => {
  const twice = store(2);
  const read = readLibrary(
    twice.library,
    () => 0,
    () => true,
  );
  await run(2000);
  assert.deepEqual(await read, {status: 'fulfilled', value: snapshot});
  assert.deepEqual(twice.reads, [0, 200, 500]);

  mock.timers.setTime(0);
  const always = store(Infinity);
  const failed = readLibrary(
    always.library,
    () => 0,
    () => true,
  );
  await run(2000);
  const result = await failed;
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason.message, 'Transaksjonen ble avbrutt.');
  // Omtrent ett sekund: fire forsøk med pausene imellom.
  assert.deepEqual(always.reads, [0, 200, 500, 1000]);
});

test('a read that was overtaken by a newer one gives nothing, also while it waits to try again', async () => {
  let current = true;
  const failing = store(Infinity);
  const read = readLibrary(
    failing.library,
    () => 0,
    () => current,
  );
  await run(100);
  current = false;
  await run(2000);
  assert.equal(await read, undefined);
  assert.equal(failing.reads.length, 1);

  // Et svar som kommer etter at en nyere lesing har begynt, brukes ikke.
  let answer;
  current = true;
  const late = readLibrary(
    () => new Promise(resolve => (answer = resolve)),
    () => 0,
    () => current,
  );
  current = false;
  answer(snapshot);
  assert.equal(await late, undefined);
});

test('a change made while the library is read makes the app read it again', async () => {
  let edits = 0;
  const reads = [];
  const read = readLibrary(
    async () => {
      reads.push(edits);
      if (reads.length === 1) edits++;
      return snapshot;
    },
    () => edits,
    () => true,
  );
  await run();
  assert.equal((await read).status, 'fulfilled');
  assert.deepEqual(reads, [0, 1]);
});

test('the text in the place of the list says why the library cannot be opened, and what the user can do', () => {
  assert.equal(
    unreadable(
      new SyncFailure({code: failureCodes.unexpected, stage: 'app.storage', action: 'close-tabs'}, 'Sperret.'),
    ),
    'Kunne ikke åpne sanglageret. Hvis du lukker de andre app-fanene, prøver jeg igjen.',
  );
  assert.equal(
    unreadable(new NewerStorage()),
    'Sangene er lagret av en nyere versjon av appen. De er trygge, men kan ikke åpnes i denne versjonen.',
  );
  assert.equal(
    unreadable(new Error('Transaksjonen ble avbrutt.')),
    'Kunne ikke åpne sanglageret. Lukk appen helt og åpne den igjen.',
  );
});

test('#313: Søk has its own text for why the songs cannot be read, and a button only for a newer version', () => {
  assert.deepEqual(
    searchError(
      new SyncFailure({code: failureCodes.unexpected, stage: 'app.storage', action: 'close-tabs'}, 'Sperret.'),
    ),
    {text: 'Lukk de andre fanene med appen.'},
  );
  assert.deepEqual(searchError(new Error('Transaksjonen ble avbrutt.')), {
    text: 'Kunne ikke lese sangene. Start appen på nytt.',
  });
  assert.deepEqual(searchError(new NewerStorage()), {
    text: 'Dette krever den nyeste versjonen av appen',
    button: 'Oppdater nå',
  });
});

test('a book choice that cannot be read shows all songs, and says so in the message box', () => {
  const {messages, shown, texts} = boxes();
  assert.equal(
    savedFilter(() => {
      throw new Error('Denied');
    }, messages),
    null,
  );
  assert.deepEqual(texts(), ['Sangbokvalget kunne ikke hentes. Viser alle sanger.']);
  assert.equal(shown[0].kind, 'error');
  assert.equal(
    savedFilter(() => 'band', boxes().messages),
    'band',
  );
});

for (const [action, fallback] of [
  ['move', 'Kunne ikke flytte sangen. Prøv igjen.'],
  ['copy', 'Kunne ikke kopiere sangen. Prøv igjen.'],
])
  test(`a failed ${action} shows its error in the message box, and the next try on the same song removes it`, async () => {
    const {messages, shown, texts} = boxes();
    await transfer(messages, `${action}:a`, fallback, async () => {
      throw new Error('Kunne ikke lagre sangen.');
    });
    assert.deepEqual(texts(), ['Kunne ikke lagre sangen.']);
    assert.equal(shown[0].kind, 'error');
    // Et forsøk på en annen sang lar feilen stå.
    await transfer(messages, `${action}:b`, fallback, async () => {
      throw 'ukjent';
    });
    assert.deepEqual(texts(), ['Kunne ikke lagre sangen.', fallback]);
    await transfer(messages, `${action}:a`, fallback, async () => {});
    await run(2000);
    assert.deepEqual(texts(), [fallback]);
  });
