import {test, expect} from './fixtures.mjs';
import {importAndOpenSong, openSettings, goSongs} from './song-helpers.mjs';
const url = '/hobos-songbook/test/';

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('med støtte holdes skjermen våken i hele appen', async ({page}) => {
  await page.addInitScript(() => {
    window.wakeLocks = 0;
    Object.defineProperty(Navigator.prototype, 'wakeLock', {
      configurable: true,
      get: () => ({
        request: async () => {
          window.wakeLocks++;
          const sentinel = new EventTarget();
          sentinel.release = async () => {
            window.wakeLocks--;
            sentinel.dispatchEvent(new Event('release'));
          };
          return sentinel;
        },
      }),
    });
  });
  await page.goto(url);
  await openSettings(page);
  const toggle = page.getByRole('switch', {name: 'Hold skjermen våken', exact: true});
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await expect.poll(() => page.evaluate(() => window.wakeLocks)).toBe(1);
  await importAndOpenSong(page, 'våken.cho', '{t: Våken}\n[C]Hei');
  await goSongs(page);
  await expect.poll(() => page.evaluate(() => window.wakeLocks)).toBe(1);
  await openSettings(page);
  await toggle.setChecked(false);
  await expect.poll(() => page.evaluate(() => window.wakeLocks)).toBe(0);
});
