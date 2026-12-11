import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {importFiles, songFilename} from '../src/domain/import.ts';
import {createSong} from '../src/domain/song.ts';
import {originalFilename} from '../src/sync/filenames.ts';

// Prøvefilene er laget med Microsoft Word av tests/fixtures/documents/lag-prøvefiler.ps1.
// Filene som slutter på .word.odt, er lagret av Word som OpenDocument-tekst, ikke av LibreOffice.
const fixture = name => new Uint8Array(readFileSync(new URL(`fixtures/documents/${name}`, import.meta.url)));
const formats = ['docx', 'word.odt'];
const song = (name, bytes = fixture(name)) => createSong(name, bytes, 'band');
const body = ['C       G/B     Am', 'Over fjellet', 'brenner lyset', '', 'F\tC\tG', '  Og natta    synger'];
const lines = (...rows) => rows.join('\n') + '\n';
const file = (name, bytes = fixture(name)) => ({name, size: bytes.length, read: async () => bytes});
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
  test(`#191 ${format}: the Title style gives the title tag; paragraphs, line breaks, blank lines and chord spacing are kept`, () => {
    assert.equal(song(`tittel.${format}`).original, lines('{title: Nordlys}', ...body));
  });

  test(`#191 ${format}: a Heading style on the first paragraph with text gives the title tag`, () => {
    assert.equal(song(`overskrift.${format}`).original, lines('{title: Nordlys}', ...body));
  });

  test(`#191 ${format}: without a title style the filename is the title and all the text follows`, () => {
    const name = `uten-tittelstil.${format}`;
    assert.equal(song(name).original, lines(`{title: ${name.replace(/\.[^.]+$/, '')}}`, 'Nordlys', ...body));
  });

  test(`#191 ${format}: two columns come in document order, the left column first`, () => {
    assert.equal(
      song(`spalter.${format}`).original,
      lines(`{title: spalter${format === 'docx' ? '' : '.word'}}`, 'Venstre 1', 'Venstre 2', 'Høyre 1', 'Høyre 2'),
    );
  });

  test(`#191 ${format}: a table is read column by column`, () => {
    assert.equal(
      song(`tabell.${format}`).original,
      lines(
        `{title: tabell${format === 'docx' ? '' : '.word'}}`,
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

  test(`#191 ${format}: pictures, text boxes, header, footer, footnotes and comments are left out`, () => {
    assert.equal(
      song(`utelatt.${format}`).original,
      lines(`{title: utelatt${format === 'docx' ? '' : '.word'}}`, 'Sangen', 'Første linje', 'Andre linje'),
    );
  });

  test(`#191 ${format}: deleted text in tracked changes is left out and inserted text is kept`, () => {
    // Word lagrer ikke sporede endringer i .odt, men godtar dem; .odt-filen viser bare resultatet.
    assert.equal(
      song(`sporede-endringer.${format}`).original,
      lines(
        `{title: sporede-endringer${format === 'docx' ? '' : '.word'}}`,
        'Sangen',
        'Ny linje som blir',
        '',
        'Innsatt avsnitt',
      ),
    );
  });

  test(`#191 ${format}: the song file is named .cho, and no copy goes to Originals`, () => {
    const imported = song(`tittel.${format}`);
    assert.equal(songFilename(imported), `tittel${format === 'docx' ? '' : '.word'}.cho`);
    assert.equal(originalFilename(imported), null);
    assert.equal(imported.source, undefined);
    assert.equal(imported.title, 'Nordlys');
  });
}

test('#191: an empty, damaged or password protected document gives the unreadable dialog', async () => {
  for (const name of ['tom.docx', 'tom.word.odt', 'skadet.docx', 'skadet.word.odt', 'passord.docx'])
    assert.equal(await error(name), `Innholdet i ${name} kunne ikke leses`);
});

test('#191: a file that is not what its extension says gives the unreadable dialog', async () => {
  const cases = [
    ['tekst.docx', new TextEncoder().encode('{t: Tekst}\nOrd\n')],
    ['tekst.odt', new TextEncoder().encode('{t: Tekst}\nOrd\n')],
    ['odt.docx', fixture('tittel.word.odt')],
    ['word.odt', fixture('tittel.docx')],
  ];
  for (const [name, bytes] of cases) assert.equal(await error(name, bytes), `Innholdet i ${name} kunne ikke leses`);
});

test('#191: the extensions are case-insensitive', () => {
  assert.equal(song('TITTEL.DOCX', fixture('tittel.docx')).title, 'Nordlys');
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
