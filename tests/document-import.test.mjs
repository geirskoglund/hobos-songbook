import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {importFiles, songFilename} from '../src/domain/import.ts';
import {createSong, importable, importSong} from '../src/domain/song.ts';
import {originalFilename} from '../src/sync/filenames.ts';

// Prøvefilene er laget med Microsoft Word av tests/fixtures/documents/lag-prøvefiler.ps1.
// Filene som slutter på .word.odt, er lagret av Word som OpenDocument-tekst, ikke av LibreOffice.
// Unntakene er textedit-etterligning.rtf, som er håndlaget etter TextEdits RTF-oppbygging (se testen for den),
// og passord.pdf, som skriptet skriver og krypterer selv fordi Word ikke lagrer PDF med passord via COM.
const fixture = name => new Uint8Array(readFileSync(new URL(`fixtures/documents/${name}`, import.meta.url)));
const formats = ['docx', 'word.odt', 'rtf'];
/** Filnavnet uten endelse er tittelen; .word.odt-filene beholder «.word». */
const stem = format => (format === 'word.odt' ? '.word' : '');
const song = (name, bytes = fixture(name)) => createSong(name, bytes, 'band');
const body = ['C       G/B     Am', 'Over fjellet', 'brenner lyset', '', 'F\tC\tG', '  Og natta    synger'];
const lines = (...rows) => rows.join('\n') + '\n';
const file = (name, bytes = fixture(name)) => ({name, size: bytes.length, read: async () => bytes});
const pdf = name => importSong(name, fixture(name), 'band');
/** Akkordene i akkordlinjen med ordet i tekstlinjen under som starter høyst ett tegn fra akkorden. */
const chordsOver = (chords, text) =>
  [...chords.matchAll(/\S+/g)].map(
    chord => `${chord[0]} ${[...text.matchAll(/\S+/g)].find(word => Math.abs(word.index - chord.index) <= 1)?.[0]}`,
  );
/** Feilteksten importen gir for én fil. */
async function error(name, bytes) {
  const result = await importFiles([file(name, bytes)], 'band', {
    existing: async () => [],
    progress: () => {},
    copy: async () => 'import',
    problem: async () => 'continue',
    save: async () => 'band',
  });
  return result.error;
}

for (const format of formats) {
  test(`#191/#192 ${format}: the Title style gives the title tag; paragraphs, line breaks, blank lines and chord spacing are kept`, () => {
    assert.equal(song(`tittel.${format}`).original, lines('{title: Nordlys}', ...body));
  });

  test(`#191/#192 ${format}: a Heading style on the first paragraph with text gives the title tag`, () => {
    assert.equal(song(`overskrift.${format}`).original, lines('{title: Nordlys}', ...body));
  });

  test(`#191/#192 ${format}: without a title style the filename is the title and all the text follows`, () => {
    const name = `uten-tittelstil.${format}`;
    assert.equal(song(name).original, lines(`{title: ${name.replace(/\.[^.]+$/, '')}}`, 'Nordlys', ...body));
  });

  test(`#191/#192 ${format}: two columns come in document order, the left column first`, () => {
    assert.equal(
      song(`spalter.${format}`).original,
      lines(`{title: spalter${stem(format)}}`, 'Venstre 1', 'Venstre 2', 'Høyre 1', 'Høyre 2'),
    );
  });

  test(`#191/#192 ${format}: a table is read column by column`, () => {
    assert.equal(
      song(`tabell.${format}`).original,
      lines(
        `{title: tabell${stem(format)}}`,
        'Før tabellen',
        'Am      C',
        'Vers en',
        'Vers to',
        'Refreng en',
        'Refreng to',
        '',
        'Etter tabellen',
      ),
    );
  });

  test(`#191/#192 ${format}: pictures, text boxes, header, footer, footnotes and comments are left out`, () => {
    assert.equal(
      song(`utelatt.${format}`).original,
      lines(`{title: utelatt${stem(format)}}`, 'Sangen', 'Første linje', 'Andre linje'),
    );
  });

  test(`#191/#192 ${format}: deleted text in tracked changes is left out and inserted text is kept`, () => {
    // Word lagrer ikke sporede endringer i .odt, men godtar dem; .odt-filen viser bare resultatet.
    assert.equal(
      song(`sporede-endringer.${format}`).original,
      lines(`{title: sporede-endringer${stem(format)}}`, 'Sangen', 'Ny linje som blir', '', 'Innsatt avsnitt'),
    );
  });

  test(`#191/#192 ${format}: the song file is named .cho, and no copy goes to Originals`, () => {
    const imported = song(`tittel.${format}`);
    assert.equal(songFilename(imported), `tittel${stem(format)}.cho`);
    assert.equal(originalFilename(imported), null);
    assert.equal(imported.source, undefined);
    assert.equal(imported.title, 'Nordlys');
  });
}

test('#191/#192: an empty, damaged or password protected document gives the unreadable dialog', async () => {
  for (const name of [
    'tom.docx',
    'tom.word.odt',
    'tom.rtf',
    'skadet.docx',
    'skadet.word.odt',
    'skadet.rtf',
    'passord.docx',
  ])
    assert.equal(await error(name), `Innholdet i ${name} kunne ikke leses`);
});

test('#191/#192: a file that is not what its extension says gives the unreadable dialog', async () => {
  const cases = [
    ['tekst.docx', new TextEncoder().encode('{t: Tekst}\nOrd\n')],
    ['tekst.odt', new TextEncoder().encode('{t: Tekst}\nOrd\n')],
    ['odt.docx', fixture('tittel.word.odt')],
    ['word.odt', fixture('tittel.docx')],
    ['tekst.rtf', new TextEncoder().encode('{t: Tekst}\nOrd\n')],
    ['docx.rtf', fixture('tittel.docx')],
  ];
  for (const [name, bytes] of cases) assert.equal(await error(name, bytes), `Innholdet i ${name} kunne ikke leses`);
});

test('#191/#192: the extensions are case-insensitive', () => {
  assert.equal(song('TITTEL.DOCX', fixture('tittel.docx')).title, 'Nordlys');
  assert.equal(song('TITTEL.RTF', fixture('tittel.rtf')).title, 'Nordlys');
});

test("#192 rtf: letters outside English come out right, whether stored as \\'xx or \\uN", () => {
  // Word lagrer æ, ø og å som \'xx i dokumentets tegnsett, č og ő i et sentraleuropeisk og Ω i et gresk skrifttegnsett,
  // og gitar-emojien som to \uN.
  assert.equal(
    song('tegn.rtf').original,
    lines('{title: Blåbærsyltetøy}', 'Æ Ø Å æ ø å', 'Čeština ő Ω \u{1F3B8}', 'Am      Dm'),
  );
});

test('#192 rtf: hidden text and field codes are left out, and the text a field shows is kept', () => {
  assert.equal(
    song('skjult-og-felt.rtf').original,
    lines('{title: skjult-og-felt}', 'Sangen', 'Første linje', 'Andre linje lenke'),
  );
});

test('#192 rtf: a file as TextEdit writes it gives paragraphs, line breaks, chord lines and the filename as title', () => {
  // HÅNDLAGET ETTERLIGNING: TextEdit finnes ikke på Windows. textedit-etterligning.rtf er skrevet for hånd etter
  // TextEdits kjente Cocoa RTF-oppbygging (\cocoartf-hode, \ansicpg1252, \'xx, \uc0\uN og \ som linjeslutt).
  // TextEdit har ingen tittelstiler, så filnavnet blir tittel.
  assert.equal(
    song('textedit-etterligning.rtf').original,
    lines(
      '{title: textedit-etterligning}',
      'Blåbærsyltetøy',
      '',
      'G       D       Em',
      'Over fjellet',
      'brenner lyset',
      'F\tC\tG',
      'Æ Ø Å ő',
    ),
  );
});

test('#191 odt: deleted text kept in the tracked changes is left out, as LibreOffice stores it', async () => {
  // Word lagrer ikke sporede endringer i .odt. Filen fra Word får derfor en slettet del slik LibreOffice skriver den.
  const {unzipSync, zipSync, strFromU8, strToU8} = await import('fflate');
  const files = unzipSync(fixture('sporede-endringer.word.odt'));
  files['content.xml'] = strToU8(
    strFromU8(files['content.xml']).replace(
      '<office:text text:use-soft-page-breaks="true">',
      '$&<text:tracked-changes><text:changed-region text:id="ct1"><text:deletion><office:change-info><dc:creator>LibreOffice</dc:creator></office:change-info><text:p>Gammel </text:p></text:deletion></text:changed-region></text:tracked-changes>',
    ),
  );
  assert.match(strFromU8(files['content.xml']), /<text:deletion>/);
  assert.equal(
    createSong('sporet.odt', zipSync(files), 'band').original,
    lines('{title: sporet}', 'Sangen', 'Ny linje som blir', '', 'Innsatt avsnitt'),
  );
});

test('#192 rtf: a section break ends the paragraph', () => {
  // Word skriver avsnittet før et seksjonsskift med \sect i stedet for \par.
  assert.equal(
    song('seksjonsskift.rtf').original,
    lines('{title: seksjonsskift}', 'Linje en', 'Venstre', 'Høyre', 'Linje to'),
  );
});

test('#192 rtf: a paragraph that is hidden in full is left out without a blank line', () => {
  assert.equal(song('skjult-avsnitt.rtf').original, lines('{title: skjult-avsnitt}', 'En', 'To'));
});

test('#193 pdf: the extension is accepted, also in capitals', () => {
  assert.ok(importable('Sang.pdf'));
  assert.ok(importable('SANG.PDF'));
});

test('#193 pdf: one column with a large title gives the title tag, the lines in order and one blank line at a clear gap', async () => {
  // Word-dokumentet har et bilde og tre tomme avsnitt mellom versene; bildet tas ikke med, og det blir én tom linje.
  const [title, chords, text, blank, chords2, text2, indented, ...rest] = (await pdf('en-spalte.pdf')).original.split(
    '\n',
  );
  assert.equal(title, '{title: Nordlys}');
  assert.deepEqual(chordsOver(chords, text), ['C Over', 'G brenner', 'Am lyset']);
  assert.equal(text, 'Over fjellet brenner lyset');
  assert.equal(blank, '');
  assert.deepEqual(chordsOver(chords2, text2), ['F Og', 'C stille', 'G vidda', 'Dm blå']);
  assert.equal(text2, 'Og natta synger stille over vidda i det blå');
  assert.match(indented, /^ +og venter$/);
  assert.deepEqual(rest, ['']);
});

test('#193 pdf: the first text in ordinary size stays a line, and the filename is the title', async () => {
  const [title, first, chords, text, blank, chords2, text2] = (await pdf('vanlig-tittel.pdf')).original.split('\n');
  assert.deepEqual(
    [title, first, text, blank, text2],
    [
      '{title: vanlig-tittel}',
      'Nordlys',
      'Over fjellet brenner lyset',
      '',
      'Og natta synger stille over vidda i det blå',
    ],
  );
  assert.deepEqual(chordsOver(chords, text), ['C Over', 'G brenner', 'Am lyset']);
  assert.deepEqual(chordsOver(chords2, text2), ['F Og', 'C stille', 'G vidda', 'Dm blå']);
});

test('#193 pdf: two columns give the title over both first, then the whole left column before the right', async () => {
  const [title, chords, text, ...rest] = (await pdf('to-spalter.pdf')).original.split('\n');
  assert.equal(title, '{title: Nordlys}');
  assert.deepEqual(chordsOver(chords, text), ['D fjellet', 'Em lyset']);
  assert.equal(text, 'Over fjellet brenner lyset');
  assert.deepEqual(rest, ['Venstre to', '', 'Venstre tre', 'Høyre en', 'Høyre to', 'Høyre tre', '']);
});

test('#193 pdf: page numbers alone at the top or bottom are left out, and a page break gives one blank line', async () => {
  assert.equal(
    (await pdf('flere-sider.pdf')).original,
    lines(
      '{title: flere-sider}',
      'Vers en linje en',
      'Vers en linje to',
      '',
      'Vers to linje en',
      '',
      'Vers to linje to',
      '',
      'Vers to linje tre',
    ),
  );
});

test('#193 pdf: two columns of short lines under a short centred title are read left before right', async () => {
  assert.equal(
    (await pdf('to-spalter-kort-tittel.pdf')).original,
    lines(
      '{title: Nordlys}',
      'Over fjellet',
      'brenner lyset',
      'i natt',
      'Og natta synger',
      'stille over vidda',
      'i det blå',
    ),
  );
});

test('#193 pdf: one column whose last lines have chords far to the right is not read as two columns', async () => {
  // Skrevet i Courier New med mellomrom; G-ene i siste vers står til høyre for alle ordene under dem.
  assert.equal(
    (await pdf('en-spalte-mono.pdf')).original,
    lines(
      '{title: en-spalte-mono}',
      'Nordlys',
      'C         G',
      'Over fjellet brenner lyset',
      'Am        F',
      'Og natta synger stille',
      '',
      'C             G',
      'Ja, ja',
      'C             G',
      'Nei, nei',
    ),
  );
});

test('#193 pdf: the song file is named .cho, and no copy goes to Originals', async () => {
  const imported = await pdf('en-spalte.pdf');
  assert.equal(songFilename(imported), 'en-spalte.cho');
  assert.equal(originalFilename(imported), null);
  assert.equal(imported.source, undefined);
  assert.equal(imported.title, 'Nordlys');
});

test('#193 pdf: a scanned, damaged or password protected PDF gives the unreadable dialog', async () => {
  // skannet.pdf har bare et bilde av tekst, skadet.pdf er de første 2000 bytene av en-spalte.pdf.
  for (const name of ['skannet.pdf', 'skadet.pdf', 'passord.pdf'])
    assert.equal(await error(name), `Innholdet i ${name} kunne ikke leses`);
  assert.equal(
    await error('tekst.pdf', new TextEncoder().encode('{t: Tekst}\nOrd\n')),
    'Innholdet i tekst.pdf kunne ikke leses',
  );
});
