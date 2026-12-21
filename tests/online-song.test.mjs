import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {fetchSongFile} from '../src/adapters/song-files.ts';
import {logicalLines} from '../src/domain/annotations.ts';
import {parseChordPro} from '../src/domain/chordpro.ts';
import {selectSongGrid} from '../src/domain/song-grid.ts';
import {importFiles, songFilename} from '../src/domain/import.ts';
import {onlineFilename, onlineSong} from '../src/domain/online-song.ts';
import {importSong} from '../src/domain/song.ts';

// #315: sangfiler hentet fra nettet: adressen, hentingen, tegnene og kontrollen før sangen vises.

const entry = {
  title: 'Road',
  artist: 'Singer',
  source: 'TUG',
  url: 'https://raw.githubusercontent.com/TuesdayUkes/TUG/HEAD/music/My%20Road.cho',
};
const bytes = text => new TextEncoder().encode(text);
const latin = text => Uint8Array.from(text, char => char.charCodeAt(0));

beforeEach(() => mock.timers.enable({apis: ['setTimeout']}));
afterEach(() => mock.timers.reset());

/** Nettet slik appen ser det: `answer` er svaret, eller hva som skjer i stedet. */
function net(answer) {
  const calls = [];
  return {
    calls,
    get: (found = entry, signal = new AbortController().signal) =>
      fetchSongFile(found, signal, async (url, options) => {
        calls.push({url, options});
        return answer(options.signal);
      }),
  };
}
/** Et svar som kommer i deler, og aldri slutter når `endless`. */
const parts = (chunks, {endless, taken = () => {}, cancelled = () => {}} = {}) =>
  new Response(
    new ReadableStream(
      {
        pull(controller) {
          const chunk = chunks.shift();
          if (chunk) {
            taken();
            controller.enqueue(chunk);
          } else if (!endless) controller.close();
        },
        cancel: cancelled,
      },
      {highWaterMark: 0},
    ),
  );

test('the file is fetched as it is, without sign-in, referrer, redirects or a copy on the device', async () => {
  const {calls, get} = net(() => parts([bytes('{t: Ro'), bytes('ad}')]));
  assert.equal(new TextDecoder().decode(await get()), '{t: Road}');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, entry.url);
  const {signal, ...options} = calls[0].options;
  assert.ok(signal);
  assert.deepEqual(options, {
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
  });
});

test('an address that is not approved is never asked', async () => {
  const {calls, get} = net(() => new Response('{t: Road}'));
  for (const url of [
    entry.url.replace('https', 'http'),
    entry.url.replace('raw.githubusercontent.com', 'example.com'),
    entry.url.replace('raw.githubusercontent.com', 'raw.githubusercontent.com@example.com'),
    entry.url.replace('TuesdayUkes', 'someone'),
    entry.url.replace('HEAD', '../../someone/else/HEAD'),
    `${entry.url}?a=b`,
    entry.url.replace('.cho', '.pdf'),
  ])
    await assert.rejects(get({...entry, url}), undefined, url);
  await assert.rejects(get({...entry, source: 'setlists'}));
  await assert.rejects(get({...entry, source: 'other'}));
  assert.equal(calls.length, 0);
});

test('no network and a file that is gone are errors', async () => {
  await assert.rejects(
    net(() => {
      throw new TypeError('Failed to fetch');
    }).get(),
  );
  await assert.rejects(net(() => new Response('404: Not Found', {status: 404})).get());
});

test('the fetch stops at the size limit of the import, whatever the server says about the size', async () => {
  const megabyte = () => new Uint8Array(1_000_000).fill(97);
  let taken = 0,
    cancelled = false;
  const chunks = Array.from({length: 50}, megabyte);
  await assert.rejects(net(() => parts(chunks, {taken: () => taken++, cancelled: () => (cancelled = true)})).get());
  assert.equal(taken, 11);
  assert.ok(cancelled);
  assert.equal((await net(() => parts(Array.from({length: 10}, megabyte))).get()).length, 10_000_000);
});

/** Nettleseren avbryter både ventingen på svaret og lesingen av det når signalet kommer. */
const silent = signal =>
  new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
const stalled = signal =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes('{t: Ro'));
        signal.addEventListener('abort', () => controller.error(signal.reason), {once: true});
      },
    }),
  );
const settled = async promise => {
  let state = 'waiting';
  promise.then(
    () => (state = 'done'),
    () => (state = 'failed'),
  );
  return async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
    return state;
  };
};

for (const [name, answer] of Object.entries({'no answer': silent, 'an answer that stops halfway': stalled}))
  test(`the fetch gives up after ten seconds with ${name}`, async () => {
    const state = await settled(net(answer).get());
    assert.equal(await state(), 'waiting');
    mock.timers.tick(9999);
    assert.equal(await state(), 'waiting');
    mock.timers.tick(1);
    assert.equal(await state(), 'failed');
  });

test('the fetch stops when the user leaves, and one that has been left is never begun', async () => {
  const left = new AbortController(),
    state = await settled(net(silent).get(entry, left.signal));
  assert.equal(await state(), 'waiting');
  left.abort();
  assert.equal(await state(), 'failed');
  const {calls, get} = net(() => new Response('{t: Road}'));
  await assert.rejects(get(entry, left.signal));
  assert.equal(calls.length, 0);
});

test('the song is what the import makes of the same file', async () => {
  for (const text of ['{title: Vår}\r\n{key: G}\r\n[G]Blåbær', '\uFEFF{t: Med BOM}\n[C]Hei', '[C]Uten tittel\n']) {
    const {id, origin, ...song} = onlineSong('My Road.cho', bytes(text));
    const imported = await importSong('My Road.cho', bytes(text), song.songbookId);
    assert.ok(id);
    assert.equal(origin.filename, 'My Road.cho');
    assert.equal(song.original, imported.original);
    assert.equal(song.title, imported.title);
    assert.equal(song.key, imported.key);
  }
});

test('a file that is not UTF-8 is read as Windows-1252, but not by the ordinary import', async () => {
  const file = latin('{t: Bl\xe5b\xe6r p\xe5 \xf8ya}\nCaf\xe9 \x96 \x93hei\x94');
  const song = onlineSong('a.cho', file);
  assert.equal(song.title, 'Blåbær på øya');
  assert.equal(song.original.split('\n')[1], 'Café – “hei”');
  await assert.rejects(importSong('a.cho', file, 'band'), /UTF-8/);
});

test('a few invisible characters are taken out, but not by the ordinary import', async () => {
  const words = 'Now I ride and I ride, singing la la la la\n'.repeat(40);
  for (const [text, clean] of [
    [`{t: A}\n${words}\u001a`, `{t: A}\n${words}`],
    [`{t: A}\n\u0002\u0013\u0014\u007f${words}`, `{t: A}\n${words}`],
    [`{t: A}\n${words}I\u0080\u0099m`, `{t: A}\n${words}Im`],
    [`{t: A}\n\t${words}\r\n`, `{t: A}\n\t${words}\r\n`],
  ])
    assert.equal(onlineSong('a.cho', bytes(text)).original, clean);
  await assert.rejects(importSong('a.cho', bytes(`{t: A}\n${words}\u001a`), 'band'), /binær/);
});

test('a file that is not text, or has no text, is no song', () => {
  const picture = Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 2, 1, 2, 0x80, 1, 1, 255, 255, 255, 1, 1, 1, 0x21, 0xf9, 4, 1, 1, 1, 1, 1,
    0x2c, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 0x44, 1, 1, 0x3b,
  ]);
  const words = 'Now I ride\n'.repeat(1000);
  for (const file of [
    picture,
    Uint8Array.from({length: 5000}, (_, i) => i % 256),
    bytes(`${words}\u0000`),
    bytes(words + '\u0001'.repeat(21)),
    bytes(`kort \u0001 tekst`),
    bytes(''),
    bytes(' \n\t\n'),
  ])
    assert.throws(() => onlineSong('a.cho', file));
});

test('only a song file is read, so a document from the net is never unpacked', () => {
  for (const name of ['a.pdf', 'a.docx', 'a.odt', 'a.rtf', 'a.html'])
    assert.throws(() => onlineSong(name, bytes('{t: Hei}\nHei')), undefined, name);
});

test('a file with a line over 10 000 characters is refused before it is read as a song', () => {
  const line = length => bytes(`{t: Lang}\n${'['.repeat(length)}\nHei`);
  assert.equal(onlineSong('a.cho', line(10_000)).title, 'Lang');
  const started = performance.now();
  for (const text of [line(10_001), line(9_000_000), bytes('[C]a'.repeat(2_000_000))])
    assert.throws(() => onlineSong('a.cho', text));
  assert.ok(performance.now() - started < 3000);
});

test('no line within the limit takes long, whatever it repeats, from the file to what is drawn', () => {
  const fill = (start, repeated, end) =>
    (start + repeated.repeat(Math.floor((10_000 - start.length - end.length) / repeated.length)) + end).slice(
      0,
      10_000,
    );
  const starts = [
      '',
      '{c',
      '{t',
      '{title:',
      '{time:1',
      '{tempo:',
      '{key:',
      '{x_dyn:',
      '{sog ',
      '{sog shape=x',
      '{sog label="',
      '[',
    ],
    repeats = [
      ' ',
      '\t',
      '[',
      '{',
      '}',
      ':',
      '|',
      '1',
      '1+',
      '1 + ',
      'x',
      'C',
      'm',
      '[C]',
      '[C',
      'label=',
      "label='",
      'shape=',
      '|1',
    ],
    ends = ['', 'x', '}', 'x}', ']'];
  for (const start of starts)
    for (const repeated of repeats)
      for (const end of ends) {
        const line = fill(start, repeated, end),
          begun = performance.now();
        for (const text of [line, `{sog}\n${line}\n{eog}`]) {
          const {original, title} = onlineSong('a.cho', bytes(`${text}\nHei`));
          selectSongGrid(parseChordPro(original, title), {songId: 'a', chorus: {}});
          logicalLines({original, title});
        }
        const taken = performance.now() - begun;
        assert.ok(taken < 250, `${Math.round(taken)} ms: ${JSON.stringify([start, repeated, end])}`);
      }
});

test('hostile content in every field stays the same text', () => {
  const attack = `"><img src=x onerror=alert(1)><script>alert(2)</script><a href='javascript:alert(3)'>https://ond.example</a>`;
  const text = [
    `{title: ${attack}}`,
    `{artist: ${attack}}`,
    `{key: ${attack}}`,
    `{comment: ${attack}}`,
    `{x_ukjent: ${attack}}`,
    '[<img src=x onerror=alert(1)>]Ord',
    `[C]${attack}`,
  ].join('\n');
  const song = onlineSong('<img src=x onerror=alert(1)>.cho', bytes(text));
  // Taggene appen ikke bruker, er ryddet (#324).
  assert.equal(song.original, text.replace('{artist:', '{comment:').replace(`{x_ukjent: ${attack}}\n`, ''));
  assert.equal(song.title, attack);
  assert.equal(song.key, attack);
  // Verken akkorden eller lenken blir noe annet enn tekst.
  assert.deepEqual(parseChordPro(text, '').blocks.at(-2).segments, [
    {chord: undefined, text: '[<img src=x onerror=alert(1)>]Ord'},
  ]);
});

test('#316: the filename is always one safe name, whatever the source calls the song', () => {
  const names = {
    'My Road.chopro': 'My Road.chopro',
    '../../Private/x.cho': '.._.._Private_x.cho',
    '..\\x.cho': '.._x.cho',
    '/Songbooks/Band/x.cho': '_Songbooks_Band_x.cho',
    'a\u0000b\nc\u0085d\u202Ee\u200Bf.cho': 'a_b_c_d_e_f.cho',
    'Hva? <b>: "1|2*".cho': 'Hva_ _b__ _1_2__.cho',
    '...cho': '...cho',
    '.cho': 'Sang.cho',
    ' .cho': 'Sang.cho',
    [`${'æ'.repeat(5000)}.pro`]: `${'æ'.repeat(150)}.pro`,
    [`${'a'.repeat(149)}🎸.cho`]: `${'a'.repeat(149)}.cho`,
  };
  for (const [name, safe] of Object.entries(names)) {
    assert.equal(onlineFilename(name), safe, JSON.stringify(name));
    const path = `/Songbooks/Band/Private/${songFilename({title: 'x', origin: {filename: safe}})}`;
    // Som en adresse, der «..» ville gått ut av mappen.
    assert.equal(decodeURI(new URL(encodeURI(path), 'https://a.example').pathname), path);
    assert.ok(path.split('/').length === 5 && path.split('/').at(-1).length < 200, path);
  }
});

test('#316: the import reads the song that was shown to exactly the same song, once more with an unsafe name', async () => {
  const files = {
    'My Road.cho': '\uFEFFHei\r\n[C]æøå\r\n',
    '../a}b?.cho': 'Hei',
    'Hva?.cho': '{title: }\nHei',
    'Latin.cho': latin('{t: Bj\xf8rn}\n\x07' + 'Hei '.repeat(50)),
  };
  for (const [name, content] of Object.entries(files)) {
    const shown = onlineSong(name, typeof content === 'string' ? bytes(content) : content);
    let saved;
    const file = {name: shown.origin.filename, size: 1, read: async () => bytes(shown.original)};
    await importFiles([file], 'band', {
      existing: async () => [],
      progress() {},
      save: async song => {
        saved = song;
        return 'band';
      },
    });
    const {title, key, original, origin} = shown;
    assert.deepEqual(
      [saved.title, saved.key, saved.original, saved.origin.kind, saved.origin.filename, saved.songbookId],
      [title, key, original, 'local', origin.filename, 'band'],
    );
    assert.notEqual(saved.id, shown.id);
  }
});
