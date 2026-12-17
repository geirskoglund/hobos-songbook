import {test, expect} from './fixtures.mjs';
import {goSongs, openMenu} from './song-helpers.mjs';

// #293: meldingsboksen prøves alene, over den ekte appen og med den ekte CSS-en. Klokken står stille, så hver
// test bestemmer selv hvor lang tid som går. Animasjonene følger ikke klokken.
const url = '/hobos-songbook/test/';
const start = new Date('2026-01-01T12:00:00Z');
const boxes = page => page.locator('.message');
const box = (page, text) => boxes(page).filter({hasText: text});
const close = scope => scope.getByRole('button', {name: 'Lukk', exact: true});

async function open(page, {width = 390, height = 844, reducedMotion = 'reduce'} = {}) {
  await page.emulateMedia({reducedMotion});
  await page.setViewportSize({width, height});
  await page.clock.install({time: start});
  await page.goto(url);
  await expect(page.locator('#add-song')).toBeEnabled();
  await page.clock.pauseAt(new Date(start.getTime() + 600_000));
  await page.evaluate(async () => {
    const {createMessages} = await import('/__test__/controls.js');
    // Appens egen stabel er tom her. Testen setter inn sin egen, som den kan styre.
    document.querySelector('.messages').remove();
    window.messages = createMessages();
    window.tries = {};
    window.pressed = [];
  });
}
/** Starter et forsøk på saken. `name` skiller forsøkene på samme sak fra hverandre. */
const begin = (page, topic, name = topic) =>
  page.evaluate(([topic, name]) => void (window.tries[name] = window.messages.begin(topic)), [topic, name]);
const tell = (page, name, kind, text, button) =>
  page.evaluate(
    ([name, kind, text, button]) =>
      window.tries[name][kind](text, button && {label: button, run: () => window.pressed.push(button)}),
    [name, kind, text, button],
  );
const end = (page, name) => page.evaluate(name => window.tries[name].end(), name);
async function say(page, kind, text, button) {
  await begin(page, text);
  await tell(page, text, kind, text, button);
}

for (const [kind, background, border, fill] of [
  ['info', 'rgb(52, 73, 61)', 'rgb(99, 125, 108)', 'rgb(80, 107, 91)'],
  ['error', 'rgb(96, 54, 49)', 'rgb(154, 95, 86)', 'rgb(133, 82, 75)'],
])
  test(`Utseende: ${kind} has its own colours, icon, cross and button`, async ({page}) => {
    await open(page);
    await say(page, kind, 'Kort tekst.', 'Oppdater');
    const message = box(page, 'Kort tekst.');
    await expect(message).toHaveCSS('background-color', background);
    await expect(message).toHaveCSS('border-top-color', border);
    await expect(message).toHaveCSS('color', 'rgb(244, 237, 227)');
    await expect(message).toHaveCSS('font-size', '15px');
    await expect(message).toHaveCSS('border-radius', '31px');
    await expect(message).toHaveCSS('opacity', '1');
    await expect(message).toHaveCSS('box-shadow', 'rgba(0, 0, 0, 0.35) 0px 8px 24px 0px');
    const icons = await message.locator('.icon').evaluateAll(nodes => nodes.map(n => getComputedStyle(n).color));
    expect(icons).toEqual(['rgb(244, 237, 227)', 'rgb(244, 237, 227)']);
    // info.svg har en sirkel, varsel.svg en trekant.
    await expect(message.locator('.icon').first().locator('circle')).toHaveCount(kind === 'info' ? 2 : 0);

    const button = message.getByRole('button', {name: 'Oppdater', exact: true});
    await expect(button.locator('span')).toHaveCSS('background-color', fill);
    await expect(button).toHaveCSS('color', 'rgb(244, 237, 227)');
    for (const control of [button, close(message)]) {
      const size = await control.boundingBox();
      expect(size.width).toBeGreaterThanOrEqual(44);
      expect(size.height).toBeGreaterThanOrEqual(44);
    }
    await button.click();
    expect(await page.evaluate(() => window.pressed)).toEqual(['Oppdater']);
  });

for (const width of [320, 390, 768, 1440])
  test(`Utseende: size and place at ${width}px`, async ({page}) => {
    await open(page, {width});
    await say(page, 'info', 'Delingslenken er kopiert.');
    const b = await boxes(page).boundingBox();
    expect(b.height).toBeCloseTo(62, 0);
    expect(844 - b.y - b.height).toBeCloseTo(24, 0);
    if (width < 600) {
      expect(b.x).toBeCloseTo(16, 0);
      expect(b.width).toBeCloseTo(width - 32, 0);
    } else {
      expect(b.x + b.width / 2).toBeCloseTo(width / 2, 0);
      expect(b.width).toBeLessThan(330);
    }
    const cross = await close(boxes(page)).boundingBox();
    expect(b.x + b.width - cross.x - cross.width).toBeLessThanOrEqual(12);

    await say(page, 'error', `${'Veldig lang tekst som må brytes. '.repeat(12)}${'x'.repeat(90)}`);
    const long = await box(page, 'Veldig lang').boundingBox();
    expect(long.height).toBeGreaterThan(62);
    expect(long.x).toBeGreaterThanOrEqual(15.5);
    expect(long.x + long.width).toBeLessThanOrEqual(width - 15.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });

const version = 'En ny versjon av appen er tilgjengelig.';
const unsaved = 'Kunne ikke lagre setlisten. Hvis du restarter, må du gjøre den siste endringen på nytt.';
async function parts(page, text) {
  const message = box(page, text),
    bounds = async scope => {
      const b = await scope.boundingBox();
      return {...b, right: b.x + b.width, bottom: b.y + b.height, middle: b.y + b.height / 2};
    };
  return {
    box: await bounds(message),
    icon: await bounds(message.locator('.icon').first()),
    text: await bounds(message.locator('.message-text')),
    button: await bounds(message.locator('.message-action')),
    cross: await bounds(close(message)),
  };
}
function expectBeside({box, icon, text, button, cross}) {
  expect(button.x).toBeGreaterThanOrEqual(text.right);
  expect(cross.x - button.right).toBeCloseTo(8, 0);
  for (const part of [icon, text, button, cross]) expect(part.middle).toBeCloseTo(box.middle, 0);
}
function expectBelow({box, icon, text, button, cross}) {
  expect(button.y).toBeGreaterThanOrEqual(text.bottom);
  expect(button.bottom).toBeLessThanOrEqual(box.bottom);
  expect(box.right - button.right).toBeCloseTo(31, 0);
  // Ikonet og krysset følger teksten, og teksten får hele bredden mellom dem.
  for (const part of [icon, cross]) expect(part.middle).toBeCloseTo(text.middle, 0);
  expect(cross.x - text.right).toBeCloseTo(8, 0);
}

test('Utseende: the button stands beside the text on a phone too, and the text wraps there', async ({page}) => {
  await open(page);
  await say(page, 'info', version, 'Oppdater');
  await say(page, 'error', 'Kunne ikke åpne sangen.', 'Restart appen');
  for (const text of [version, 'Kunne ikke åpne sangen.']) {
    const placed = await parts(page, text);
    expectBeside(placed);
    expect(placed.text.height).toBeGreaterThan(40);
  }
});

test('Utseende: the button goes below the text, to the right, when it is too narrow beside it', async ({page}) => {
  await open(page);
  await say(page, 'error', unsaved, 'Restart appen');
  expectBelow(await parts(page, unsaved));
  await say(page, 'info', version, 'Oppdater');
  await page.setViewportSize({width: 320, height: 844});
  await expect(async () => expectBelow(await parts(page, version))).toPass();
  // Plassen vurderes på nytt når skjermen snus.
  await page.setViewportSize({width: 844, height: 390});
  for (const text of [unsaved, version]) await expect(async () => expectBeside(await parts(page, text))).toPass();
});

test('the box slides in from below and fades out, also with the cross, and directly with reduced motion', async ({
  page,
}) => {
  await open(page, {reducedMotion: 'no-preference'});
  const running = () =>
    page.evaluate(() =>
      document
        .getAnimations()
        .filter(a => a.effect.target.closest('.messages'))
        .map(a => a.effect.getKeyframes().map(({opacity, transform}) => ({opacity, transform}))),
    );
  const [entry] = await page.evaluate(() => {
    window.messages.begin('a').info('Først');
    return document
      .getAnimations()
      .filter(a => a.effect.target.closest('.messages'))
      .map(a => a.effect.getKeyframes());
  });
  expect(entry[0].transform).toBe('translateY(24px)');
  expect(entry.at(-1).transform).toBe('none');
  await expect.poll(running).toEqual([]);
  const leaving = await page.evaluate(() => {
    document.querySelector('.message [aria-label="Lukk"]').click();
    return document
      .getAnimations()
      .filter(a => a.effect.target.closest('.messages'))
      .flatMap(a => a.effect.getKeyframes().map(frame => frame.opacity));
  });
  expect(leaving[0]).toBe('1');
  expect(leaving.at(-1)).toBe('0');
  await expect(boxes(page)).toHaveCount(0);

  await page.emulateMedia({reducedMotion: 'reduce'});
  const direct = await page.evaluate(() => {
    const animations = () => document.getAnimations().filter(a => a.effect.target.closest('.messages')).length;
    window.messages.begin('b').info('Så');
    const shown = [document.querySelectorAll('.message').length, animations()];
    document.querySelector('.message [aria-label="Lukk"]').click();
    return [...shown, document.querySelectorAll('.message').length, animations()];
  });
  expect(direct).toEqual([1, 0, 0, 0]);
});

test('the box lies over the plus button, at the same place on every page, and moves nothing', async ({page}) => {
  await open(page, {width: 320});
  const plus = page.locator('#add-song');
  const before = await plus.boundingBox();
  await say(page, 'error', 'Kunne ikke flytte sangen.');
  expect(await plus.boundingBox()).toEqual(before);
  const overPlus = await page.evaluate(
    ([x, y]) => Boolean(document.elementFromPoint(x, y).closest('.message')),
    [before.x + before.width / 2, before.y + before.height / 2],
  );
  expect(overPlus).toBe(true);
  const placed = await boxes(page).boundingBox();
  for (const name of ['Setlister', 'Sangbøker']) {
    await openMenu(page);
    await page.getByRole('button', {name, exact: true}).click();
    await page.clock.runFor(10_000);
    expect(await boxes(page).boundingBox()).toEqual(placed);
  }
  // Utenfor boksen når trykk fram til siden.
  await goSongs(page);
  await close(boxes(page)).click();
  await expect(boxes(page)).toHaveCount(0);
  await plus.click();
  await expect(page.getByRole('menu')).toBeVisible();
});

test('the box lies over the action field in Publisering', async ({page}) => {
  await open(page, {width: 320});
  // Feltets ekte klasse. Publisering selv krever en Dropbox-tilkobling og er ikke det som prøves her.
  await page.evaluate(() => {
    const field = document.createElement('div');
    field.className = 'publication-actions';
    field.innerHTML = '<p>Ingen valg</p><button type="button">Utfør</button>';
    document.querySelector('#app').append(field);
  });
  await say(page, 'info', 'Uten nett.');
  const b = await boxes(page).boundingBox();
  expect(
    await page.evaluate(
      ([x, y]) => Boolean(document.elementFromPoint(x, y).closest('.message')),
      [b.x + b.width / 2, b.y + b.height - 4],
    ),
  ).toBe(true);
});

test('a new message lies on top of the others, which fall down when the lowest goes', async ({page}) => {
  await open(page, {reducedMotion: 'no-preference'});
  await say(page, 'info', 'Nederst');
  await expect.poll(async () => 844 - 24 - 62 - (await box(page, 'Nederst').boundingBox()).y).toBeCloseTo(0, 0);
  const lowest = await box(page, 'Nederst').boundingBox();
  await say(page, 'error', 'Midterst');
  await say(page, 'info', 'Øverst');
  const top = async text => (await box(page, text).boundingBox()).y;
  await expect.poll(async () => (await top('Nederst')) - (await top('Midterst'))).toBeCloseTo(70, 0);
  await expect.poll(async () => (await top('Midterst')) - (await top('Øverst'))).toBeCloseTo(70, 0);
  expect(await top('Nederst')).toBeCloseTo(lowest.y, 0);

  await close(box(page, 'Nederst')).click();
  await expect(boxes(page)).toHaveCount(2);
  expect(await top('Midterst')).toBeCloseTo(lowest.y, 0);
  await close(box(page, 'Øverst')).click();
  await expect(boxes(page)).toHaveCount(1);
  expect(await top('Midterst')).toBeCloseTo(lowest.y, 0);
});

test('a full stack stops below the header and scrolls, with the newest messages in sight first', async ({page}) => {
  await open(page, {height: 600});
  for (let i = 1; i <= 20; i++) await say(page, 'info', `Melding ${i}.`);
  await expect(boxes(page)).toHaveCount(20);
  const header = await page.locator('.topbar').boundingBox();
  const newest = await box(page, 'Melding 20.').boundingBox();
  expect(newest.y).toBeGreaterThanOrEqual(header.y + header.height);
  expect(newest.y).toBeLessThan(header.y + header.height + 24);
  await expect(box(page, 'Melding 1.')).not.toBeInViewport();
  const onHeader = await page.evaluate(
    y => Boolean(document.elementFromPoint(195, y).closest('.topbar')),
    header.y + header.height - 4,
  );
  expect(onHeader).toBe(true);

  await box(page, 'Melding 20.').hover();
  await page.mouse.wheel(0, 5000);
  await expect(box(page, 'Melding 1.')).toBeInViewport({ratio: 1});
  await close(box(page, 'Melding 1.')).click();
  await expect(boxes(page)).toHaveCount(19);
});

test('a status is shown after half a second, follows the work and gives way to the result in the same box', async ({
  page,
}) => {
  await open(page);
  await begin(page, 'import');
  await tell(page, 'import', 'status', 'Importerer 1 av 51…');
  await page.clock.runFor(499);
  await expect(boxes(page)).toHaveCount(0);
  await tell(page, 'import', 'status', 'Importerer 2 av 51…');
  await page.clock.runFor(1);
  await expect(boxes(page)).toHaveText(['Importerer 2 av 51…']);
  await boxes(page).evaluate(node => (node.dataset.same = 'yes'));
  await page.clock.runFor(1500);
  await tell(page, 'import', 'status', 'Importerer 3 av 51…');
  await expect(boxes(page)).toHaveText(['Importerer 3 av 51…']);

  // Statusen har stått i 1,5 sekund. Resultatet venter til den har stått i to.
  await tell(page, 'import', 'info', 'Ferdig.');
  await page.clock.runFor(499);
  await expect(boxes(page)).toHaveText(['Importerer 3 av 51…']);
  await page.clock.runFor(1);
  await expect(boxes(page)).toHaveText(['Ferdig.']);
  await expect(boxes(page)).toHaveAttribute('data-same', 'yes');
  await page.clock.runFor(600_000);
  await expect(boxes(page)).toHaveText(['Ferdig.']);
});

test('the half second counts from when the work began', async ({page}) => {
  await open(page);
  await begin(page, 'import');
  await page.clock.runFor(2000);
  await tell(page, 'import', 'status', 'Importerer 1 av 2…');
  await expect(boxes(page)).toHaveText(['Importerer 1 av 2…']);
});

test('work that ends within half a second shows no status, and its result comes at once', async ({page}) => {
  await open(page);
  for (const [topic, kind] of [
    ['stille', undefined],
    ['lenke', 'info'],
    ['flytt', 'error'],
  ]) {
    await begin(page, topic);
    await tell(page, topic, 'status', `Status for ${topic}…`);
    await page.clock.runFor(400);
    if (kind) await tell(page, topic, kind, `Resultat for ${topic}.`);
    else await end(page, topic);
    await expect(boxes(page).filter({hasText: `for ${topic}`})).toHaveText(kind ? [`Resultat for ${topic}.`] : []);
  }
  await page.clock.runFor(10_000);
  await expect(boxes(page)).toHaveCount(2);
  await expect(box(page, 'Status')).toHaveCount(0);
});

test('a message that goes by itself stands for two seconds, but an error takes its place at once', async ({page}) => {
  await open(page);
  for (const topic of ['sang', 'lenke']) {
    await begin(page, topic);
    await tell(page, topic, 'status', `Status for ${topic}…`);
  }
  await page.clock.runFor(500);
  await expect(boxes(page)).toHaveCount(2);
  await end(page, 'sang');
  await tell(page, 'lenke', 'error', 'Feil for lenke.');
  await expect(box(page, 'for lenke')).toHaveText(['Feil for lenke.']);
  await page.clock.runFor(1999);
  await expect(box(page, 'for sang')).toHaveCount(1);
  await page.clock.runFor(1);
  await expect(box(page, 'for sang')).toHaveCount(0);

  // En feil som er løst, følger samme regel. Den har alt stått i to sekunder.
  await end(page, 'lenke');
  await expect(boxes(page)).toHaveCount(0);
  await say(page, 'info', 'Uten nett.');
  await page.clock.runFor(1000);
  await end(page, 'Uten nett.');
  await page.clock.runFor(999);
  await expect(boxes(page)).toHaveCount(1);
  await page.clock.runFor(1);
  await expect(boxes(page)).toHaveCount(0);
});

test('a closed status does not come back, but the result does', async ({page}) => {
  await open(page);
  await begin(page, 'import');
  await tell(page, 'import', 'status', 'Importerer 1 av 3…');
  await page.clock.runFor(500);
  await close(boxes(page)).click();
  await expect(boxes(page)).toHaveCount(0);
  await tell(page, 'import', 'status', 'Importerer 2 av 3…');
  await page.clock.runFor(5000);
  await expect(boxes(page)).toHaveCount(0);
  await tell(page, 'import', 'error', 'En fil ble ikke importert.');
  await expect(boxes(page)).toHaveText(['En fil ble ikke importert.']);

  // Et nytt forsøk er nytt arbeid og viser statusen igjen.
  await begin(page, 'import');
  await tell(page, 'import', 'status', 'Importerer 1 av 1…');
  await page.clock.runFor(500);
  await expect(boxes(page)).toHaveText(['Importerer 1 av 1…']);

  // Lukkes statusen mens resultatet venter på den, kommer resultatet med en gang.
  await tell(page, 'import', 'info', 'Ferdig.');
  await expect(boxes(page)).toHaveText(['Importerer 1 av 1…']);
  await close(boxes(page)).click();
  await expect(boxes(page)).toHaveText(['Ferdig.']);

  // Arbeid som tar slutt uten resultat, gir ikke noe etter lukkingen.
  await close(boxes(page)).click();
  await begin(page, 'import');
  await tell(page, 'import', 'status', 'Importerer 1 av 1…');
  await page.clock.runFor(500);
  await end(page, 'import');
  await close(boxes(page)).click();
  await page.clock.runFor(5000);
  await expect(boxes(page)).toHaveCount(0);
});

test('a new attempt removes the error, also when it succeeds without a message', async ({page}) => {
  await open(page);
  await begin(page, 'flytt');
  await tell(page, 'flytt', 'error', 'Kunne ikke flytte sangen.');
  await say(page, 'error', 'En annen sak.');
  await begin(page, 'flytt');
  await expect(boxes(page)).toHaveText(['En annen sak.']);
  await end(page, 'flytt');
  await expect(boxes(page)).toHaveText(['En annen sak.']);
});

test('a new attempt replaces the old message in the same box, and the old attempt is silent', async ({page}) => {
  await open(page, {reducedMotion: 'no-preference'});
  await begin(page, 'lenke', 'old');
  await tell(page, 'old', 'info', 'Delingslenken er kopiert.');
  await boxes(page).evaluate(node => (node.dataset.same = 'yes'));
  await begin(page, 'lenke', 'new');
  await tell(page, 'new', 'status', 'Henter delingslenke fra Dropbox…');
  await page.clock.runFor(500);
  await expect(boxes(page)).toHaveText(['Henter delingslenke fra Dropbox…']);
  await tell(page, 'old', 'error', 'For sent.');
  await end(page, 'old');
  await tell(page, 'new', 'error', 'Uten nett.');
  await expect(boxes(page)).toHaveText(['Uten nett.']);

  // Et forsøk som mislykkes med en gang, bruker boksen som var på vei ut.
  await page.evaluate(() => window.messages.begin('lenke').error('Uten nett ennå.'));
  await expect(boxes(page)).toHaveText(['Uten nett ennå.']);
  await expect(boxes(page)).toHaveAttribute('data-same', 'yes');
  await expect(boxes(page)).toHaveCSS('opacity', '1');
  await close(boxes(page)).click();
  await expect(boxes(page)).toHaveCount(0);
});

test('a cancelled attempt ends its own status, but leaves an earlier result it had not replaced', async ({page}) => {
  await open(page);
  const cancel = name => page.evaluate(name => window.tries[name].cancel(), name);
  await begin(page, 'lenke', 'old');
  await tell(page, 'old', 'info', 'Delingslenken er kopiert.');
  await begin(page, 'lenke', 'early');
  await tell(page, 'early', 'status', 'Henter delingslenke fra Dropbox…');
  await page.clock.runFor(499);
  await cancel('early');
  await page.clock.runFor(5000);
  await expect(boxes(page)).toHaveText(['Delingslenken er kopiert.']);

  await begin(page, 'lenke', 'late');
  await tell(page, 'late', 'status', 'Henter delingslenke fra Dropbox…');
  await page.clock.runFor(500);
  await cancel('late');
  await page.clock.runFor(1999);
  await expect(boxes(page)).toHaveText(['Henter delingslenke fra Dropbox…']);
  await page.clock.runFor(1);
  await expect(boxes(page)).toHaveCount(0);
});

test('a message about a page the user leaves goes at once, also while it stands its two seconds', async ({page}) => {
  await open(page);
  const close = name => page.evaluate(name => window.tries[name].close(), name);
  await say(page, 'info', 'Ny.');
  await close('Ny.');
  await expect(boxes(page)).toHaveCount(0);
  await say(page, 'info', 'På vei bort.');
  await end(page, 'På vei bort.');
  await expect(box(page, 'På vei bort.')).toBeVisible();
  await close('På vei bort.');
  await expect(boxes(page)).toHaveCount(0);
  // Et gammelt forsøk lukker ikke meldingen fra et nytt.
  await begin(page, 'sak', 'første');
  await begin(page, 'sak', 'andre');
  await tell(page, 'andre', 'info', 'Fra det nye.');
  await close('første');
  await expect(boxes(page)).toHaveText(['Fra det nye.']);
});

test('a status left by the old attempt stands its two seconds while the new one works', async ({page}) => {
  await open(page);
  await begin(page, 'lenke', 'old');
  await tell(page, 'old', 'status', 'Gammel status…');
  await page.clock.runFor(500);
  await begin(page, 'lenke', 'new');
  await page.clock.runFor(1999);
  await expect(boxes(page)).toHaveText(['Gammel status…']);
  await page.clock.runFor(1);
  await expect(boxes(page)).toHaveCount(0);
});

test('a message that comes while a dialog is open lies under it and follows the usual rules', async ({page}) => {
  await open(page, {width: 320, height: 300});
  await begin(page, 'sang');
  await page.evaluate(async () => {
    const {dialogFrame, dialogFooter, openDialog} = await import('/__test__/controls.js');
    const box = dialogFrame('Spørsmål', 'name-dialog'),
      text = document.createElement('p');
    text.textContent = 'En lang tekst i dialogen. '.repeat(20);
    box.append(text, dialogFooter([{id: 'ok', label: 'OK', run: () => window.dialog.close()}]));
    window.dialog = openDialog(box);
  });
  await tell(page, 'sang', 'status', 'Leser og lagrer sangen…');
  await say(page, 'info', 'Delingslenken er kopiert.');
  await page.clock.runFor(500);
  await expect(boxes(page)).toHaveCount(2);
  const b = await box(page, 'Delingslenken').boundingBox();
  expect(
    await page.evaluate(
      ([x, y]) => Boolean(document.elementFromPoint(x, y).closest('dialog')),
      [b.x + b.width / 2, b.y + b.height / 2],
    ),
  ).toBe(true);
  await end(page, 'sang');
  await page.clock.runFor(2000);
  await expect(boxes(page)).toHaveText(['Delingslenken er kopiert.']);
  await page.clock.runFor(60_000);
  await page.getByRole('dialog').getByRole('button', {name: 'OK', exact: true}).click();
  await expect(boxes(page)).toHaveText(['Delingslenken er kopiert.']);
});

test('screen readers hear the messages from a live region that is there before them', async ({page}) => {
  await open(page);
  const region = page.getByRole('region', {name: 'Meldinger', exact: true, includeHidden: true});
  await expect(region).toHaveCount(1);
  await expect(region).toHaveAttribute('aria-live', 'polite');
  await say(page, 'error', 'Kunne ikke åpne sangen.', 'Restart appen');
  await expect(region.getByText('Kunne ikke åpne sangen.')).toBeVisible();
  await expect(region.getByRole('button')).toHaveCount(2);
  await expect(close(region)).toBeVisible();
});
