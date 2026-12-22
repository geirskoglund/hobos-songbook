import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  currentLetter,
  firstByLetter,
  highlighted,
  letterOf,
  pointedLetter,
  shownLetters,
  stripLetters,
  targetLetter,
} from '../src/ui/alphabet-rules.ts';
import {compareSongs} from '../src/domain/song.ts';

// #318: reglene for alfabetstripen i Sanger, uten side og nettleser. Stripen selv er alphabet-strip.ts.

const all = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'Æ', 'Ø', 'Å'];

test('stripen har «#» øverst, så A–Z, Æ, Ø og Å', () => {
  assert.deepEqual(stripLetters, all);
});

test('en sang hører til bokstaven etter norsk sortering', () => {
  assert.equal(letterOf('Amazing Grace'), 'A');
  assert.equal(letterOf('alle fugler'), 'A');
  assert.equal(letterOf('Zebra'), 'Z');
  assert.equal(letterOf('Ærlig talt'), 'Æ');
  assert.equal(letterOf('Øl og kaffe'), 'Ø');
  assert.equal(letterOf('Åpen vei'), 'Å');
  assert.equal(letterOf('Éclair'), 'E');
  assert.equal(letterOf('Över'), 'Ø');
  assert.equal(letterOf('Ärlig'), 'Æ');
});

test('«Aa» hører til Å', () => {
  assert.equal(letterOf('Aasmund kjører hjem'), 'Å');
  assert.equal(letterOf('aa'), 'Å');
});

test('titler som starter med tall eller tegn, hører til «#»', () => {
  assert.equal(letterOf('1000 mil'), '#');
  assert.equal(letterOf('99 mil igjen'), '#');
  assert.equal(letterOf('(I Can’t Get No) Satisfaction'), '#');
  assert.equal(letterOf('«Sangen»'), '#');
  assert.equal(letterOf(''), '#');
});

test('bokstavene følger listens rekkefølge', () => {
  const titles = ['Åpen vei', 'Zebra', '1000 mil', 'Aasmund', 'Ærlig', 'Øl', 'abba', 'Över', 'Yr', 'Ü-båt'];
  const sorted = titles
    .map((title, index) => ({title, origin: {importedAt: String(index)}}))
    .sort(compareSongs)
    .map(song => stripLetters.indexOf(letterOf(song.title)));
  assert.deepEqual(
    sorted,
    [...sorted].sort((a, b) => a - b),
  );
});

test('den første sangen på hver bokstav, i listens rekkefølge', () => {
  const songs = ['1000 mil', 'Abba', 'Amen', 'Aasmund', 'Åpen vei'].map(title => ({title}));
  const first = firstByLetter(songs, song => song.title);
  assert.deepEqual([...first.keys()], ['#', 'A', 'Å']);
  assert.equal(first.get('A').title, 'Abba');
  assert.equal(first.get('Å').title, 'Aasmund');
});

test('alle tegnene vises når det er plass', () => {
  assert.deepEqual(shownLetters(30 * 18), all);
  assert.deepEqual(shownLetters(2000), all);
});

test('uten plass hoppes noen over, jevnt fordelt, og «#» og Å vises alltid', () => {
  const ten = shownLetters(10 * 18 + 5);
  assert.equal(ten.length, 10);
  assert.equal(ten[0], '#');
  assert.equal(ten.at(-1), 'Å');
  const steps = ten.slice(1).map((letter, index) => all.indexOf(letter) - all.indexOf(ten[index]));
  assert.ok(Math.max(...steps) - Math.min(...steps) <= 1, `jevnt fordelt: ${steps}`);
  assert.deepEqual(shownLetters(29 * 18).length, 29);
  assert.deepEqual(shownLetters(0), ['#', 'Å']);
  assert.deepEqual(shownLetters(30), ['#', 'Å']);
});

test('den uthevede bokstaven er den brukeren er på, eller den nærmeste foran som vises', () => {
  assert.equal(highlighted('M', all), 'M');
  const shown = ['#', 'D', 'H', 'L', 'P', 'T', 'X', 'Å'];
  assert.equal(highlighted('L', shown), 'L');
  assert.equal(highlighted('N', shown), 'L');
  assert.equal(highlighted('Ø', shown), 'X');
  assert.equal(highlighted('Å', shown), 'Å');
  assert.equal(highlighted('C', shown), '#');
});

test('en bokstav med sanger går til seg selv, en dempet til neste med sanger, ellers den siste', () => {
  const present = new Set(['#', 'B', 'K', 'M']);
  assert.equal(targetLetter('B', present), 'B');
  assert.equal(targetLetter('A', present), 'B');
  assert.equal(targetLetter('C', present), 'K');
  assert.equal(targetLetter('L', present), 'M');
  assert.equal(targetLetter('N', present), 'M');
  assert.equal(targetLetter('Å', present), 'M');
  assert.equal(targetLetter('A', new Set()), undefined);
});

test('et trykk treffer bokstaven som vises', () => {
  const shown = ['#', 'D', 'H', 'Å'];
  // Fire like felt: 0–0,25 er «#», 0,25–0,5 er D osv.
  assert.equal(pointedLetter(0, shown, false), '#');
  assert.equal(pointedLetter(0.2, shown, false), '#');
  assert.equal(pointedLetter(0.3, shown, false), 'D');
  assert.equal(pointedLetter(0.6, shown, false), 'H');
  assert.equal(pointedLetter(0.99, shown, false), 'Å');
  assert.equal(pointedLetter(-1, shown, false), '#');
  assert.equal(pointedLetter(2, shown, false), 'Å');
});

test('når fingeren dras, nås også bokstavene som er hoppet over', () => {
  const shown = shownLetters(8 * 18);
  const reached = new Set();
  for (let step = 0; step <= 1000; step++) reached.add(pointedLetter(step / 1000, shown, true));
  assert.deepEqual([...reached], all);
  // Midt på en bokstav som vises, er det den bokstaven.
  shown.forEach((letter, index) => assert.equal(pointedLetter((index + 0.5) / shown.length, shown, true), letter));
});

test('med alle tegnene vist treffer draging det samme som et trykk', () => {
  for (let step = 0; step < 100; step++)
    assert.equal(pointedLetter(step / 100, all, true), pointedLetter(step / 100, all, false));
});

test('bokstaven brukeren er på, er den siste som har nådd toppen av listen', () => {
  const tops = [
    ['#', -300],
    ['A', -20],
    ['B', 100.5],
    ['C', 400],
  ];
  assert.equal(currentLetter(tops, 100), 'B');
  assert.equal(currentLetter(tops, 99), 'A');
  assert.equal(currentLetter(tops, 50), 'A');
  assert.equal(currentLetter([['K', 200]], 100), 'K');
  assert.equal(currentLetter([], 100), undefined);
});
