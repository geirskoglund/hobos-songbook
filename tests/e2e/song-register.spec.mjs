import {test, expect} from './fixtures.mjs';

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('the song register is not read when the app starts, only when it is asked for, and also works offline', async ({
  page,
  context,
}) => {
  const read = [];
  page.on('request', request => {
    if (/\/register-[^/]+\.js$/.test(request.url())) read.push(request.url());
  });
  await page.goto('/hobos-songbook/test/');
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#offline-status')).toHaveAttribute('data-ready', 'true');
  expect(read).toEqual([]);

  const first = await page.evaluate(async () => {
    for (const name of await caches.keys())
      for (const {url} of await (await caches.open(name)).keys())
        if (/\/song-register-[^/]+\.js$/.test(new URL(url).pathname))
          return (await (await import(url)).loadSongRegister())[0];
  });
  expect(Object.keys(first)).toEqual(['title', 'artist', 'source', 'url']);
  expect(read).toHaveLength(1);
});
