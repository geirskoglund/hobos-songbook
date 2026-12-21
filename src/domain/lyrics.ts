import type {Song} from '../core/song.ts';
import type {AppEnvironment} from '../environment.ts';
import {onlineSong} from './online-song.ts';
import {fold} from './song-search.ts';
import {unsafeCharacters} from './song-sources.ts';

// Sangtekster fra LRCLIB (#317): svaret kontrolleres før bruk, og et treff blir en sang uten akkorder. Svaret er fremmed
// innhold, også når tjenesten er kjent.

/** Adressen søket sendes til. Den står også i nettleservernet (scripts/content-security.mjs). */
export const lyricsAddress = (query: string) => `https://lrclib.net/api/search?${new URLSearchParams({q: query})}`;

/** Gir LRCLIB så mange treff, kan det finnes flere. */
const mostHits = 20;
/** Flere treff enn dette er ikke et svar fra LRCLIB. */
const mostInAnswer = 100;
/** Lengre tittel, artist eller album vises ikke. */
const longestField = 500;

export interface LyricsHit {
  title: string;
  artist: string;
  album: string;
  lyrics: string;
}

/** LRCLIB ber appen vente så mange sekunder før neste søk. */
export class LyricsWait extends Error {
  readonly seconds: number;
  constructor(seconds: number) {
    super(`Vent ${seconds} sekunder.`);
    this.seconds = seconds;
  }
}

/** Navnet appen oppgir til LRCLIB: navn, versjon og adressen til appen, ingenting om den som søker. */
export const lyricsClient = ({sha}: Pick<AppEnvironment, 'sha'>) =>
  `Hobo's Songbook ${sha.slice(0, 7)} (https://geirskoglund.github.io/hobos-songbook/app/)`;

const unsafe = new RegExp(unsafeCharacters, 'gu');
/** Tekst som ikke kan lage tagger i sangfilen. Sangtekstene fra LRCLIB har ingen. */
const withoutTags = (text: string) => text.replaceAll('{', '(').replaceAll('}', ')');
/** Et felt som ikke kan lage egne tagger eller linjer i sangfilen. */
const harmless = (text: string) => withoutTags(text).replace(unsafe, ' ').trim();

/** Et felt som er tekst eller mangler. Alt annet er feil form. */
function field(item: Record<string, unknown>, name: string): string {
  const value = item[name];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error(`Feltet ${name} er ikke tekst.`);
  return value;
}

/** Treffene i svaret fra LRCLIB, og om det kan finnes flere. Kaster når svaret ikke har riktig form. */
export function readLyrics(text: string): {hits: LyricsHit[]; more: boolean} {
  const answer: unknown = JSON.parse(text);
  if (!Array.isArray(answer) || answer.length > mostInAnswer) throw new Error('Svaret er ikke en liste med treff.');
  const hits = new Map<string, LyricsHit>();
  for (const item of answer as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Treffet er ikke et treff.');
    const fields = item as Record<string, unknown>,
      [title, artist, album] = ['trackName', 'artistName', 'albumName'].map(name => harmless(field(fields, name))),
      lyrics = field(fields, 'plainLyrics');
    if (!title || !lyrics.trim() || [title, artist, album].some(value => value.length > longestField)) continue;
    // Samme sang står ofte flere ganger; den første vises.
    const key = `${fold(title)}|${fold(artist)}`;
    if (!hits.has(key)) hits.set(key, {title, artist, album, lyrics});
  }
  return {hits: [...hits.values()], more: answer.length >= mostHits};
}

/**
 * Sangen i treffet, med tittelen og artisten som kommentar under, gjennom samme kontroll som en sang fra registeret.
 * Teksten kan ikke lage tagger, så tittelen er alltid den fra treffet. Filnavnet er tittel og artist. Kaster når
 * teksten ikke kan bli en sang.
 */
export function lyricsSong({title, artist, lyrics}: LyricsHit): Song {
  const head = [`{title: ${title}}`, ...(artist ? [`{comment: ${artist}}`] : []), ''];
  return onlineSong(
    `${[title, artist].filter(Boolean).join(' - ')}.cho`,
    new TextEncoder().encode([...head, withoutTags(lyrics)].join('\n')),
  );
}
