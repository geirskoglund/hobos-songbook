// Lager registeret over sangfiler på GitHub fra nedlastede samlinger. Kjøres for hånd, se docs/SONG_REGISTER.md:
//   node scripts/song-register.mjs <mappen med samlingene>
// Samlingene er fremmed innhold: filene leses bare som tekst, og ingenting fra dem kjøres.
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {join, parse, relative, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';

export const registerFile = resolve(import.meta.dirname, '../assets/song-register/register.json');
const omittedFile = 'utelatt.txt';
const server = 'https://raw.githubusercontent.com/';

/** De godkjente samlingene. Rekkefølgen avgjør hvilken utgave som vinner når samme sang finnes i flere. */
export const collections = [
  {source: 'chordprotools', repo: 'scottwdavidson/chordprotools'},
  {source: 'HarmonyHelper', repo: 'emorrison1962/HarmonyHelper'},
  {source: 'TUG', repo: 'TuesdayUkes/TUG'},
  {source: 'chordmaster', repo: 'perivar/chordmaster'},
  {source: 'setlists', repo: 'chordpro-setlists/setlists'},
  {source: 'california-bloodlines-archiver', repo: 'segiddins/california-bloodlines-archiver'},
  // Tittel og artist leses fra filnavnet: «tittel - artist».
  {source: 'sidechannelio', repo: 'sidechannelio/songs', namedByFile: true},
];

// --- Kontroll av registeret ---

const fields = ['title', 'artist', 'source', 'url'];
const maxLengths = {title: 200, artist: 200, source: 50, url: 500};
// Kontrolltegn, usynlige formateringstegn, linje- og avsnittsskiller og halve tegn.
const unsafeCharacters = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

function safeUrl(url, prefix) {
  // En adresse som endres når den tolkes, kan peke et annet sted enn den ser ut til, for eksempel med «..».
  if (!url.startsWith(prefix) || !URL.canParse(url) || new URL(url).href !== url) return false;
  if (/[?#\\]|%2f|%5c/i.test(url)) return false;
  try {
    return !unsafeCharacters.test(decodeURIComponent(url));
  } catch {
    return false;
  }
}

function entryError(entry) {
  if (typeof entry !== 'object' || entry === null) return 'er ikke en oppføring';
  const unknown = Object.keys(entry).find(field => !fields.includes(field));
  if (unknown !== undefined) return `har det ukjente feltet «${unknown}»`;
  for (const field of fields) {
    const value = entry[field];
    if (typeof value !== 'string') return `mangler ${field}`;
    if (value.length > maxLengths[field]) return `har for lang ${field}`;
    if (unsafeCharacters.test(value)) return `har kontrolltegn i ${field}`;
  }
  if (!entry.title.trim()) return 'har tom tittel';
  const collection = collections.find(({source}) => source === entry.source);
  if (!collection) return `har den ukjente samlingen «${entry.source}»`;
  if (!safeUrl(entry.url, `${server}${collection.repo}/`)) return `har en adresse som ikke er godkjent: ${entry.url}`;
}

/** Kaster ved første feil i registeret. */
export function checkRegister(register) {
  if (!Array.isArray(register) || !register.length) throw new Error('Registeret er ikke en liste med oppføringer.');
  for (const [index, entry] of register.entries()) {
    const error = entryError(entry);
    if (error) throw new Error(`Oppføring ${index + 1} ${error}.`);
  }
}

/** Én oppføring per linje, så endringene er lette å se over i git. */
export const formatRegister = entries => `[\n${entries.map(entry => JSON.stringify(entry)).join(',\n')}\n]\n`;

// --- Lesing av sangfilene ---

/** Vanlige filer i mappen og undermappene. Symlenker følges ikke. */
async function filesIn(directory) {
  const files = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesIn(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function decode(bytes) {
  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const tag = (text, names) =>
  text
    .match(new RegExp(`\\{\\s*(?:${names})\\s*:\\s*([^}\\r\\n]*)\\}`, 'i'))?.[1]
    .replace(/\s+/g, ' ')
    .trim() ?? '';

/** Navn skrevet bare med store bokstaver, får stor forbokstav i hvert ord. */
function withoutCapitals(name) {
  if (name !== name.toUpperCase() || !/[A-Z]{2}/.test(name)) return name;
  return name.toLowerCase().replace(/(^|[\s(\-/"&.])([a-zà-ÿ])/g, (_, before, letter) => before + letter.toUpperCase());
}

/** Artisten uten «written by», årstall og lenker. */
function cleanArtist(text) {
  if (/https?:|www\./i.test(text)) return '';
  const performer = text.match(/(?:performed by|sung by|artist\s*:|recorded by|as performed by)\s*([^;/)]+)/i)?.[1];
  const artist = (performer ?? text)
    .replace(/^\(?\s*(?:(?:written |words and music |lyrics |music )?by:?\s+|(?:w|m|text|writer)[.:]\s*)/i, '')
    .replace(/[,\s]*\(?\b(?:c\.?\s*)?1[6-9]\d\d\b.*$|[,\s]*\(?\b20[0-2]\d\b.*$/, '')
    .replace(/^[\s(]+|[\s),;:-]+$/g, '')
    .trim();
  return artist.length > 70 ? '' : artist;
}

function titleAndArtist(text, fileName, namedByFile) {
  let title = tag(text, 'title|t'),
    artist = tag(text, 'artist') || cleanArtist(tag(text, 'subtitle|st'));
  if (namedByFile) {
    const [name, ...rest] = fileName.split(' - ');
    title = name;
    if (rest.length) artist = rest.join(' - ');
  }
  return {
    title: withoutCapitals((title || fileName.replace(/_/g, ' ')).trim()),
    artist: withoutCapitals(cleanArtist(artist)),
  };
}

// --- Språk og mengde sangtekst ---

const minWords = 25;
const keptLanguages = ['en', 'no', 'sv', 'da'];
// Vanlige småord som kjennetegner hvert språk.
const languageWords = Object.entries({
  en: 'the and you to of my in is it that me on for your with all be but was so this when',
  no: 'og jeg du det som på ikke er en til meg deg har med av for den vi så',
  sv: 'och jag du det som på inte är en till mig dig har med av för den vi så',
  da: 'og jeg du det som på ikke er en til mig dig har med af for den vi så',
  de: 'und ich du das die der nicht ist ein zu mich dich mit auf den wir so es',
  es: 'que de la el y no en un me tu mi te los por con una se lo',
  fr: 'je tu le la les et des est pas que un une dans pour mon qui',
  it: 'che di la il e non un mi per una ti sono con del si lo',
  nl: 'ik je het een van en dat niet de is zijn met voor op maar',
  pt: 'que de o a e não um me eu você para uma com se do',
}).map(([language, words]) => [language, new Set(words.split(' '))]);

/** Teksten uten tagger, akkorder og kommentarlinjer. */
const withoutMarkup = text =>
  text
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/^#.*$/gm, ' ');

/** Språket med flest kjente småord, eller '?' når det ikke går an å si. Tvil går i favør av språkene som tas med. */
function language(text) {
  const words =
    withoutMarkup(text)
      .toLowerCase()
      .match(/[a-zà-ÿœ']+/g) ?? [];
  if (words.length < minWords) return '?';
  const scores = languageWords
    .map(([name, known]) => ({name, score: words.filter(word => known.has(word)).length / words.length}))
    .sort((a, b) => b.score - a.score);
  const best = scores[0],
    kept = scores.find(({name}) => keptLanguages.includes(name));
  if (best.score < 0.06) return '?';
  return kept.score > 0.12 || best.score < kept.score * 1.5 ? kept.name : best.name;
}

/** Antall ord som synges: uten notat-, tabulatur- og tekstblokker, tagger, akkorder og taktlinjer. */
function sungWords(text) {
  const sung = text
    .replace(/\{\s*(?:sov|start_of_verse)\s*:[^}]*\bnotes?\b[^}]*\}[\s\S]*?(?:\{\s*(?:eov|end_of_verse)\s*\}|$)/gi, ' ')
    .replace(
      /\{\s*(?:sot|start_of_tab|start_of_textblock|start_of_grid|sog)\b[^}]*\}[\s\S]*?(?:\{\s*(?:eot|end_of_tab|end_of_textblock|end_of_grid|eog)\s*\}|$)/gi,
      ' ',
    );
  const lines = withoutMarkup(sung)
    .split(/\r?\n/)
    .filter(line => !line.includes('|'));
  return (lines.join(' ').match(/[a-zà-ÿœ]{2,}/gi) ?? []).length;
}

// --- Valg av utgave ---

const normalize = text =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '');
/** Tittelen uten parenteser, så «Road» og «Road (live)» regnes som samme sang. */
const titleKey = title => normalize(title.replace(/\(.*?\)|\[.*?\]/g, '')) || normalize(title);
/** Bare den første artisten, uten «The». */
const artistKey = artist => normalize(artist.split(/[,;/(]| and | & | feat/i)[0].replace(/^the /i, ''));

/** Akkorder, så samlingens plass, så oppgitt toneart, så flest akkorder. */
const byPreference = (a, b) =>
  (b.chords > 0) - (a.chords > 0) || a.rank - b.rank || b.hasKey - a.hasKey || b.chords - a.chords;

/** Én utgave per tittel og artist. Utgaver uten artist er bare med når ingen med samme tittel har artist. */
function chooseVersions(songs) {
  const chosen = [];
  for (const sameTitle of Map.groupBy(songs, song => titleKey(song.title)).values()) {
    const byArtist = Map.groupBy(sameTitle, song => artistKey(song.artist));
    if (byArtist.size > 1) byArtist.delete('');
    for (const versions of byArtist.values()) chosen.push(versions.sort(byPreference)[0]);
  }
  return chosen;
}

/** Leser samlingene i `root` og gir oppføringene og filene som er utelatt, med grunn. */
export async function buildRegister(root) {
  const songs = [],
    omitted = [];
  for (const [rank, {source, repo, namedByFile}] of collections.entries()) {
    const directory = join(root, source);
    for (const file of await filesIn(directory)) {
      if (!/\.(cho|chopro|chordpro|crd|pro)$/i.test(file)) continue;
      const text = decode(await readFile(file));
      // Den øverste mappen er GitHubs egen, for eksempel TUG-HEAD.
      const path = relative(directory, file).split(sep).slice(1).map(encodeURIComponent).join('/');
      const song = {
        ...titleAndArtist(text, parse(file).name, namedByFile),
        source,
        url: `${server}${repo}/HEAD/${path}`,
        rank,
        hasKey: tag(text, 'key') !== '',
        chords: (text.match(/\[[A-H][^\]]{0,9}\]/g) ?? []).length,
      };
      const found = language(text);
      if (found !== '?' && !keptLanguages.includes(found)) omitted.push({...song, reason: `språk: ${found}`});
      else if (sungWords(text) < minWords) omitted.push({...song, reason: 'for lite sangtekst'});
      else songs.push(song);
    }
  }
  const entries = chooseVersions(songs)
    .sort((a, b) => a.title.localeCompare(b.title, 'nb'))
    .map(({title, artist, source, url}) => ({title, artist, source, url}));
  return {entries, omitted};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('Bruk: node scripts/song-register.mjs <mappen med samlingene>');
  const root = resolve(process.argv[2]);
  const {entries, omitted} = await buildRegister(root);
  checkRegister(entries);
  await writeFile(registerFile, formatRegister(entries));
  await writeFile(
    join(root, omittedFile),
    `\ufeff${omitted.map(({reason, title, artist, source}) => [reason, title, artist, source].join('\t')).join('\r\n')}`,
  );
  console.log(`${entries.length} oppføringer i ${registerFile}`);
  console.log(`${omitted.length} utelatte filer i ${join(root, omittedFile)}`);
}
