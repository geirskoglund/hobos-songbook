import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {inflateSync} from 'node:zlib';

// Leser en 8-bits RGB/RGBA-PNG uten interlacing, slik Chromium lagrer skjermbilder.
async function decode(path) {
  const file = await readFile(new URL(`../assets/icons/${path}`, import.meta.url));
  const width = file.readUInt32BE(16),
    height = file.readUInt32BE(20),
    channels = {2: 3, 6: 4}[file[25]];
  assert.equal(file[24], 8);
  assert.ok(channels, 'Ukjent fargetype.');
  const parts = [];
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at),
      type = file.toString('ascii', at + 4, at + 8);
    if (type === 'IDAT') parts.push(file.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts)),
    stride = width * channels,
    pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x],
        left = x >= channels ? pixels[y * stride + x - channels] : 0,
        up = y > 0 ? pixels[(y - 1) * stride + x] : 0,
        corner = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      const p = left + up - corner,
        paeth =
          Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - corner)
            ? left
            : Math.abs(p - up) <= Math.abs(p - corner)
              ? up
              : corner;
      const predictor = [0, left, up, (left + up) >> 1, paeth][filter];
      pixels[y * stride + x] = (value + predictor) & 0xff;
    }
  }
  return {
    width,
    height,
    at: (x, y) => [...pixels.subarray((y * width + x) * channels, (y * width + x) * channels + 3)],
  };
}

const near = (pixel, color, tolerance = 12) => pixel.every((value, i) => Math.abs(value - color[i]) <= tolerance);
const yellow = [0xea, 0xb5, 0x3c],
  ink = [0x2a, 0x24, 0x21],
  red = [0xb8, 0x43, 0x2f];
const count = (image, color, inside = () => true) => {
  let total = 0;
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) if (inside(x, y) && near(image.at(x, y), color)) total++;
  return total;
};
const files = [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['apple-touch-icon.png', 180],
];

for (const channel of ['production', 'test'])
  for (const [file, size] of files)
    test(`${channel}/${file}: gul flate helt ut i kantene, med mørk skrift`, async () => {
      const image = await decode(`${channel}/${file}`);
      assert.equal(image.width, size);
      assert.equal(image.height, size);
      for (const [x, y] of [
        [0, 0],
        [size - 1, 0],
        [0, size - 1],
        [size - 1, size - 1],
        [size >> 1, 0],
        [0, size >> 1],
      ])
        assert.ok(near(image.at(x, y), yellow), `Pikselen ${x},${y} er ikke gul.`);
      assert.ok(count(image, ink) > size * size * 0.03, 'For lite mørk skrift.');
      const stickers = count(image, red);
      if (channel === 'test') assert.ok(stickers > size * size * 0.01, 'Mangler TEST-klistremerket.');
      else assert.equal(stickers, 0, 'Produksjonen skal ikke ha klistremerke.');
    });

for (const channel of ['production', 'test'])
  test(`${channel}/icon-512.png: alt innhold står innenfor sirkelen Android kan klippe til`, async () => {
    const image = await decode(`${channel}/icon-512.png`);
    const outside = (x, y) => Math.hypot(x + 0.5 - 256, y + 0.5 - 256) > 0.4 * 512;
    let stray = 0;
    for (let y = 0; y < 512; y++)
      for (let x = 0; x < 512; x++) if (outside(x, y) && !near(image.at(x, y), yellow, 6)) stray++;
    assert.equal(stray, 0);
  });

// Bredden på den mørke skriften, fra venstre til høyre bokstavkant.
const inkWidth = image => {
  let left = image.width,
    right = -1;
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++)
      if (near(image.at(x, y), ink)) {
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
  return right - left + 1;
};

for (const channel of ['production', 'test'])
  for (const [file, size] of [files[0], files[2]])
    test(`${channel}/${file}: ordene fyller nesten hele bredden`, async () => {
      assert.ok(inkWidth(await decode(`${channel}/${file}`)) >= size * 0.7);
    });

for (const channel of ['production', 'test'])
  test(`${channel}/apple-touch-icon.png: ingenting kuttes av de avrundede hjørnene på iPhone`, async () => {
    const image = await decode(`${channel}/apple-touch-icon.png`);
    const radius = 0.25 * 180,
      clipped = (x, y) => {
        const dx = Math.max(radius - (x + 0.5), x + 0.5 - (180 - radius), 0),
          dy = Math.max(radius - (y + 0.5), y + 0.5 - (180 - radius), 0);
        return Math.hypot(dx, dy) > radius;
      };
    let stray = 0;
    for (let y = 0; y < 180; y++)
      for (let x = 0; x < 180; x++) if (clipped(x, y) && !near(image.at(x, y), yellow, 6)) stray++;
    assert.equal(stray, 0);
  });

test('icon-512.png: skriften i det runde testikonet er nesten like stor som i produksjonen', async () => {
  const production = inkWidth(await decode('production/icon-512.png')),
    preview = inkWidth(await decode('test/icon-512.png'));
  assert.ok(preview >= production * 0.9, `${preview} mot ${production}`);
});
