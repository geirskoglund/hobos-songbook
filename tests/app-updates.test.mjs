import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {appUpdates} from '../src/app-update-flow.ts';
import {showUpdated} from '../src/ui/app-update-messages.ts';
import {messageRules} from '../src/ui/message-rules.ts';

// #294: meldingen om en ny versjon av appen og Oppdater, med falske service workers, falske meldingsbokser og en
// klokke som står stille. Omlastingen og hvordan meldingen ser ut, prøves i tests/e2e/updates.spec.mjs.

const base = '/hobos-songbook/test/',
  workerURL = `https://example.test${base}sw.js`,
  env = {version: 1, kind: 'app', channel: 'test', sha: 'b'.repeat(40), pr: null, name: 'x', base, namespace: 'x'};

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

/** Lar ventende løfter gå ferdig, og klokken gå `ms` millisekunder. */
async function run(ms = 0) {
  for (let left = ms; ; left -= 100) {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    if (left <= 0) return;
    mock.timers.tick(Math.min(100, left));
  }
}

/** Et svar som kommer når testen kaller `give`. */
function held() {
  let give;
  const answer = new Promise(resolve => (give = resolve));
  return {answer, give};
}

/**
 * Appen i versjon `env.sha`, med en registrering som allerede finnes. `publish` legger en ny versjon klar,
 * slik nettleseren gjør når den har lastet den ned. `active` er versjonen av offline-delen som er i bruk, og
 * `controlled` om den alt følger siden når appen starter.
 */
async function start({beforeReload = () => {}, active = env.sha, state = 'activated', controlled = false} = {}) {
  const shown = [],
    seen = [],
    reloads = [];
  const messages = messageRules(
    (close, gone) => {
      const box = {
        leaving: false,
        close,
        show(kind, text, button) {
          box.leaving = false;
          Object.assign(box, {kind, text, button});
          seen.push(text);
          if (!shown.includes(box)) shown.push(box);
        },
        setText(text) {
          box.text = text;
          seen.push(text);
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
  const workers = Object.assign(new EventTarget(), {
    controller: null,
    getRegistration: async () => registration,
    register: async () => registration,
  });
  const registration = Object.assign(new EventTarget(), {
    scope: `https://example.test${base}`,
    waiting: null,
    installing: null,
    update: async () => {},
  });
  /** En versjon av appen. `answer` er svaret på hvilken versjon den er; `activates` sier om den tas i bruk. */
  function worker(sha, {answer, activates = true} = {}) {
    const self = {
      scriptURL: workerURL,
      state: 'installed',
      skips: 0,
      activates,
      answer: answer ?? Promise.resolve({...env, sha}),
      addEventListener() {},
      postMessage(message) {
        if (message.type === 'CLAIM') self.claim();
        if (message.type !== 'SKIP_WAITING') return;
        self.skips++;
        if (!self.activates) return;
        registration.waiting = null;
        self.claim();
      },
      claim() {
        if (workers.controller === self) return;
        workers.controller = self;
        workers.dispatchEvent(new Event('controllerchange'));
      },
    };
    return self;
  }
  registration.active = Object.assign(worker(active), {state});
  if (controlled) workers.controller = registration.active;
  const button = Object.assign(new EventTarget(), {textContent: 'Se etter oppdatering', disabled: false}),
    page = {dataset: {}};
  let online = true;
  const updates = appUpdates({
    env,
    workers,
    workerURL,
    page,
    button,
    messages,
    beforeReload,
    reload: () => reloads.push(Date.now()),
    online: () => online,
    focusId: () => null,
    build: candidate => candidate.answer,
  });
  await updates.check();
  await run();
  return {
    messages,
    shown,
    seen,
    follows: () => workers.controller === registration.active,
    /** Offline-delen overtar siden av seg selv når den er tatt i bruk, som ved første installasjon. */
    async claims() {
      registration.active.claim();
      await run();
    },
    reloads,
    page,
    registration,
    button,
    /** Meldingene som står, med type. */
    boxes: () => shown.map(({kind, text}) => `${kind}: ${text}`),
    goOffline: () => (online = false),
    texts: () => shown.map(box => box.text),
    /** En ny versjon er lastet ned og venter. */
    async publish(sha, options) {
      const next = worker(sha, options);
      registration.waiting = next;
      registration.dispatchEvent(new Event('updatefound'));
      await run();
      return next;
    },
    /** Appen ser etter oppdatering, som når brukeren kommer tilbake til den. */
    async checkAgain() {
      await updates.check();
      await run();
    },
    /** Trykker på knappen i meldingen. */
    async press() {
      shown[0].button.run();
      await run();
    },
    /** Trykker på Oppdater nå i meldingen på søkesiden (#313). */
    async pressNow() {
      updates.updateNow();
      await run();
    },
    /** En ny versjon venter alt når appen ser etter. */
    found(sha, options) {
      const next = worker(sha, options),
        update = registration.update;
      registration.update = async () => {
        registration.waiting = next;
        await update();
      };
      return next;
    },
    tellAgain: () => registration.dispatchEvent(new Event('updatefound')),
    /** Nettleseren finner en ny versjon når appen ser etter, og er ferdig med å laste den ned når `installed` kalles. */
    downloads(sha, options) {
      const next = Object.assign(new EventTarget(), {scriptURL: workerURL, state: 'installing'});
      registration.update = async () => {
        registration.installing = next;
        registration.dispatchEvent(new Event('updatefound'));
      };
      return async (ready = worker(sha, options)) => {
        registration.installing = null;
        registration.waiting = ready;
        next.state = ready ? 'installed' : 'redundant';
        next.dispatchEvent(new Event('statechange'));
        await run();
        return ready;
      };
    },
    /** Trykker på Oppdater appen i Innstillinger. */
    async pressSettings() {
      button.dispatchEvent(new Event('click'));
      await run();
    },
  };
}

test('a new version gives a message with Oppdater, and the button in Innstillinger takes it in use', async () => {
  const app = await start();
  assert.deepEqual(app.texts(), []);
  await app.publish('c'.repeat(40));
  assert.deepEqual(app.texts(), ['En ny versjon av appen er tilgjengelig.']);
  assert.equal(app.shown[0].kind, 'info');
  assert.equal(app.shown[0].button.label, 'Oppdater');
  assert.equal(app.button.textContent, 'Oppdater appen');
  assert.equal(app.button.disabled, false);
});

test('a closed message stays away until there is a newer version, and Innstillinger still updates', async () => {
  const app = await start();
  await app.publish('c'.repeat(40));
  app.shown[0].close();
  assert.deepEqual(app.texts(), []);
  await app.checkAgain();
  assert.deepEqual(app.texts(), []);
  // Oppdater appen i Innstillinger virker selv om meldingen er lukket.
  assert.equal(app.button.textContent, 'Oppdater appen');

  const newer = await app.publish('e'.repeat(40));
  assert.deepEqual(app.texts(), ['En ny versjon av appen er tilgjengelig.']);
  app.shown[0].close();
  await app.pressSettings();
  assert.equal(newer.skips, 1);
  assert.equal(app.reloads.length, 1);
});

test('a message the user did not close comes back for the same version after it was replaced', async () => {
  const app = await start();
  await app.publish('c'.repeat(40));
  assert.deepEqual(app.texts(), ['En ny versjon av appen er tilgjengelig.']);
  // Versjonen kan ikke lenger bekreftes, så meldingen går; så kommer den samme versjonen igjen.
  await app.publish('c'.repeat(40), {answer: Promise.resolve(null)});
  await run(2000);
  assert.deepEqual(app.texts(), []);
  await app.publish('c'.repeat(40));
  assert.deepEqual(app.texts(), ['En ny versjon av appen er tilgjengelig.']);
});

test('Oppdater shows what happens in the same box, and a version that is not taken in use can be tried again', async () => {
  const app = await start();
  const next = await app.publish('c'.repeat(40), {activates: false});
  const box = app.shown[0];
  await app.press();
  assert.equal(next.skips, 1);
  // Et nytt trykk mens versjonen tas i bruk, gjør ingenting.
  app.button.dispatchEvent(new Event('click'));
  await run(600);
  assert.equal(next.skips, 1);
  assert.deepEqual(app.texts(), ['Tar i bruk den nye versjonen…']);
  assert.equal(app.shown[0], box);
  assert.equal(box.kind, 'status');
  assert.equal(box.button, undefined);
  assert.equal(app.button.disabled, true);

  await run(15_000);
  assert.deepEqual(app.texts(), ['Oppdateringen er ikke tatt i bruk ennå. Prøv igjen.']);
  assert.equal(app.shown[0], box);
  assert.equal(box.kind, 'error');
  assert.equal(box.button.label, 'Oppdater');
  assert.equal(app.button.disabled, false);
  // Et nytt søk etter oppdatering bytter ikke ut feilen med meldingen om samme versjon.
  await app.checkAgain();
  assert.deepEqual(app.texts(), ['Oppdateringen er ikke tatt i bruk ennå. Prøv igjen.']);

  next.activates = true;
  await app.press();
  assert.equal(next.skips, 2);
  assert.equal(app.reloads.length, 1);
});

test('Oppdater says so when the version cannot be confirmed, and tries again', async () => {
  const app = await start();
  await app.publish('c'.repeat(40));
  // En enda nyere versjon venter, men svarer ikke på hvilken den er.
  const silent = held();
  const newer = await app.publish('e'.repeat(40), {answer: silent.answer});
  await app.press();
  silent.give(null);
  await run(600);
  assert.deepEqual(app.texts(), ['Kunne ikke bekrefte versjonen. Prøv igjen.']);
  assert.equal(app.shown[0].kind, 'error');
  assert.equal(app.shown[0].button.label, 'Oppdater');
  assert.equal(newer.skips, 0);

  // Nå svarer den.
  newer.answer = Promise.resolve({...env, sha: 'e'.repeat(40)});
  newer.activates = false;
  app.seen.length = 0;
  await app.press();
  await run(600);
  assert.equal(newer.skips, 1);
  assert.deepEqual(app.texts(), ['Tar i bruk den nye versjonen…']);
  assert.ok(!app.seen.join().includes('tilgjengelig'));
  newer.activates = true;
  await run(15_000);
  await app.press();
  assert.equal(app.reloads.length, 1);
});

for (const from of ['the message', 'Innstillinger'])
  test(`Oppdater in ${from} goes on with a newer version that is confirmed by the press`, async () => {
    const app = await start();
    await app.publish('c'.repeat(40));
    if (from === 'Innstillinger') app.shown[0].close();
    // Den enda nyere versjonen svarer først etter trykket.
    const late = held();
    const newer = await app.publish('e'.repeat(40), {answer: late.answer, activates: false});
    app.seen.length = 0;
    if (from === 'the message') await app.press();
    else await app.pressSettings();
    late.give({...env, sha: 'e'.repeat(40)});
    await run(600);
    assert.equal(newer.skips, 1);
    assert.deepEqual(app.texts(), ['Tar i bruk den nye versjonen…']);
    assert.ok(!app.seen.join().includes('tilgjengelig'));
    await run(15_000);
    assert.deepEqual(app.texts(), ['Oppdateringen er ikke tatt i bruk ennå. Prøv igjen.']);
  });

test('what the app says before the update, like an import that is not done, stands with Oppdater until it is tried again', async () => {
  let refusal = new Error('Vent til importen er fullført før oppdatering.');
  const app = await start({
    beforeReload: async () => {
      if (refusal) throw refusal;
    },
  });
  await app.publish('c'.repeat(40));
  await app.press();
  assert.deepEqual(app.texts(), ['Vent til importen er fullført før oppdatering.']);
  assert.equal(app.shown[0].kind, 'error');
  assert.equal(app.shown[0].button.label, 'Oppdater');
  assert.equal(app.reloads.length, 0);
  // Den nye versjonen er tatt i bruk, men siden er ikke lastet på nytt: neste trykk laster den.
  refusal = undefined;
  await app.press();
  assert.equal(app.reloads.length, 1);
});

test('#313: Oppdater nå takes a waiting version in use without a message of its own', async () => {
  const app = await start();
  const next = await app.publish('c'.repeat(40));
  app.shown[0].close();
  app.seen.length = 0;
  await app.pressNow();
  assert.equal(next.skips, 1);
  assert.equal(app.reloads.length, 1);
  assert.deepEqual(app.seen, []);
});

test('#313: Oppdater nå looks for a version, and takes it in use when it is downloaded', async () => {
  const app = await start();
  const installed = app.downloads('c'.repeat(40));
  await app.pressNow();
  assert.equal(app.reloads.length, 0);
  assert.equal((await installed()).skips, 1);
  assert.equal(app.reloads.length, 1);
  assert.deepEqual(app.seen, []);
});

test('#313: Oppdater nå takes in use a version that is downloaded while the app still looks', async () => {
  // Nettleseren sier fra på nytt mens versjonen ennå ikke har svart på hvilken den er.
  const slow = held(),
    app = await start(),
    next = app.found('c'.repeat(40), {answer: slow.answer});
  await app.pressNow();
  app.tellAgain();
  await run();
  slow.give({...env, sha: 'c'.repeat(40)});
  await run();
  assert.equal(next.skips, 1);
  assert.equal(app.reloads.length, 1);
  assert.deepEqual(app.seen, []);
});

test('#313: Oppdater nå waits for the version that is downloaded, also when the one that is ready is not new', async () => {
  const app = await start();
  const installed = app.downloads('c'.repeat(40));
  app.found(env.sha);
  await app.pressNow();
  assert.equal(app.reloads.length, 0);
  await installed();
  assert.equal(app.reloads.length, 1);
  assert.deepEqual(app.seen, []);
});

test('#313: Oppdater nå that finds nothing, or a version that cannot be downloaded, says nothing and can be pressed again', async () => {
  const app = await start();
  await app.pressNow();
  // Ønsket gjelder ikke lenger: en versjon som kommer senere, meldes som ellers.
  await app.publish('c'.repeat(40));
  assert.deepEqual(app.seen, ['En ny versjon av appen er tilgjengelig.']);
  assert.equal(app.reloads.length, 0);

  const other = await start(),
    installed = other.downloads('c'.repeat(40));
  await other.pressNow();
  await installed(null);
  assert.deepEqual(other.seen, []);
  await other.publish('e'.repeat(40));
  assert.deepEqual(other.seen, ['En ny versjon av appen er tilgjengelig.']);
  await other.pressNow();
  assert.equal(other.reloads.length, 1);
});

test('#313: Oppdater nå that is not taken in use, or is refused by the app, says nothing and can be pressed again', async () => {
  let refusal;
  const app = await start({
    beforeReload: async () => {
      if (refusal) throw refusal;
    },
  });
  const next = await app.publish('c'.repeat(40), {activates: false});
  app.shown[0].close();
  app.seen.length = 0;
  await app.pressNow();
  await run(15_000);
  assert.deepEqual(app.seen, []);
  refusal = new Error('Vent til importen er fullført før oppdatering.');
  next.activates = true;
  await app.pressNow();
  assert.deepEqual(app.seen, []);
  assert.equal(app.reloads.length, 0);
  refusal = undefined;
  await app.pressNow();
  assert.equal(app.reloads.length, 1);
});

// #314: siden kan være åpnet uten at offline-delen følger den, som ved tvungen omlasting. Den kan da være av samme
// versjon som siden, eller en annen. Bare det som kommer etterpå, er en ny versjon.
const other = 'a'.repeat(40);
for (const [name, options] of [
  ['the same version, following the page', {controlled: true}],
  ['the same version, not following the page', {}],
  ['another version, following the page', {active: other, controlled: true}],
  ['another version, not following the page', {active: other}],
])
  test(`an active worker of ${name}: it holds the page, is not announced, and only a new version is`, async () => {
    const app = await start(options);
    assert.equal(app.follows(), true);
    await app.checkAgain();
    // Versjonen siden selv har, blir ferdig lastet ned.
    await app.publish(env.sha);
    assert.deepEqual(app.seen, []);
    const next = await app.publish('c'.repeat(40));
    assert.deepEqual(app.texts(), ['En ny versjon av appen er tilgjengelig.']);
    await app.press();
    assert.equal(next.skips, 1);
    assert.equal(app.reloads.length, 1);
  });

test('a worker of another version that is being taken into use as the page opens, is announced', async () => {
  const app = await start({active: other, state: 'activating'});
  await app.claims();
  assert.deepEqual(app.texts(), ['En ny versjon av appen er tilgjengelig.']);
  await app.press();
  assert.equal(app.reloads.length, 1);
});

// #325: «Appen er oppdatert.» og meldingen om en ny versjon står aldri samtidig.
test('a new version removes «Appen er oppdatert.»', async () => {
  const app = await start();
  const notice = showUpdated(app.messages, {label: 'Hva er nytt', run: () => {}});
  assert.deepEqual(app.texts(), ['Appen er oppdatert.']);
  assert.equal(app.shown[0].button.label, 'Hva er nytt');
  await app.checkAgain();
  assert.deepEqual(app.texts(), ['Appen er oppdatert.']);
  await app.publish('c'.repeat(40));
  assert.deepEqual(app.texts(), ['En ny versjon av appen er tilgjengelig.']);
  // Å åpne «Hva er nytt» senere lukker ikke meldingen om den nye versjonen.
  notice.close();
  assert.deepEqual(app.texts(), ['En ny versjon av appen er tilgjengelig.']);
});

test('«Appen er oppdatert.» is not shown while a new version is announced', async () => {
  const app = await start();
  await app.publish('c'.repeat(40));
  showUpdated(app.messages, {label: 'Hva er nytt', run: () => {}});
  assert.deepEqual(app.texts(), ['En ny versjon av appen er tilgjengelig.']);
});

test('«Appen er oppdatert.» is shown when no newer version is announced, also after that message was closed', async () => {
  const app = await start();
  await app.publish('c'.repeat(40));
  app.shown[0].close();
  showUpdated(app.messages, {label: 'Hva er nytt', run: () => {}});
  assert.deepEqual(app.texts(), ['Appen er oppdatert.']);
});

// #333: svarene på Se etter oppdatering står i meldingsboksen.
const latest = 'info: Du har siste tilgjengelige versjon.',
  looking = 'status: Ser etter oppdatering…',
  loading = 'status: Laster ned oppdateringen…',
  news = 'info: En ny versjon av appen er tilgjengelig.',
  notLoaded = 'error: Oppdateringen kunne ikke lastes ned. Prøv igjen når nettet er tilgjengelig.';

/** Et søk etter oppdatering som er ferdig når testen kaller `give`. */
function slowCheck(app) {
  const answer = held();
  app.registration.update = () => answer.answer;
  return answer;
}

test('#333: the page is marked ready without text once the offline part is in use, and no message is shown', async () => {
  const app = await start();
  assert.equal(app.page.dataset.ready, 'true');
  assert.deepEqual(app.seen, []);
  assert.equal((await start({state: 'activating'})).page.dataset.ready, undefined);
});

test('#333: a press that finds nothing new is answered at once as info, and automatic checks leave the answer', async () => {
  const app = await start();
  await app.pressSettings();
  assert.deepEqual(app.boxes(), [latest]);
  assert.equal(app.button.disabled, false);
  await app.checkAgain();
  await run(3000);
  assert.deepEqual(app.boxes(), [latest]);
});

test('#333: a press joins a check that is under way, and shows it as status until the answer', async () => {
  const app = await start(),
    slow = slowCheck(app);
  const automatic = app.checkAgain();
  await run(600);
  assert.deepEqual(app.boxes(), []);
  await app.pressSettings();
  assert.equal(app.button.disabled, true);
  await run(600);
  assert.deepEqual(app.boxes(), [looking]);
  slow.give();
  await automatic;
  await run(2000);
  assert.deepEqual(app.boxes(), [latest]);
  assert.equal(app.button.disabled, false);
});

test('#333: a press without network, one that fails and one with an unknown version are answered as errors', async () => {
  const offline = await start();
  offline.goOffline();
  await offline.pressSettings();
  assert.deepEqual(offline.boxes(), ['error: Koble til nett for å se etter oppdateringer.']);

  const failing = await start();
  failing.registration.update = async () => {
    throw new TypeError('Failed to fetch');
  };
  await failing.pressSettings();
  assert.deepEqual(failing.boxes(), ['error: Kunne ikke hente oppdateringen. Prøv igjen når nettet er tilgjengelig.']);

  const unknown = await start();
  unknown.found('c'.repeat(40), {answer: Promise.resolve(null)});
  await unknown.pressSettings();
  assert.deepEqual(unknown.boxes(), ['error: Kunne ikke bekrefte versjonen. Prøv igjen.']);
});

test('#333: automatic checks that find nothing, fail or cannot download say nothing', async () => {
  const app = await start();
  await app.checkAgain();
  await app.downloads('c'.repeat(40))(null);
  app.registration.update = async () => {
    throw new TypeError('Failed to fetch');
  };
  await app.checkAgain();
  app.goOffline();
  await app.checkAgain();
  const other = await start(),
    installed = other.downloads('c'.repeat(40));
  await other.checkAgain();
  await installed(null);
  await run(3000);
  assert.deepEqual([...app.seen, ...other.seen], []);
});

test('#333: a new version found by a press replaces the status, in the same box', async () => {
  const app = await start(),
    installed = app.downloads('c'.repeat(40));
  await app.pressSettings();
  await run(600);
  assert.deepEqual(app.boxes(), [loading]);
  const [box] = app.shown;
  await installed();
  await run(2000);
  assert.deepEqual(app.boxes(), [news]);
  assert.equal(app.shown[0], box);
  assert.equal(app.button.textContent, 'Oppdater appen');
});

test('#333: a new version replaces an answer that stands, also when an automatic check finds it', async () => {
  const app = await start();
  await app.pressSettings();
  await app.publish('c'.repeat(40));
  assert.deepEqual(app.boxes(), [news]);
});

test('#333: a press that finds the version the user closed the message about, tells about it again', async () => {
  const app = await start();
  await app.publish('c'.repeat(40));
  app.shown[0].close();
  // Versjonen kan ikke bekreftes en stund, så knappen ser etter igjen.
  await app.publish('c'.repeat(40), {answer: Promise.resolve(null)});
  assert.equal(app.button.textContent, 'Se etter oppdatering');
  app.found('c'.repeat(40));
  await app.pressSettings();
  assert.deepEqual(app.boxes(), [news]);
});

test('#333: a download the user started that fails is an error; automatic checks meanwhile do not answer', async () => {
  const app = await start(),
    installed = app.downloads('c'.repeat(40));
  await app.pressSettings();
  await run(600);
  app.registration.update = async () => {
    throw new TypeError('Failed to fetch');
  };
  await app.checkAgain();
  assert.deepEqual(app.boxes(), [loading]);
  await installed(null);
  assert.deepEqual(app.boxes(), [notLoaded]);
});

test('#333: the status goes also when the downloaded version is the one in use, or cannot be confirmed', async () => {
  for (const [options, answer] of [
    [{}, latest],
    [{answer: Promise.resolve(null)}, 'error: Kunne ikke bekrefte versjonen. Prøv igjen.'],
  ]) {
    const app = await start(),
      installed = app.downloads(env.sha, options);
    await app.pressSettings();
    await run(600);
    assert.deepEqual(app.boxes(), [loading]);
    await installed();
    await run(2000);
    assert.deepEqual(app.boxes(), [answer]);
  }
});

test('#333: Oppdater nå after a press takes over, and the press gets no answer of its own', async () => {
  const app = await start(),
    installed = app.downloads('c'.repeat(40));
  await app.pressSettings();
  await run(600);
  await app.pressNow();
  await run(2000);
  assert.deepEqual(app.boxes(), []);
  await installed(null);
  assert.deepEqual(app.boxes(), []);
});
