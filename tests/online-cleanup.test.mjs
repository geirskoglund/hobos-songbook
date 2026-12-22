import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseChordPro} from '../src/domain/chordpro.ts';
import {withoutRawTags} from '../src/domain/online-cleanup.ts';
import {onlineSong} from '../src/domain/online-song.ts';
import {importSong} from '../src/domain/song.ts';

// #324: rå tagger ryddes når en sang hentes fra nettet, før den vises.

const bytes = text => new TextEncoder().encode(text);
/** Hver linje i `cases` blir til linjene ved siden av. */
const becomes = cases => {
  for (const [text, clean] of Object.entries(cases)) assert.equal(withoutRawTags(text), clean, JSON.stringify(text));
};

test('artist and subtitle become comments under the title, and the same text only once', () => {
  becomes({
    '{title: Easy}\n{artist: Commodores}\n[C]Hei': '{title: Easy}\n{comment: Commodores}\n[C]Hei',
    '{t: Easy}\n{st:Lionel Richie}\n{subtitle: Live}\n{ARTIST: Commodores }':
      '{t: Easy}\n{comment: Lionel Richie}\n{comment: Live}\n{comment: Commodores}',
    '{t: Easy}\n{st: Commodores}\n{artist:  commodores }\nHei': '{t: Easy}\n{comment: Commodores}\nHei',
    '{t: Easy}\n{st:}\n{artist}\nHei': '{t: Easy}\nHei',
  });
});

test('artist and subtitle are moved to the title when something else is between', () => {
  becomes({
    '{t: Easy}\n{key: C}\n\nHei\n{artist: Commodores}': '{t: Easy}\n{comment: Commodores}\n{key: C}\n\nHei\n',
    // Teksten før tittelen i filen vises under tittelen i appen.
    '# Fra nettet\n{t: Easy}\n{st: Commodores}\nHei': '{comment: Commodores}\n# Fra nettet\n{t: Easy}\nHei',
    '{st: Commodores}\n{t: Easy}\nHei': '{comment: Commodores}\n{t: Easy}\nHei',
    'Hei\n{st: Commodores}': '{comment: Commodores}\nHei\n',
    '{t: En}\n{st: A}\nHei\n{t: To}\n{st: B}\nHallo': '{t: En}\n{comment: A}\nHei\n{t: To}\n{comment: B}\nHallo',
  });
});

test('the name of a named part becomes a comment, and the start and end of parts are taken out', () => {
  becomes({
    '{start_of_part: Intro}\n[C]\n{end_of_part}': '{comment: Intro}\n[C]\n',
    '{start_of_verse: Verse 1}\nHei\n{end_of_verse: Verse 1}\n': '{comment: Verse 1}\nHei\n',
    '{sov: V1}\nHei\n{eov}\n{sot: Solo}\ne--1--\n{eot}\n{sob:Bro}\n{eob}\n':
      '{comment: V1}\nHei\n{comment: Solo}\ne--1--\n{comment: Bro}\n',
    '{start_of_verse}\nHei\n{end_of_verse}\n{sov}\nHei\n{eov}\n': 'Hei\nHei\n',
    '{start_of_verse: label="Verse 1"}\nHei\n': '{comment: Verse 1}\nHei\n',
    '{start_of_textblock label="" flush="right" x="100%"}\nHei\n{end_of_textblock}\n': 'Hei\n',
    '{start_of_abc spread=32 width="700"}\nX:1\n{end_of_abc}\n': 'X:1\n',
    '{start-of-verse}\nHei\n{end-of-verse}\n': 'Hei\n',
  });
});

test('comments the app does not know become ordinary comments', () => {
  for (const name of ['ci', 'comment_italic', 'comment_box', 'cb', 'highlight', 'CI'])
    becomes({
      [`{${name}: Capo 1}\nHei`]: '{comment: Capo 1}\nHei',
      [`{${name} Capo 1}\nHei`]: '{comment: Capo 1}\nHei',
      [`{${name}}\nHei`]: 'Hei',
    });
  becomes({'{comment_box Play on {G}}': '{comment: Play on {G}}'});
});

test('other tags the app does not know are taken out', () => {
  for (const tag of [
    '{duration: 4:05}',
    '{meta: countin: 4}',
    '{meta artist: Hei}',
    '{album: A}',
    '{composer: B}',
    '{textcolour: blue}',
    '{textcolour}',
    '{textsize:10}',
    '{define: G/A frets 2 2 3 2}',
    '{ define: C7_2 frets 3 4 3 3 }',
    '{defineF#m base-fret 1 frets x 0 4 2 3 2}',
    '{columns 2}',
    '{ns}',
    '  {np}  ',
    '{:Hei}',
    '{capo: 3}',
    '{comment-guitar: Hei}',
  ])
    becomes({[`[C]Hei\n${tag}\nDu`]: '[C]Hei\nDu'});
});

test('tags the app uses, and ordinary text, stay as they are', () => {
  for (const line of [
    '{title: A}',
    '{T:A}',
    '{key:G}',
    '{Time: 3/4}',
    '{tempo: 120}',
    '{soc: Refreng 1}',
    '{start_of_chorus: Outro}',
    '{eoc}',
    '{chorus}',
    '{c: Solo}',
    '{comment Solo}',
    '{comment:}',
    '{x_dyn: 4}',
    '{start_of_grid 4x4+1}',
    '{eog}',
    '  {soc}  ',
    '# From: someone',
    '# { 6/8 time }',
    '[G]Hei {STOP} du {Riff1}',
    '{ guitar solo } mmm',
    '{"text" : {',
    '} play 2x',
    '[<img>]Ord [F}ord',
    'Verse 3}',
    '{From a [Dm] scale',
    '{la la [C]la}',
    '{Intro: [C] [G]}',
    'Hei {Intro: [C] [G]} du',
    '{oh: no closing brace',
    '%-)',
  ])
    becomes({[line]: line, [`Hei\r\n${line}\r\nDu`]: `Hei\r\n${line}\r\nDu`});
});

test('a frame of stars with meta is taken out, and other comments stay', () => {
  const stars = '{comment:****************}';
  becomes({
    [`{t: A}\n${stars}\n{comment:**  meta: nord: P15   }\n{comment:**  meta: countin: 8   }\n${stars}\nHei`]:
      '{t: A}\nHei',
    [`${stars}\n{comment:** meta: a}\n{comment:** Capo 2}\n${stars}\nHei`]: '{comment:** Capo 2}\nHei',
    '{c: **meta: a}\n\n{c:*same as first chorus*}\n{c: The meta: b}': '\n{c:*same as first chorus*}\n{c: The meta: b}',
  });
});

test('comments of only stars are taken out without meta too, but stars in the text and in other comments stay', () => {
  const stars = '{comment:****************}';
  becomes({
    [`{t: A}\n${stars}\n{c: Capo 2}\n${stars}\nHei`]: '{t: A}\n{c: Capo 2}\nHei',
    [`Hei\n\n${stars}\n\nDu`]: 'Hei\n\nDu',
    'Hei\n{c: *}\n{comment ** **}\n{ci: ***}\n{sov: ***}\n{st: ***}\nDu': 'Hei\nDu',
    [`${stars}\n{t: A}\n{st: B}\nHei`]: '{t: A}\n{comment: B}\nHei',
    '***\n[C]*** Hei ***\n{c: ***}': '***\n[C]*** Hei ***\n',
    '{c: *** Solo ***}\n{c: *}x': '{c: *** Solo ***}\nx',
    '{key: ***}': '{key: ***}',
  });
});

test('empty lines in a row become one, also where tags were taken out', () => {
  becomes({
    'A\n\n\n\nB\n \n\t\nC\n': 'A\n\nB\n \nC\n',
    'A\n\n{ns}\n\nB': 'A\n\nB',
    'A\n\n{key: C}\n\nB': 'A\n\n{key: C}\n\nB',
  });
});

test('the byte order mark and the line breaks of the file stay', () => {
  becomes({
    '\uFEFF{t: A}\r\n{ns}\r\n{st: B}\r\nC\rD\n': '\uFEFF{t: A}\r\n{comment: B}\r\nC\rD\n',
    '\uFEFF{ns}\r\n{st: B}\r\nC': '\uFEFF{comment: B}\r\nC',
    '{t: A}\r\nB {eoc}': '{t: A}\r\nB \r\n{eoc}',
    '': '',
  });
});

test('tags in the middle of a line leave the words and the chords', () => {
  becomes({
    '[Am]  [F]   {c: 3x}': '[Am]  [F]   3x',
    'Sing the {c:Chorus}, [F]Fa': 'Sing the Chorus, [F]Fa',
    'Oh {ci: (spoken) Hold} my': 'Oh (spoken) Hold my',
    '[C]Oh {textcolour: red}my': '[C]Oh my',
    'Oh {start_of_part: Outro}my': 'Oh Outromy',
    '{c:Verse 5} (With effects)': '{c:Verse 5}\n (With effects)',
    '{soc}{c:Guitar}': '{soc}\n{c:Guitar}',
    'death.[C/g] {eoc}': 'death.[C/g] \n{eoc}',
    '{key: Dm} {textsize: 10}': '{key: Dm}',
    '({c:Solo  as in 1&2)': '(Solo  as in 1&2)',
    'Key: %{key}\nTempo: %{tempo}\nHei': 'Hei',
    'Play in %{key} now': 'Play in  now',
  });
});

test('misspelled tags are read as the tag they are meant to be', () => {
  becomes({
    '{end_of_part}}\nHei': 'Hei',
    '{start_of_part: Outro}}': '{comment: Outro}',
    '{textcolour: blue}}\nHei': 'Hei',
    '{key: G]': '{key: G}',
    '{c:softer)': '{c: softer}',
    '{c:Solo (x2)': '{c: Solo (x2)}',
    '{comment Pattern:': '{comment: Pattern:}',
    '{ci:At the end': '{comment: At the end}',
    '{c; Solo}': '{c: Solo}',
    '{ title: A }': '{title: A}',
    '{title:2004{Title: Everywhere}': '{title: 2004}\n{Title: Everywhere}',
    'st:The Dubliners}\nHei': '{comment: The Dubliners}\nHei',
    '[c:Figure 2:}': '{c: Figure 2:}',
  });
});

test('a tag the file has commented out is taken out', () => {
  becomes({
    '#{st:Trad}\n # {define: A7 1 x 0 2}\n#{bpm:84} {beats_per_minute:84}\nHei': 'Hei',
    '# See {STOP}': '# See {STOP}',
  });
});

test('the cleaned song is what is shown and imported, but the ordinary import does not clean', async () => {
  const text = '{artist: Commodores}\n{meta: countin: 4}\n{start_of_part: Intro}\n[C]Easy\n{end_of_part}\n\n\n';
  const song = onlineSong('Easy.cho', bytes(text));
  assert.equal(song.original, '{title: Easy}\n{comment: Commodores}\n{comment: Intro}\n[C]Easy\n\n');
  assert.equal((await importSong('Easy.cho', bytes(song.original), 'band')).original, song.original);
  assert.equal((await importSong('Easy.cho', bytes(text), 'band')).original, `{title: Easy}\n${text}`);
  // Også når importen leser sangen på nytt med et trygt filnavn.
  assert.equal(onlineSong('Easy?.cho', bytes(text)).original.split('\n')[0], '{title: Easy?}');
  assert.ok(!parseChordPro(song.original, '').blocks.some(block => block.kind === 'unknown'));
});

test('hostile content in the tags stays text', () => {
  const attack = '"><img src=x onerror=alert(1)><script>alert(2)</script>';
  becomes({[`{t: A}\n{artist: ${attack}}\n{sov: ${attack}}`]: `{t: A}\n{comment: ${attack}}\n{comment: ${attack}}`});
});

test('no line, and no number of tags, takes long', () => {
  const time = (text, limit, name) => {
    const begun = performance.now();
    withoutRawTags(text);
    const taken = performance.now() - begun;
    assert.ok(taken < limit, `${Math.round(taken)} ms: ${name}`);
  };
  const starts = ['', '#', '%', '[', '{c', '{c:', '{c:*', '{ci:', '{st:', '{sov:', '{sov: label=', '{x', '{ ', 'c:'],
    repeats =
      ' |\t|{|}|{}|{{}|{a|{a:|{a |{c:|{c}|{c:}|{a:}|{soc}|{st:|%{|%{a}|#|*|:|a|a |a=|label=|label="|-|_|[|[C]|]|)';
  for (const start of starts)
    for (const repeated of repeats.split('|'))
      for (const end of ['', 'x', '}', '}'.repeat(3000)]) {
        const line = (start + repeated.repeat(10_000)).slice(0, 10_000 - end.length) + end;
        time(line, 250, JSON.stringify([start, repeated, end.slice(0, 5)]));
      }
  const many = make => Array.from({length: 150_000}, (_, i) => make(i)).join('\n');
  time(
    many(i => `{st: ${i}}`),
    5000,
    'subtitles',
  );
  time(
    many(i => `{x${'abcdefghij'[i % 10]}: ${i}}`),
    5000,
    'unknown tags',
  );
  time(
    many(() => '{c:***}'),
    5000,
    'stars',
  );
});
