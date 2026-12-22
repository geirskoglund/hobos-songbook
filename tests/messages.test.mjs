import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {messageRules} from '../src/ui/message-rules.ts';

// #293: reglene for når meldingene i meldingsboksen vises og forsvinner, med falske bokser og en klokke som står
// stille. Hvordan boksen ser ut og beveger seg, prøves i tests/e2e/messages.spec.mjs.

let messages, shown, created;
beforeEach(() => {
  mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0});
  shown = [];
  created = 0;
});
afterEach(() => mock.timers.reset());

/**
 * Meldingene med bokser som husker hva de viser. Uten `animated` er en boks borte med en gang den går, som med
 * redusert bevegelse; ellers er den på vei ut til testen kaller `finish`.
 */
function start({animated = false} = {}) {
  messages = messageRules(
    (close, gone) => {
      const box = {
        id: ++created,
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
          if (box.leaving) return;
          box.leaving = true;
          box.finish = () => {
            if (!box.leaving) return;
            shown.splice(shown.indexOf(box), 1);
            gone();
          };
          if (!animated) box.finish();
        },
      };
      return box;
    },
    () => Date.now(),
  );
}
const tick = ms => mock.timers.tick(ms);
const texts = () => shown.map(box => box.text);
const boxWith = text => shown.find(box => box.text === text);
function say(kind, text) {
  const attempt = messages.begin(text);
  attempt[kind](text);
  return attempt;
}

test('a status is shown after half a second, follows the work and gives way to the result in the same box', () => {
  start();
  const work = messages.begin('import');
  work.status('Importerer 1 av 51…');
  tick(499);
  assert.deepEqual(texts(), []);
  work.status('Importerer 2 av 51…');
  tick(1);
  assert.deepEqual(texts(), ['Importerer 2 av 51…']);
  const box = shown[0];
  assert.equal(box.kind, 'status');
  tick(1500);
  work.status('Importerer 3 av 51…');
  assert.deepEqual(texts(), ['Importerer 3 av 51…']);

  // Statusen har stått i 1,5 sekund. Resultatet venter til den har stått i to.
  work.info('Ferdig.');
  tick(499);
  assert.deepEqual(texts(), ['Importerer 3 av 51…']);
  tick(1);
  assert.deepEqual(texts(), ['Ferdig.']);
  assert.equal(shown[0], box);
  assert.equal(box.kind, 'info');
  tick(600_000);
  assert.deepEqual(texts(), ['Ferdig.']);
});

test('the half second counts from when the work began', () => {
  start();
  const work = messages.begin('import');
  tick(2000);
  work.status('Importerer 1 av 2…');
  assert.deepEqual(texts(), ['Importerer 1 av 2…']);
});

test('work that ends within half a second shows no status, and its result comes at once', () => {
  start();
  for (const [topic, kind] of [
    ['stille', undefined],
    ['lenke', 'info'],
    ['flytt', 'error'],
  ]) {
    const work = messages.begin(topic);
    work.status(`Status for ${topic}…`);
    tick(400);
    if (kind) work[kind](`Resultat for ${topic}.`);
    else work.end();
    assert.deepEqual(
      texts().filter(text => text.includes(`for ${topic}`)),
      kind ? [`Resultat for ${topic}.`] : [],
    );
  }
  tick(10_000);
  assert.deepEqual(texts(), ['Resultat for lenke.', 'Resultat for flytt.']);
});

test('a message that goes by itself stands for two seconds, but an error takes its place at once', () => {
  start();
  const song = messages.begin('sang'),
    link = messages.begin('lenke');
  song.status('Status for sang…');
  link.status('Status for lenke…');
  tick(500);
  assert.equal(shown.length, 2);
  song.end();
  link.error('Feil for lenke.');
  assert.ok(boxWith('Feil for lenke.'));
  tick(1999);
  assert.ok(boxWith('Status for sang…'));
  tick(1);
  assert.equal(boxWith('Status for sang…'), undefined);

  // En feil som er løst, følger samme regel. Den har alt stått i to sekunder.
  link.end();
  assert.deepEqual(texts(), []);
  const network = say('info', 'Uten nett.');
  tick(1000);
  network.end();
  tick(999);
  assert.deepEqual(texts(), ['Uten nett.']);
  tick(1);
  assert.deepEqual(texts(), []);
});

test('a new attempt removes the error, also when it succeeds without a message', () => {
  start();
  messages.begin('flytt').error('Kunne ikke flytte sangen.');
  say('error', 'En annen sak.');
  const again = messages.begin('flytt');
  assert.deepEqual(texts(), ['En annen sak.']);
  again.end();
  assert.deepEqual(texts(), ['En annen sak.']);
});

test('a new attempt replaces the old message in the same box, and the old attempt is silent', () => {
  start({animated: true});
  const old = messages.begin('lenke');
  old.info('Delingslenken er kopiert.');
  const box = shown[0],
    next = messages.begin('lenke');
  next.status('Henter delingslenke fra Dropbox…');
  tick(500);
  assert.deepEqual(texts(), ['Henter delingslenke fra Dropbox…']);
  assert.equal(shown[0], box);
  assert.equal(box.kind, 'status');
  old.error('For sent.');
  old.end();
  next.error('Uten nett.');
  assert.deepEqual(texts(), ['Uten nett.']);
  assert.equal(box.kind, 'error');

  // Et forsøk som mislykkes med en gang, bruker boksen som var på vei ut.
  messages.begin('lenke').error('Uten nett ennå.');
  assert.deepEqual(texts(), ['Uten nett ennå.']);
  assert.equal(shown[0], box);
  assert.equal(box.leaving, false);
  box.finish();
  assert.deepEqual(texts(), ['Uten nett ennå.']);
  box.close();
  box.finish();
  assert.deepEqual(texts(), []);
  assert.equal(created, 1);
});

test('a cancelled attempt ends its own status, but leaves an earlier result it had not replaced', () => {
  start();
  messages.begin('lenke').info('Delingslenken er kopiert.');
  const early = messages.begin('lenke');
  early.status('Henter delingslenke fra Dropbox…');
  tick(499);
  early.cancel();
  tick(5000);
  assert.deepEqual(texts(), ['Delingslenken er kopiert.']);

  const late = messages.begin('lenke');
  late.status('Henter delingslenke fra Dropbox…');
  tick(500);
  late.cancel();
  tick(1999);
  assert.deepEqual(texts(), ['Henter delingslenke fra Dropbox…']);
  tick(1);
  assert.deepEqual(texts(), []);
});

test('a message about a page the user leaves goes at once, also while it stands its two seconds', () => {
  start();
  say('info', 'Ny.').close();
  assert.deepEqual(texts(), []);
  const away = say('info', 'På vei bort.');
  away.end();
  assert.deepEqual(texts(), ['På vei bort.']);
  away.close();
  assert.deepEqual(texts(), []);
  // Et gammelt forsøk lukker ikke meldingen fra et nytt.
  const first = messages.begin('sak');
  messages.begin('sak').info('Fra det nye.');
  first.close();
  assert.deepEqual(texts(), ['Fra det nye.']);
});

test('a status left by the old attempt stands its two seconds while the new one works', () => {
  start();
  messages.begin('lenke').status('Gammel status…');
  tick(500);
  messages.begin('lenke');
  tick(1999);
  assert.deepEqual(texts(), ['Gammel status…']);
  tick(1);
  assert.deepEqual(texts(), []);
});

test('a message can be closed and looked for by its case, without a new attempt', () => {
  start();
  assert.equal(messages.open('sak'), false);
  messages.close('sak');
  const attempt = say('info', 'sak');
  assert.equal(messages.open('sak'), true);
  messages.close('sak');
  assert.deepEqual(texts(), []);
  assert.equal(messages.open('sak'), false);
  // Forsøket er det samme, så det kan vise en ny melding.
  attempt.info('Igjen.');
  assert.deepEqual(texts(), ['Igjen.']);
});
