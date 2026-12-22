import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {
  counted,
  hitRows,
  onlineRows,
  pageShown,
  registerReader,
  searchFailure,
  searchQuery,
  sortHits,
} from '../src/ui/search-rules.ts';
import {messageBoxes} from './message-boxes.mjs';
import {sourceLabel} from '../src/domain/song-sources.ts';
import {NewerStorage} from '../src/storage/songs.ts';

// #313: rekkefølgen og radene på søkesiden, hvor mye som vises, og feilen når sangene ikke kan leses, uten
// nettleser. Hvordan siden ser ut og henger sammen med resten av appen, prøves i tests/e2e/search.spec.mjs.

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

const song = (id, title, extra = {}) => ({
  id,
  title,
  songbookId: 'standard',
  original: '',
  origin: {kind: 'local', importedAt: '2026-01-01'},
  ...extra,
});
const parts = {
  book: id => ({standard: 'Standard', band: 'Band'})[id],
  details: () => ['G', '4/4'],
  statuses: () => [],
};

test('hits in the title come first, then hits only in the text, both in alphabetical order', () => {
  const hits = [
    {song: song('c', 'Aften'), inText: true},
    {song: song('b', 'Regn'), inText: false},
    {song: song('e', 'Ærlig'), inText: false},
    {song: song('d', 'Ås'), inText: false},
    {song: song('a', 'Zebra'), inText: true},
  ];
  assert.deepEqual(
    sortHits(hits).map(({song}) => song.title),
    ['Regn', 'Ærlig', 'Ås', 'Aften', 'Zebra'],
  );
});

test('a row has the songbook first, then what the row in Sanger has, and says when the hit is only in the text', () => {
  const {rows} = hitRows(
    [
      {song: song('a', 'Regn', {songbookId: 'band'}), inText: false},
      {song: song('b', 'Aften'), inText: true},
      {song: song('c', 'Uten bok', {songbookId: 'borte'}), inText: false},
    ],
    5,
    {...parts, statuses: ({id}) => (id === 'a' ? ['status-importert'] : [])},
  );
  assert.deepEqual(rows, [
    {id: 'a', title: 'Regn', details: ['Band', 'G', '4/4'], statuses: ['status-importert']},
    {id: 'b', title: 'Aften', details: ['Standard', 'G', '4/4', 'Treff i teksten'], statuses: []},
    {id: 'c', title: 'Uten bok', details: ['', 'G', '4/4'], statuses: []},
  ]);
});

const typed = (query, text) => {
  query.type(text);
  return query;
};
const many = Array.from({length: 30}, (_, i) => ({song: song(`s${i}`, `Vise ${i}`), inText: false}));

test('only as many rows as the user has asked for are made, with the total and what is left', () => {
  const query = typed(searchQuery(), 'vise');
  const shown = () => {
    const {total, rows, left} = hitRows(many, query.limit('own'), parts);
    return [total, rows.length, left];
  };
  assert.deepEqual(shown(), [30, 5, 25]);
  query.showUpTo('own', hitRows(many, query.limit('own'), parts).next);
  assert.deepEqual(shown(), [30, 25, 5]);
  query.showUpTo('own', hitRows(many, query.limit('own'), parts).next);
  assert.deepEqual(shown(), [30, 30, 0]);
});

test('a new search starts at five again, but the same words keep what was shown', () => {
  const query = typed(searchQuery(), 'vise');
  query.showUpTo('own', 25);
  assert.equal(typed(query, 'vise ').limit('own'), 25);
  assert.equal(typed(query, 'VISE').limit('own'), 25);
  assert.equal(typed(query, 'vis').limit('own'), 5);
  query.showUpTo('own', 25);
  // Et tomt felt er også et nytt søk.
  assert.equal(typed(query, '').limit('own'), 5);
  assert.deepEqual(query.words, []);
});

test('one letter is no search yet', () => {
  assert.deepEqual(typed(searchQuery(), 'f').words, []);
  assert.deepEqual(typed(searchQuery(), 'fi').words, ['fi']);
});

test('the search is kept with what was shown, and an empty one is not', () => {
  const query = searchQuery();
  assert.equal(query.view(''), undefined);
  typed(query, 'vise').showUpTo('own', 25);
  query.showUpTo('online', 45);
  const view = query.view('vise');
  assert.deepEqual(view, {query: 'vise', shown: 25, shownOnline: 45});
  const restored = searchQuery();
  restored.restore(view);
  assert.deepEqual(restored.words, ['vise']);
  typed(restored, 'vise');
  assert.deepEqual([restored.limit('own'), restored.limit('online')], [25, 45]);
  // Lagret av versjonen før treffene på nettet.
  restored.restore({query: 'vise', shown: 25});
  assert.deepEqual([restored.limit('own'), restored.limit('online')], [25, 5]);
});

test('#315: Vis flere is for each group, and a new search starts both at five again', () => {
  const query = typed(searchQuery(), 'vise');
  query.showUpTo('online', 25);
  assert.deepEqual([query.limit('own'), query.limit('online')], [5, 25]);
  query.showUpTo('own', 45);
  assert.deepEqual([query.limit('own'), query.limit('online')], [45, 25]);
  typed(query, 'viser');
  assert.deepEqual([query.limit('own'), query.limit('online')], [5, 5]);
});

test('#316: an imported song stands first, besides the hits that were shown, until the text is changed', () => {
  const query = typed(searchQuery(), 'vise'),
    hits = [...many, {song: song('ny', 'Åvise'), inText: true}, {song: song('nyere', 'Uten ordet'), inText: false}];
  const shown = () => {
    const {total, rows, left} = hitRows(hits, query.limit('own'), parts, query.imported);
    return {total, left, ids: rows.map(({id}) => id)};
  };
  query.importing()('ny');
  assert.deepEqual(shown(), {total: 32, left: 26, ids: ['ny', 's0', 's1', 's2', 's3', 's4']});
  query.importing()('nyere');
  typed(query, 'vise');
  assert.deepEqual(shown(), {total: 32, left: 25, ids: ['nyere', 'ny', 's0', 's1', 's2', 's3', 's4']});
  // En slettet sang er borte.
  assert.deepEqual(
    hitRows(many, 5, parts, query.imported).rows.map(({id}) => id),
    ['s0', 's1', 's2', 's3', 's4'],
  );
  // En oppdatering av appen beholder den.
  const restored = searchQuery();
  restored.restore(query.view('vise'));
  assert.deepEqual(typed(restored, 'vise').imported, ['nyere', 'ny']);
  assert.deepEqual(typed(query, 'vise ').imported, []);
});

test('#316: a song whose import ends after the search has changed does not stand first in the new one', () => {
  const query = typed(searchQuery(), 'vise'),
    done = query.importing();
  typed(query, '');
  typed(query, 'vise');
  done('ny');
  assert.deepEqual(query.imported, []);
});

test('#315: a row from the net has the artist under the title and the collection as its mark', () => {
  const online = Array.from({length: 7}, (_, i) => ({
    title: `Road ${i}`,
    artist: i ? 'Singer' : '',
    source: 'TUG',
    url: `address ${i}`,
  }));
  const {total, rows, left, next} = onlineRows(online, 5);
  assert.deepEqual([total, rows.length, left, next], [7, 5, 2, 25]);
  assert.deepEqual(rows.slice(0, 2), [
    {id: 'address 0', title: 'Road 0', details: [''], source: 'TUG'},
    {id: 'address 1', title: 'Road 1', details: ['Singer'], source: 'TUG'},
  ]);
});

test('#324: the collection has its short name where the user sees it, and the others keep theirs', () => {
  const source = 'california-bloodlines-archiver',
    [row] = onlineRows([{title: 'Road', artist: '', source, url: 'address'}], 5).rows;
  assert.equal(row.source, 'C-B-A');
  assert.equal(sourceLabel(source), 'C-B-A');
  assert.equal(sourceLabel('TUG'), 'TUG');
});

/** Søkesiden og biblioteket slik feilen ser dem. `cause`: hvorfor siste lesing mislyktes. */
function reading() {
  const {boxes, messages, texts} = messageBoxes(),
    updates = [];
  const now = {shown: true, reading: false, cause: undefined, register: undefined};
  const failure = searchFailure(messages, {
    shown: () => now.shown,
    reading: () => now.reading,
    failed: () => now.cause !== undefined,
    cause: () => now.cause,
    register: () => now.register,
    updateNow: () => updates.push('nå'),
  });
  return {
    boxes,
    updates,
    texts,
    tell(next, asked) {
      Object.assign(now, next);
      failure.tell(asked);
    },
  };
}
const cannotRead = 'Kunne ikke lese sangene. Start appen på nytt.';

test('songs that cannot be read give one error on Søk, without a button, until they are read', () => {
  const app = reading();
  app.tell({});
  assert.deepEqual(app.texts(), []);
  app.tell({cause: new Error('Lesefeil')});
  assert.deepEqual(app.texts(), [cannotRead]);
  assert.equal(app.boxes[0].kind, 'error');
  assert.equal(app.boxes[0].button, undefined);
  app.tell({});
  assert.deepEqual(app.texts(), [cannotRead]);
  app.tell({cause: undefined});
  mock.timers.tick(5000);
  assert.deepEqual(app.texts(), []);
});

test('a reading that fails elsewhere gives the error when the user comes to Søk, and not while it is read again', () => {
  const app = reading();
  app.tell({shown: false, cause: new Error('Lesefeil')});
  assert.deepEqual(app.texts(), []);
  app.tell({shown: true, reading: true});
  assert.deepEqual(app.texts(), []);
  app.tell({reading: false});
  assert.deepEqual(app.texts(), [cannotRead]);
});

test('a closed error does not come back for the same reading, but does for a new one that fails', () => {
  const app = reading();
  app.tell({cause: new Error('Lesefeil')});
  app.boxes[0].close();
  assert.deepEqual(app.texts(), []);
  app.tell({});
  assert.deepEqual(app.texts(), []);
  app.tell({cause: new Error('Lesefeil')});
  assert.deepEqual(app.texts(), [cannotRead]);
});

test('#316: Importer says each time why the songs cannot be read, in the same box as Søk, until they are read', () => {
  const app = reading(),
    cause = new Error('Lesefeil');
  app.tell({shown: false, cause}, true);
  assert.deepEqual(app.texts(), [cannotRead]);
  app.boxes[0].close();
  app.tell({}, true);
  assert.deepEqual(app.texts(), [cannotRead]);
  app.tell({shown: true, cause: new Error('Lesefeil')});
  assert.deepEqual(app.texts(), [cannotRead]);
  app.tell({cause: undefined});
  mock.timers.tick(5000);
  assert.deepEqual(app.texts(), []);
});

test('Oppdater nå asks for the update, and the error stays with the button until the app is updated', () => {
  const app = reading();
  app.tell({cause: new NewerStorage()});
  assert.equal(app.boxes[0].button.label, 'Oppdater nå');
  app.boxes[0].button.run();
  assert.deepEqual(app.updates, ['nå']);
  assert.deepEqual(app.texts(), ['Dette krever den nyeste versjonen av appen']);
  assert.equal(app.boxes[0].button.label, 'Oppdater nå');
});

test('#315: a register that cannot be read gives the same error, only one when the songs cannot be read either', () => {
  const app = reading();
  app.tell({shown: false, register: new Error('Lesefeil')});
  assert.deepEqual(app.texts(), []);
  app.tell({shown: true});
  assert.deepEqual(app.texts(), [cannotRead]);
  assert.equal(app.boxes[0].button, undefined);
  app.tell({cause: new Error('Lesefeil')});
  assert.deepEqual(app.texts(), [cannotRead]);
  app.tell({cause: undefined, register: undefined});
  mock.timers.tick(5000);
  assert.deepEqual(app.texts(), []);
});

test('#315: something is done each time the page comes on screen, after the rest of the change, not while it stays there', async () => {
  let page = 'library';
  const done = [];
  const layout = pageShown(
    () => page === 'search',
    () => done.push(page),
  );
  const go = async next => {
    page = next;
    layout();
    const at = done.length;
    await Promise.resolve();
    return done.length - at;
  };
  assert.equal(await go('library'), 0);
  // Fra menyen, en sang, forhåndsvisningen, Innstillinger, eller rett etter oppstart.
  for (const from of ['library', 'reader', 'preview', 'settings']) {
    await go(from);
    assert.equal(await go('search'), 1, from);
    assert.equal(await go('search'), 0, from);
  }
  assert.equal(await go('settings'), 0);
});

test('#315: the register is read once, and one that cannot be read is tried again the next time', async () => {
  const answers = [new Error('Lesefeil'), [{title: 'Road', artist: '', source: 'TUG', url: 'address'}]];
  let asked = 0,
    told = 0;
  const register = registerReader(
    async () => {
      const answer = answers[asked++];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    () => told++,
  );
  assert.deepEqual([asked, register.texts(), register.failure()], [0, undefined, undefined]);
  await Promise.all([register.read(), register.read()]);
  assert.deepEqual([asked, told, register.texts()], [1, 1, undefined]);
  assert.equal(register.failure().message, 'Lesefeil');
  await register.read();
  assert.deepEqual([asked, told, register.failure()], [2, 2, undefined]);
  assert.equal(register.texts()[0].entry.title, 'Road');
  await register.read();
  assert.deepEqual([asked, told], [2, 2]);
});

test('#317: the groups Mine sangbøker and Sanger på nettet have the count by the heading, and Ingen treff without hits', () => {
  assert.deepEqual(counted({total: 0, rows: [], left: 0, next: 25}), {
    rows: [],
    left: 0,
    next: 25,
    detail: '(0)',
    notes: ['Ingen treff'],
  });
  assert.deepEqual(counted({total: 8, rows: ['a'], left: 3, next: 25}), {
    rows: ['a'],
    left: 3,
    next: 25,
    detail: '(8)',
    notes: [],
  });
});

test('#317: a new search starts the sangtekster on 5 too, and an update does not keep them', () => {
  const query = searchQuery();
  query.type('road');
  query.showUpTo('lyrics', 25);
  assert.equal(query.limit('lyrics'), 25);
  query.type('roads');
  assert.equal(query.limit('lyrics'), 5);
  query.showUpTo('lyrics', 25);
  query.restore({query: 'roads', shown: 25, shownOnline: 25});
  assert.equal(query.limit('lyrics'), 5);
});
