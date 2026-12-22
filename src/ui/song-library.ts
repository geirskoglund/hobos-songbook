import {byId} from './dom.ts';
import {alphabetStrip} from './alphabet-strip.ts';
import {listReturn, type UpdateView} from './update-view.ts';
import {contextMenu, floatingAction, listRow, songbookFilter} from './list-controls.ts';
import {rowStatuses, rowTempo, searchDetails, songDetails, songRowDetails} from '../domain/song-details.ts';
import {MissingSongbookError, suggestedSongbook, type Songbook} from '../domain/songbook.ts';
import {compareSongs, importedSong} from '../domain/song.ts';
import {songDownload} from '../domain/download.ts';
import {downloadFile} from './download.ts';
import {shortTurns} from './turns.ts';
import {deleteDialog} from './delete-dialog.ts';
import {confirmCopy, confirmMove} from './dialog.ts';
import type {Messages} from './messages.ts';
import type {TempoPlayer} from './tempo-player.ts';
import {libraryTempo} from './tempo-rules.ts';
import type {OpenFiles} from './open-files.ts';
import {readLibrary, savedFilter, transfer, unreadable} from './library-rules.ts';
import type {Song, SongPersonal} from '../core/song.ts';
import type {Preferences} from '../storage/preferences.ts';
import type {Setlist} from '../domain/setlist.ts';
import {readSongbookFilter, saveSongbookFilter} from '../storage/songbook-filter.ts';
import {byField, type FileField, type LibraryFiles, type LibrarySnapshot, type songStorage} from '../storage/songs.ts';

export type SongLibrary = ReturnType<typeof startSongLibrary>;

/**
 * Sanglisten med sangbokfilteret (D10) og Legg til sang. Eier filene, sanger og setlister, sangbøkene
 * og filtervalget slik de sist ble lest fra lageret, og sangboken brukeren sist lagret i. Sanger og
 * setlister leses på nytt sammen, også etter en henting (#180).
 */
export function startSongLibrary(
  storage: ReturnType<typeof songStorage>,
  messages: Messages,
  options: {
    cachedPublication: () => Promise<{books: Songbook[]} | undefined>;
    accepted: (snapshot: LibrarySnapshot) => void;
    /**
     * Biblioteket er endret: filene som er lest på nytt eller lagret, under filtypens felt, eller ingen
     * når lesingen starter, mislykkes eller en fil er slettet. Felles for sanger og setlister (#180).
     */
    changed: (files: Partial<LibraryFiles>) => void;
    filterChanged: () => void;
    /** Sangen åpnes fra raden; `from` er listen Tilbake går til. */
    open: (song: Song, from: UpdateView) => void;
    importing: () => boolean;
    /** Sangsiden er i ferd med å opprette en sang eller gå ut. */
    blocked: () => boolean;
    add: (action: 'create' | 'import') => void;
    tempoPlayer: TempoPlayer;
    /** #333: hva sangradene viser i Sanger og i setlister. */
    rows: () => Preferences['rows'];
    /** #196: den egne sangen ligger i Shared og Dropbox er tilkoblet. */
    published: (id: string) => boolean;
    /** Bokvalget D10 med forslaget som startverdi; `exclude` kan ikke velges. */
    chooseTarget: (
      title: string,
      opener: HTMLElement,
      initial: string | null,
      accepted: (id: string) => void,
      cancelled?: () => void,
      exclude?: string,
    ) => void;
    /**
     * Den felles økten; Slett og Flytt til sangbok endrer sangen i den, og Kopier til sangbok lagrer kopien
     * i den, som en setliste (#200–#202).
     */
    files: () => OpenFiles;
  },
) {
  const list = byId('song-list'),
    status = byId('library-status');
  /** Filene, hver filtype under sitt felt, slik de sist ble lest eller lagret. */
  let files: LibraryFiles = byField(() => []) as unknown as LibraryFiles,
    songbooks: Songbook[] = [],
    listPersonal = new Map<string, Pick<SongPersonal, 'songId' | 'capo' | 'tuning' | 'tempo'>>();
  /** Hvorfor biblioteket ikke kunne leses. Står til det er lest (#295). */
  let readError: string | undefined;
  /** Årsaken til at det ikke kunne leses. */
  let readCause: unknown;
  /** En lesing av biblioteket pågår. */
  let reading = false;
  let selectedBook: string | null = null,
    ready = false,
    readGeneration = 0,
    /** Den nyeste lesingen. */
    latestRead = Promise.resolve(false),
    /** Antall endringer brukeren har gjort i filene, lagret eller slettet. */
    edits = 0;
  /** En publisert sangbok som er valgt i filteret uten å ligge lokalt. */
  let remoteFilterBook: Songbook | undefined;
  let lastUsedBook: string | null = null;
  const filterBooks = () => (remoteFilterBook ? [...songbooks, remoteFilterBook] : songbooks);
  selectedBook = savedFilter(() => readSongbookFilter(__APP_ENV__.namespace), messages);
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
  const strip = alphabetStrip(byId('library'), id => document.getElementById(`song-row-${id}`)?.closest('li') ?? null);

  function selectFilter(id: string | null, book?: Songbook) {
    selectedBook = id;
    const known = book ?? remoteFilterBook;
    remoteFilterBook = known?.id === id && !songbooks.some(local => local.id === id) ? known : undefined;
    const message = messages.begin('songbook-filter');
    try {
      saveSongbookFilter(__APP_ENV__.namespace, id);
    } catch {
      message.error('Filteret er endret, men sangbokvalget kunne ikke lagres til neste oppstart.');
    }
    draw();
    options.filterChanged();
  }
  function accept(snapshot: LibrarySnapshot) {
    files = byField(field => snapshot[field]) as unknown as LibraryFiles;
    songbooks = snapshot.songbooks;
    listPersonal = new Map(snapshot.personal.map(state => [state.songId, state]));
    if (songbooks.some(book => book.id === selectedBook)) remoteFilterBook = undefined;
    else if (selectedBook && !remoteFilterBook) selectFilter(null);
    options.accepted(snapshot);
    options.changed(files);
    draw();
  }
  /** Radene i listen, slik hver av dem sist ble tegnet. */
  const drawn = new Map<string, {song: Song; shown: string; row: HTMLLIElement; main: HTMLButtonElement}>();
  /** Raden til sangen. Den tegnes bare på nytt når det den viser, er endret (#282). */
  function rowOf(song: Song, personal: Parameters<typeof searchDetails>[1]) {
    const choices = options.rows().library,
      book = choices.book ? songbooks.find(known => known.id === song.songbookId)?.name : undefined,
      details = songRowDetails(songDetails(song, personal, choices), selectedBook, book),
      statuses = rowStatuses(song, options.published(song.id)),
      tempo = rowTempo(song, personal, choices),
      shown = JSON.stringify([song.title, details, statuses, tempo]),
      known = drawn.get(song.id);
    if (known?.shown === shown) {
      known.song = song;
      known.main.disabled = options.importing();
      return known.row;
    }
    const {row, main} = listRow({
      title: song.title,
      details,
      choose: () => options.open(entry.song, listReturn(main.id)),
      statuses,
      player: tempo ? options.tempoPlayer.row('library', song.id, tempo) : undefined,
      // #200–#202, #206: en egen sang har radmeny med Last ned, Flytt til sangbok, Kopier til sangbok og
      // Slett; en importert har Last ned og Kopier til sangbok.
      menu: (opener: HTMLButtonElement) => openMenu(opener, entry.song),
    });
    const entry = {song, shown, row, main};
    main.id = `song-row-${song.id}`;
    main.dataset.songId = song.id;
    main.disabled = options.importing();
    known?.row.replaceWith(row);
    drawn.set(song.id, entry);
    return row;
  }
  /** Setter radene inn i listen i rekkefølge; de som alt står riktig, røres ikke. */
  function place(rows: HTMLLIElement[]) {
    let next = list.firstElementChild;
    for (const row of rows)
      if (row === next) next = next.nextElementSibling;
      else list.insertBefore(row, next);
  }
  /** Sangene i valgt sangbok, i listens rekkefølge. */
  const listedSongs = (songs: Song[]) =>
    songs.sort(compareSongs).filter(song => selectedBook === null || song.songbookId === selectedBook);
  /** Tempoet som spilles av fra raden i Sanger; 0 uten avspiller. */
  const tempoOf = (song: Song) => rowTempo(song, listPersonal.get(song.id), options.rows().library);
  /** Nummeret på siste tegning; en eldre som ikke er ferdig, gir seg. */
  let drawing = 0,
    filled: Promise<void> = Promise.resolve();
  /**
   * Viser sangene slik de er nå. Radene som alt er tegnet, og radene til `first`, sangene brukeren nettopp
   * endret, er på plass med en gang. Resten tegnes noen om gangen, så skjermen svarer også når en synk har
   * hentet mange sanger (#282).
   */
  function draw(first: readonly Song[] = []) {
    const visible = readError ? [] : listedSongs(files.songs);
    options.tempoPlayer.shown('library', libraryTempo(visible, tempoOf));
    if (readError) {
      drawing++;
      list.replaceChildren();
      strip.update([]);
      status.textContent = readError;
      status.classList.add('empty-library');
      return;
    }
    const songs = files.songs;
    const bookName = filterBooks().find(book => book.id === selectedBook)?.name ?? 'Alle';
    libraryFilter.render();
    const now = new Set(first.map(song => song.id)),
      rows: HTMLLIElement[] = [];
    for (const song of visible) {
      const known = drawn.get(song.id);
      if (now.has(song.id)) rows.push(rowOf(song, listPersonal.get(song.id)));
      else if (known) {
        known.song = song;
        rows.push(known.row);
      }
    }
    const kept = new Set<Element>(rows);
    for (const row of [...list.children]) if (!kept.has(row)) row.remove();
    place(rows);
    const ids = new Set(songs.map(song => song.id));
    for (const id of drawn.keys()) if (!ids.has(id)) drawn.delete(id);
    status.textContent = visible.length
      ? ''
      : songs.length
        ? `Ingen sanger i ${bookName}. Velg en annen sangbok, eller bruk Legg til sang for å opprette eller importere en sang.`
        : 'Ingen sanger ennå. Bruk Legg til sang for å opprette eller importere din første sang.';
    status.classList.toggle('empty-library', !visible.length);
    strip.update(visible);
    filled = fill(visible, ++drawing);
  }
  async function fill(visible: readonly Song[], turn: number) {
    const turns = shortTurns(),
      rows: HTMLLIElement[] = [];
    for (const song of visible) {
      rows.push(rowOf(song, listPersonal.get(song.id)));
      if (!turns.over()) continue;
      place(rows);
      await turns.next();
      if (turn !== drawing) return;
    }
    place(rows);
  }
  /** Alle radene er tegnet, også når listen tegnes på nytt imens. */
  async function allDrawn() {
    for (let seen; seen !== filled;) await (seen = filled);
  }
  function openMenu(opener: HTMLButtonElement, song: Song) {
    const downloadItem = {name: 'Last ned', icon: 'eksporter', run: () => download(song)};
    const copyItem = {name: 'Kopier til sangbok', icon: 'dupliser', run: () => void copy(opener, song)};
    contextMenu(
      opener,
      importedSong(song)
        ? [downloadItem, copyItem]
        : [
            downloadItem,
            {name: 'Flytt til sangbok', icon: 'flytt', run: () => void move(opener, song)},
            copyItem,
            {name: 'Slett', icon: 'slett', run: () => remove(opener, song)},
          ],
      'below',
    );
  }
  /** #206: Last ned gir sangfilens gjeldende innhold som én `.cho`-fil, uten det personlige laget. */
  function download(song: Song) {
    const file = songDownload(song);
    downloadFile(file.filename, file.text);
  }
  /**
   * #201: Flytt til sangbok. En publisert sang med Dropbox tilkoblet spør først om avpublisering; så velges
   * en annen sangbok i D10, og ligger det en sang med samme tittel der, spør appen før sangen flyttes.
   * Sangen bytter sangbok i den felles økten, som ved sletting av sangbok, og synken flytter filen.
   */
  async function move(opener: HTMLElement, song: Song) {
    if (options.published(song.id) && !(await confirmMove('unpublish', opener))) return;
    const target = await new Promise<string | null>(resolve =>
      options.chooseTarget('Flytt til sangbok', opener, null, resolve, () => resolve(null), song.songbookId),
    );
    if (!target) return;
    await transfer(messages, `move:${song.id}`, 'Kunne ikke flytte sangen. Prøv igjen.', async () => {
      const plan = await storage.prepareTransfer(song.songbookId, target, undefined, {songId: song.id});
      if (plan.matches.length && !(await confirmMove('same-title', opener))) return;
      const moved = await options.files().edit(song.id, () => storage.moveSong(song.id, target, plan));
      const known = files.songs;
      edits++;
      files = {...files, songs: [...known.filter(item => item.id !== song.id), moved]};
      options.changed({songs: [moved]});
      draw([moved]);
      const menu = document
        .getElementById(`song-row-${song.id}`)
        ?.closest('.list-row')
        ?.querySelector<HTMLElement>('.row-menu');
      (menu ?? list.querySelector<HTMLElement>('.row-choice') ?? add).focus({preventScroll: true});
    });
  }
  /**
   * #202: Kopier til sangbok. En annen sangbok velges i D10, og ligger det en sang med samme tittel der,
   * spør appen før sangen kopieres. Kopien lagres som en ny sang i den felles økten, som Dupliser for en
   * setliste, og synken laster den opp til Private som en ny sang.
   */
  async function copy(opener: HTMLElement, song: Song) {
    const target = await new Promise<string | null>(resolve =>
      options.chooseTarget('Kopier til sangbok', opener, null, resolve, () => resolve(null), song.songbookId),
    );
    if (!target) return;
    await transfer(messages, `copy:${song.id}`, 'Kunne ikke kopiere sangen. Prøv igjen.', async () => {
      const plan = await storage.prepareTransfer(song.songbookId, target, undefined, {songId: song.id});
      if (plan.matches.length && !(await confirmCopy(opener))) return;
      const id = crypto.randomUUID();
      const copied = await options.files().edit(id, () => storage.copySong(song.id, id, target, plan));
      edits++;
      files = {...files, songs: [...files.songs, copied.song]};
      if (copied.personal) listPersonal.set(id, copied.personal);
      options.changed({songs: [copied.song]});
      draw([copied.song]);
      const menu = document
        .getElementById(`song-row-${song.id}`)
        ?.closest('.list-row')
        ?.querySelector<HTMLElement>('.row-menu');
      (menu ?? list.querySelector<HTMLElement>('.row-choice') ?? add).focus({preventScroll: true});
    });
  }
  /**
   * #200: Slett bekreftes som Slett setliste, og sangen slettes med det personlige laget gjennom det
   * felles sletteløpet. Er sangen publisert med Dropbox tilkoblet, sier bekreftelsen at den avpubliseres.
   */
  function remove(opener: HTMLElement, song: Song) {
    // The index counts the visible rows, which the book filter may limit.
    let index = -1;
    deleteDialog({
      title: 'Slett sang',
      text: [
        `Vil du slette «${song.title}»?`,
        ...(options.published(song.id) ? ['Dette medfører at sangen avpubliseres.'] : []),
      ],
      opener,
      failure: 'Kunne ikke slette sangen. Prøv igjen.',
      remove: async () => {
        await options.files().edit(song.id, () => storage.deleteSong(song.id));
        const rows = [...list.querySelectorAll<HTMLButtonElement>('.row-choice')];
        index = rows.findIndex(row => row.dataset.songId === song.id);
        deleted('songs', song.id);
      },
      removed: () => {
        const remaining = list.querySelectorAll<HTMLButtonElement>('.row-choice');
        (remaining[Math.min(index, remaining.length - 1)] ?? add).focus({preventScroll: true});
      },
    });
  }
  /** En fil er slettet. */
  function deleted(field: FileField, id: string) {
    const known = files[field] as {id: string}[];
    edits++;
    files = {...files, [field]: known.filter(item => item.id !== id)};
    options.changed({});
    draw();
  }
  /**
   * Leser biblioteket på nytt, sanger og setlister sammen i én lesing (#180 8). Et eldre svar som kommer
   * etter et nyere, forkastes, og den som ventet på det, får svaret fra det nyere. Mislykkes lesingen,
   * prøver appen igjen i omtrent ett sekund før den sier fra på listens plass (#295).
   */
  function read(): Promise<boolean> {
    return (latestRead = readOnce());
  }
  async function readOnce(): Promise<boolean> {
    const generation = ++readGeneration;
    reading = true;
    options.changed({});
    const result = await readLibrary(
      () => storage.library(),
      () => edits,
      () => generation === readGeneration,
    );
    if (!result) return latestRead;
    reading = false;
    try {
      if (result.status === 'rejected') throw result.reason;
      const snapshot = result.value;
      const bookId = selectedBook;
      if (
        bookId &&
        !remoteFilterBook &&
        !songbooks.some(book => book.id === bookId) &&
        !snapshot.songbooks.some(book => book.id === bookId)
      ) {
        const cached = await options.cachedPublication().catch(() => undefined);
        if (generation !== readGeneration) return latestRead;
        if (bookId === selectedBook) remoteFilterBook = cached?.books.find(book => book.id === bookId);
      }
      ready = true;
      readError = undefined;
      filter.disabled = false;
      add.disabled = options.importing();
      accept(snapshot);
      return true;
    } catch (error) {
      if (generation !== readGeneration) return latestRead;
      ready = false;
      readError = unreadable(error);
      readCause = error;
      filter.disabled = add.disabled = true;
      draw();
      options.changed({});
      // Appen kan være fremme når den andre fanen lukkes, så den leser også uten at brukeren kommer tilbake.
      void storage.blocked()?.then(() => (readError ? read() : undefined));
      return false;
    }
  }
  /** Leser biblioteket på nytt, og svarer når sanglisten viser det. */
  async function refresh(): Promise<boolean> {
    if (!(await read())) return false;
    await allDrawn();
    return true;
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
   * Opprett, Importer og Ny setliste: ikke mens en sang opprettes, sangsiden går ut eller en import
   * pågår. Biblioteket leses på nytt før bokvalget, så forslaget og bøkene er de gjeldende. Felles for
   * sanger og setlister (#180).
   */
  async function chooseNew(title: string, opener: HTMLElement, accepted: (id: string) => void) {
    if (options.blocked() || options.importing()) return;
    // Har en nyere lesing tatt over, har brukeren trykket igjen eller gått videre.
    const asked = read();
    if (!(await asked) || asked !== latestRead) return;
    chooseBook(title, opener, accepted);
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
        if (!(cause instanceof MissingSongbookError) || !(await read())) throw cause;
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
    read,
    refresh,
    find: (id: string) => files.songs.find(song => song.id === id),
    /** Undertekst på sangraden i en setliste (#119 F08). */
    setlistDetails: (song: Song) => songDetails(song, listPersonal.get(song.id), options.rows().setlist),
    /** Undertekst på raden i Søk, med tempoet. */
    searchDetails: (song: Song) => searchDetails(song, listPersonal.get(song.id)),
    /** Tempoet som spilles av fra sangraden i en setliste; 0 uten avspiller. */
    setlistTempo: (song: Song) => rowTempo(song, listPersonal.get(song.id), options.rows().setlist),
    /** #333: brukeren har endret hva radene viser. */
    rowsChanged() {
      if (ready) draw();
    },
    /** Svarer når alle radene viser det som gjelder nå. */
    drawn: allDrawn,
    /** Alle lokale sanger og sangbøker, uansett filter. */
    songs: () => files.songs as readonly Song[],
    localBooks: () => songbooks as readonly Songbook[],
    chooseNew,
    chooseBook,
    saveInBook,
    /** Setlistene slik de sist ble lest; ingen når lesingen mislyktes eller ikke er gjort. */
    setlists: () => (ready ? (files.setlists as readonly Setlist[]) : undefined),
    /** Hvorfor biblioteket ikke kan leses, til det er lest. */
    readError: () => readError,
    readCause: () => readCause,
    /** En lesing av biblioteket pågår. */
    reading: () => reading,
    /**
     * En fil er lagret, ny eller endret, for sanger og setlister likt (#180). En sang har med det
     * personlige laget (F1 c).
     */
    saved<K extends FileField>(field: K, file: LibraryFiles[K][number], personal?: SongPersonal) {
      const known = files[field] as {id: string}[];
      edits++;
      files = {...files, [field]: [...known.filter(item => item.id !== file.id), file]};
      if (personal) listPersonal.set(file.id, personal);
      options.changed({[field]: [file]});
      draw(files.songs.filter(song => song.id === file.id));
    },
    deleted,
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
    /** #196: publiseringen er endret; sanglisten viser merkene på nytt når den er lest. */
    statusesChanged() {
      if (ready) draw();
    },
    lockImport(importing: boolean) {
      add.disabled = importing || !ready;
      for (const row of list.querySelectorAll<HTMLButtonElement>('[data-song-id]')) row.disabled = importing;
    },
  };
}
