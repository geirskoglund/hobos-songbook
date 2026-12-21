import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {fetchLyrics} from '../src/adapters/lyrics.ts';
import {parseChordPro} from '../src/domain/chordpro.ts';
import {importFiles} from '../src/domain/import.ts';
import {LyricsWait, lyricsClient, lyricsSong, readLyrics} from '../src/domain/lyrics.ts';
import {lyricsSearch, lyricsView} from '../src/ui/lyrics-rules.ts';
import {searchQuery} from '../src/ui/search-rules.ts';

// #317: sangtekster fra LRCLIB: spørringen, kontrollen av svaret, treffene, sangen som vises og importeres, og når
// appen spør. Hvordan gruppen ser ut på søkesiden, prøves i tests/e2e/search.spec.mjs.

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

const hit = (trackName, artistName = 'Singer', extra = {}) => ({
  id: 1,
  trackName,
  artistName,
  albumName: 'Album',
  instrumental: false,
  plainLyrics: 'First line\nSecond line',
  syncedLyrics: null,
  ...extra,
});
const answer = hits => JSON.stringify(hits);
const twenty = Array.from({length: 20}, (_, i) => hit(`Song ${i}`));

test('the hits are title, artist and album; hits without text or title are not shown', () => {
  const {hits, more} = readLyrics(
    answer([
      hit('Road', 'Singer', {albumName: 'Roads'}),
      hit('Quiet', 'Band', {instrumental: true, plainLyrics: null}),
      hit('Blank', 'Band', {plainLyrics: '  \n '}),
      hit('', 'Nobody'),
      hit('Lonely', null, {albumName: null}),
    ]),
  );
  assert.deepEqual(
    hits.map(({title, artist, album}) => [title, artist, album]),
    [
      ['Road', 'Singer', 'Roads'],
      ['Lonely', '', ''],
    ],
  );
  assert.equal(more, false);
});

test('hits with the same title and artist are all shown, with their album, so the user can choose', () => {
  const {hits} = readLyrics(
    answer([
      hit('Yesterday', 'The Beatles', {albumName: 'Help!'}),
      hit('YESTERDAY', 'the beatles', {albumName: 'Other'}),
      hit('Yesterday', 'The Beatles', {albumName: 'Help!'}),
      hit('Yesterday', 'The Beatles', {plainLyrics: ' '}),
      hit('Yesterday (Live)', 'The Beatles'),
    ]),
  );
  assert.deepEqual(
    hits.map(({title, artist, album}) => [title, artist, album]),
    [
      ['Yesterday', 'The Beatles', 'Help!'],
      ['YESTERDAY', 'the beatles', 'Other'],
      ['Yesterday', 'The Beatles', 'Help!'],
      ['Yesterday (Live)', 'The Beatles', 'Album'],
    ],
  );
});

test('20 hits from LRCLIB, the most it gives, means there may be more, also when some are not shown', () => {
  assert.equal(readLyrics(answer(twenty)).more, true);
  assert.equal(readLyrics(answer(twenty.slice(1))).more, false);
  const same = Array.from({length: 20}, () => hit('Road'));
  assert.deepEqual([readLyrics(answer(same)).hits.length, readLyrics(answer(same)).more], [20, true]);
  const someEmpty = [...twenty.slice(0, 19), hit('Quiet', 'Band', {plainLyrics: null})];
  assert.deepEqual([readLyrics(answer(someEmpty)).hits.length, readLyrics(answer(someEmpty)).more], [19, true]);
});

test('an answer of the wrong form is an error, not hits', () => {
  for (const text of [
    '',
    'not json',
    '{"trackName": "Road"}',
    'null',
    '[1]',
    '[null]',
    answer([hit(5)]),
    answer([hit('Road', 5)]),
    answer([hit('Road', 'Singer', {albumName: {}})]),
    answer([hit('Road', 'Singer', {plainLyrics: ['a']})]),
    answer(Array.from({length: 101}, () => hit('Road'))),
  ])
    assert.throws(() => readLyrics(text), undefined, text);
});

test('title, artist and album over 500 characters each are not shown', () => {
  const long = 'x'.repeat(501),
    ok = 'x'.repeat(500);
  const {hits} = readLyrics(
    answer([hit(long), hit('A', long), hit('B', 'S', {albumName: long}), hit(ok, ok, {albumName: ok})]),
  );
  assert.deepEqual(
    hits.map(({title}) => title),
    [ok],
  );
});

test('curly brackets, line breaks and control characters in title, artist and album cannot make tags or lines', () => {
  const [found] = readLyrics(
    answer([hit('Ro{ad}\n{key: C#}', 'Si\r\nn\u0000g\u2028er}', {albumName: 'Al\tbum\u200B{x}'})]),
  ).hits;
  assert.deepEqual([found.title, found.artist, found.album], ['Ro(ad) (key: C#)', 'Si  n g er)', 'Al bum (x)']);
  const song = lyricsSong(found),
    parsed = parseChordPro(song.original, '');
  assert.equal(song.title, 'Ro(ad) (key: C#)');
  assert.equal(parsed.key, null);
  assert.deepEqual(song.original.split('\n').slice(0, 3), ['{title: Ro(ad) (key: C#)}', '{comment: Si  n g er)}', '']);
});

test('the song gets the title, the artist as a comment under it, and the text without chords', () => {
  const song = lyricsSong(readLyrics(answer([hit('Road', 'Singer')])).hits[0]),
    parsed = parseChordPro(song.original, '');
  assert.equal(song.original, '{title: Road}\n{comment: Singer}\n\nFirst line\nSecond line');
  assert.equal(song.title, 'Road');
  assert.equal(song.origin.filename, 'Road - Singer.cho');
  assert.deepEqual(
    parsed.blocks.map(block => block.kind),
    ['comment', 'line', 'line', 'line'],
  );
  const alone = lyricsSong(readLyrics(answer([hit('Road', null)])).hits[0]);
  assert.equal(alone.original, '{title: Road}\n\nFirst line\nSecond line');
  assert.equal(alone.origin.filename, 'Road.cho');
});

test('the filename is title and artist, safe in Dropbox, and the copy question follows it', async () => {
  const [one, sameTitle, path] = readLyrics(
    answer([hit('Road', 'Singer'), hit('Road', 'Band'), hit('../x', 'AC/DC')]),
  ).hits;
  assert.equal(lyricsSong(path).origin.filename, '.._x - AC_DC.cho');
  const existing = [lyricsSong(one)],
    asked = [];
  const run = found =>
    importFiles(
      [{name: lyricsSong(found).origin.filename, size: 1, read: async () => new TextEncoder().encode('x')}],
      '',
      {
        existing: async () => existing,
        progress: () => {},
        copy: async name => (asked.push(name), 'stop'),
        problem: async () => 'stop',
        save: async () => 'book',
      },
    );
  await run(sameTitle);
  assert.deepEqual(asked, []);
  await run(one);
  assert.deepEqual(asked, ['Road - Singer.cho']);
});

test('the text goes through the same control as a song from the register', () => {
  const [lines] = readLyrics(answer([hit('Road', 'Singer', {plainLyrics: `a\n${'x'.repeat(10_001)}`})])).hits;
  assert.throws(() => lyricsSong(lines));
  const [binary] = readLyrics(answer([hit('Road', 'Singer', {plainLyrics: 'a\u0000b'})])).hits;
  assert.throws(() => lyricsSong(binary));
  const [hidden] = readLyrics(answer([hit('Road', 'Singer', {plainLyrics: `Wo\u0007rds\n${'x'.repeat(200)}`})])).hits;
  assert.equal(lyricsSong(hidden).original, `{title: Road}\n{comment: Singer}\n\nWords\n${'x'.repeat(200)}`);
});

test('the text cannot make tags, so the song keeps the title from the hit and has no chords', () => {
  const [tags] = readLyrics(
    answer([hit('Road', 'Singer', {plainLyrics: '{title: Other}\n{key: C}\n{st: Someone}\n[Chorus]\nWords'})]),
  ).hits;
  const song = lyricsSong(tags),
    parsed = parseChordPro(song.original, '');
  assert.equal(
    song.original,
    '{title: Road}\n{comment: Singer}\n\n(title: Other)\n(key: C)\n(st: Someone)\n[Chorus]\nWords',
  );
  assert.deepEqual([song.title, parsed.key], ['Road', null]);
  assert.ok(parsed.blocks.every(block => block.kind !== 'line' || block.segments.every(segment => !segment.chord)));
});

test('markup, script and tags in every field from LRCLIB stay text', () => {
  const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>{title: Evil}';
  const [found] = readLyrics(
    answer([hit(evil, evil, {albumName: evil, plainLyrics: `${evil}\n<b onclick="x()">Word</b>`})]),
  ).hits;
  const song = lyricsSong(found),
    parsed = parseChordPro(song.original, '');
  const safe = '<img src=x onerror=alert(1)><script>alert(2)</script>(title: Evil)';
  assert.deepEqual([found.title, found.artist, found.album], [safe, safe, safe]);
  assert.equal(song.title, safe);
  assert.equal(parsed.blocks[0].text, safe);
  assert.ok(song.original.endsWith('<b onclick="x()">Word</b>'));
  assert.ok(!/[\\/]/.test(song.origin.filename.replace(/\.cho$/, '')));
});

test('the app names itself, its version and its address, and nothing about the user', () => {
  assert.equal(
    lyricsClient({sha: 'abcdef0123456789abcdef0123456789abcdef01'}),
    "Hobo's Songbook abcdef0 (https://geirskoglund.github.io/hobos-songbook/app/)",
  );
});

/** LRCLIB slik appen ser det. */
function net(reply) {
  const calls = [];
  return {
    calls,
    get: (query, signal = new AbortController().signal) =>
      fetchLyrics(query, signal, 'Client 1', async (url, options) => {
        calls.push({url, options});
        return reply(options.signal);
      }),
  };
}

test('the search is sent with the name of the app, without sign-in, referrer or redirects', async () => {
  const {calls, get} = net(() => new Response(answer([hit('Road')])));
  const {hits} = await get('Pål & co?');
  assert.equal(hits[0].title, 'Road');
  assert.equal(calls[0].url, 'https://lrclib.net/api/search?q=P%C3%A5l+%26+co%3F');
  const {signal, ...options} = calls[0].options;
  assert.ok(signal);
  assert.deepEqual(options, {
    headers: {'Lrclib-Client': 'Client 1'},
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
  });
});

test('an error, a wrong answer, an answer over 10 MB and no answer after 10 seconds are errors', async () => {
  await assert.rejects(net(() => new Response('', {status: 500})).get('road'));
  await assert.rejects(net(() => new Response('<html>')).get('road'));
  await assert.rejects(net(() => new Response(new Uint8Array(10_000_001))).get('road'));
  await assert.rejects(
    net(() => {
      throw new TypeError('Failed to fetch');
    }).get('road'),
  );
  const slow = net(
    signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')))),
  ).get('road');
  mock.timers.tick(9_999);
  let done = false;
  void slow.catch(() => (done = true));
  await Promise.resolve();
  assert.equal(done, false);
  mock.timers.tick(1);
  await assert.rejects(slow);
});

test('when LRCLIB asks the app to wait, the error says for how long; without a time, the app does not wait', async () => {
  const wait = async headers => {
    try {
      await net(() => new Response('', {status: 429, headers})).get('road');
    } catch (error) {
      return error instanceof LyricsWait ? error.seconds : 'other';
    }
  };
  assert.equal(await wait({'Retry-After': '30'}), 30);
  assert.equal(await wait({}), 'other');
  assert.equal(await wait({'Retry-After': 'soon'}), 'other');
  assert.equal(
    await (async () => {
      try {
        await net(() => new Response('', {status: 503, headers: {'Retry-After': '1'}})).get('road');
      } catch (error) {
        return error.seconds;
      }
    })(),
    1,
  );
});

/** Søkene appen sender, og svarene den får, uten nett. */
function asking() {
  const sent = [],
    changes = [];
  const search = lyricsSearch(
    (query, left) =>
      new Promise((resolve, reject) => {
        sent.push({query, resolve, reject, left});
      }),
    () => changes.push(search.state()?.status),
  );
  return {search, sent, changes};
}
const done = () => new Promise(resolve => setImmediate(resolve));

test('LRCLIB is asked only on Søk, once per search; after an error the same search can be tried again', async () => {
  const {search, sent} = asking();
  search.type('road');
  assert.equal(sent.length, 0);
  search.ask(['road'], ' Road ');
  assert.deepEqual(search.state(), {status: 'searching'});
  assert.equal(sent[0].query, 'Road');
  search.ask(['road'], 'Road');
  assert.equal(sent.length, 1);
  sent[0].resolve({hits: [], more: false});
  await done();
  assert.deepEqual(search.state(), {status: 'done', hits: [], more: false});
  search.ask(['road'], 'Road');
  search.type(' Road ');
  assert.equal(sent.length, 1);
  search.ask(['road', 'song'], 'Road song');
  sent[1].reject(new Error('offline'));
  await done();
  assert.deepEqual(search.state(), {status: 'failed'});
  search.ask(['road', 'song'], 'Road song');
  assert.equal(sent.length, 3);
  search.ask([], '');
  assert.equal(sent.length, 3);
});

test('other words remove the hits, and an old answer never replaces a newer search', async () => {
  const {search, sent} = asking();
  search.ask(['road'], 'road');
  search.type('roads');
  assert.equal(search.state(), undefined);
  assert.ok(sent[0].left.aborted);
  search.ask(['roads'], 'roads');
  sent[0].resolve({hits: ['old'], more: false});
  await done();
  assert.deepEqual(search.state(), {status: 'searching'});
  sent[1].resolve({hits: ['new'], more: false});
  await done();
  assert.deepEqual(search.state().hits, ['new']);
  search.type('');
  assert.equal(search.state(), undefined);
});

test('the hits belong to the text that is sent: other letters, accents, ø or apostrophes are another search', async () => {
  for (const [first, then, words] of [
    ['Ost', 'Øst', ['ost']],
    ['Road', 'road', ['road']],
    ['dont stop', "don't stop", ['dont', 'stop']],
  ]) {
    const {search, sent} = asking();
    search.ask(words, first);
    sent[0].resolve({hits: ['old'], more: false});
    await done();
    search.type(` ${first} `);
    assert.deepEqual(search.state().hits, ['old'], first);
    search.type(then);
    assert.equal(search.state(), undefined, then);
    search.ask(words, ` ${then} `);
    assert.deepEqual(
      sent.map(({query}) => query),
      [first, then],
    );
  }
});

test('Vis flere for the sangtekster starts on 5 again when the hits are removed or a new search is sent', async () => {
  const query = searchQuery(),
    sent = [];
  const search = lyricsSearch(
    (text, left) => new Promise(resolve => sent.push({resolve, left})),
    () => {},
    query.firstLyrics,
  );
  const shown = async (text, more = 25) => {
    query.type(text);
    search.type(text);
    search.ask(query.words, text);
    sent.at(-1).resolve({hits: [], more: false});
    await done();
    query.showUpTo('lyrics', more);
  };
  await shown('hello');
  query.type('hello ');
  search.type('hello ');
  assert.equal(query.limit('lyrics'), 25);
  search.ask(query.words, 'hello ');
  assert.equal(query.limit('lyrics'), 25);
  for (const text of ['Hello', 'hello!']) {
    query.type(text);
    search.type(text);
    assert.equal(query.limit('lyrics'), 5, text);
    query.showUpTo('lyrics', 25);
    search.ask(query.words, text);
    assert.equal(query.limit('lyrics'), 5, text);
    sent.at(-1).resolve({hits: [], more: false});
    await done();
    query.showUpTo('lyrics', 25);
  }
  query.showUpTo('own', 25);
  query.showUpTo('online', 25);
  query.type('Hello?');
  search.type('Hello?');
  assert.deepEqual([query.limit('own'), query.limit('online'), query.limit('lyrics')], [25, 25, 5]);
});

test('while LRCLIB asks the app to wait, Søk gives the error without asking', async () => {
  const {search, sent} = asking();
  search.ask(['road'], 'road');
  sent[0].reject(new LyricsWait(30));
  await done();
  assert.deepEqual(search.state(), {status: 'failed'});
  search.ask(['road'], 'road');
  search.ask(['other'], 'other');
  assert.equal(sent.length, 1);
  assert.deepEqual(search.state(), {status: 'failed'});
  mock.timers.tick(30_000);
  search.ask(['other'], 'other');
  assert.equal(sent.length, 2);
});

const found = n =>
  Array.from({length: n}, (_, i) => ({title: `Song ${i}`, artist: i % 2 ? 'Singer' : '', album: i % 3 ? 'Album' : ''}));

const typeAndPress =
  'Ingen treff. Her må du skrive hele ord. Søk skjer ikke mens du skriver, du må trykke søkeknappen eller enter.';

test('before a search, and after other words without a new one, the group says (0) and that the user must press Søk', () => {
  assert.deepEqual(lyricsView(undefined, 5), {detail: '(0)', rows: [], left: 0, next: 25, notes: [typeAndPress]});
});

test('the group says Søker… while searching and Fikk ikke svar. after an error', () => {
  assert.deepEqual(lyricsView({status: 'searching'}, 5), {detail: 'Søker…', rows: [], left: 0, next: 25, notes: []});
  assert.deepEqual(lyricsView({status: 'failed'}, 5), {
    detail: '',
    rows: [],
    left: 0,
    next: 25,
    notes: ['Fikk ikke svar.'],
  });
});

test('the group shows 5 hits first with the same Vis flere, and says when there may be more', () => {
  const none = lyricsView({status: 'done', hits: [], more: false}, 5);
  assert.deepEqual([none.detail, none.rows, none.notes], ['(0)', [], [typeAndPress]]);
  assert.deepEqual(lyricsView({status: 'done', hits: [], more: true}, 5).notes, [typeAndPress]);
  const first = lyricsView({status: 'done', hits: found(20), more: true}, 5);
  assert.deepEqual([first.detail, first.rows.length, first.left, first.next, first.notes], ['(20)', 5, 15, 25, []]);
  assert.deepEqual(first.rows.slice(0, 2), [
    {id: 'lyrics-0', title: 'Song 0', details: [], source: 'LRCLIB'},
    {id: 'lyrics-1', title: 'Song 1', details: ['Singer', 'Album'], source: 'LRCLIB'},
  ]);
  const all = lyricsView({status: 'done', hits: found(20), more: true}, 25);
  assert.deepEqual(
    [all.rows.length, all.left, all.notes],
    [20, 0, ['Det kan finnes flere. Skriv mer av tittelen for å finne dem.']],
  );
  assert.deepEqual(lyricsView({status: 'done', hits: found(3), more: false}, 5).notes, []);
  assert.equal(lyricsView({status: 'done', hits: found(5), more: false}, 5).left, 0);
  assert.equal(lyricsView({status: 'done', hits: found(6), more: false}, 5).left, 1);
});
