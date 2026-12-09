import {byId} from './dom.ts';
import {contextMenu, floatingAction, listRow, songbookFilter} from './list-controls.ts';
import {parseChordPro} from '../domain/chordpro.ts';
import {gripKey} from '../domain/personal.ts';
import {MissingSongbookError, suggestedSongbook, type Songbook} from '../domain/songbook.ts';
import type {Song, SongPersonal} from '../core/song.ts';
import type {Setlist} from '../domain/setlist.ts';
import {readSongbookFilter, saveSongbookFilter} from '../storage/songbook-filter.ts';
import type {LibrarySnapshot, songStorage} from '../storage/songs.ts';

export type SongLibrary = ReturnType<typeof startSongLibrary>;

/**
 * Sanglisten med sangbokfilteret (D10) og Legg til sang. Eier filene, sanger og setlister, sangbøkene
 * og filtervalget slik de sist ble lest fra lageret, og sangboken brukeren sist lagret i. Sanger og
 * setlister leses på nytt sammen, også etter en henting (#180).
 */
export function startSongLibrary(
  storage: ReturnType<typeof songStorage>,
  options: {
    cachedPublication: () => Promise<{books: Songbook[]} | undefined>;
    accepted: (snapshot: LibrarySnapshot) => void;
    /** Sangene som er lest på nytt, eller sangen som er lagret eller lagt til. */
    songsChanged: (songs: readonly Song[]) => void;
    /** Setlistene er lest på nytt, eller en setliste er lagret eller slettet. */
    setlistsChanged: () => void;
    filterChanged: () => void;
    open: (song: Song) => void;
    importing: () => boolean;
    add: (action: 'create' | 'import') => void;
    reload: () => void;
    /** Bokvalget D10 med forslaget som startverdi. */
    chooseTarget: (
      title: string,
      opener: HTMLElement,
      initial: string | null,
      accepted: (id: string) => void,
      cancelled?: () => void,
    ) => void;
  },
) {
  const list = byId('song-list'),
    status = byId('library-status'),
    filterStatus = byId('filter-status');
  const retry = byId<HTMLButtonElement>('retry-storage');
  let songs: Song[] = [],
    songbooks: Songbook[] = [],
    listPersonal = new Map<string, Pick<SongPersonal, 'songId' | 'capo' | 'tuning'>>();
  /** Setlistene slik de sist ble lest, og feilen når lesingen av dem mislyktes. */
  let setlists: Setlist[] | undefined, setlistsError: string | undefined;
  /** En lesing av biblioteket pågår. */
  let reading = false;
  let selectedBook: string | null = null,
    ready = false,
    readGeneration = 0;
  /** En publisert sangbok som er valgt i filteret uten å ligge lokalt. */
  let remoteFilterBook: Songbook | undefined;
  let lastUsedBook: string | null = null;
  const filterBooks = () => (remoteFilterBook ? [...songbooks, remoteFilterBook] : songbooks);
  try {
    selectedBook = readSongbookFilter(__APP_ENV__.namespace);
  } catch {
    filterStatus.textContent = 'Sangbokvalget kunne ikke hentes. Viser alle sanger.';
  }
  const libraryFilter = songbookFilter('songbook-filter', 'library', filterBooks, () => selectedBook, selectFilter);
  const filter = libraryFilter.button;
  filter.disabled = true;
  const add = floatingAction('Legg til sang', () => {
    contextMenu(add, [
      {name: 'Opprett', icon: 'ny', run: () => options.add('create')},
      {name: 'Importer', icon: 'importer', run: () => options.add('import')},
    ]);
  });
  add.id = 'add-song';
  add.disabled = true;
  add.setAttribute('aria-haspopup', 'menu');
  add.setAttribute('aria-expanded', 'false');
  byId('library').append(add);
  retry.addEventListener('click', () => options.reload());

  function selectFilter(id: string | null, book?: Songbook) {
    selectedBook = id;
    const known = book ?? remoteFilterBook;
    remoteFilterBook = known?.id === id && !songbooks.some(local => local.id === id) ? known : undefined;
    try {
      saveSongbookFilter(__APP_ENV__.namespace, id);
      filterStatus.textContent = '';
    } catch {
      filterStatus.textContent = 'Filteret er endret, men sangbokvalget kunne ikke lagres til neste oppstart.';
    }
    draw();
    options.filterChanged();
  }
  function accept(snapshot: LibrarySnapshot) {
    songs = snapshot.songs;
    songbooks = snapshot.songbooks;
    listPersonal = new Map(snapshot.personal.map(state => [state.songId, state]));
    if (songbooks.some(book => book.id === selectedBook)) remoteFilterBook = undefined;
    else if (selectedBook && !remoteFilterBook) selectFilter(null);
    options.accepted(snapshot);
    options.songsChanged(songs);
    draw();
  }
  function draw() {
    list.replaceChildren();
    status.dataset.error = 'false';
    const bookName = filterBooks().find(book => book.id === selectedBook)?.name ?? 'Alle';
    libraryFilter.render();
    songs.sort(
      (a, b) => a.title.localeCompare(b.title, 'nb') || a.origin.importedAt.localeCompare(b.origin.importedAt),
    );
    const visible = songs.filter(song => selectedBook === null || song.songbookId === selectedBook);
    for (const song of visible) {
      const {row, main} = listRow({
        title: song.title,
        details: songDetails(song, listPersonal.get(song.id)),
        choose: () => options.open(song),
      });
      main.dataset.songId = song.id;
      main.disabled = options.importing();
      list.append(row);
    }
    status.textContent = visible.length
      ? ''
      : songs.length
        ? `Ingen sanger i ${bookName}. Velg en annen sangbok, eller bruk Legg til sang for å opprette eller importere en sang.`
        : 'Ingen sanger ennå. Bruk Legg til sang for å opprette eller importere din første sang.';
    status.classList.toggle('empty-library', !visible.length);
  }
  /**
   * Leser biblioteket på nytt, sanger og setlister sammen. Et eldre svar som kommer etter et nyere,
   * forkastes. Setlistene leses for seg, så en feil i dem lar sanglisten stå, og omvendt.
   */
  async function refresh(): Promise<boolean> {
    const generation = ++readGeneration;
    retry.hidden = true;
    reading = true;
    setlistsError = undefined;
    options.setlistsChanged();
    // Setlistene leses når lageret kan åpnes; en blokkert oppgradering venter ellers på dem.
    const [read] = await Promise.allSettled([storage.library()]),
      [lists] = read.status === 'fulfilled' ? await Promise.allSettled([storage.setlists()]) : [read];
    if (generation !== readGeneration) return false;
    reading = false;
    setlists = lists.status === 'fulfilled' ? lists.value : undefined;
    setlistsError =
      lists.status === 'rejected'
        ? lists.reason instanceof Error
          ? lists.reason.message
          : 'Kunne ikke lese setlistene. Prøv igjen.'
        : undefined;
    try {
      if (read.status === 'rejected') throw read.reason;
      const snapshot = read.value;
      const bookId = selectedBook;
      if (
        bookId &&
        !remoteFilterBook &&
        !songbooks.some(book => book.id === bookId) &&
        !snapshot.songbooks.some(book => book.id === bookId)
      ) {
        const cached = await options.cachedPublication().catch(() => undefined);
        if (generation !== readGeneration) return false;
        if (bookId === selectedBook) remoteFilterBook = cached?.books.find(book => book.id === bookId);
      }
      accept(snapshot);
      ready = true;
      filter.disabled = false;
      add.disabled = options.importing();
      draw();
      options.setlistsChanged();
      return true;
    } catch (error) {
      if (generation !== readGeneration) return false;
      options.setlistsChanged();
      ready = false;
      filter.disabled = add.disabled = true;
      list.replaceChildren();
      status.classList.remove('empty-library');
      status.textContent = error instanceof Error ? error.message : 'Kunne ikke åpne sanglageret.';
      retry.hidden = false;
      return false;
    }
  }
  const suggested = () => suggestedSongbook(songbooks, lastUsedBook, selectedBook);
  /** Husker sangboken brukeren sist lagret i, og viser den i filteret. */
  function useBook(id: string) {
    lastUsedBook = id;
    selectFilter(id);
  }
  /** Bokvalget for en ny sang eller setliste, med sangboken D23 foreslår (#180). */
  function chooseBook(title: string, opener: HTMLElement, accepted: (id: string) => void, cancelled?: () => void) {
    options.chooseTarget(title, opener, suggested(), accepted, cancelled);
  }
  /**
   * Lagrer en ny sang eller setliste i sangboken brukeren valgte, og husker boken. Er boken slettet i
   * mellomtiden, åpnes bokvalget igjen med forslaget, og lagringen prøves i boken brukeren velger.
   * Svarer null når brukeren avbryter, og kaster feilen fra lagringen når sangbøkene ikke kan leses.
   * Felles for sanger og setlister (#180).
   */
  async function saveInBook<T>(
    songbookId: string,
    opener: () => HTMLElement,
    save: (songbookId: string) => Promise<T>,
  ): Promise<T | null> {
    for (;;) {
      try {
        const saved = await save(songbookId);
        useBook(songbookId);
        return saved;
      } catch (cause) {
        if (!(cause instanceof MissingSongbookError) || !(await refresh())) throw cause;
        const chosen = await new Promise<string | null>(resolve =>
          chooseBook('Velg sangbok', opener(), resolve, () => resolve(null)),
        );
        if (!chosen) return null;
        songbookId = chosen;
      }
    }
  }
  return {
    filterButton: filter,
    addButton: add,
    books: filterBooks,
    selected: () => selectedBook,
    select: selectFilter,
    accept,
    draw,
    refresh,
    find: (id: string) => songs.find(song => song.id === id),
    /** Undertekst på sangraden, som i Sanger; brukes også av setlisten (#119 F08). */
    details: (song: Song) => songDetails(song, listPersonal.get(song.id)),
    /** Alle lokale sanger og sangbøker, uansett filter. */
    songs: () => songs as readonly Song[],
    localBooks: () => songbooks as readonly Songbook[],
    chooseBook,
    saveInBook,
    /** Setlistene slik de sist ble lest; ingen når lesingen mislyktes eller ikke er gjort. */
    setlists: () => setlists as readonly Setlist[] | undefined,
    /** Feilen fra siste lesing av setlistene. */
    setlistsError: () => setlistsError,
    /** En lesing av biblioteket pågår. */
    reading: () => reading,
    /** En setliste er lagret, ny eller endret. */
    setlistSaved(setlist: Setlist) {
      if (!setlists) return;
      setlists = [...setlists.filter(known => known.id !== setlist.id), setlist];
      options.setlistsChanged();
    },
    setlistDeleted(id: string) {
      if (!setlists) return;
      setlists = setlists.filter(known => known.id !== id);
      options.setlistsChanged();
    },
    saved(song: Song, personal: SongPersonal) {
      const index = songs.findIndex(known => known.id === song.id);
      if (index < 0) songs.push(song);
      else songs[index] = song;
      listPersonal.set(song.id, personal);
      options.songsChanged([song]);
      draw();
    },
    added(song: Song) {
      songs.push(song);
      options.songsChanged([song]);
      draw();
    },
    /** Publiseringssiden har lest sangbøkene på nytt. */
    publicationRefreshed(books: Songbook[]) {
      if (!remoteFilterBook) return;
      const selected = books.find(book => book.id === selectedBook);
      if (selected) remoteFilterBook = selected;
      else selectFilter(null);
    },
    /** Dropbox-kontoen er byttet, så en publisert sangbok i filteret gjelder ikke lenger. */
    forgetRemoteFilter() {
      if (remoteFilterBook) selectFilter(null);
    },
    lockImport(importing: boolean) {
      add.disabled = importing || !ready;
      for (const row of list.querySelectorAll<HTMLButtonElement>('[data-song-id]')) row.disabled = importing;
    },
    message(text: string, error = false) {
      status.classList.remove('empty-library');
      status.textContent = text;
      status.dataset.error = String(error);
    },
    failed(text: string) {
      status.textContent = text;
      retry.hidden = false;
    },
    hideRetry() {
      retry.hidden = true;
    },
  };
}

/**
 * Sangradens undertekst: faktisk toneart, takt, personlig capo med grepstoneart og alternativ
 * stemming. Capo 0 og standard stemming vises ikke.
 */
function songDetails(song: Song, personal: Pick<SongPersonal, 'capo' | 'tuning'> | undefined) {
  const parsed = parseChordPro(song.original, song.title);
  const details = [...(parsed.key ? [parsed.key] : []), parsed.time];
  if (personal?.capo) {
    const key = gripKey(parsed.key, personal.capo);
    details.push(`Capo ${personal.capo}${key ? `: ${key}` : ''}`);
  }
  if (personal?.tuning) details.push(`Stemming: ${personal.tuning}`);
  return details;
}
