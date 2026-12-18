import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {messageRules} from '../src/ui/message-rules.ts';
import {publicationErrors} from '../src/ui/publication-errors.ts';

// #296: feilene fra Publiser og Avpubliser i setlistenes radmeny, med falsk publisering og falske meldingsbokser.
// Hvordan feilen vises i meldingsboksen, prøves i tests/e2e/setlists.spec.mjs (#185).

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

const unreachable = 'Dropbox utilgjengelig. Prøv senere.';

/** Setlistene Øving og Annen, private, med meldingsboksen. */
function overview() {
  const boxes = [];
  const messages = messageRules(
    (close, gone) => {
      const box = {
        leaving: false,
        close,
        show: (kind, text) => {
          Object.assign(box, {kind, text});
          if (!boxes.includes(box)) boxes.push(box);
        },
        setText: text => (box.text = text),
        leave() {
          box.leaving = true;
          boxes.splice(boxes.indexOf(box), 1);
          gone();
        },
      };
      return box;
    },
    () => Date.now(),
  );
  let setlists = [
    {id: 'øving', published: false},
    {id: 'annen', published: false},
  ];
  const errors = publicationErrors(messages, {
    publication: async () => ({setlists}),
    setlists: () => setlists,
  });
  return {
    errors,
    shown: () => boxes.map(box => box.text),
    delete: id => (setlists = setlists.filter(setlist => setlist.id !== id)),
    publishElsewhere: id =>
      (setlists = setlists.map(setlist => (setlist.id === id ? {...setlist, published: true} : setlist))),
  };
}
const fails = async () => unreachable;

test('failed publications of two setlists have each their own error, and each goes away with its own setlist', async () => {
  const page = overview();
  await page.errors.publish('øving', true, fails);
  await page.errors.publish('annen', true, fails);
  assert.deepEqual(page.shown(), [unreachable, unreachable]);
  page.delete('øving');
  await page.errors.settle();
  await mock.timers.runAll();
  assert.deepEqual(page.shown(), [unreachable]);
  // Et nytt forsøk på den andre fjerner feilen dens og gir en ny.
  let fail;
  const trying = page.errors.publish('annen', true, () => new Promise(resolve => (fail = resolve)));
  await Promise.resolve();
  await mock.timers.runAll();
  assert.deepEqual(page.shown(), []);
  fail(unreachable);
  await trying;
  assert.deepEqual(page.shown(), [unreachable]);
});

test('a publication that fails after the setlist is deleted gives no error', async () => {
  const page = overview();
  await page.errors.publish('øving', true, async () => {
    page.delete('øving');
    return unreachable;
  });
  assert.deepEqual(page.shown(), []);
});

test('a publication that is finished anyway gives no error, and Synkroniser that finishes it removes the error', async () => {
  const page = overview();
  await page.errors.publish('øving', true, async () => {
    page.publishElsewhere('øving');
    return unreachable;
  });
  assert.deepEqual(page.shown(), []);
  await page.errors.publish('annen', true, fails);
  assert.deepEqual(page.shown(), [unreachable]);
  await page.errors.settle();
  assert.deepEqual(page.shown(), [unreachable]);
  page.publishElsewhere('annen');
  await page.errors.settle();
  await mock.timers.runAll();
  assert.deepEqual(page.shown(), []);
});
