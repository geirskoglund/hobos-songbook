import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {buildRegister, checkRegister, formatRegister, registerFile} from '../scripts/song-register.mjs';
import {collections} from '../src/domain/song-sources.ts';

const english =
  'when I was on my way to you and the road was long but all of it is so good to me that you are in my heart for now';
const chords = count => '[C] '.repeat(count);
const song = ({title = 'Road', artist = 'Singer', key = '', chordCount = 0, text = english}) =>
  `{title: ${title}}\n{artist: ${artist}}\n${key && `{key: ${key}}\n`}${chords(chordCount)}${text}\n`;

/** Lager samlingene slik de er pakket ut fra GitHub, og bygger registeret fra dem. */
async function build(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'song-register-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  for (const {source} of collections) await mkdir(join(root, source, `${source}-HEAD`), {recursive: true});
  for (const [path, content] of Object.entries(files)) {
    const [source, ...rest] = path.split('/');
    const file = join(root, source, `${source}-HEAD`, ...rest);
    await mkdir(dirname(file), {recursive: true});
    await writeFile(file, content);
  }
  return buildRegister(root);
}
const sources = ({entries}) => entries.map(entry => entry.source);

test('the register in the repo is valid and written the way the script writes it', async () => {
  const text = await readFile(registerFile, 'utf8');
  const register = JSON.parse(text);
  checkRegister(register);
  assert.ok(register.length > 5000);
  assert.equal(text, formatRegister(register));
});

test('the check stops a register with errors', () => {
  const valid = {
    title: 'Road',
    artist: 'Singer',
    source: 'TUG',
    url: 'https://raw.githubusercontent.com/TuesdayUkes/TUG/HEAD/a%20b.cho',
  };
  const url = 'https://raw.githubusercontent.com/';
  checkRegister([valid]);
  checkRegister([{...valid, artist: ''}]);
  const wrong = {
    'unknown field': {...valid, lyrics: 'la la'},
    'missing field': {title: valid.title, artist: valid.artist, source: valid.source},
    'not text': {...valid, artist: 7},
    'empty title': {...valid, title: ''},
    'blank title': {...valid, title: ' \u00a0'},
    'control character in the title': {...valid, title: 'Ro\u0000ad'},
    'line break in the artist': {...valid, artist: 'Sing\ner'},
    'text direction character': {...valid, title: 'Ro\u202ead'},
    'half a character': {...valid, title: 'Ro\ud800ad'},
    'control character in the address': {...valid, url: `${url}TuesdayUkes/TUG/HEAD/a%0Ab.cho`},
    'long title': {...valid, title: 'a'.repeat(201)},
    'long artist': {...valid, artist: 'a'.repeat(201)},
    'long address': {...valid, url: `${url}TuesdayUkes/TUG/HEAD/${'a'.repeat(500)}.cho`},
    'unknown collection name': {...valid, source: 'other'},
    'another collection than the address': {...valid, source: 'setlists'},
    http: {...valid, url: valid.url.replace('https', 'http')},
    'another server': {...valid, url: 'https://example.com/TuesdayUkes/TUG/HEAD/a.cho'},
    'the server name as a user name': {
      ...valid,
      url: 'https://raw.githubusercontent.com@example.com/TuesdayUkes/TUG/a',
    },
    'a collection that is not approved': {...valid, url: `${url}someone/else/HEAD/a.cho`},
    'a collection that starts like an approved one': {...valid, url: `${url}TuesdayUkes/TUG2/HEAD/a.cho`},
    'a path out of the collection': {...valid, url: `${url}TuesdayUkes/TUG/../../someone/else/HEAD/a.cho`},
    'an encoded path out of the collection': {...valid, url: `${url}TuesdayUkes/TUG/%2e%2e/%2e%2e/someone/else/a.cho`},
    'an encoded slash': {...valid, url: `${url}TuesdayUkes/TUG/..%2f..%2fsomeone/else/a.cho`},
    'a query': {...valid, url: `${valid.url}?a=b`},
    'not a song file': {...valid, url: `${url}TuesdayUkes/TUG/HEAD/a.pdf`},
    'an invalid encoding': {...valid, url: `${valid.url}%ff`},
    'not an object': 'Road',
    nothing: null,
  };
  for (const [name, entry] of Object.entries(wrong))
    assert.throws(() => checkRegister([valid, entry]), /Oppføring 2/, name);
  assert.throws(() => checkRegister({entries: [valid]}));
  assert.throws(() => checkRegister([]));
});

test('an entry has only title, artist, collection and address', async t => {
  const {entries} = await build(t, {'TUG/music/My Road #1.cho': song({chordCount: 1})});
  assert.deepEqual(entries, [
    {
      title: 'Road',
      artist: 'Singer',
      source: 'TUG',
      url: 'https://raw.githubusercontent.com/TuesdayUkes/TUG/HEAD/music/My%20Road%20%231.cho',
    },
  ]);
});

test('the collections are in the agreed order', () => {
  assert.deepEqual(
    collections.map(({source}) => source),
    [
      'chordprotools',
      'HarmonyHelper',
      'TUG',
      'chordmaster',
      'setlists',
      'california-bloodlines-archiver',
      'sidechannelio',
    ],
  );
});

test('chords win, then the order of the collections, then a key, then the most chords', async t => {
  assert.deepEqual(
    sources(await build(t, {'chordprotools/a.cho': song({}), 'setlists/a.cho': song({chordCount: 1})})),
    ['setlists'],
  );
  assert.deepEqual(
    sources(await build(t, {'TUG/a.cho': song({chordCount: 1}), 'setlists/a.cho': song({chordCount: 9, key: 'C'})})),
    ['TUG'],
  );
  const keyed = await build(t, {'TUG/a.cho': song({chordCount: 9}), 'TUG/b.cho': song({chordCount: 1, key: 'C'})});
  assert.match(keyed.entries[0].url, /\/b\.cho$/);
  const most = await build(t, {'TUG/a.cho': song({chordCount: 1}), 'TUG/b.cho': song({chordCount: 9})});
  assert.match(most.entries[0].url, /\/b\.cho$/);
  assert.equal(most.entries.length, 1);
});

test('the same title by another artist is another entry', async t => {
  const {entries} = await build(t, {'TUG/a.cho': song({}), 'TUG/b.cho': song({artist: 'Someone Else'})});
  assert.equal(entries.length, 2);
});

test('only English and Scandinavian songs of at least 25 words are kept, and the rest are listed', async t => {
  const german =
    'ich und du sind auf dem weg und das ist nicht so weit wir gehen mit der zeit und ich bin dich so gern wie es ist';
  const norwegian =
    'jeg og du er på vei til byen og det er ikke så langt for meg som for deg når vi har med oss en sang av den gode sorten';
  const {entries, omitted} = await build(t, {
    'TUG/german.cho': song({title: 'Weg', text: german}),
    'TUG/norwegian.cho': song({title: 'Vei', text: norwegian}),
    'TUG/short.cho': song({title: 'Short', chordCount: 40, text: 'only a few words'}),
    'TUG/24.cho': song({title: 'Under', text: 'the way '.repeat(12)}),
    'TUG/25.cho': song({title: 'Exact', text: `${'the way '.repeat(12)}home`}),
  });
  assert.deepEqual(
    entries.map(({title}) => title),
    ['Exact', 'Vei'],
  );
  assert.deepEqual(omitted.map(({title, reason}) => [title, reason]).sort(), [
    ['Short', 'for lite sangtekst'],
    ['Under', 'for lite sangtekst'],
    ['Weg', 'språk: de'],
  ]);
});

test('hymns are kept', async t => {
  const {entries} = await build(t, {
    'TUG/a.cho': song({text: `${english} Jesus Lord praise holy glory hallelujah Christ`}),
  });
  assert.equal(entries.length, 1);
});

test('code in a collection is never run or listed', async t => {
  const {entries} = await build(t, {
    'TUG/index.js': 'globalThis.collectionRan = true;',
    'TUG/package.json': '{"scripts":{"install":"exit 1"}}',
    'TUG/a.cho': song({}),
  });
  assert.equal(globalThis.collectionRan, undefined);
  assert.equal(entries.length, 1);
});

test('a missing collection stops the script', async t => {
  const root = await mkdtemp(join(tmpdir(), 'song-register-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  await assert.rejects(buildRegister(root), /chordprotools/);
});
