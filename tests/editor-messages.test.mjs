import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {chorusError, editorMessages} from '../src/ui/editor-messages.ts';
import {messageRules} from '../src/ui/message-rules.ts';

// #301: feil og veiledning under redigering av en sang, med falske meldingsbokser og en klokke som står stille.
// At Råtekst-knappen åpner Råtekst, og at meldingen går når brukeren velger et verktøy, gjør en endring eller går
// ut av redigeringen, prøves i tests/e2e/editor-feedback.spec.mjs.

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

function editor() {
  const shown = [],
    opened = [];
  const messages = messageRules(
    (close, gone) => {
      const box = {
        leaving: false,
        close,
        show(kind, text, button) {
          box.leaving = false;
          Object.assign(box, {kind, text, button});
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
  const said = editorMessages(messages, () => opened.push('Råtekst'));
  return {said, shown, opened, texts: () => shown.map(box => box.text)};
}

test('an error that points to Råtekst has a Råtekst button that opens it; other errors have no button', () => {
  const {said, shown, opened} = editor();
  said.error('Akkordskjemaet mangler slutt. Rett det i Råtekst først.');
  assert.equal(shown[0].kind, 'error');
  assert.equal(shown[0].button.label, 'Råtekst');
  shown[0].button.run();
  assert.deepEqual(opened, ['Råtekst']);
  said.error('Sett henvisningen utenfor refrengblokken.');
  assert.deepEqual(
    shown.map(box => [box.text, box.button]),
    [['Sett henvisningen utenfor refrengblokken.', undefined]],
  );
});

test('the chorus guidance is information without a button, and an error takes its place', () => {
  const {said, shown, texts} = editor();
  said.info('Velg siste refrenglinje med Tab og Enter.');
  assert.equal(shown[0].kind, 'info');
  assert.equal(shown[0].button, undefined);
  said.error('Et refreng mangler slutt. Rett det i Råtekst først.');
  assert.deepEqual(texts(), ['Et refreng mangler slutt. Rett det i Råtekst først.']);
  assert.equal(shown[0].kind, 'error');
});

test('an error or guidance that no longer applies goes by itself', () => {
  for (const kind of ['info', 'error']) {
    const {said, texts} = editor();
    said[kind]('Velg siste refrenglinje med Tab og Enter.');
    said.clear();
    mock.timers.tick(2000);
    assert.deepEqual(texts(), []);
  }
});

test('a chorus that cannot be changed is explained in its own words, without an Error prefix', () => {
  assert.equal(
    chorusError(new Error('Refreng kan ikke overlappe. Juster utvalget eller bruk Råtekst.')),
    'Refreng kan ikke overlappe. Juster utvalget eller bruk Råtekst.',
  );
  assert.equal(chorusError('noe annet'), 'Kunne ikke endre refrenget.');
});
