import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importFiles} from '../src/domain/import.ts';
import {createSong, withTitle} from '../src/domain/song.ts';

const encode = text => new TextEncoder().encode(text);
const file = (name, content = `{t: ${name}}\nOrd\n`, size) => {
  const bytes = typeof content === 'string' ? encode(content) : new Uint8Array(content);
  return {
    name,
    size: size ?? bytes.length,
    read: async () => {
      if (size !== undefined && size > 10_000_000) throw new Error('Innholdet skal ikke leses');
      return bytes;
    },
  };
};
/** Et importløp med svar på dialogene i rekkefølge, og en logg over det brukeren ser. */
function steps({copy = [], problem = [], library = [], save} = {}) {
  const log = [],
    saved = [...library];
  return {
    log,
    saved,
    existing: async () => [...saved],
    progress: text => log.push(['status', text]),
    copy: async filename => {
      log.push(['copy', filename]);
      return copy.shift();
    },
    problem: async text => {
      log.push(['problem', text]);
      return problem.shift();
    },
    save: async song => {
      if (save) return save(song, saved);
      saved.push(song);
      log.push(['saved', song.origin.filename]);
      return song.songbookId;
    },
  };
}

test('#190: several files are imported one at a time in the order chosen, with progress', async () => {
  const s = steps();
  const result = await importFiles([file('b.cho'), file('a.txt'), file('c.pro')], 'band', s);
  assert.deepEqual(result, {saved: 3});
  assert.deepEqual(s.log, [
    ['status', 'Importerer 1 av 3…'],
    ['saved', 'b.cho'],
    ['status', 'Importerer 2 av 3…'],
    ['saved', 'a.txt'],
    ['status', 'Importerer 3 av 3…'],
    ['saved', 'c.pro'],
  ]);
  assert.deepEqual(
    s.saved.map(song => song.songbookId),
    ['band', 'band', 'band'],
  );
});

test('#190: one file keeps the current progress text', async () => {
  const s = steps();
  assert.deepEqual(await importFiles([file('a.cho')], 'band', s), {saved: 1});
  assert.deepEqual(s.log[0], ['status', 'Leser og lagrer sangen…']);
});

test('#190: an already imported filename asks once per file; Importer makes a new song, Hopp over goes on', async () => {
  const library = [createSong('a.cho', encode('{t: A}'), 'band'), createSong('b.txt', encode('{t: B}'), 'band')];
  const s = steps({library, copy: ['import', 'skip']});
  const result = await importFiles([file('a.cho'), file('b.txt'), file('c.cho')], 'band', s);
  assert.deepEqual(result, {saved: 2});
  assert.deepEqual(
    s.log.filter(([kind]) => kind !== 'status'),
    [
      ['copy', 'a.cho'],
      ['saved', 'a.cho'],
      ['copy', 'b.txt'],
      ['saved', 'c.cho'],
    ],
  );
  assert.equal(new Set(s.saved.map(song => song.id)).size, 4);
});

test('#190: the filename with its extension decides a copy, across the whole library', async () => {
  const library = [createSong('a.txt', encode('{t: A}'), 'other')];
  const s = steps({library});
  assert.deepEqual(await importFiles([file('a.cho'), file('A.txt')], 'band', s), {saved: 2});
  assert.equal(
    s.log.some(([kind]) => kind === 'copy'),
    false,
  );
});

test('#190: Avslutt in the copy dialog stops the import and keeps the songs already imported', async () => {
  const library = [createSong('b.cho', encode('{t: B}'), 'band')];
  const s = steps({library, copy: ['stop']});
  const result = await importFiles([file('a.cho'), file('b.cho'), file('c.cho')], 'band', s);
  assert.deepEqual(result, {saved: 1});
  assert.deepEqual(
    s.saved.map(song => song.origin.filename),
    ['b.cho', 'a.cho'],
  );
});

test('#190: empty, blank, invalid UTF-8, binary and unsupported files give the unreadable dialog and no song', async () => {
  const files = [
    file('tom.cho', ''),
    file('blank.txt', ' \r\n\t\n'),
    file('bom.txt', '﻿  \n'),
    file('latin.txt', [0xe6, 0x41]),
    file('binær.cho', [0x41, 0x00, 0x42]),
    file('sang.pdf', '{t: PDF}\n'),
    file('ok.cho'),
  ];
  const s = steps({problem: ['continue', 'continue', 'continue', 'continue', 'continue', 'continue']});
  assert.deepEqual(await importFiles(files, 'band', s), {saved: 1});
  assert.deepEqual(
    s.log.filter(([kind]) => kind !== 'status'),
    [
      ['problem', 'Innholdet i tom.cho kunne ikke leses'],
      ['problem', 'Innholdet i blank.txt kunne ikke leses'],
      ['problem', 'Innholdet i bom.txt kunne ikke leses'],
      ['problem', 'Innholdet i latin.txt kunne ikke leses'],
      ['problem', 'Innholdet i binær.cho kunne ikke leses'],
      ['problem', 'Innholdet i sang.pdf kunne ikke leses'],
      ['saved', 'ok.cho'],
    ],
  );
});

test('#190: a file over 10 MB is not read and gives its own dialog; exactly 10 MB is read', async () => {
  const s = steps({problem: ['continue']});
  const result = await importFiles([file('stor.cho', '{t: Stor}', 10_000_001), file('grense.cho')], 'band', s);
  assert.deepEqual(result, {saved: 1});
  assert.deepEqual(s.log[1], ['problem', 'stor.cho er større enn 10 MB']);
  const limit = steps();
  assert.deepEqual(await importFiles([file('a.cho'), file('b.cho', '{t: B}', 10_000_000)], 'band', limit), {
    saved: 2,
  });
});

test('#190: Avslutt in a problem dialog stops the import and keeps the songs already imported', async () => {
  const s = steps({problem: ['stop']});
  const result = await importFiles([file('a.cho'), file('tom.cho', ''), file('c.cho')], 'band', s);
  assert.deepEqual(result, {saved: 1});
  assert.deepEqual(
    s.saved.map(song => song.origin.filename),
    ['a.cho'],
  );
});

test('#190: with one file a problem is the status message and the copy question is asked as today', async () => {
  for (const [one, text] of [
    [file('tom.cho', ''), 'Innholdet i tom.cho kunne ikke leses'],
    [file('sang.pdf'), 'Innholdet i sang.pdf kunne ikke leses'],
    [file('stor.cho', '', 10_000_001), 'stor.cho er større enn 10 MB'],
  ]) {
    const s = steps();
    assert.deepEqual(await importFiles([one], 'band', s), {saved: 0, error: text});
    assert.equal(
      s.log.some(([kind]) => kind === 'problem'),
      false,
    );
  }
  const library = [createSong('a.cho', encode('{t: A}'), 'band')];
  const cancelled = steps({library, copy: ['stop']});
  assert.deepEqual(await importFiles([file('a.cho')], 'band', cancelled), {saved: 0});
  const accepted = steps({library, copy: ['import']});
  assert.deepEqual(await importFiles([file('a.cho')], 'band', accepted), {saved: 1});
});

test('#190: a failed save stops the import with its error and keeps the songs already saved', async () => {
  let calls = 0;
  const s = steps({
    save: async (song, saved) => {
      if (++calls === 2) throw new Error('Kunne ikke lagre sangen.');
      saved.push(song);
      return song.songbookId;
    },
  });
  await assert.rejects(importFiles([file('a.cho'), file('b.cho'), file('c.cho')], 'band', s), /Kunne ikke lagre/);
  assert.deepEqual(
    s.saved.map(song => song.origin.filename),
    ['a.cho'],
  );
});

test('#190: a songbook chosen again during the import is used for the rest; cancelling it stops the import', async () => {
  let calls = 0;
  const moved = steps({
    save: async (song, saved) => {
      saved.push(song);
      return ++calls === 1 ? 'new-book' : song.songbookId;
    },
  });
  await importFiles([file('a.cho'), file('b.cho')], 'band', moved);
  assert.equal(moved.saved[1].songbookId, 'new-book');
  const cancelled = steps({save: async () => null});
  assert.deepEqual(await importFiles([file('a.cho'), file('b.cho')], 'band', cancelled), {
    saved: 0,
    cancelled: true,
  });
});

test('#190: a text file without a title tag gets the filename as title on the first line, after a BOM', () => {
  assert.equal(withTitle('Ord\nmer\n', 'Min sang.txt'), '{title: Min sang}\nOrd\nmer\n');
  assert.equal(withTitle('﻿Ord\r\nmer\r\n', 'a.b.cho'), '﻿{title: a.b}\r\nOrd\r\nmer\r\n');
  assert.equal(withTitle('Ord', 'enkel.pro'), '{title: enkel}\nOrd');
  assert.equal(withTitle('Ord\rmer', 'mac.txt'), '{title: mac}\rOrd\rmer');
  for (const text of ['{t: Sang}\nOrd', 'Ord\n  {TITLE:Sang}  \n', '﻿{t}\nOrd', 'Ord\n{title Sang}'])
    assert.equal(withTitle(text, 'fil.txt'), text);
  assert.equal(withTitle('{subtitle: Under}\n{tt: x}\n', 'fil.cho'), '{title: fil}\n{subtitle: Under}\n{tt: x}\n');
});

test('#190, #262: an imported song gets the title tag, and no unchanged copy of the file text is kept', () => {
  const plain = createSong('Vise.txt', encode('﻿Ord\r\n'), 'band');
  assert.equal(plain.original, '﻿{title: Vise}\r\nOrd\r\n');
  assert.equal(plain.title, 'Vise');
  assert.equal('source' in plain, false);
  const titled = createSong('Vise.txt', encode('{t: Vise}\nOrd'), 'band');
  assert.equal(titled.original, '{t: Vise}\nOrd');
  assert.equal('source' in titled, false);
});
