import {test, expect} from './fixtures.mjs';
import {field, goSearch, hits, seed, song} from './search-helpers.mjs';

// Målestokken for søket (#313), ikke en grense i appen. `npm run test:e2e` kjører målingene alene etter de
// andre testene. Sporing er av fordi den tar bilder av hele siden underveis.
test.use({trace: 'off', screenshot: 'off'});
test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

/** Måler på siden, i millisekunder, fra et tastetrykk til bokstaven og treffene er på plass. */
function measuring() {
  const measured = (window.measured = {letters: [], hits: []});
  let typed = 0;
  document.getElementById('search-field').addEventListener('input', event => {
    typed = event.timeStamp;
    requestAnimationFrame(() => setTimeout(() => measured.letters.push(performance.now() - event.timeStamp)));
  });
  new MutationObserver(() => {
    const drawn = typed;
    requestAnimationFrame(() => setTimeout(() => measured.hits.push(performance.now() - drawn)));
  }).observe(document.getElementById('search-results'), {childList: true});
}

test('@måling #313: with 1 000 songs on a slow device, hits come within 100 ms and typing never waits', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({serviceWorkers: 'block'}),
    page = await context.newPage(),
    input = await context.newCDPSession(page);
  const text = i => `[G]En tekstlinje med [C]akkorder og ord nummer ${i}, æøå og «é»\n`.repeat(40);
  await seed(
    page,
    Array.from({length: 1000}, (_, i) => song(`s${i}`, `Sang ${i}`, text(i))),
  );
  await goSearch(page);
  await input.send('Emulation.setCPUThrottlingRate', {rate: 4});
  // De første tastetrykkene regnes ikke med.
  await page.keyboard.type('10');
  await expect(hits(page)).toHaveCount(5, {timeout: 20_000});
  await page.evaluate(measuring);
  // Hver bokstav gir andre treff, så treffene tegnes på nytt hver gang.
  for (const digit of '23456789')
    for (const [key, count] of [
      [digit, 1],
      ['Backspace', 5],
    ]) {
      await page.keyboard.press(key);
      await expect(hits(page)).toHaveCount(count);
      await page.waitForTimeout(100);
    }
  const measured = await page.evaluate(() => window.measured);
  const times = measured.hits.sort((a, b) => a - b),
    normal = times[Math.floor(times.length / 2)];
  test.info().annotations.push({type: 'måling', description: JSON.stringify(measured)});
  console.log('#313 måling', JSON.stringify({normal, slowest: times.at(-1), letter: Math.max(...measured.letters)}));
  expect(times).toHaveLength(16);
  expect(normal).toBeLessThanOrEqual(100);
  expect(Math.max(...measured.letters)).toBeLessThanOrEqual(100);

  // Skrives det fort, kommer bokstavene likevel med en gang, og treffene gjelder det som står til slutt.
  await field(page).fill('');
  await page.evaluate(() => (window.measured.letters.length = 0));
  await page.keyboard.type('sang 427 tekstlinje', {delay: 20});
  await expect(hits(page)).toHaveCount(1);
  await expect(hits(page)).toContainText('Sang 427');
  expect(Math.max(...(await page.evaluate(() => window.measured.letters)))).toBeLessThanOrEqual(100);
  await context.close();
});
