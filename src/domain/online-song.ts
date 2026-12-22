import type {Song} from '../core/song.ts';
import {safeFilename} from './import.ts';
import {withoutRawTags} from './online-cleanup.ts';
import {createSong} from './song.ts';
import {songFile, unsafeCharacters} from './song-sources.ts';

// En sang hentet fra nettet (#315). Filene der har feil som vanlig filimport ikke retter, så de rettes her først.

/** Lengre linjer enn dette kan låse appen. */
const longestLine = 10_000;
/** Tegnene importen regner som tegn på en binær fil. */
const invisible = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;
/** Er det flere usynlige tegn enn dette, eller et nulltegn, er ikke filen tekst. */
const mostInvisible = 20,
  largestShare = 0.01;

/** Lengre navn enn dette, uten endelsen, kortes. Dropbox tar 255 tegn, og et nummer kan komme etter navnet. */
const longestName = 150;

/** Navnet sangfilen får når den importeres (#316): trygt i Dropbox, og alltid ett navn, aldri en sti. */
export function onlineFilename(name: string) {
  const at = name.lastIndexOf('.'),
    safe = safeFilename(name.slice(0, at).replace(new RegExp(unsafeCharacters, 'gu'), '_')).trim();
  // Et tegn på to enheter, som en emoji, deles ikke.
  return `${
    safe
      .slice(0, longestName)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trim() || 'Sang'
  }${name.slice(at)}`;
}

function decode(bytes: Uint8Array) {
  try {
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
function withoutInvisible(text: string) {
  const found = text.match(invisible)?.length ?? 0;
  if (text.includes('\0') || found > mostInvisible || found > text.length * largestShare)
    throw new Error('Filen er ikke tekst.');
  return text.replace(invisible, '');
}

/** Sangen i filen, gjennom samme kontroll som importen. Den er ikke lagret, og hører ikke til noen sangbok. */
export function onlineSong(filename: string, bytes: Uint8Array): Song {
  if (!songFile(filename)) throw new Error('Filen er ikke en sangfil.');
  const text = decode(bytes);
  if (text.split(/\r\n|\n|\r/).some(line => line.length > longestLine)) throw new Error('Filen har for lange linjer.');
  const song = createSong(filename, new TextEncoder().encode(withoutRawTags(withoutInvisible(text))), ''),
    safe = onlineFilename(filename);
  // Tittelen er alt lest av navnet i kilden, og importen leser sangen på nytt med det trygge navnet.
  return safe === filename ? song : createSong(safe, new TextEncoder().encode(song.original), '');
}
