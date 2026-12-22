import {actionButton, primaryButton, textInput} from './controls.ts';
import {byId, element} from './dom.ts';
import {currentPage, readingTop} from './layout.ts';
import {listRow, type RowOptions} from './list-controls.ts';
import {lyricsSearch, lyricsView} from './lyrics-rules.ts';
import {lyricsPreview, registerPreview, type PreviewEntry} from './preview.ts';
import {
  counted,
  hitRows,
  onlineRows,
  pageShown,
  registerReader,
  searchFailure,
  searchQuery,
  sortHits,
  type Hit,
  type HitGroup,
} from './search-rules.ts';
import {shortTurns, shownFrame} from './turns.ts';
import {listReturn, type UpdateView} from './update-view.ts';
import {fetchLyrics} from '../adapters/lyrics.ts';
import {lyricsClient, type LyricsHit} from '../domain/lyrics.ts';
import {rowStatuses} from '../domain/song-details.ts';
import {loadSongRegister, type RegisterEntry} from '../domain/song-register.ts';
import {registerHits, songMatch, songText, type SongText} from '../domain/song-search.ts';
import type {Song} from '../core/song.ts';
import type {Messages} from './messages.ts';
import type {SongLibrary} from './song-library.ts';

/**
 * Søkesiden (#313, #315, #317): treff i alle sangene i biblioteket, uansett sangbokfilteret, i registeret og hos LRCLIB. Søketeksten og det som er
 * vist med Vis flere, står til brukeren søker på noe annet, også mens en sang er åpnet fra et treff.
 */
export function searchPage(
  library: SongLibrary,
  messages: Messages,
  options: {
    /** Sangen åpnes fra treffet; `from` er søket Tilbake går til. */
    open: (song: Song, from: UpdateView) => void;
    /** Sangen på nettet forhåndsvises, som `open`. */
    preview: (entry: PreviewEntry, from: UpdateView) => void;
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
  const submit = primaryButton('Søk', () => {});
  submit.type = 'submit';
  submit.id = 'search-submit';
  form.append(field, submit);
  hint.id = 'search-hint';
  hint.textContent =
    '«Mine sangbøker» og «Sanger på nettet» søkes mens du skriver.\n«Sangtekster på nettet» søkes først når du trykker Søk eller Enter.';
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

  /** Registeret leses først når brukeren kommer til søket. */
  const register = registerReader(loadSongRegister, () => {
    failure.tell();
    changed();
  });

  const query = searchQuery();
  /** Sangtekstene hos LRCLIB, som bare spørres når brukeren trykker Søk eller Enter (#317). */
  const lyrics = lyricsSearch<LyricsHit>(
    (text, left) => fetchLyrics(text, left, lyricsClient(__APP_ENV__)),
    () => changed(),
    query.firstLyrics,
  );

  let hits: Hit[] = [],
    /** Treffene i registeret; ingen gruppe når det ikke er lest. */
    onlineHits: RegisterEntry[] | undefined,
    /** Det treffene viser nå; de tegnes bare på nytt når det er endret. */
    drawn = '',
    /** Nummeret på siste søk; et eldre som ikke er ferdig, gir seg. */
    searching = 0,
    finished = Promise.resolve();

  function search() {
    query.type(field.value);
    lyrics.type(field.value);
    hint.hidden = query.words.length > 0;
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
      const match = songMatch(query.words, textOf(song));
      if (match || query.imported.includes(song.id)) found.push({song, inText: match === 'text'});
      if (!turns.over()) continue;
      await turns.next();
      if (turn !== searching) return;
    }
    if (texts.size > songs.length) {
      const ids = new Set(songs.map(song => song.id));
      for (const id of texts.keys()) if (!ids.has(id)) texts.delete(id);
    }
    if (!query.words.length) return;
    hits = sortHits(found);
    const online = register.texts();
    onlineHits = online && registerHits(query.words, online);
    draw();
  }

  function draw() {
    const books = new Map(library.localBooks().map(book => [book.id, book.name])),
      own = hitRows(
        hits,
        query.limit('own'),
        {
          book: id => books.get(id),
          details: library.searchDetails,
          statuses: song => rowStatuses(song, options.published(song.id)),
        },
        query.imported,
      ),
      online = onlineHits && onlineRows(onlineHits, query.limit('online')),
      lyricsHits = lyricsView(lyrics.state(), query.limit('lyrics')),
      now = JSON.stringify([own, online, lyricsHits]);
    if (now === drawn) return;
    drawn = now;
    const focused = results.contains(document.activeElement) ? document.activeElement!.id : '';
    results.replaceChildren(group('own', 'Mine sangbøker', counted(own), openOwn));
    if (online) results.append(group('online', 'Sanger på nettet', counted(online), openOnline));
    results.append(group('lyrics', 'Sangtekster på nettet', lyricsHits, openLyrics));
    if (focused) document.getElementById(focused)?.focus({preventScroll: true});
  }
  /** Overskriften med antallet, radene, Vis flere og tekstene for en gruppe treff. */
  function group(
    name: HitGroup,
    title: string,
    {
      detail,
      rows,
      left,
      next,
      notes,
    }: {
      detail: string;
      rows: (Pick<RowOptions, 'title' | 'details' | 'statuses' | 'source'> & {id: string})[];
      left: number;
      next: number;
      notes: string[];
    },
    open: (id: string, row: HTMLElement) => void,
  ) {
    const section = element('section'),
      heading = element('h2', `${title} `, 'hits-heading');
    section.id = `search-${name}`;
    if (detail) heading.append(element('span', detail));
    section.append(heading);
    const after = notes.map(note => element('p', note, 'hits-none'));
    if (!rows.length) {
      section.append(...after);
      return section;
    }
    const list = element('ul', undefined, 'song-list');
    for (const {id, ...hit} of rows) {
      const {row, main} = listRow({...hit, choose: () => open(id, main)});
      main.id = `search-hit-${id}`;
      main.dataset[name === 'own' ? 'songId' : 'address'] = id;
      list.append(row);
    }
    section.append(list);
    if (left) {
      const more = actionButton(`Vis flere (${left})`, () => {
        query.showUpTo(name, next);
        draw();
        byId(section.id).querySelectorAll<HTMLElement>('.row-choice')[rows.length]?.focus({preventScroll: true});
      });
      more.id = `search-more-${name}`;
      more.classList.add('hits-more');
      section.append(more);
    }
    section.append(...after);
    return section;
  }
  /** Tilbake går til søket med treffet der det sto da brukeren trykket på det. */
  function viewAt(id: string, row: HTMLElement) {
    const view = listReturn(row.id),
      rows = [...results.querySelectorAll('.row-choice')];
    view.anchor = {index: rows.indexOf(row), offset: row.getBoundingClientRect().top - readingTop(), itemId: id};
    return view;
  }
  function openOwn(id: string, row: HTMLElement) {
    const song = library.find(id);
    if (song) options.open(song, viewAt(id, row));
  }
  function openOnline(url: string, row: HTMLElement) {
    const entry = onlineHits?.find(hit => hit.url === url);
    if (entry) options.preview(registerPreview(entry), viewAt(url, row));
  }
  function openLyrics(id: string, row: HTMLElement) {
    const state = lyrics.state(),
      hit = state?.status === 'done' ? state.hits[Number(id.replace('lyrics-', ''))] : undefined;
    if (hit) options.preview(lyricsPreview(hit), viewAt(id, row));
  }

  /** Søket på nytt, i sangene slik biblioteket sist ble lest. Ferdig når treffene er tegnet. */
  async function refresh() {
    search();
    for (let seen; seen !== finished;) await (seen = finished);
  }
  const failure = searchFailure(messages, {
    shown: () => currentPage() === 'search',
    reading: library.reading,
    failed: () => Boolean(library.readError()),
    cause: library.readCause,
    register: register.failure,
    updateNow: options.updateNow,
  });
  /** Sangene eller merkene på dem er endret; vises søket ikke, søkes det når brukeren kommer dit. */
  function changed() {
    if (currentPage() === 'search') search();
  }
  function update() {
    failure.tell();
    changed();
  }
  // Alle veier til søket ender i showPage, som melder ny layout.
  document.addEventListener(
    'app-layout',
    pageShown(
      () => currentPage() === 'search',
      () => {
        void register.read();
        update();
      },
    ),
  );
  field.addEventListener('input', search);
  form.addEventListener('submit', event => {
    event.preventDefault();
    // Lukker skjermtastaturet, så treffene synes. Med mus og tastatur beholder feltet markøren, også etter et klikk på Søk.
    if (matchMedia('(pointer: coarse)').matches) field.blur();
    else field.focus({preventScroll: true});
    search();
    lyrics.ask(query.words, field.value);
  });
  search();
  return {
    refresh,
    changed,
    /** Biblioteket er lest eller kunne ikke leses. */
    update,
    /** Sangene trengs på en annen side og kan ikke leses. */
    unreadable: () => failure.tell(true),
    /** En import fra søket begynner; svaret kalles med sangen, som da står øverst til søket endres (#316). */
    importing() {
      const add = query.importing();
      return (song: Song) => {
        add(song.id);
        changed();
      };
    },
    /** Søk er valgt i menyen: feltet er tomt og klart til å skrive i. */
    start() {
      field.value = '';
      search();
      // Vises siden allerede, prøves et register som ikke kunne leses, igjen her.
      void register.read();
      field.focus({preventScroll: true});
    },
    /** Søket slik det beholdes når appen lastes på nytt. */
    view: () => query.view(field.value),
    async restore(view: NonNullable<UpdateView['search']>) {
      field.value = view.query;
      query.restore(view);
      await register.read();
      await refresh();
    },
  };
}
