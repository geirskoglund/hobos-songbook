import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {shareLink} from '../src/ui/share-link.ts';
import {messageRules} from '../src/ui/message-rules.ts';
import {SyncFailure, failureCodes} from '../src/core/failure.ts';

// #297: Kopier delingslenke i Sangbøker, med falsk Dropbox, falske meldingsbokser og en klokke som står stille.
// Hvordan status og resultat vises i samme boks på siden, prøves i tests/e2e/publication.spec.mjs.

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

async function run(ms = 0) {
  for (let left = ms; ; left -= 100) {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    if (left <= 0) return;
    mock.timers.tick(Math.min(100, left));
  }
}

/** Sangbøker med en tilkoblet konto. Hvert svar fra Dropbox holdes til testen gir det med `answer`. */
function songbooks() {
  const shown = [],
    copied = [],
    byHand = [],
    clipboard = {asked: 0, withheld: 0},
    listeners = new Set(),
    answers = [];
  const state = {page: 'songbooks', online: true, account: 'konto', copyFails: false};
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
  const share = shareLink({
    messages,
    account: () => state.account,
    online: () => state.online,
    here: () => state.page === 'songbooks',
    onPageChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    shareBook: () =>
      new Promise((resolve, reject) => answers.push(answer => (answer instanceof Error ? reject : resolve)(answer))),
    async copy(link) {
      clipboard.asked++;
      const url = await link.catch(error => {
        clipboard.withheld++;
        throw error;
      });
      if (state.copyFails) throw new Error('Utklippstavlen er utilgjengelig.');
      copied.push(url);
    },
    copyByHand: (id, url) => byHand.push(url),
  });
  return {
    state,
    shown,
    copied,
    byHand,
    clipboard,
    texts: () => shown.map(box => box.text),
    choose: (authorized = true) => share.copy('standard', authorized),
    busy: () => share.busy(),
    /** Dropbox svarer på det eldste spørsmålet som venter: en lenke, ingenting eller en feil. */
    async answer(value) {
      answers.shift()(value);
      await run();
    },
    asked: () => answers.length,
    async go(page) {
      state.page = page;
      for (const listener of [...listeners]) listener();
      await run();
    },
  };
}
const link = 'https://www.dropbox.com/scl/fo/standard';

test('the status is replaced by the result in the same box, which stays until it is closed', async () => {
  const page = songbooks();
  const done = page.choose();
  await run(499);
  assert.deepEqual(page.texts(), []);
  await run(1);
  assert.deepEqual(page.texts(), ['Henter delingslenke fra Dropbox…']);
  const box = page.shown[0];
  assert.equal(box.kind, 'status');
  await page.answer(link);
  await done;
  await run(2000);
  assert.deepEqual(page.texts(), ['Delingslenken er kopiert.']);
  assert.equal(page.shown[0], box);
  assert.equal(box.kind, 'info');
  assert.deepEqual(page.copied, [link]);
  // Resultatet står også når brukeren går til en annen side.
  await page.go('library');
  await run(5000);
  assert.deepEqual(page.texts(), ['Delingslenken er kopiert.']);
});

test('a failure replaces the status, and the next attempt replaces the error', async () => {
  const page = songbooks();
  let done = page.choose();
  await run(600);
  await page.answer(new Error('409'));
  await done;
  await run(2000);
  assert.deepEqual(page.texts(), ['Kunne ikke hente delingslenken fra Dropbox. Prøv igjen.']);
  assert.equal(page.shown[0].kind, 'error');

  done = page.choose();
  await run();
  assert.deepEqual(page.texts(), []);
  await run(600);
  assert.deepEqual(page.texts(), ['Henter delingslenke fra Dropbox…']);
  page.state.online = false;
  await page.answer(new Error('Failed to fetch'));
  await done;
  await run(2000);
  assert.deepEqual(page.texts(), ['Uten nett. Delingslenken krever forbindelse til Dropbox.']);
  assert.equal(page.shown[0].kind, 'error');

  page.state.online = true;
  done = page.choose();
  await page.answer(link);
  await done;
  await run(2000);
  assert.deepEqual(page.texts(), ['Delingslenken er kopiert.']);
  assert.deepEqual(page.copied, [link]);
});

test('a refusal from Dropbox about sharing is shown in its own words', async () => {
  const page = songbooks();
  const done = page.choose();
  await page.answer(
    new SyncFailure(
      {code: failureCodes.permission, stage: 'dropbox.sharing-settings'},
      'Dropbox tillater ikke delingslenker for denne mappen.',
    ),
  );
  await done;
  assert.deepEqual(page.texts(), ['Dropbox tillater ikke delingslenker for denne mappen.']);
});

test('a refused grant is an error the user can try again from', async () => {
  const page = songbooks();
  await page.choose(false);
  assert.deepEqual(page.texts(), [
    'Dropbox ga ikke tilgang til delingslenker. Velg Kopier delingslenke for å prøve igjen.',
  ]);
  assert.equal(page.shown[0].kind, 'error');
  assert.equal(page.asked(), 0);
});

for (const [to, answer] of [
  ['Sanger', link],
  ['Innstillinger', link],
  ['Setlister', new Error('409')],
])
  test(`leaving Sangbøker for ${to} before the link is ${answer instanceof Error ? 'refused' : 'ready'} ends the status, and nothing is copied or shown`, async () => {
    const page = songbooks();
    let done = page.choose();
    await run(600);
    assert.deepEqual(page.texts(), ['Henter delingslenke fra Dropbox…']);
    await page.go(to);
    await run(2000);
    assert.deepEqual(page.texts(), []);
    // Også når brukeren er tilbake i Sangbøker før svaret kommer.
    await page.go('songbooks');
    await page.answer(answer);
    await done;
    await run(2000);
    assert.deepEqual(page.texts(), []);
    assert.deepEqual(page.copied, []);
    // Et nytt forsøk virker som vanlig.
    done = page.choose();
    await page.answer(link);
    await done;
    assert.deepEqual(page.texts(), ['Delingslenken er kopiert.']);
    assert.deepEqual(page.copied, [link]);
  });

test('a link that cannot be copied is given to the user to copy by hand, without a message', async () => {
  const page = songbooks();
  page.state.copyFails = true;
  const done = page.choose();
  await page.answer(link);
  await done;
  await run(2000);
  assert.deepEqual(page.byHand, [link]);
  assert.deepEqual(page.texts(), []);
});

test('only one link is fetched at a time, and none without a network or outside Sangbøker', async () => {
  const page = songbooks();
  const done = page.choose();
  void page.choose();
  await run();
  assert.equal(page.asked(), 1);
  assert.equal(page.busy(), true);
  await page.answer(link);
  await done;
  assert.equal(page.busy(), false);
  page.state.online = false;
  void page.choose();
  page.state.online = true;
  page.state.page = 'library';
  void page.choose();
  await run();
  assert.equal(page.asked(), 0);
});

// #297: telefonen godtar bare at utklippstavlen bes om idet brukeren trykker, ikke når lenken kommer fra Dropbox.
test('the clipboard is asked for the moment the user chooses, and gets the link when Dropbox has it', async () => {
  const page = songbooks();
  const done = page.choose();
  assert.equal(page.clipboard.asked, 1);
  assert.deepEqual(page.copied, []);
  await page.answer(link);
  await done;
  assert.deepEqual(page.copied, [link]);
  assert.deepEqual(page.texts(), ['Delingslenken er kopiert.']);
});

for (const [what, answer] of [
  ['no link', undefined],
  ['an error', new Error('409')],
])
  test(`the clipboard gets nothing when Dropbox gives ${what}`, async () => {
    const page = songbooks();
    const done = page.choose();
    await page.answer(answer);
    await done;
    await run();
    assert.equal(page.clipboard.withheld, 1);
    assert.deepEqual(page.copied, []);
    assert.deepEqual(page.byHand, []);
  });

test('the clipboard gets nothing when the user leaves Sangbøker before the link is ready', async () => {
  const page = songbooks();
  const done = page.choose();
  await page.go('library');
  await page.answer(link);
  await done;
  await run();
  assert.equal(page.clipboard.withheld, 1);
  assert.deepEqual(page.copied, []);
});
