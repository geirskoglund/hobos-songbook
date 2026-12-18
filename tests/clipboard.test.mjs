import {test, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {copyWhenReady} from '../src/ui/clipboard.ts';

// #297: Kopier delingslenke ber om utklippstavlen idet brukeren trykker og leverer lenken når den er klar.
// Nettleseren er falsk: en utklippstavle som husker det som skrives, med eller uten ClipboardItem.

const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
let board;

class FakeItem {
  constructor(items) {
    this.items = items;
  }
}

/** En nettleser med `write` og ClipboardItem, eller bare `writeText` når `items` er usann. */
function browser({items = true, refuse = false} = {}) {
  board = {written: [], writes: 0};
  const clipboard = {
    async writeText(text) {
      board.written.push(text);
    },
  };
  if (items)
    clipboard.write = async ([item]) => {
      board.writes++;
      if (refuse) throw new DOMException('Ingen brukerhandling.', 'NotAllowedError');
      board.written.push(await (await item.items['text/plain']).text());
    };
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {clipboard}});
  if (items) globalThis.ClipboardItem = FakeItem;
  else delete globalThis.ClipboardItem;
}

beforeEach(() => browser());
afterEach(() => {
  Object.defineProperty(globalThis, 'navigator', original);
  delete globalThis.ClipboardItem;
});

function pending() {
  let deliver, withhold;
  const link = new Promise((resolve, reject) => {
    deliver = resolve;
    withhold = () => reject(new Error('Ingen lenke.'));
  });
  return {link, deliver, withhold};
}

test('the clipboard is written at once, with the link to come', async () => {
  const {link, deliver} = pending();
  const done = copyWhenReady(link, null);
  assert.equal(board.writes, 1);
  assert.deepEqual(board.written, []);
  deliver('https://www.dropbox.com/scl/fo/standard');
  await done;
  assert.deepEqual(board.written, ['https://www.dropbox.com/scl/fo/standard']);
});

test('a link that never comes leaves the clipboard as it was', async () => {
  const {link, withhold} = pending();
  const done = copyWhenReady(link, null);
  withhold();
  await assert.rejects(done);
  assert.deepEqual(board.written, []);
});

test('without ClipboardItem the link is copied when it is ready', async () => {
  browser({items: false});
  const {link, deliver} = pending();
  const done = copyWhenReady(link, null);
  assert.deepEqual(board.written, []);
  deliver('https://www.dropbox.com/scl/fo/standard');
  await done;
  assert.deepEqual(board.written, ['https://www.dropbox.com/scl/fo/standard']);
});

test('a refused write is tried again with the link when it is ready', async () => {
  browser({refuse: true});
  const {link, deliver} = pending();
  const done = copyWhenReady(link, null);
  deliver('https://www.dropbox.com/scl/fo/standard');
  await done;
  assert.equal(board.writes, 1);
  assert.deepEqual(board.written, ['https://www.dropbox.com/scl/fo/standard']);
});
