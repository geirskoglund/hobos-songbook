import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {createDraftSaver, retried, retryPauses} from '../src/ui/draft-saver.ts';
import {messageRules} from '../src/ui/message-rules.ts';
import {SyncFailure, failureCodes} from '../src/core/failure.ts';
import {RefusedChange} from '../src/storage/songs.ts';

// #299, #300: lagringen av en åpen setliste eller sang, felles for begge, og åpningen av en sang, med falsk
// lagring, falske meldingsbokser og en klokke som står stille. Hvordan feilen ser ut på siden, prøves i
// tests/e2e/setlists.spec.mjs.

const errors = {
  other: () => new Error('Transaksjonen ble avbrutt.'),
  full: () => new Error('Kunne ikke lagre.', {cause: new DOMException('', 'QuotaExceededError')}),
  blocked: () =>
    new SyncFailure({code: failureCodes.storage, stage: 'app.storage', action: 'close-tabs'}, 'En annen fane sperrer.'),
};
const texts = {
  other: 'Kunne ikke lagre setlisten. Hvis du restarter, må du gjøre den siste endringen på nytt.',
  full: 'Kunne ikke lagre setlisten. Hvis du frigjør plass på enheten, prøver jeg igjen.',
  blocked: 'Kunne ikke lagre setlisten. Hvis du lukker de andre app-fanene, prøver jeg igjen.',
};

beforeEach(() => {
  mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0});
  globalThis.document = Object.assign(new EventTarget(), {visibilityState: 'visible'});
  globalThis.window = new EventTarget();
});
afterEach(() => mock.timers.reset());

/** Lar ventende løfter gå ferdig, og klokken gå `ms` millisekunder. */
async function run(ms = 0) {
  for (let left = ms; ; left -= 10) {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    if (left <= 0) return;
    mock.timers.tick(Math.min(10, left));
  }
}
const comeBack = () => globalThis.window.dispatchEvent(new Event('focus'));

/**
 * En åpen setliste med falsk lagring. `fail` sier hvordan de neste lagringene mislykkes: en liste med én årsak
 * per forsøk, eller en årsak for alle til den endres. `answer` er svaret på Ulagrede endringer.
 */
function open() {
  const shown = [],
    stored = [],
    restarts = [],
    asked = [];
  let value = 0,
    saved = 0,
    fail = [],
    answer;
  const messages = messageRules(
    (close, gone) => {
      const box = {
        leaving: false,
        close,
        show(kind, text, button) {
          Object.assign(box, {kind, text, button});
          if (!shown.includes(box)) shown.push(box);
        },
        setText: text => (box.text = text),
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
  const draft = {
    dirty: () => value !== saved,
    snapshot: () => value,
    markSaved: snapshot => (saved = snapshot),
  };
  let pauseFails = false;
  const kind = {
    field: 'setlists',
    holder: 'setlist',
    message: {messages, name: 'setlisten', restart: () => restarts.push('setlist')},
    unsaved: 'Ulagret.',
    async write(_draft, snapshot) {
      const cause = Array.isArray(fail) ? fail.shift() : fail;
      stored.push(cause ?? snapshot);
      if (cause instanceof Error) throw cause;
      if (cause) throw errors[cause]();
      return {file: {id: 'øving', value: snapshot}};
    },
  };
  const library = {saved() {}, saveInBook() {}};
  let rawOpen = false;
  const saver = createDraftSaver(
    kind,
    library,
    () => ({
      changed: () => (pauseFails ? Promise.reject(new Error('Kunne ikke pause synkronisering.')) : Promise.resolve()),
    }),
    {
      draft: () => draft,
      dirty: draft.dirty,
      rawOpen: () => rawOpen,
      confirmLeave: () => {
        asked.push('Ulagrede endringer');
        return new Promise(resolve => (answer = resolve));
      },
    },
  );
  return {
    saver,
    shown,
    stored,
    restarts,
    asked,
    /** Brukeren endrer setlisten, som siden gjør det. */
    change() {
      value++;
      saver.edited();
      return saver.flush();
    },
    fail: next => (fail = next),
    failPauses: () => (pauseFails = true),
    raw: open => (rawOpen = open),
    answer: choice => answer(choice),
    saved: () => saved,
    value: () => value,
    errors: () => shown.filter(box => box.kind === 'error').map(box => box.text),
  };
}

test('a save that fails a few times is saved by the app itself, without a message', async () => {
  const page = open();
  page.fail(['other', 'other', 'other']);
  const saving = page.change();
  await run(retryPauses.reduce((sum, pause) => sum + pause, 0));
  assert.equal(await saving, true);
  assert.deepEqual(page.stored, ['other', 'other', 'other', 1]);
  assert.equal(page.saved(), 1);
  assert.deepEqual(page.shown, []);
});

test('a save that keeps failing is told after about a second, with Restart appen', async () => {
  const page = open();
  page.fail('other');
  const saving = page.change();
  await run(990);
  assert.deepEqual(page.errors(), []);
  await run(10);
  assert.equal(await saving, false);
  assert.deepEqual(page.errors(), [texts.other]);
  assert.equal(page.stored.length, 4);
  assert.equal(page.shown[0].button.label, 'Restart appen');
  page.shown[0].button.run();
  assert.deepEqual(page.restarts, ['setlist']);
  assert.equal(page.saved(), 0);
});

test('a new change that is saved also saves the first, and the error goes by itself', async () => {
  const page = open();
  page.fail('other');
  const first = page.change();
  await run(1000);
  await first;
  assert.deepEqual(page.errors(), [texts.other]);
  page.fail([]);
  await run(1000);
  assert.equal(await page.change(), true);
  assert.equal(page.saved(), 2);
  assert.equal(page.stored.at(-1), 2);
  await run(1000);
  assert.deepEqual(page.shown, []);
});

for (const cause of ['full', 'blocked'])
  test(`${cause}: told at once without a button, and the app saves when the user comes back`, async () => {
    const page = open();
    page.fail(cause);
    assert.equal(await page.change(), false);
    assert.deepEqual(page.errors(), [texts[cause]]);
    assert.equal(page.stored.length, 1);
    assert.equal(page.shown[0].button, undefined);
    // Fortsatt full eller sperret: den samme meldingen står. Lukket kommer den ikke igjen av appens egne forsøk.
    comeBack();
    await run();
    assert.equal(page.stored.length, 2);
    assert.deepEqual(page.errors(), [texts[cause]]);
    page.shown[0].close();
    comeBack();
    await run();
    assert.equal(page.stored.length, 3);
    assert.deepEqual(page.shown, []);
    // En ny endring får det samme svaret.
    await page.change();
    assert.deepEqual(page.errors(), [texts[cause]]);
    page.fail([]);
    globalThis.document.dispatchEvent(new Event('visibilitychange'));
    await run(2000);
    assert.equal(page.saved(), 2);
    assert.deepEqual(page.shown, []);
  });

test('leaving tries the save again before it asks, asks once, and Lagre og gå ut saves', async () => {
  const page = open();
  page.fail('other');
  const first = page.change();
  await run(1000);
  await first;
  page.shown[0].close();
  assert.deepEqual(page.shown, []);
  const leaving = page.saver.leave();
  await run(1000);
  assert.equal(page.stored.length, 8);
  assert.deepEqual(page.asked, ['Ulagrede endringer']);
  page.fail([]);
  page.answer('save');
  assert.equal(await leaving, true);
  assert.equal(page.saved(), 1);
  assert.deepEqual(page.asked, ['Ulagrede endringer']);
  await run(2000);
  assert.deepEqual(page.shown, []);
});

test('Forkast endringer leaves the change unsaved, also when the user came back to the app while it asked', async () => {
  const page = open();
  page.fail('full');
  await page.change();
  assert.deepEqual(page.errors(), [texts.full]);
  const leaving = page.saver.leave();
  await run();
  assert.deepEqual(page.asked, ['Ulagrede endringer']);
  page.fail([]);
  // Mens appen spør, avgjør brukeren om endringen skal lagres.
  comeBack();
  await run();
  page.answer('discard');
  assert.equal(await leaving, true);
  comeBack();
  await run();
  assert.equal(page.saved(), 0);
  assert.equal(page.stored.at(-1), 'full');
  page.saver.reset();
  await run(2000);
  assert.deepEqual(page.shown, []);
});

test('the change is saved when the user came back while the app asked and chooses Fortsett redigering', async () => {
  const page = open();
  page.fail('full');
  await page.change();
  const leaving = page.saver.leave();
  await run();
  page.fail([]);
  comeBack();
  await run();
  assert.equal(page.saved(), 0);
  page.answer('cancel');
  assert.equal(await leaving, false);
  await run(2000);
  assert.equal(page.saved(), 1);
  assert.deepEqual(page.shown, []);
});

test('a sync pause that cannot be stored gives no message, and the change is saved', async () => {
  const page = open();
  page.failPauses();
  assert.equal(await page.change(), true);
  await run();
  assert.equal(page.saved(), 1);
  assert.deepEqual(page.shown, []);
});

test('a failed save from Råtekst is told in the dialog only; a save Råtekst holds back is not tried', async () => {
  const page = open();
  page.raw(true);
  page.fail('other');
  assert.equal(await page.change(), false);
  assert.deepEqual(page.stored, []);
  const saving = page.saver.flush(true);
  await run(1000);
  assert.equal(await saving, false);
  assert.equal(page.stored.length, 4);
  assert.deepEqual(page.shown, []);
});

test('a save the app knows is refused keeps its own text, at once and without Restart appen, also from Råtekst', async () => {
  for (const raw of [false, true]) {
    const page = open();
    page.raw(raw);
    page.fail(new RefusedChange('Importerte sanger kan ikke redigeres.'));
    // Mens Råtekst er åpen, lagres endringen bare når Råtekst lagrer.
    assert.equal(await page.change(), false);
    if (raw) assert.equal(await page.saver.flush(true), false);
    assert.equal(page.stored.length, 1);
    assert.deepEqual(page.errors(), ['Importerte sanger kan ikke redigeres.']);
    assert.equal(page.shown[0].button, undefined);
  }
});

/** Åpner med `answers`, én per forsøk: en årsak til at forsøket mislykkes, ingenting eller svaret. */
function opening(answers, stop = () => false) {
  const tries = [];
  const result = retried(async () => {
    const answer = answers.shift();
    tries.push(Date.now());
    if (answer in errors) throw errors[answer]();
    return answer;
  }, stop);
  return {result, tries};
}

test('a song that cannot be opened a few times is opened by the app itself; after about a second it is not tried again', async () => {
  const first = opening(['other', 'other', 'other', 'sangen']);
  await run(1000);
  assert.equal(await first.result, 'sangen');
  assert.deepEqual(first.tries, [0, 200, 500, 1000]);
  const last = opening(['other', 'other', 'other', 'other', 'sangen']);
  await run(2000);
  assert.equal(await last.result, undefined);
  assert.equal(last.tries.length, 4);
});

test('a song on a full device, blocked by another tab or not answered is not tried again', async () => {
  for (const answer of ['full', 'blocked', undefined]) {
    const {result, tries} = opening([answer, 'sangen']);
    await run(2000);
    assert.equal(await result, undefined);
    assert.equal(tries.length, 1);
  }
});

test('a song is not tried again when the user has gone to another page meanwhile', async () => {
  let left = false;
  const {result, tries} = opening(['other', 'other', 'sangen'], () => left);
  await run(100);
  left = true;
  await run(2000);
  assert.equal(await result, undefined);
  assert.equal(tries.length, 1);
});
