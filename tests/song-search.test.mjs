import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  firstHits,
  registerHits,
  registerTexts,
  searchWords,
  shownHits,
  songMatch,
  songText,
} from '../src/domain/song-search.ts';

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

const entry = (title, artist = '', url = title) => ({title, artist, source: 'TUG', url});
/** Titlene søket finner i registeret, i rekkefølgen de vises. */
const online = (query, entries) =>
  registerHits(searchWords(query), registerTexts(entries)).map(({title, artist}) =>
    artist ? `${title} – ${artist}` : title,
  );

test('#315: the register is searched by title and artist, with the same rules as the songs', () => {
  const entries = [entry('Halo', 'Beyoncé'), entry("Don't Stop", 'Fleetwood Mac'), entry('Høner', 'Prøysen')];
  assert.deepEqual(online('beyonce', entries), ['Halo – Beyoncé']);
  assert.deepEqual(online('mac dont', entries), ["Don't Stop – Fleetwood Mac"]);
  assert.deepEqual(online('honer proys', entries), ['Høner – Prøysen']);
  assert.deepEqual(online('halo mac', entries), []);
  assert.deepEqual(online('tug', entries), []);
  assert.deepEqual(online('h', entries), []);
});

test('#315: the same title comes first, then titles that begin with the search, have all the words, and the rest', () => {
  const entries = [
    entry('Alone', 'The Road'),
    entry('Long Road'),
    entry('Roadhouse Blues'),
    entry('Road'),
    entry('Abroad'),
    entry('Road Again'),
    entry('Zoo', 'Road Crew'),
  ];
  assert.deepEqual(online('ROAD', entries), [
    'Road',
    'Road Again',
    'Roadhouse Blues',
    'Abroad',
    'Long Road',
    'Alone – The Road',
    'Zoo – Road Crew',
  ]);
  assert.deepEqual(online('again road', entries), ['Road Again']);
});

test('#315: equal hits are alphabetical in Norwegian, by artist when the titles are equal', () => {
  const entries = [entry('Vise å', 'A'), entry('Vise', 'Åse'), entry('Vise æ', 'A'), entry('Vise', 'Bo')];
  assert.deepEqual(online('vise', entries), ['Vise – Bo', 'Vise – Åse', 'Vise æ – A', 'Vise å – A']);
});
