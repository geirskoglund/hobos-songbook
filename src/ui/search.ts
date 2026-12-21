import {actionButton, textInput} from './controls.ts';
import {byId, element} from './dom.ts';
import {currentPage, readingTop} from './layout.ts';
import {searchError} from './library-rules.ts';
import {listRow} from './list-controls.ts';
import {shortTurns, shownFrame} from './turns.ts';
import {listReturn, type UpdateView} from './update-view.ts';
import {compareSongs} from '../domain/song.ts';
import {rowStatuses} from '../domain/song-details.ts';
import {firstHits, searchWords, shownHits, songMatch, songText, type SongText} from '../domain/song-search.ts';
import type {Song} from '../core/song.ts';
import type {Messages} from './messages.ts';
import type {SongLibrary} from './song-library.ts';

/**
 * Søkesiden (#313): treff i alle sangene i biblioteket, uansett sangbokfilteret. Søketeksten og det som er
 * vist med Vis flere, står til brukeren søker på noe annet, også mens en sang er åpnet fra et treff.
 */
export function searchPage(
  library: SongLibrary,
  messages: Messages,
  options: {
    /** Sangen åpnes fra treffet; `from` er søket Tilbake går til. */
    open: (song: Song, from: UpdateView) => void;
    published: (id: string) => boolean;
    /** Oppdaterer appen uten egne meldinger. */
    updateNow: () => void;
  },
) {
  const field = textInput('search-field', '', 'Søk etter tittel, artist eller tekst'),
    form = element('form'),
    hint = element('p', undefined, 'empty-library'),
    results = element('div');
  field.type = 'search';
  field.placeholder = 'Tittel, artist eller tekst';
  form.id = 'search-form';
  form.setAttribute('role', 'search');
  form.append(field);
  hint.id = 'search-hint';
  hint.textContent = 'Skriv minst to tegn for å søke i sangbøkene dine.';
  hint.setAttribute('role', 'status');
  results.id = 'search-results';
  byId('search').append(form, hint, results);

  /** Sangene gjort klare for søk. En sang gjøres bare klar på nytt når den er endret. */
  const texts = new Map<string, {original: string; title: string; text: SongText}>();
  function textOf({id, original, title}: Song) {
    const known = texts.get(id);
    if (known?.original === original && known.title === title) return known.text;
    const text = songText({original, title});
    texts.set(id, {original, title, text});
    return text;
  }

  type Hit = {song: Song; inText: boolean};
  let words: string[] = [],
    limit = firstHits,
    hits: Hit[] = [],
    /** Det treffene viser nå; de tegnes bare på nytt når det er endret. */
    drawn = '',
    /** Nummeret på siste søk; et eldre som ikke er ferdig, gir seg. */
    searching = 0,
    finished = Promise.resolve();

  function search() {
    const next = searchWords(field.value);
    if (next.join(' ') !== words.join(' ')) limit = firstHits;
    words = next;
    hint.hidden = words.length > 0;
    if (!hint.hidden) {
      results.replaceChildren();
      drawn = '';
    }
    finished = find(++searching);
  }
  /**
   * Bokstaven brukeren skrev, vises før det søkes, og et langt søk deles i korte økter, så skrivingen aldri
   * venter. Uten søkeord blir sangene bare gjort klare til neste søk.
   */
  async function find(turn: number) {
    await shownFrame();
    // Er biblioteket ikke lest ennå, søkes det når det er lest.
    if (turn !== searching || (!library.setlists() && !library.readError())) return;
    const turns = shortTurns(),
      songs = library.songs(),
      found: Hit[] = [];
    for (const song of songs) {
      const match = songMatch(words, textOf(song));
      if (match) found.push({song, inText: match === 'text'});
      if (!turns.over()) continue;
      await turns.next();
      if (turn !== searching) return;
    }
    if (texts.size > songs.length) {
      const ids = new Set(songs.map(song => song.id));
      for (const id of texts.keys()) if (!ids.has(id)) texts.delete(id);
    }
    if (!words.length) return;
    hits = found.sort((a, b) => Number(a.inText) - Number(b.inText) || compareSongs(a.song, b.song));
    draw();
  }

  function draw() {
    const {count, left, next} = shownHits(hits.length, limit),
      books = new Map(library.localBooks().map(book => [book.id, book.name])),
      shown = hits.slice(0, count).map(({song, inText}) => ({
        id: song.id,
        title: song.title,
        details: [books.get(song.songbookId) ?? '', ...library.details(song), ...(inText ? ['Treff i teksten'] : [])],
        statuses: rowStatuses(song, options.published(song.id)),
      })),
      now = JSON.stringify([hits.length, shown]);
    if (now === drawn) return;
    drawn = now;
    const focused = results.contains(document.activeElement) ? document.activeElement!.id : '';
    const heading = element('h2', 'Mine sangbøker ', 'hits-heading');
    heading.append(element('span', `(${hits.length})`));
    results.replaceChildren(heading);
    if (!shown.length) {
      results.append(element('p', 'Ingen treff', 'hits-none'));
      return;
    }
    const list = element('ul', undefined, 'song-list');
    for (const {id, ...hit} of shown) {
      const {row, main} = listRow({...hit, choose: () => open(id, main)});
      main.id = `search-hit-${id}`;
      main.dataset.songId = id;
      list.append(row);
    }
    results.append(list);
    if (left) {
      const more = actionButton(`Vis flere (${left})`, () => {
        limit = next;
        draw();
        results.querySelectorAll<HTMLElement>('.row-choice')[count]?.focus({preventScroll: true});
      });
      more.id = 'search-more';
      results.append(more);
    }
    if (focused) document.getElementById(focused)?.focus({preventScroll: true});
  }
  /** Tilbake fra sangen går til søket med treffet der det sto da brukeren trykket på det. */
  function open(id: string, row: HTMLElement) {
    const song = library.find(id);
    if (!song) return;
    const view = listReturn(row.id),
      rows = [...results.querySelectorAll('.row-choice')];
    view.anchor = {index: rows.indexOf(row), offset: row.getBoundingClientRect().top - readingTop(), itemId: id};
    options.open(song, view);
  }

  /** Søket på nytt, i sangene slik biblioteket sist ble lest. Ferdig når treffene er tegnet. */
  async function refresh() {
    search();
    for (let seen; seen !== finished;) await (seen = finished);
  }
  /** Feilen i meldingsboksen når sangene ikke kan leses. Den kommer på søkesiden, og forsvinner når de er lest. */
  let failure: ReturnType<Messages['begin']> | undefined,
    /** Årsaken brukeren har fått melding om. Hver lesing som mislykkes, har sin egen. */
    told: unknown;
  function tell() {
    if (!library.readError()) {
      failure?.end();
      failure = told = undefined;
    } else if (currentPage() === 'search' && !library.reading() && library.readCause() !== told) {
      told = library.readCause();
      const {text, button} = searchError(told);
      failure = messages.begin('search-songs');
      failure.error(text, button ? {label: button, run: options.updateNow} : undefined);
    }
  }
  /** Sangene eller merkene på dem er endret; vises søket ikke, søkes det når brukeren kommer dit. */
  function changed() {
    if (currentPage() === 'search') search();
  }
  field.addEventListener('input', search);
  form.addEventListener('submit', event => {
    event.preventDefault();
    // Lukker skjermtastaturet, så treffene synes. Med mus og tastatur beholder feltet markøren.
    if (matchMedia('(pointer: coarse)').matches) field.blur();
  });
  search();
  return {
    refresh,
    changed,
    /** Biblioteket er lest eller kunne ikke leses, eller brukeren er kommet tilbake til søket. */
    update() {
      tell();
      changed();
    },
    /** Søk er valgt i menyen: feltet er tomt og klart til å skrive i. */
    start() {
      field.value = '';
      search();
      field.focus({preventScroll: true});
    },
    /** Søket slik det beholdes når appen lastes på nytt. */
    view: (): UpdateView['search'] => (field.value ? {query: field.value, shown: limit} : undefined),
    async restore({query, shown}: NonNullable<UpdateView['search']>) {
      field.value = query;
      words = searchWords(query);
      limit = shown;
      await refresh();
    },
  };
}
