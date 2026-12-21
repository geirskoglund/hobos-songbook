import {searchError} from './library-rules.ts';
import type {Messages} from './message-rules.ts';
import type {UpdateView} from './update-view.ts';
import {compareSongs} from '../domain/song.ts';
import {firstHits, searchWords, shownHits} from '../domain/song-search.ts';
import type {Song} from '../core/song.ts';

// Reglene for søkesiden (#313), uten side og nettleser. Siden er search.ts.

export type Hit = {song: Song; inText: boolean};

/** Treff i tittelen først, så de bare i teksten; begge i listenes rekkefølge. */
export const sortHits = (hits: Hit[]) =>
  hits.sort((a, b) => Number(a.inText) - Number(b.inText) || compareSongs(a.song, b.song));

/** Radene som vises, antallet treff i alt, hvor mange som gjenstår, og grensen etter neste trykk på Vis flere. */
export function hitRows<Status>(
  hits: Hit[],
  limit: number,
  parts: {
    book: (id: string) => string | undefined;
    details: (song: Song) => string[];
    statuses: (song: Song) => Status[];
  },
) {
  const {count, left, next} = shownHits(hits.length, limit);
  const rows = hits.slice(0, count).map(({song, inText}) => ({
    id: song.id,
    title: song.title,
    details: [parts.book(song.songbookId) ?? '', ...parts.details(song), ...(inText ? ['Treff i teksten'] : [])],
    statuses: parts.statuses(song),
  }));
  return {total: hits.length, rows, left, next};
}

/** Det det søkes etter, og hvor mange treff brukeren har bedt om å se. */
export function searchQuery() {
  let words: string[] = [],
    limit = firstHits;
  return {
    get words() {
      return words;
    },
    get limit() {
      return limit;
    },
    /** Andre ord er et nytt søk, og viser de første treffene. */
    type(text: string) {
      const next = searchWords(text);
      if (next.join(' ') !== words.join(' ')) limit = firstHits;
      words = next;
    },
    showUpTo(next: number) {
      limit = next;
    },
    /** Søket slik det beholdes når appen lastes på nytt. */
    view: (text: string): UpdateView['search'] => (text ? {query: text, shown: limit} : undefined),
    restore({query, shown}: NonNullable<UpdateView['search']>) {
      words = searchWords(query);
      limit = shown;
    },
  };
}

/** Feilen i meldingsboksen når sangene ikke kan leses. Den kommer på søkesiden, og forsvinner når de er lest. */
export function searchFailure(
  messages: Pick<Messages, 'begin'>,
  library: {
    /** Søkesiden vises. */
    shown: () => boolean;
    reading: () => boolean;
    failed: () => boolean;
    cause: () => unknown;
    updateNow: () => void;
  },
) {
  let failure: ReturnType<Messages['begin']> | undefined,
    /** Årsaken brukeren har fått melding om. Hver lesing som mislykkes, har sin egen. */
    told: unknown;
  return {
    tell() {
      if (!library.failed()) {
        failure?.end();
        failure = told = undefined;
      } else if (library.shown() && !library.reading() && library.cause() !== told) {
        told = library.cause();
        const {text, button} = searchError(told);
        failure = messages.begin('search-songs');
        failure.error(text, button ? {label: button, run: library.updateNow} : undefined);
      }
    },
  };
}
