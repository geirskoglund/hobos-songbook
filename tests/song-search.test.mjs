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
  assert.equal(searchWords('a b').length, 2);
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

test('a word of one letter is only found first in a word, in the title and in the rest of the content', () => {
  const found = song('Ballad Of Easy Rider', "The [C]river flows, it [G]flows to the s[Am]ea\nWher[D]ever, don't");
  assert.equal(match('easy r', found), 'title');
  assert.equal(match('r easy', found), 'title');
  assert.equal(match('b easy', found), 'title');
  assert.equal(match('easy f', found), 'text');
  assert.equal(match('easy y', found), undefined);
  // Verken en akkord inne i ordet eller en apostrof gir et nytt ord.
  assert.equal(match('easy e', song('Easy', 'Wher[D]ever')), 'title');
  assert.equal(match('song e', song('Song', 'Wher[D]ever')), undefined);
  assert.equal(match('song t', song('Song', "Don't")), undefined);
  assert.equal(match('song t', song('Song', 'Rock-tune')), 'text');
  // To bokstaver finnes fortsatt hvor som helst.
  assert.equal(match('easy id', found), 'title');
});

test('one letter is one letter also when it is folded, and letters are found by their plain ones', () => {
  assert.equal(match('song æ', song('Song', 'Lære')), undefined);
  assert.equal(match('song æ', song('Song', 'Ærlig')), 'text');
  assert.equal(match('song ae', song('Song', 'Lære')), 'text');
  assert.equal(match('song å', song('Song', 'Båt')), undefined);
  assert.equal(match('song Å', song('Song', 'Åpen')), 'text');
  assert.equal(match('song o', song('Song', 'Øl')), 'text');
  assert.equal(match('song 5', song('Song', '1985')), undefined);
  assert.equal(match('song 5', song('Song', '5 menn')), 'text');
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

test('#315: a word of one letter is only found first in a word in the register too, and the ranking is the same', () => {
  const entries = [entry('Easy', 'Commodores'), entry('Ballad Of Easy Rider', 'The Byrds'), entry('Easy Come')];
  assert.deepEqual(online('easy r', entries), ['Ballad Of Easy Rider – The Byrds']);
  assert.deepEqual(online('easy c', entries), ['Easy Come', 'Easy – Commodores']);
  assert.deepEqual(online('a b', [entry('A B'), entry('A Boat'), entry('Boat A')]), ['A B', 'A Boat', 'Boat A']);
});

test('#315: equal hits are alphabetical in Norwegian, by artist when the titles are equal', () => {
  const entries = [entry('Vise å', 'A'), entry('Vise', 'Åse'), entry('Vise æ', 'A'), entry('Vise', 'Bo')];
  assert.deepEqual(online('vise', entries), ['Vise – Bo', 'Vise – Åse', 'Vise æ – A', 'Vise å – A']);
});
