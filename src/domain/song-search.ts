import {directive, parseLine} from './chordpro.ts';
import type {Song} from '../core/song.ts';

/** Så mange treff vises først, og så mange til for hvert trykk på Vis flere. */
export const firstHits = 5;
const moreHits = 20;

/** Teksten slik den sammenlignes: små bokstaver uten aksenter og apostrofer, og ett mellomrom mellom ordene. */
const fold = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{M}'’‘`´ʼ′]/gu, '')
    .replaceAll('ø', 'o')
    .replaceAll('æ', 'ae')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Ordene det søkes etter; ingen før brukeren har skrevet minst to tegn. */
export function searchWords(query: string): string[] {
  const typed = query.normalize('NFC').match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  return typed < 2 ? [] : fold(query).split(' ');
}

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
  if (words.every(word => song.title.includes(word))) return 'title';
  return words.every(word => song.all.includes(word)) ? 'text' : undefined;
}

/** Hvor mange av treffene som vises, hvor mange som gjenstår, og grensen etter neste trykk på Vis flere. */
export function shownHits(total: number, limit: number) {
  const count = Math.min(total, limit);
  return {count, left: total - count, next: limit + moreHits};
}
