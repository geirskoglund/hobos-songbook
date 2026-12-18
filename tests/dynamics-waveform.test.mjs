import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dynamicsWaveform} from '../src/ui/dynamics-waveform.ts';

// #305: bredde, anslag, farge og lik bølgeform hver gang. At den følger layouten i sangen, prøves i
// tests/e2e/arrangement.spec.mjs.
const fullWidths = {1: 3.5, 2: 8.5, 3: 14, 4: 19.5, 5: 25};
const levels = [1, 2, 3, 4, 5];

test('each level reaches its full width, never more, and varies while the level stands still', () => {
  for (const level of levels) {
    const widths = dynamicsWaveform([{y: 0, level}], 2000).map(stroke => stroke.width);
    assert.equal(Math.max(...widths), fullWidths[level]);
    assert.ok(Math.min(...widths) >= 1);
    assert.ok(new Set(widths).size > 10);
  }
});

test('the variation is small enough to tell the levels apart: no stroke is shorter than 45 % of the full width', () => {
  for (const level of levels)
    for (const {width} of dynamicsWaveform([{y: 0, level}], 4000)) assert.ok(width >= fullWidths[level] * 0.45);
});

test('the strokes are dense and stay inside the height of the song', () => {
  const strokes = dynamicsWaveform([{y: 0, level: 3}], 101);
  assert.deepEqual(
    strokes.map(stroke => stroke.y),
    Array.from({length: 50}, (_, index) => index * 2),
  );
});

test('a rise starts with two strokes 3 px beyond the full width, also between two strokes', () => {
  for (const y of [100, 100.5, 101, 101.75])
    for (const level of [2, 3, 4, 5]) {
      const after = dynamicsWaveform(
        [
          {y: 0, level: level - 1},
          {y, level},
        ],
        400,
      ).filter(stroke => stroke.y >= y);
      assert.deepEqual(
        after.slice(0, 2).map(stroke => stroke.width),
        [fullWidths[level] + 3, fullWidths[level] + 3],
      );
      assert.ok(after.slice(2).every(stroke => stroke.width <= fullWidths[level]));
    }
});

test('a fall, and the start of the song, have no extra width', () => {
  const strokes = dynamicsWaveform(
    [
      {y: 0, level: 5},
      {y: 100, level: 4},
      {y: 200, level: 1},
    ],
    300,
  );
  assert.ok(strokes.every(stroke => stroke.width <= fullWidths[stroke.level]));
});

test('the level changes at the tag, without a transition', () => {
  const strokes = dynamicsWaveform(
    [
      {y: 0, level: 3},
      {y: 100, level: 5},
      {y: 200, level: 1},
    ],
    300,
  );
  for (const {y, level} of strokes) assert.equal(level, y < 100 ? 3 : y < 200 ? 5 : 1);
});

test('the same layout gives the same waveform every time', () => {
  const layout = [
    {y: 0, level: 3},
    {y: 120, level: 5},
    {y: 260, level: 2},
  ];
  assert.deepEqual(dynamicsWaveform(layout, 900), dynamicsWaveform(layout, 900));
});

test('each level has its own colour from the theme', async () => {
  const theme = await readFile(new URL('../src/theme.css', import.meta.url), 'utf8');
  const style = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
  for (const [index, colour] of ['#5e544c', '#75645a', '#8c6c5c', '#a2705c', '#b8775f'].entries()) {
    const level = index + 1;
    assert.ok(theme.includes(`--dynamic-${level}: ${colour};`));
    assert.match(
      style,
      new RegExp(`#dynamics-profile \\[data-level='${level}'\\] \\{\\s*fill: var\\(--dynamic-${level}\\);`),
    );
  }
});
