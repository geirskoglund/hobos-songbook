import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  sourceLines,
  sourceChords,
  setChord,
  moveChord,
  setMetadata,
  insertDirective,
  sourceBlocks,
  setChorus,
  removeSourceBlock,
  transposeSong,
  patchSong,
  mergeRawSource,
  setTempo,
} from '../src/domain/source-edit.ts';
import {createEditSession} from '../src/domain/edit-session.ts';
import {withOriginal} from '../src/domain/original.ts';
import {sharedGridText, shiftGridText, validGrid} from '../src/domain/personal.ts';
const song = original =>
  withOriginal(
    {
      id: 'stable',
      songbookId: 'standard',
      title: 'Fallback',
      key: null,
      origin: {kind: 'local', filename: 'song.cho', importedAt: 'now'},
    },
    original,
  );
const personal = {songId: 'stable', chorus: {}, version: 3};
test('source offsets preserve BOM, aliases, mixed endings and unknown directives around surgical edits', () => {
  const source = '\uFEFF{t: Før}\r\n{key: C}\r{x_future: behold}\n[C]Hei [G/B]deg\r\n';
  const initial = song(source),
    line = sourceLines(source)[3],
    token = sourceChords(line)[1];
  assert.equal(setChord(initial, 3, 4, 'Dm', token.start).original, source.replace('[G/B]', '[Dm]'));
  assert.equal(setMetadata(initial, 'title', 'Ny').original, source.replace('Før', 'Ny'));
  assert.equal(setChord(initial, 3, 2, 'Am').original, source.replace('Hei', 'He[Am]i'));
  assert.equal(setChord(initial, 3, 4, '', token.start).original, source.replace('[G/B]', ''));
  assert.equal(patchSong(initial, []).original, source);
  assert.equal(setMetadata(song('{title: A}\n{t: B}\nOrd'), 'title', 'C').original, '{title: C}\n{t: C}\nOrd');
});
test('chorus boundaries are whole source lines; resizing/removing keeps words and unrelated source', () => {
  const initial = song('Før\r\nEn\r\nTo\r\nEtter\r\n');
  const marked = setChorus(initial, 1, 2);
  assert.equal(marked.original, 'Før\r\n{soc}\r\nEn\r\nTo\r\n{eoc}\r\nEtter\r\n');
  const block = sourceBlocks(marked.original, 'chorus')[0];
  assert.equal(removeSourceBlock(marked, block).original, initial.original);
  const resized = setChorus(marked, 2, 2, block.start.index);
  assert.equal(resized.original, 'Før\r\n{soc}\r\nEn\r\n{eoc}\r\nTo\r\nEtter\r\n');
  assert.equal(setChorus(song('En'), 0, 0).original, '{soc}\nEn\n{eoc}\n');
});
test('#301: a chorus without an end that blocks a new chorus asks for Råtekst; a real overlap keeps its text', () => {
  const open = song('Før\n{soc}\nKor\nEtter\nSist\n');
  assert.throws(() => setChorus(open, 3, 4), {message: 'Et refreng mangler slutt. Rett det i Råtekst først.'});
  const closed = song('Før\n{soc}\nKor\n{eoc}\nEtter\n');
  assert.throws(() => setChorus(closed, 2, 4), {
    message: 'Refreng kan ikke overlappe. Juster utvalget eller bruk Råtekst.',
  });
});
test('moving a chord preserves lyrics and exact unrelated bytes and creates one atomic history step', () => {
  const source = '\uFEFF{t: Flytt}\r\n[C]abcdef [G/B]ord\rNeste\n{x_future: behold}\r\n',
    initial = song(source),
    token = sourceChords(sourceLines(source)[1])[0];
  const same = moveChord(initial, token.start, 1, 3);
  assert.equal(same.song.original, source.replace('[C]abcdef', 'abc[C]def'));
  assert.equal(sourceChords(sourceLines(same.song.original)[1]).find(c => c.start === same.start).offset, 3);
  const session = createEditSession(initial, personal),
    next = moveChord(initial, token.start, 2, 2);
  session.replaceOriginal(next.song);
  assert.equal(session.song.original, source.replace('[C]', '').replace('Neste', 'Ne[C]ste'));
  assert.equal(session.undo(), true);
  assert.equal(session.song.original, source);
  assert.equal(session.undo(), false);
  assert.equal(moveChord(initial, token.start, 1, 0).song.original, source);
  assert.throws(() => moveChord(initial, token.start, 0, 0), /sangteksten/);
});
test('toneart transposes all inline and shared grids once; first key assignment does not move chords', () => {
  const source =
    '{title: T}\n{key: C}\n[C]Ord [G/B]mer\n{sog}\n| C G/B . N.C. |\n{eog}\n{soc}\n[F]Kor\n{eoc}\n{x_future: C}\n';
  const result = transposeSong(song(source), 'D');
  assert.equal(result.interval, 2);
  assert.equal(
    result.song.original,
    source
      .replace('{key: C}', '{key: D}')
      .replace('[C]', '[D]')
      .replace('[G/B]', '[A/C#]')
      .replace('| C G/B . N.C. |', '| D A/C# . N.C. |')
      .replace('[F]', '[G]'),
  );
  assert.equal(transposeSong(song('[C]Ord'), 'D').song.original, '{key: D}\n[C]Ord');
});
test('confirmed source and personal changes share grouped undo across saved snapshots and view changes', () => {
  const initial = song('{title: T}\n{key: C}\n[C]Ord'),
    session = createEditSession(initial, personal);
  session.beginGroup();
  session.replaceOriginal(setMetadata(session.song, 'title', 'A'));
  const first = session.snapshot();
  session.markSaved(first);
  session.replaceOriginal(setMetadata(session.song, 'title', 'AB'));
  session.endGroup();
  session.update(s => ({...s, capo: 2}));
  session.markSaved(session.snapshot());
  assert.equal(session.undo(), true);
  assert.equal(session.personal.capo, undefined);
  assert.equal(session.song.title, 'AB');
  assert.equal(session.undo(), true);
  assert.equal(session.song.original, initial.original);
  assert.equal(session.dirty(), true);
  session.redo();
  assert.equal(session.song.title, 'AB');
  session.redo();
  assert.equal(session.personal.capo, 2);
  session.undo();
  session.update(s => ({...s, tuning: 'DADGAD'}));
  assert.equal(session.canRedo(), false);
});
test('transposition undo restores annotations and personal grid atomically, cancelled raw group cannot redo', () => {
  const initial = song('{title: T}\n{key: C}\n[C]Ord'),
    session = createEditSession(initial, {...personal, chordGrid: '{sog}\n| C |\n{eog}'});
  const next = transposeSong(initial, 'D');
  session.replaceOriginal(next.song, s => ({...s, chordGrid: shiftGridText(s.chordGrid, next.interval)}));
  assert.match(session.personal.chordGrid, /\| D \|/);
  session.undo();
  assert.equal(session.song.original, initial.original);
  assert.match(session.personal.chordGrid, /\| C \|/);
  session.beginGroup();
  session.replaceOriginal(withOriginal(session.song, '{title: Forkast}\nOrd'));
  session.cancelGroup();
  assert.equal(session.song.original, initial.original);
  session.redo();
  assert.equal(session.song.key, 'D');
});
test('reference folding follows source insertions and remains a view choice through undo', () => {
  const initial = song('{title: T}\n{soc}\nOrd\n{eoc}\n{chorus}\n'),
    session = createEditSession(initial, {...personal, chorus: {'line:4': true}});
  session.replaceOriginal(insertDirective(initial, 1, '{comment: Inn}'));
  assert.deepEqual(session.personal.chorus, {'line:5': true});
  session.updateView({'line:5': false});
  session.undo();
  assert.deepEqual(session.personal.chorus, {'line:4': false});
});

test('raw field normalization preserves all unchanged original line endings and no-op bytes', () => {
  const original = '\uFEFF{t: Før}\r\n{key: C}\rOrd\nSlutt\r\n';
  assert.equal(mergeRawSource(original, original.replace(/\r\n|\r/g, '\n')), original);
  assert.equal(
    mergeRawSource(original, original.replace(/\r\n|\r/g, '\n').replace('Før', 'Etter')),
    original.replace('Før', 'Etter'),
  );
});
test('line insertion can add one compact pause without duplicating existing blank lines or changing endings', () => {
  const source = '\uFEFF{t: Luft}\r\nOrd',
    initial = song(source);
  assert.equal(insertDirective(initial, 2, '{chorus}', true).original, source + '\r\n\r\n{chorus}\r\n');
  const paused = source + '\r\n\r\n';
  assert.equal(insertDirective(song(paused), 3, '{comment: Slutt}', true).original, paused + '{comment: Slutt}\r\n');
  assert.equal(insertDirective(song('Før\n\nEtter'), 2, '{chorus}', true).original, 'Før\n\n{chorus}\nEtter');
  assert.equal(setChord(initial, 2, 0, 'C', undefined, true).original, source + '\r\n\r\n[C]\r\n');
});
test('#303: a session moved to a new song goes on in it with its history, and a reloaded session starts from the stored song', () => {
  const initial = song('{title: T}\n[C]Ord'),
    session = createEditSession(initial, {...personal, notes: {a: {line: 1, text: 'Notat'}}});
  session.replaceOriginal(setMetadata(session.song, 'title', 'A'));
  session.update(s => ({...s, capo: 2}));
  const moved = {...session.song, id: 'ny', songbookId: 'annen', origin: {...initial.origin, kind: 'local'}};
  session.moveTo(moved);
  assert.deepEqual(session.song, moved);
  assert.equal(session.personal.songId, 'ny');
  assert.equal(session.personal.capo, 2);
  assert.equal(session.undo(), true);
  assert.equal(session.undo(), true);
  assert.equal(session.song.id, 'ny');
  assert.equal(session.song.songbookId, 'annen');
  assert.equal(session.song.title, 'T');
  assert.equal(session.personal.songId, 'ny');
  session.redo();
  assert.equal(session.song.id, 'ny');

  const stored = {...initial, title: 'Derfra', original: '{title: Derfra}\nOrd'};
  session.reload(stored, {songId: 'stable', chorus: {}, version: 3, tuning: 'DADGAD'});
  assert.deepEqual(session.song, stored);
  assert.equal(session.personal.tuning, 'DADGAD');
  assert.equal(session.dirty(), false);
  assert.equal(session.canUndo(), false);
  assert.equal(session.canRedo(), false);
});

test('#316: tags in the source are found exactly as before, whatever the line has', () => {
  /** Slik taggen ble funnet med ett uttrykk, som brukte lang tid på en lang linje. */
  const asBefore = text => {
    const tag = text.match(/^(\s*\{([a-z_]+)(?:\s*:\s*|\s+)?)(.*?)(\}\s*)$/i);
    return tag
      ? {
          name: tag[2].toLowerCase(),
          value: tag[3],
          start: tag[1].length,
          end: tag[1].length + tag[3].length,
        }
      : undefined;
  };
  const gridBefore = text =>
    [
      ...text.matchAll(
        /^[ \t]*\{(?:start_of_grid|sog)(?:[ \t]*[: ][ \t]*.*?)?\}[ \t]*(?:\r\n|\r|\n)[\s\S]*?^[ \t]*\{(?:end_of_grid|eog)\}[ \t]*/gim,
      ),
    ]
      .map(match => match[0])
      .join('\n');
  const pieces = ['{', '}', ':', ' ', '\t', '\u00a0', '\u2028', '\uFEFF', 't', 'Title', 'C_x', 'é', '1', '[C]'];
  let seed = 11;
  const next = count => (seed = (seed * 48271) % 2147483647) % count;
  let tags = 0,
    grids = 0;
  for (let i = 0; i < 40_000; i++) {
    const inner = Array.from({length: next(7)}, () => pieces[next(pieces.length)]).join(''),
      line = i % 2 ? `x${inner}`.slice(next(2)) : `${[' ', '', '\t'][next(3)]}{${pieces[8 + next(3)]}${inner}}`;
    const tag = asBefore(line);
    if (tag) tags++;
    // Den første linjen står for seg, så BOM på begynnelsen av linjen ikke er filens BOM.
    const [, found] = sourceLines(`x\n${line}`);
    assert.deepEqual(
      found?.directive && {...found.directive, start: found.directive.start - 2, end: found.directive.end - 2},
      tag,
      JSON.stringify(line),
    );
    const grid = `{sog${inner}}${['', ' ', '\t'][next(3)]}\n| C |\n{eog}\nx`,
      expected = gridBefore(grid);
    if (expected) grids++;
    assert.equal(sharedGridText(grid), expected, JSON.stringify(grid));
  }
  assert.ok(tags > 5000 && grids > 1000, `${tags} ${grids}`);
});

test('#316: a line of 10 000 characters, which an imported song can have, does not lock the editing', () => {
  const fill = (start, repeated, end) =>
    start + repeated.repeat(Math.floor((10_000 - start.length - end.length) / repeated.length)) + end;
  for (const start of ['', '{', '{c', '{c:', '{sog', '{sog:', '['])
    for (const repeated of [' ', '\t', 'a', '{', '}', '} ', ':', ': ', '[', '[C', '[C]', '|', '|1', 'C~', '1'])
      for (const end of ['', 'x', '}', '}x', ']', ' {']) {
        const line = fill(start, repeated, end),
          original = `{t: A}\n${line}\n| C |\n{eog}\nHei`,
          begun = performance.now();
        sourceLines(original).map(sourceChords);
        shiftGridText(sharedGridText(original), 1);
        validGrid(line);
        setTempo(withOriginal(song(original), original), 96);
        const taken = performance.now() - begun;
        assert.ok(taken < 250, `${Math.round(taken)} ms: ${JSON.stringify([start, repeated, end])}`);
      }
});
