import {test} from 'node:test';
import assert from 'node:assert/strict';
import {firstHits, searchWords, shownHits, songMatch, songText} from '../src/domain/song-search.ts';

const song = (title, original = '') => ({title, original: `{title: ${title}}\n${original}`});
/** Hvor søket finner sangen: `title`, `text` eller ingenting. */
const match = (query, found) => songMatch(searchWords(query), songText(found));

test('a search needs two letters or digits, also when one letter is folded into two', () => {
  for (const query of ['', ' ', 'a', ' a ', 'æ', 'Å', 'a\u030A', "a'", '!?', '# -'])
    assert.deepEqual(searchWords(query), []);
  assert.deepEqual(searchWords('ab'), ['ab']);
  assert.deepEqual(searchWords('a b'), ['a', 'b']);
  assert.deepEqual(searchWords(' 99  Luft '), ['99', 'luft']);
});

test('case, accents and apostrophes do not matter, and plain letters find the Norwegian ones', () => {
  assert.equal(match('honer', song('Pål sine høner')), 'title');
  assert.equal(match('HØNER', song('Pål sine høner')), 'title');
  assert.equal(match('pal', song('Pål sine høner')), 'title');
  assert.equal(match('ærlig', song('Aerlig')), 'title');
  assert.equal(match('aerlig', song('Ærlig')), 'title');
  assert.equal(match('cafe', song('Café')), 'title');
  assert.equal(match('café', song('Cafe\u0301')), 'title');
  for (const query of ['dont', "don't", 'don’t', 'don`t', 'don´t'])
    for (const title of ['Dont stop', "Don't stop", 'Don’t stop']) assert.equal(match(query, song(title)), 'title');
});

test('every word must be there, in any order, and half words count', () => {
  const found = song('House of the Rising Sun');
  assert.equal(match('sun hou', found), 'title');
  assert.equal(match('ising', found), 'title');
  assert.equal(match('house moon', found), undefined);
});

test('the title comes before the rest of the content, and words may be spread over both', () => {
  const found = song('Regn', 'Kofferten er tom');
  assert.equal(match('regn', found), 'title');
  assert.equal(match('koffert', found), 'text');
  assert.equal(match('tom regn', found), 'text');
});

test('a title that is not in the text of the song is found too', () => {
  assert.equal(match('uten', songless('Uten tagg', 'Bare tekst')), 'title');
  assert.equal(match('uten bare', songless('Uten tagg', 'Bare tekst')), 'text');
});
const songless = (title, original) => ({title, original});

test('a line is found as it is sung, without the chords in it', () => {
  const found = song('T', 'A[G]mazing grace, how [C/E]sweet the [G]sound\n[Solo] og [bridge]');
  assert.equal(match('amazing grace sweet', found), 'text');
  assert.equal(match('solo bridge', found), 'text');
});

test('the value of a tag is content, its name is not', () => {
  const found = song('T', '{artist: Prøysen}\n{c: Rolig}\n{start_of_chorus}\nSyng\n{end_of_chorus}\n{verse Første}');
  for (const query of ['prøysen', 'rolig', 'syng', 'første']) assert.equal(match(query, found), 'text', query);
  for (const query of ['artist', 'chorus', 'title', 'verse']) assert.equal(match(query, found), undefined, query);
});

test('markup in a song or a search is only text', () => {
  const found = song('<img src=x onerror=alert(1)>', '<script>alert(2)</script>');
  assert.equal(match('<img src', found), 'title');
  assert.equal(match('<script>alert(2)', found), 'text');
  assert.equal(match('.*', found), undefined);
  assert.equal(match('(aa+)+$', song('aaa')), 'title');
});

for (const [total, steps] of [
  [0, [[0, 0]]],
  [1, [[1, 0]]],
  [5, [[5, 0]]],
  [
    6,
    [
      [5, 1],
      [6, 0],
    ],
  ],
  [
    25,
    [
      [5, 20],
      [25, 0],
    ],
  ],
  [
    26,
    [
      [5, 21],
      [25, 1],
      [26, 0],
    ],
  ],
])
  test(`${total} hits are shown five first, then twenty more each time`, () => {
    let limit = firstHits;
    const seen = [];
    for (;;) {
      const {count, left, next} = shownHits(total, limit);
      seen.push([count, left]);
      if (!left) break;
      limit = next;
    }
    assert.deepEqual(seen, steps);
  });
