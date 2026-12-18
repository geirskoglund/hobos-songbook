import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {publicationMessages} from '../src/ui/publication-messages.ts';
import {messageRules} from '../src/ui/message-rules.ts';

// #298: meldingene fra Publisering, med falske meldingsbokser og en klokke som står stille. At siden står stille
// når feilen kommer, og at boksen for uten nett kommer og går når brukeren går til og fra siden, prøves i
// tests/e2e/publication.spec.mjs.

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

const tick = ms => mock.timers.tick(ms);
const withoutNetwork = 'Uten nett. Publisering og avpublisering krever forbindelse til Dropbox.',
  readFailure = 'Kunne ikke fullføre Dropbox-handlingen. Prøv igjen.';

function page() {
  const shown = [],
    network = {online: true};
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
  const said = publicationMessages(messages, () => network.online);
  return {said, network, shown, texts: () => shown.map(box => box.text)};
}

test('a read that fails is reported on the page the user has gone to, and stays until the next read', () => {
  const {said, texts, shown} = page();
  const read = said.reading();
  read.failed(readFailure, {visible: false});
  assert.deepEqual(texts(), [readFailure]);
  assert.equal(shown[0].kind, 'error');
  tick(10_000);
  assert.deepEqual(texts(), [readFailure]);
  // Neste åpning er et nytt forsøk, og feilen går med en gang.
  said.reading();
  assert.deepEqual(texts(), []);
});

test('a read that was only paused because a song was opened gives no error, unless the page is shown', () => {
  const {said, texts} = page();
  said.reading().failed(readFailure, {visible: false, paused: true});
  tick(3000);
  assert.deepEqual(texts(), []);
  said.reading().failed(readFailure, {visible: true, paused: true});
  assert.deepEqual(texts(), [readFailure]);
});

test('a read that breaks says that Publisering can be opened again', () => {
  const {said, texts} = page();
  said.reading().broke();
  assert.deepEqual(texts(), ['Kunne ikke lese publiseringsoversikten. Åpne Publisering igjen for å prøve på nytt.']);
});

test('what remains after Utfør stands on every page until the next Utfør, which ends without a message', () => {
  const {said, texts, shown} = page();
  said.performing().done(1, 'Dropbox ber om en pause. Prøv igjen om litt.');
  assert.deepEqual(texts(), ['1 gjenstår. Dropbox ber om en pause. Prøv igjen om litt.']);
  assert.equal(shown[0].kind, 'error');
  // Siden åpnes og leses på nytt; det som står igjen, står.
  said.shown(false);
  said.shown(true);
  said.reading();
  tick(2500);
  assert.deepEqual(texts(), ['1 gjenstår. Dropbox ber om en pause. Prøv igjen om litt.']);
  const next = said.performing();
  assert.deepEqual(texts(), []);
  next.done(0);
  tick(3000);
  assert.deepEqual(texts(), []);
  said.performing().done(2);
  assert.deepEqual(texts(), ['2 gjenstår.']);
  said.performing().broke();
  assert.deepEqual(texts(), ['Kunne ikke kontrollere Dropbox-resultatet. De valgte handlingene er beholdt.']);
});

test('the box for no network comes each time the page is opened, and goes at once when the user leaves', () => {
  const {said, network, texts, shown} = page();
  network.online = false;
  said.shown(true);
  said.opened();
  assert.deepEqual(texts(), [withoutNetwork]);
  assert.equal(shown[0].kind, 'info');
  for (let i = 0; i < 3; i++) {
    // Kortere enn de to sekundene andre meldinger står.
    said.shown(false);
    assert.deepEqual(texts(), []);
    said.shown(true);
    said.opened();
    assert.deepEqual(texts(), [withoutNetwork]);
  }
  // Åpnes siden fra menyen mens den vises, kommer ingen ny boks.
  said.opened();
  assert.equal(shown.length, 1);
  // Også når den ble lukket sist, og når siden åpnes fra menyen på samme side.
  shown[0].close();
  assert.deepEqual(texts(), []);
  said.shown(false);
  said.shown(true);
  assert.deepEqual(texts(), [withoutNetwork]);
  shown[0].close();
  said.opened();
  assert.deepEqual(texts(), [withoutNetwork]);
});

test('the box for no network comes when the network goes while the page is open, and closes itself', () => {
  const {said, network, texts} = page();
  said.shown(true);
  said.opened();
  network.online = false;
  said.offline(true);
  assert.deepEqual(texts(), [withoutNetwork]);
  tick(2500);
  assert.deepEqual(texts(), [withoutNetwork]);
  network.online = true;
  said.online();
  tick(2000);
  assert.deepEqual(texts(), []);

  // Nettet er bare så vidt tilbake: boksen står så lenge nettet er borte.
  network.online = false;
  said.offline(true);
  network.online = true;
  said.online();
  network.online = false;
  said.offline(true);
  tick(2500);
  assert.deepEqual(texts(), [withoutNetwork]);

  // Nettet kommer tilbake og forsvinner igjen mens en annen side er åpen.
  said.shown(false);
  network.online = true;
  said.online();
  network.online = false;
  said.offline(false);
  tick(500);
  assert.deepEqual(texts(), []);
});

test('a network that goes while the page reads gives the box for no network and no error', () => {
  const {said, network, texts} = page();
  said.shown(true);
  said.opened();
  const read = said.reading();
  network.online = false;
  said.offline(true);
  read.failed(readFailure, {visible: true});
  tick(1000);
  assert.deepEqual(texts(), [withoutNetwork]);
  // Brukeren er på en annen side: der vises ingen boks for uten nett.
  said.shown(false);
  network.online = true;
  said.online();
  const away = said.reading();
  network.online = false;
  said.offline(false);
  away.failed(readFailure, {visible: false});
  tick(1000);
  assert.deepEqual(texts(), []);
});

test('another account ends what was read and done', () => {
  const {said, texts} = page();
  said.reading().failed(readFailure, {visible: true});
  said.performing().done(1);
  assert.equal(texts().length, 2);
  said.accountChanged();
  tick(2000);
  assert.deepEqual(texts(), []);
});
