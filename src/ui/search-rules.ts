import {searchError} from './library-rules.ts';
import type {Messages} from './message-rules.ts';
import type {UpdateView} from './update-view.ts';
import {compareSongs} from '../domain/song.ts';
import {firstHits, registerTexts, searchWords, shownHits, type RegisterText} from '../domain/song-search.ts';
import {sourceLabel} from '../domain/song-sources.ts';
import type {Song} from '../core/song.ts';
import type {RegisterEntry} from '../domain/song-register.ts';

// Reglene for søkesiden (#313), uten side og nettleser. Siden er search.ts.

export type Hit = {song: Song; inText: boolean};

/** Treff i tittelen først, så de bare i teksten; begge i listenes rekkefølge. */
export const sortHits = (hits: Hit[]) =>
  hits.sort((a, b) => Number(a.inText) - Number(b.inText) || compareSongs(a.song, b.song));

/**
 * Radene som vises, antallet treff i alt, hvor mange som gjenstår, og grensen etter neste trykk på Vis flere. Sangene i
 * `first` står øverst og kommer i tillegg til grensen, så de andre treffene står som før (#316).
 */
export function hitRows<Status>(
  hits: Hit[],
  limit: number,
  parts: {
    book: (id: string) => string | undefined;
    details: (song: Song) => string[];
    statuses: (song: Song) => Status[];
  },
  first: readonly string[] = [],
) {
  const top = first.flatMap(id => hits.filter(({song}) => song.id === id)),
    others = hits.filter(({song}) => !first.includes(song.id)),
    {count, left, next} = shownHits(others.length, limit);
  const rows = [...top, ...others.slice(0, count)].map(({song, inText}) => ({
    id: song.id,
    title: song.title,
    details: [parts.book(song.songbookId) ?? '', ...parts.details(song), ...(inText ? ['Treff i teksten'] : [])],
    statuses: parts.statuses(song),
  }));
  return {total: hits.length, rows, left, next};
}

/** Som `hitRows`, for treffene på nettet (#315): artisten under tittelen, og samlingen som merke. */
export function onlineRows(hits: RegisterEntry[], limit: number) {
  const {count, left, next} = shownHits(hits.length, limit);
  const rows = hits
    .slice(0, count)
    .map(({title, artist, source, url}) => ({id: url, title, details: [artist], source: sourceLabel(source)}));
  return {total: hits.length, rows, left, next};
}

/** Gruppene av treff: sangene i appen, sangene på nettet og sangtekstene på nettet (#317). */
export type HitGroup = 'own' | 'online' | 'lyrics';
const first = (): Record<HitGroup, number> => ({own: firstHits, online: firstHits, lyrics: firstHits});

/** Teksten ved overskriften og i gruppen for treffene i Mine sangbøker og Sanger på nettet. */
export const counted = <Row>({total, ...shown}: {total: number; rows: Row[]; left: number; next: number}) => ({
  ...shown,
  detail: `(${total})`,
  notes: total ? [] : ['Ingen treff'],
});

/** Det det søkes etter, og hvor mange treff brukeren har bedt om å se i hver gruppe. */
export function searchQuery() {
  let words: string[] = [],
    typed = '',
    /** Sangene importert fra dette søket, den nyeste først (#316). En annen tekst i feltet gir en ny liste. */
    imported: string[] = [],
    limits = first();
  return {
    get words() {
      return words;
    },
    limit: (group: HitGroup) => limits[group],
    /** Andre ord er et nytt søk, og viser de første treffene. */
    type(text: string) {
      const next = searchWords(text);
      if (text !== typed) imported = [];
      typed = text;
      if (next.join(' ') !== words.join(' ')) limits = first();
      words = next;
    },
    /** Sangene som står øverst i Mine sangbøker. */
    get imported() {
      return imported as readonly string[];
    },
    /** Setter en sang øverst når den er importert, hvis søket fortsatt er det samme. */
    importing() {
      const search = imported;
      return (id: string) => {
        if (imported === search) imported.unshift(id);
      };
    },
    showUpTo(group: HitGroup, next: number) {
      limits[group] = next;
    },
    /** Treffene fra LRCLIB er fjernet, eller et nytt søk er sendt: gruppen viser de første igjen (#317). */
    firstLyrics() {
      limits.lyrics = firstHits;
    },
    /** Søket slik det beholdes når appen lastes på nytt. */
    view: (text: string): UpdateView['search'] =>
      text
        ? {query: text, shown: limits.own, shownOnline: limits.online, ...(imported.length ? {imported} : {})}
        : undefined,
    restore({query, shown, shownOnline = firstHits, imported: songs = []}: NonNullable<UpdateView['search']>) {
      words = searchWords(query);
      typed = query;
      imported = [...songs];
      // Treffene fra LRCLIB er ikke med etter en oppdatering.
      limits = {...first(), own: shown, online: shownOnline};
    },
  };
}

/**
 * Kalles ved hver endring av layouten, og kjører `run` én gang hver gang siden kommer på skjermen, uansett veien dit.
 * Det skjer når resten av sideskiftet er gjort.
 */
export function pageShown(shown: () => boolean, run: () => void) {
  let was = false;
  return () => {
    const now = shown();
    if (now && !was) queueMicrotask(run);
    was = now;
  };
}

/** Registeret over sanger på nettet (#315). Det leses én gang; et som ikke kunne leses, prøves igjen neste gang. */
export function registerReader(load: () => Promise<RegisterEntry[]>, finished: () => void) {
  let texts: RegisterText[] | undefined, failure: unknown, reading: Promise<void> | undefined;
  async function read() {
    failure = undefined;
    try {
      texts = registerTexts(await load());
    } catch (error) {
      failure = error;
      reading = undefined;
    }
    finished();
  }
  return {
    /** Ferdig når registeret er lest eller ikke kunne leses. */
    read: () => (reading ??= read()),
    texts: () => texts,
    failure: () => failure,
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
    /** Hvorfor registeret over sanger på nettet ikke kunne leses (#315). */
    register: () => unknown;
    updateNow: () => void;
  },
) {
  let failure: ReturnType<Messages['begin']> | undefined,
    /** Årsaken brukeren har fått melding om. Hver lesing som mislykkes, har sin egen. */
    told: unknown;
  return {
    /** `asked`: brukeren trengte sangene på en annen side, og får vite det hver gang (#316). */
    tell(asked = false) {
      const cause = library.failed() ? library.cause() : library.register();
      if (!library.failed() && cause === undefined) {
        failure?.end();
        failure = told = undefined;
      } else if (asked || (library.shown() && !library.reading() && cause !== told)) {
        told = cause;
        const {text, button} = searchError(told);
        failure = messages.begin('search-songs');
        failure.error(text, button ? {label: button, run: library.updateNow} : undefined);
      }
    },
  };
}
