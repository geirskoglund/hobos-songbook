import {mkdir, writeFile} from 'node:fs/promises';
import {chromium} from '@playwright/test';

// Tegner app-ikonene fra den felles kilden assets/icons/source/icon.html.
// Kjøres for hånd: node scripts/generate-icons.mjs
const source = new URL('../assets/icons/source/icon.html', import.meta.url);
const side = 168;
// Android kan klippe et maskable-ikon til en sirkel med radius 40 % av sidekanten.
const safeRadius = 0.4 * side - 2;

const browser = await chromium.launch();
try {
  for (const channel of ['production', 'test']) {
    const directory = new URL(`../assets/icons/${channel}/`, import.meta.url);
    await mkdir(directory, {recursive: true});
    for (const [file, size, safe] of [
      ['icon-192.png', 192, false],
      ['icon-512.png', 512, true],
      ['apple-touch-icon.png', 180, false],
    ]) {
      const page = await browser.newPage({viewport: {width: side, height: side}, deviceScaleFactor: size / side});
      await page.goto(source.href);
      await page.evaluate(
        async ({channel, safe, safeRadius, side}) => {
          const root = document.documentElement;
          root.dataset.channel = channel;
          await document.fonts.ready;
          await Promise.all(
            ['600 10px Fredoka', '700 10px Fredoka', '800 10px Inter'].map(f => document.fonts.load(f)),
          );
          if (![...document.fonts].every(face => face.status === 'loaded')) throw new Error('Skriften lastet ikke.');
          if (!safe) return;
          // Måles med den runde plasseringen, før skaleringen er satt.
          root.dataset.safe = '';
          let reach = 0;
          for (const element of document.querySelectorAll('.hobos span, .songbook, .sticker')) {
            if (getComputedStyle(element).display === 'none') continue;
            const box = element.getBoundingClientRect();
            for (const x of [box.left, box.right])
              for (const y of [box.top, box.bottom]) reach = Math.max(reach, Math.hypot(x - side / 2, y - side / 2));
          }
          root.style.setProperty('--safe-scale', String(safeRadius / reach));
        },
        {channel, safe, safeRadius, side},
      );
      const png = await page.screenshot({type: 'png'});
      if (png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) throw new Error(`Feil størrelse på ${file}.`);
      await writeFile(new URL(file, directory), png);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
