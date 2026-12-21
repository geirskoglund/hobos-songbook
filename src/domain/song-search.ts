import {directive, parseLine} from './chordpro.ts';
import type {RegisterEntry} from './song-register.ts';
import type {Song} from '../core/song.ts';

/** Så mange treff vises først, og så mange til for hvert trykk på Vis flere. */
export const firstHits = 5;
const moreHits = 20;

/** Små bokstaver uten aksenter og apostrofer, og ett mellomrom mellom ordene. */
const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{M}'’‘`´ʼ′]/gu, '')
    .replaceAll('ø', 'o')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const spelled = (text: string) => text.replaceAll('æ', 'ae');
/** Teksten slik den sammenlignes. */
export const fold = (text: string) => spelled(plain(text));

/**
 * Ordene det søkes etter; ingen før brukeren har skrevet minst to tegn. Et ord på én bokstav har mellomrom foran, for
 * det finnes bare først i et ord.
 */
export function searchWords(query: string): string[] {
  const typed = query.normalize('NFC').match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  if (typed < 2) return [];
  return plain(query)
    .split(' ')
    .map(word => ([...word.normalize('NFC')].length === 1 ? ' ' : '') + spelled(word));
}
const has = (text: string, word: string) =>
  text.includes(word) || (word.startsWith(' ') && text.startsWith(word.slice(1)));

export interface SongText {
  title: string;
  /** Tittelen og resten av innholdet. */
  all: string;
}
/** Sangen gjort klar for søk. Akkordene er tatt ut, så en linje finnes slik den synges, og av taggene teller verdien. */
export function songText({title, original}: Pick<Song, 'title' | 'original'>): SongText {
  const lines = original.split(/\r\n|\n|\r/).map(line => {
    const tag = directive(line);
    if (tag) return tag.value;
    return line.includes('[')
      ? parseLine(line)
          .map(segment => segment.text)
          .join('')
      : line;
  });
  return {title: fold(title), all: fold(`${title}\n${lines.join('\n')}`)};
}

/** Hvor alle ordene finnes: i tittelen, eller først når resten av innholdet er med. */
export function songMatch(words: readonly string[], song: SongText): 'title' | 'text' | undefined {
  if (!words.length) return undefined;
  if (words.every(word => has(song.title, word))) return 'title';
  return words.every(word => has(song.all, word)) ? 'text' : undefined;
}

export interface RegisterText extends SongText {
  entry: RegisterEntry;
}
const alphabet = new Intl.Collator('nb');
/** Registeret gjort klart for søk (#315), alfabetisk. */
export const registerTexts = (entries: readonly RegisterEntry[]): RegisterText[] =>
  entries
    .map(entry => ({entry, title: fold(entry.title), all: fold(`${entry.title}\n${entry.artist}`)}))
    .sort((a, b) => alphabet.compare(a.entry.title, b.entry.title) || alphabet.compare(a.entry.artist, b.entry.artist));

/**
 * Treffene i registeret: tittelen er lik søket, tittelen begynner med søket, alle ordene er i tittelen, og resten.
 * Like treff står alfabetisk.
 */
export function registerHits(words: readonly string[], texts: readonly RegisterText[]): RegisterEntry[] {
  const phrase = words.map(word => word.trimStart()).join(' '),
    ranks: RegisterEntry[][] = [[], [], [], []];
  for (const text of texts) {
    const match = songMatch(words, text);
    if (!match) continue;
    const rank = match === 'text' ? 3 : text.title === phrase ? 0 : text.title.startsWith(phrase) ? 1 : 2;
    ranks[rank].push(text.entry);
  }
  return ranks.flat();
}

/** Hvor mange av treffene som vises, hvor mange som gjenstår, og grensen etter neste trykk på Vis flere. */
export function shownHits(total: number, limit: number) {
  const count = Math.min(total, limit);
  return {count, left: total - count, next: limit + moreHits};
}
