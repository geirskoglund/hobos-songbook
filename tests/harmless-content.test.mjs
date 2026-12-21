import {test} from 'node:test';
import assert from 'node:assert/strict';
import {strToU8, zipSync} from 'fflate';
import {parseChordPro} from '../src/domain/chordpro.ts';
import {changeNote} from '../src/domain/annotations.ts';
import {importSong} from '../src/domain/song.ts';
import {songbookName} from '../src/domain/songbook.ts';
import {addNote, setlistName} from '../src/domain/setlist.ts';
import {insertDirective, mergeRawSource, patchSong, setChord, setMetadata} from '../src/domain/source-edit.ts';
import {fixture, song} from './sync-fixture.mjs';
import {bandet, register, sharedFolder} from './shared-folder.mjs';

// #320: ondsinnet innhold kommer inn i appen som akkurat den teksten det er, uansett vei. Teksten renses ikke; at
// visningen ikke gjør den til HTML, prøves i nettleseren (tests/e2e/harmless-content.spec.mjs).
const attack = `"><img src=x onerror=alert(1)><script>alert(2)</script><a href='javascript:alert(3)'>&lt;b&gt;</a>`;
/** Uten tegnene et filnavn ikke kan ha. */
const fileAttack = '<img src=x onerror=alert(1)>';
const inXml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const zip = files => zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])));

/** Dokumenter med tittelen og linjene, slik programmene lagrer dem. */
const documents = {
  docx: (title, lines) =>
    zip({
      'word/document.xml': `<w:document><w:body><w:p><w:pPr><w:pStyle w:val="T"/></w:pPr><w:r><w:t>${inXml(title)}</w:t></w:r></w:p>${lines.map(line => `<w:p><w:r><w:t>${inXml(line)}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
      'word/styles.xml': '<w:styles><w:style w:styleId="T"><w:name w:val="Title"/></w:style></w:styles>',
    }),
  odt: (title, lines) =>
    zip({
      mimetype: 'application/vnd.oasis.opendocument.text',
      'content.xml': `<office:document-content><office:body><office:text><text:h>${inXml(title)}</text:h>${lines.map(line => `<text:p>${inXml(line)}</text:p>`).join('')}</office:text></office:body></office:document-content>`,
    }),
  rtf: (title, lines) =>
    strToU8(
      `{\\rtf1{\\stylesheet{\\s1 Title;}}\\pard\\s1 ${title}\\par\\pard ${lines.map(line => line.replace(/[{}]/g, '\\$&')).join('\\par ')}\\par}`,
    ),
  pdf(title, lines) {
    const show = (text, size, y) =>
      `BT /F1 ${size} Tf 10 ${y} Td (${text.replace(/[()\\]/g, char => `\\${char}`)}) Tj ET\n`;
    const content = show(title, 20, 700) + lines.map((line, index) => show(line, 10, 670 - 12 * index)).join('');
    const objects = [
      '<</Type/Catalog/Pages 2 0 R/OpenAction<</S/JavaScript/JS(app.alert\\(1\\))>>>>',
      '<</Type/Pages/Kids[3 0 R]/Count 1>>',
      '<</Type/Page/Parent 2 0 R/MediaBox[0 0 2000 800]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
      `<</Length ${content.length}>>stream\n${content}endstream`,
      '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
    ];
    let text = '%PDF-1.4\n';
    const offsets = objects.map((object, index) => {
      const at = text.length;
      text += `${index + 1} 0 obj\n${object}\nendobj\n`;
      return at;
    });
    const start = text.length;
    text += `xref\n0 6\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
    return strToU8(`${text}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`);
  },
};

for (const [format, write] of Object.entries(documents))
  test(`#320 ${format}: ondsinnet tittel, akkord, tagg og tekst blir den samme teksten i sangen`, async () => {
    const lines = [`[C]Hei ${attack}`, `[${fileAttack}]`, `{comment: ${attack}}`];
    const imported = await importSong(`${fileAttack}.${format}`, write(attack, lines), 'band');
    assert.equal(imported.original, [`{title: ${attack}}`, ...lines, ''].join('\n'));
    assert.equal(imported.title, attack);
    assert.equal(imported.origin.filename, `${fileAttack}.${format}`);
  });

for (const extension of ['cho', 'txt'])
  test(`#320 ${extension}: ondsinnet innhold beholdes tegn for tegn, og filnavnet blir tittelen uten endring`, async () => {
    const text = `{key: ${attack}}\r\n[C]Hei ${attack}\r\n{${fileAttack}}\r\n`;
    const imported = await importSong(`${fileAttack}.${extension}`, strToU8(text), 'band');
    assert.equal(imported.original, `{title: ${fileAttack}}\r\n${text}`);
    assert.equal(imported.title, fileAttack);
    assert.equal(imported.key, attack);
  });

test('#320: ondsinnet innhold i tagger og akkorder leses som tekst, og aldri som en akkord', () => {
  const parsed = parseChordPro(
    [
      `{title: ${attack}}`,
      `{time: ${attack}}`,
      `{comment: ${attack}}`,
      `{x_ukjent: ${attack}}`,
      `{x_dyn: ${attack}}`,
      `[${fileAttack}]Ord`,
    ].join('\n'),
    '',
  );
  assert.equal(parsed.title, attack);
  assert.equal(parsed.time, attack);
  assert.deepEqual(
    parsed.blocks.map(block => block.text ?? block.segments),
    [
      attack,
      `{x_ukjent: ${attack}}`,
      `Ugyldig dynamikknivå «${attack}». Bruk 1–5; forrige nivå beholdes.`,
      [{chord: undefined, text: `[${fileAttack}]Ord`}],
    ],
  );
});

test('#320: redigering lagrer ondsinnet tekst slik brukeren skrev den, og tar den ikke som akkord', () => {
  const safe = song('one', 'standard', '{t: Trygg}\r\n[C]Hei\r\n');
  assert.equal(setMetadata(safe, 'title', attack).title, attack);
  assert.equal(setMetadata(safe, 'time', attack).original, `{time: ${attack}}\r\n${safe.original}`);
  assert.equal(
    insertDirective(safe, 1, `{comment: ${attack}}`).original,
    `{t: Trygg}\r\n{comment: ${attack}}\r\n[C]Hei\r\n`,
  );
  assert.throws(() => setChord(safe, 1, 0, fileAttack), /gyldig akkord/);
  const raw = patchSong(safe, [
    {start: 0, end: safe.original.length, text: mergeRawSource(safe.original, `{t: ${attack}}\n[C]${attack}\n`)},
  ]);
  assert.equal(raw.original, `{t: ${attack}}\r\n[C]${attack}\r\n`);
  assert.equal(raw.title, attack);
  assert.equal(changeNote({songId: 'one', version: 3, chorus: {}}, 'n', {line: 0, text: attack}).notes.n.text, attack);
  assert.equal(setlistName(attack), attack);
  assert.equal(addNote([], {type: 'reminder', text: attack}, 'r')[0].text, attack);
});

test('#320: en trygg sang, et notat og en setliste som blir ondsinnet i Dropbox, kommer uendret til enheten', async () => {
  const f = fixture();
  f.change(data => data.setlists.push({id: 'liste', name: 'Trygg', createdAt: 1, items: [], songbookId: 'standard'}));
  await f.run();
  const file = suffix => [...f.entries.values()].find(entry => entry.path.endsWith(suffix));
  const change = async (entry, text) => f.files.write(entry.path, text, entry.rev);
  const original = `{t: ${attack}}\n[C]${attack}`;
  await change(file('/Private/en.cho'), original);
  const setlist = file('.setlist');
  await change(
    setlist,
    JSON.stringify({
      ...JSON.parse(setlist.text),
      name: attack,
      items: [{id: attack, type: 'reminder', text: attack}],
    }),
  );
  const personal = [...f.entries.values()].find(entry => entry.text?.includes('"capo":2')),
    data = JSON.parse(personal.text);
  data.data.notes = {n: {line: 0, text: attack}};
  data.data.tuning = attack;
  await change(personal, JSON.stringify(data));
  await f.run();
  assert.equal(f.data.personal[0].notes.n.text, attack);
  assert.equal(f.data.personal[0].tuning, attack);
  assert.equal(f.data.songs[0].original, original);
  assert.equal(f.data.songs[0].title, attack);
  assert.equal(f.data.setlists[0].name, attack);
  assert.equal(f.data.setlists[0].items[0].text, attack);
});

test('#320: ondsinnede navn og innhold i en delt mappe kommer uendret til enheten', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f),
    original = `{t: ${attack}}\n[C]${attack}`;
  source.put(`/${fileAttack}/${fileAttack}.cho`, original);
  source.put(
    `/${fileAttack}/${fileAttack}.setlist`,
    JSON.stringify({
      version: 1,
      id: 'fremmed',
      name: attack,
      createdAt: 1,
      items: [
        {id: 'a', type: 'song', songId: 'borte', title: attack, key: attack},
        {id: 'b', type: 'reminder', text: attack},
      ],
    }),
  );
  await register(f, {imports: {bandet: {...bandet, name: fileAttack}}});
  await f.run();
  const received = f.data.songs.find(item => item.origin.kind === 'external'),
    [setlist] = f.data.setlists;
  assert.equal(received.original, original);
  assert.equal(received.title, attack);
  assert.equal(setlist.name, attack);
  assert.deepEqual(
    setlist.items.map(item => item.title ?? item.text),
    [attack, attack],
  );
  assert.equal(setlist.items[0].key, attack);
});

test('#320: et sangboknavn kan ikke være HTML, verken fra appen eller fra en mappe i Dropbox', async () => {
  assert.throws(() => songbookName(fileAttack, []), /kan ikke inneholde/);
  const f = fixture();
  await f.run();
  await f.files.move('/Songbooks/Standard', `/Songbooks/${fileAttack}`);
  await assert.rejects(f.run(), /Ugyldig sangboknavn i Dropbox/);
  assert.deepEqual(f.data.songbooks, [{id: 'standard', name: 'Standard'}]);
});
