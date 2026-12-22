import {test, expect} from './fixtures.mjs';
import {field, goSearch, seed, song} from './search-helpers.mjs';

// #317: gruppen Sangtekster på nettet slik den henger sammen med søkesiden og forhåndsvisningen. Svaret fra LRCLIB,
// når appen spør og hva gruppen sier, prøves i enhetstester (tests/lyrics.test.mjs). LRCLIB spørres aldri her.

const evil = '<img src=x onerror="window.hacked=1">{key: C}',
  found = [
    {trackName: 'Road', artistName: 'Singer', albumName: 'Roads', plainLyrics: 'Down the road\nAnd back'},
    {trackName: evil, artistName: evil, albumName: evil, plainLyrics: `${evil}\n<script>window.hacked=2</script>`},
  ],
  group = page => page.locator('#search-lyrics'),
  rows = page => group(page).locator('.row-choice'),
  title = page => page.locator('#song-title'),
  pressSearch =
    'Ingen treff. Her må du skrive hele ord. Søk skjer ikke mens du skriver, du må trykke søkeknappen eller enter.';

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('#317: Søk asks LRCLIB once, the hits open in the preview, and other words remove them', async ({page}) => {
  await seed(page, [song('a', 'Aften')]);
  const asked = [];
  let answer = () => ({body: JSON.stringify(found)}),
    release = () => {};
  await page.route('https://lrclib.net/**', async route => {
    asked.push(route.request());
    await new Promise(resolve => (release = resolve));
    route.fulfill({contentType: 'application/json', headers: {'Access-Control-Allow-Origin': '*'}, ...answer()});
  });
  await goSearch(page);
  await expect(page.locator('#search-hint')).toHaveText(
    '«Mine sangbøker» og «Sanger på nettet» søkes mens du skriver.\n«Sangtekster på nettet» søkes først når du trykker Søk eller Enter.',
  );
  await field(page).fill('road');
  await expect(page.locator('#search-own h2')).toHaveText('Mine sangbøker (0)');
  await expect(group(page).locator('h2')).toHaveText('Sangtekster på nettet (0)');
  await expect(group(page).locator('.hits-none')).toHaveText(pressSearch);
  expect(asked).toHaveLength(0);

  await page.getByRole('button', {name: 'Søk', exact: true}).click();
  await expect(field(page)).toBeFocused();
  await expect(group(page).locator('h2')).toHaveText('Sangtekster på nettet Søker…');
  expect(asked.map(request => new URL(request.url()).searchParams.get('q'))).toEqual(['road']);
  expect(await asked[0].headerValue('lrclib-client')).toMatch(
    /^Hobo's Songbook [0-9a-f]{7} \(https:\/\/geirskoglund\.github\.io\/hobos-songbook\/app\/\)$/,
  );
  release();
  await expect(group(page).locator('h2')).toHaveText('Sangtekster på nettet (2)');
  // Det som står i feltene fra LRCLIB, er bare tekst.
  const harmless = '<img src=x onerror="window.hacked=1">(key: C)';
  await expect(rows(page).locator('.row-title')).toHaveText(['Road', harmless]);
  await expect(rows(page).first()).toHaveAccessibleName('Road, Singer, Roads, LRCLIB');
  await field(page).press('Enter');
  expect(asked).toHaveLength(1);

  await rows(page).nth(1).click();
  await expect(title(page)).toHaveText(harmless);
  await expect(page.locator('#preview-content')).toContainText('<script>window.hacked=2</script>');
  await page.locator('#back').click();
  await expect(rows(page).first()).toBeVisible();
  await rows(page).first().click();
  await expect(title(page)).toHaveText('Road');
  await expect(page.locator('.preview-origin p')).toHaveText('Singer · LRCLIB');
  await expect(page.locator('.preview-origin').getByRole('button', {name: 'Importer', exact: true})).toBeVisible();
  await page.locator('#back').click();
  await expect(rows(page).first()).toBeFocused();
  await page.getByRole('button', {name: 'Søk', exact: true}).click();
  expect(asked).toHaveLength(1);
  expect(await page.evaluate(() => window.hacked)).toBeUndefined();

  // Andre ord fjerner treffene, og en feil kan prøves igjen.
  await field(page).fill('roads');
  await expect(rows(page)).toHaveCount(0);
  await expect(group(page).locator('.hits-none')).toHaveText(pressSearch);
  answer = () => ({status: 500, body: ''});
  await field(page).press('Enter');
  await expect.poll(() => asked.length).toBe(2);
  release();
  await expect(group(page).locator('.hits-none')).toHaveText('Fikk ikke svar.');
  await expect(group(page).locator('h2')).toHaveText('Sangtekster på nettet');
  answer = () => ({body: '[]'});
  await field(page).press('Enter');
  await expect.poll(() => asked.length).toBe(3);
  release();
  await expect(group(page).locator('.hits-none')).toHaveText(pressSearch);
});
