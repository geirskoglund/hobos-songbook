import {execFile} from 'node:child_process';
import {readFile, readdir} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

// Loggen «Hva er nytt» (#319). Hver PR har sin egen fil, whats-new/<PR-nummer>.txt, så to åpne PR-er aldri endrer
// samme fil. Datoen står ikke i filen: den er dagen PR-en ble merget, og leses fra git når appen bygges.
// start.json har innholdet fra før loggen fantes, med datoer.
const folder = 'whats-new';
const startFile = 'start.json';
const technicalText = 'Tekniske forbedringer';
const maxLength = 100;

function checkLength(name, point) {
  const {length} = [...point];
  if (length > maxLength)
    throw new Error(`${folder}/${name}: Et punkt er på ${length} tegn. Det kan ha høyst ${maxLength}: «${point}»`);
}

/** Punktene i filen til en PR, ett per linje, eller bare «Tekniske forbedringer». */
export function parseEntry(name, text) {
  const points = text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  if (!points.length) throw new Error(`${folder}/${name} er tom. ${instructions(name)}`);
  for (const point of points) checkLength(name, point);
  if (!points.includes(technicalText)) return {points, technical: false};
  if (points.length > 1) throw new Error(`${folder}/${name}: «${technicalText}» skal stå alene. ${instructions(name)}`);
  return {points: [], technical: true};
}

const instructions = name =>
  `Skriv det brukeren merker i ${folder}/${name}, ett punkt per linje: på bokmål, uten tekniske ord og på høyst ` +
  `${maxLength} tegn. Merker ikke brukeren noe, skal filen bare ha linjen «${technicalText}».`;

const norwegianDay = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Oslo'});
const heading = new Intl.DateTimeFormat('nb-NO', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'});

/** Loggen slik den vises: nyeste dato først, og innen datoen nyeste PR først. */
export function buildLog(start, entries) {
  const days = new Map();
  function add(day, points, technical) {
    const group = days.get(day) ?? {points: [], technical: false};
    group.points.push(...points);
    group.technical ||= technical;
    days.set(day, group);
  }
  for (const {time, points, technical} of [...entries].sort((a, b) => b.time - a.time || b.number - a.number))
    add(norwegianDay.format(time), points, technical);
  for (const [day, points] of Object.entries(start)) {
    for (const point of points) checkLength(startFile, point);
    add(
      day,
      points.filter(point => point !== technicalText),
      points.includes(technicalText),
    );
  }
  return [...days]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, group]) => ({date: heading.format(new Date(day)), ...group}));
}

/** Når hver fil kom inn i master. Følger bare master selv, så tiden er da PR-en ble merget. */
async function mergeTimes(root) {
  const git = async (...args) => (await promisify(execFile)('git', args, {cwd: root})).stdout;
  if ((await git('rev-parse', '--is-shallow-repository')).trim() === 'true')
    throw new Error('Datoene i «Hva er nytt» krever hele git-historikken. Hent den med git fetch --unshallow.');
  const log = await git(
    'log',
    'origin/master',
    '--first-parent',
    '--diff-merges=first-parent',
    '--diff-filter=A',
    '--no-renames',
    '--name-only',
    '--relative',
    '--format=%x00%ct',
    '--',
    folder,
  );
  const times = new Map();
  // Nyeste først, så en fil som er fjernet og lagt inn igjen, beholder den første tiden.
  for (const commit of log.split('\0').slice(1)) {
    const [time, ...paths] = commit.split('\n').filter(Boolean);
    for (const path of paths) times.set(path.slice(folder.length + 1), new Date(Number(time) * 1000));
  }
  return times;
}

/**
 * Loggen for kildekoden i `root`. En fil som ikke er i master, hører til PR-en som bygges, og står under `now`,
 * dagen for bygget.
 */
export async function appLog(root, now = new Date()) {
  const times = await mergeTimes(root),
    entries = [];
  for (const name of await readdir(join(root, folder))) {
    if (name === startFile) continue;
    const number = Number(/^([1-9]\d*)\.txt$/.exec(name)?.[1]);
    if (!number) throw new Error(`${folder}/${name} må hete <PR-nummer>.txt.`);
    const entry = parseEntry(name, await readFile(join(root, folder, name), 'utf8'));
    entries.push({...entry, number, time: times.get(name) ?? now});
  }
  return buildLog(JSON.parse(await readFile(join(root, folder, startFile), 'utf8')), entries);
}

/** Validate: PR-en må ha en gyldig fil i loggen. */
export async function checkPull(root, number) {
  const name = `${number}.txt`;
  const text = await readFile(join(root, folder, name), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (text === undefined) throw new Error(`PR #${number} mangler tekst til «Hva er nytt». ${instructions(name)}`);
  parseEntry(name, text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await checkPull(process.cwd(), process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
