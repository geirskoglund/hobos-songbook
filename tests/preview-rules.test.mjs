import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {previewLoader, withoutPreview} from '../src/ui/preview-rules.ts';
import {messageBoxes} from './message-boxes.mjs';

// #315: hentingen bak forhåndsvisningen og meldingene om den, og visningen som lagres når appen oppdateres.

beforeEach(() => mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0}));
afterEach(() => mock.timers.reset());

/** Lar løftene som er avgjort, kjøre ferdig. */
const done = () => new Promise(resolve => setImmediate(resolve));
function preview() {
  const {boxes, messages, texts} = messageBoxes(),
    asked = [],
    drawn = [];
  const loader = previewLoader(messages, {
    load: (entry, left) => new Promise((resolve, reject) => asked.push({entry, left, resolve, reject})),
    draw: (entry, song) => drawn.push([entry, song]),
  });
  return {boxes, texts, asked, drawn, loader};
}
const fetching = 'Henter sangen…',
  failed = 'Kunne ikke hente sangen.';

test('a song that comes at once is drawn without any message', async () => {
  const {loader, asked, drawn, texts} = preview();
  loader.open('road');
  mock.timers.tick(499);
  asked[0].resolve('song');
  await done();
  mock.timers.tick(5000);
  assert.deepEqual(drawn, [['road', 'song']]);
  assert.deepEqual(texts(), []);
});

test('after half a second a status says that the song is being fetched, until it is drawn', async () => {
  const {loader, asked, texts, boxes, drawn} = preview();
  loader.open('road');
  mock.timers.tick(500);
  assert.deepEqual(texts(), [fetching]);
  assert.equal(boxes[0].kind, 'status');
  mock.timers.tick(3000);
  asked[0].resolve('song');
  await done();
  assert.equal(drawn.length, 1);
  assert.deepEqual(texts(), []);
});

test('whatever the reason, a song that cannot be shown gives one error without a button', async () => {
  const {loader, asked, drawn, texts, boxes} = preview();
  loader.open('road');
  asked[0].reject(new TypeError('Failed to fetch'));
  await done();
  mock.timers.tick(5000);
  assert.deepEqual(texts(), [failed]);
  assert.equal(boxes[0].kind, 'error');
  assert.equal(boxes[0].button, undefined);
  assert.deepEqual(drawn, []);
});

test('when the user leaves, the fetch stops and its message goes at once', async () => {
  const {loader, asked, drawn, texts} = preview();
  loader.open('road');
  mock.timers.tick(500);
  assert.deepEqual(texts(), [fetching]);
  loader.leave();
  assert.ok(asked[0].left.aborted);
  assert.deepEqual(texts(), []);
  asked[0].reject(new Error('stanset'));
  await done();
  assert.deepEqual(texts(), []);

  loader.open('error');
  asked[1].reject(new Error('borte'));
  await done();
  assert.deepEqual(texts(), [failed]);
  loader.leave();
  assert.deepEqual(texts(), []);

  loader.open('early');
  loader.leave();
  asked[2].resolve('song');
  await done();
  mock.timers.tick(5000);
  assert.deepEqual(texts(), []);
  assert.deepEqual(drawn, []);
});

test('only the last song that was opened is drawn', async () => {
  const {loader, asked, drawn, texts} = preview();
  loader.open('first');
  loader.open('second');
  assert.ok(asked[0].left.aborted);
  asked[1].resolve('two');
  asked[0].resolve('one');
  await done();
  assert.deepEqual(drawn, [['second', 'two']]);
  assert.deepEqual(texts(), []);
});

const view = (page, extra = {}) => ({
  version: 1,
  page,
  songId: null,
  scrollY: 7,
  chartReleased: false,
  menu: {open: false, scrollTop: 0, infoOpen: true},
  focusId: null,
  ...extra,
});
const search = {query: 'road', shown: 5, shownOnline: 25},
  from = view('search', {scrollY: 300, focusId: 'hit', anchor: {index: 3, offset: 40, itemId: 'address'}});

test('an update in the preview brings the user to the search it was opened from', () => {
  assert.deepEqual(withoutPreview(view('preview', {search, focusId: 'update'}), from), {...from, search});
});

test('an update in Innstillinger opened from the preview keeps Innstillinger, with the search behind it', () => {
  const settings = view('settings', {
    search,
    settingsReturn: view('whats-new', {settingsReturn: view('preview')}),
  });
  assert.deepEqual(withoutPreview(settings, from), {
    ...settings,
    settingsReturn: {...settings.settingsReturn, settingsReturn: from},
  });
});

test('other views are kept as they are', () => {
  const list = view('library', {search}),
    settings = view('settings', {settingsReturn: list});
  assert.deepEqual(withoutPreview(list, undefined), list);
  assert.deepEqual(withoutPreview(settings, from), settings);
});
