import type {songStorage} from '../storage/songs.ts';
import type {Song} from '../core/song.ts';
import {parseChordPro} from '../domain/chordpro.ts';
import {setlistName, setlistSongCount, type Setlist, type SetlistItem} from '../domain/setlist.ts';
import type {Songbook} from '../domain/songbook.ts';
import {MissingSongbookError} from '../domain/songbook.ts';
import {nameDialog} from './name-dialog.ts';
import {dialogFooter, dialogFrame} from './controls.ts';
import {openDialog} from './dialog.ts';
import {contextMenu, floatingAction, listRow, songbookFilter, songCount} from './list-controls.ts';
import {currentPage, setSetlistPlay, showPage} from './layout.ts';
import {setlistPage} from './setlist-page.ts';
import {captureView, focusUpdateView, restoreUpdateView, type SetlistView, type UpdateView} from './update-view.ts';
import type {OpenFiles} from './open-files.ts';

/**
 * Setlisteoversikten. Sangbokfilteret (D09) deler lagret valg med Sanger og Publisering, og en ny
 * setliste opprettes i en sangbok valgt med D10 (#119 F34–F36).
 */
export function startSetlists(
  storage: ReturnType<typeof songStorage>,
  options: {
    /** Bøkene filteret viser, og valget det deler med Sanger og Publisering. */
    books: () => {id: string; name: string}[];
    selected: () => string | null;
    select: (id: string | null) => void;
    /** Alle lokale sanger og sangbøker, som Legg til sanger velger fra. */
    songs: () => readonly Song[];
    /** Undertekst på sangraden, som i Sanger. */
    details: (song: Song) => string[];
    localBooks: () => readonly Songbook[];
    /** Navnet på en lokal sangbok. */
    bookName: (id: string) => string | undefined;
    /** Boken D10 foreslår: én lokal bok, ellers valgt bok i filteret. */
    suggested: () => string | null;
    /** Leser sangbøkene på nytt; svarer false hvis lesingen feilet. */
    refreshBooks: () => Promise<boolean>;
    chooseTarget: (
      title: string,
      opener: HTMLElement,
      initial: string | null,
      accepted: (id: string) => void,
      cancelled?: () => void,
    ) => void;
    /** #119 F25: viser elementet i sangvisningen eller på elementsiden. */
    show: (item: SetlistItem) => Promise<void>;
    /** Den åpne filen og redigeringsøkten, felles med sangene (#180). */
    files: () => OpenFiles;
  },
) {
  const query = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const list = query('setlist-list'),
    status = query('setlists-status'),
    retry = query<HTMLButtonElement>('retry-setlists');
  let items: Setlist[] = [],
    selected: string | undefined,
    returnView: UpdateView | undefined;
  /** #124: elementet i åpen setliste som vises i sangvisningen eller på elementsiden. */
  let playing: string | undefined;
  /** False until the setlists are read, and after a failed read, whose error must stay visible. */
  let loaded = false;
  let generation = 0,
    writing: Promise<void> | undefined,
    nameEditor: ReturnType<typeof nameDialog> | undefined;
  const filter = songbookFilter('setlist-songbook-filter', 'setlists', options.books, options.selected, options.select);
  const add = floatingAction('Ny setliste', () =>
    options.chooseTarget('Opprett i sangbok', add, options.suggested(), id => edit(add, undefined, id)),
  );
  const detail = setlistPage(storage, {
    songs: options.songs,
    details: options.details,
    books: options.localBooks,
    changed: saved => {
      items = items.map(item => (item.id === saved.id ? saved : item));
      draw();
    },
    open: item => void play(item),
    files: options.files,
  });
  /**
   * Endre info og Slett endrer setlisten fra oversikten. Setlisten er åpen for redigering mens den
   * lagres, i samme redigeringsøkt som en åpen sang (#180).
   */
  async function editing<T>(id: string, work: () => Promise<T>): Promise<T> {
    // Synken venter fra nå; lagringen venter ikke på at pausen er skrevet.
    const files = options.files(),
      opened = files.open('overview', id);
    let changed = false;
    try {
      const result = await work();
      changed = true;
      return result;
    } finally {
      // Økten avsluttes når lagringen har svart; en feil i synkpausen hindrer ikke lagringen.
      void opened
        .then(() => (changed ? files.changed('overview') : undefined))
        .finally(() => files.close('overview'))
        .catch(() => {});
    }
  }
  async function play(item: SetlistItem) {
    playing = item.id;
    setSetlistPlay(true);
    await options.show(item);
  }
  /** Elementene i åpen setliste, i setlistens rekkefølge. */
  const playlist = () => items.find(item => item.id === selected)?.items ?? [];
  filter.button.disabled = true;
  add.id = 'add-setlist';
  add.disabled = true;
  query('setlists').append(add);

  function openSetlist(id: string, newlyCreated = false) {
    returnView = captureView(null, `setlist-${id}`);
    if (newlyCreated) {
      returnView.scrollY = 0;
      delete returnView.anchor;
    }
    selected = id;
    // #119 F02: en tom setliste åpner i Rediger, også en som finnes fra før.
    const setlist = items.find(item => item.id === id)!;
    detail.show(setlist, !setlist.items.length);
    showPage('setlist');
    query('setlist-title').focus({preventScroll: true});
    window.scrollTo(0, 0);
  }
  function draw() {
    filter.render();
    if (!loaded) return;
    list.replaceChildren();
    const book = options.selected();
    items.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    const visible = items.filter(item => book === null || item.songbookId === book);
    for (const item of visible) {
      const {row, main, more} = listRow({
        title: item.name,
        // #119 F36: ved Alle viser raden hvilken sangbok setlisten hører til.
        details: [
          ...(book === null ? [options.bookName(item.songbookId) ?? ''] : []),
          songCount(setlistSongCount(item.items)),
        ],
        choose: () => openSetlist(item.id),
        menu: opener =>
          contextMenu(
            opener,
            [
              {name: 'Endre info', icon: 'rediger', run: () => edit(opener, item)},
              {name: 'Slett', icon: 'slett', run: () => remove(opener, item)},
            ],
            'below',
          ),
      });
      main.id = `setlist-${item.id}`;
      main.dataset.setlistId = item.id;
      more.id = `setlist-menu-${item.id}`;
      list.append(row);
    }
    const bookName = options.books().find(known => known.id === book)?.name ?? 'Alle';
    status.textContent = visible.length
      ? ''
      : items.length
        ? `Ingen setlister i ${bookName}. Velg en annen sangbok, eller bruk plussknappen for å opprette en setliste.`
        : 'Ingen setlister ennå. Bruk plussknappen for å opprette en setliste.';
    status.classList.toggle('empty-library', !visible.length);
  }
  async function refresh() {
    const reading = ++generation;
    retry.hidden = true;
    add.disabled = true;
    try {
      const next = await storage.setlists();
      if (reading !== generation) return false;
      items = next;
      loaded = true;
      draw();
      add.disabled = filter.button.disabled = false;
      return true;
    } catch (error) {
      if (reading !== generation) return false;
      loaded = false;
      filter.button.disabled = true;
      status.classList.remove('empty-library');
      status.textContent = error instanceof Error ? error.message : 'Kunne ikke lese setlistene. Prøv igjen.';
      retry.hidden = false;
      return false;
    }
  }
  retry.addEventListener('click', () => {
    void refresh();
  });
  let remembering: Promise<unknown> = Promise.resolve();
  /**
   * #119 F23–F24: sangene er lest på nytt, eller én sang er lagret. Setlistene husker sangenes sist
   * kjente tittel og toneart, og åpen setliste viser endringer, så en sang som mangler eller kommer
   * tilbake vises riktig. Sanger som ikke er gitt, berøres ikke.
   */
  async function songsChanged(songs: readonly Song[]) {
    const known = new Map(
      songs.map(song => [song.id, {title: song.title, key: parseChordPro(song.original, song.title).key}]),
    );
    const run = remembering.then(() => storage.rememberSetlistSongs(known)).catch(() => false);
    remembering = run;
    if ((await run) && loaded) {
      // Leses stille: en feil her lar oversikten og åpen setliste stå som de var.
      const reading = ++generation;
      const next = await storage.setlists().catch(() => undefined);
      if (reading !== generation || !next) return;
      items = next;
      draw();
    }
    const shown = items.find(item => item.id === selected);
    if (shown) detail.update(shown);
  }

  function edit(opener: HTMLElement, item?: Setlist, songbookId?: string) {
    const id = item?.id ?? crypto.randomUUID();
    nameEditor = nameDialog({
      title: item ? 'Rediger setliste' : 'Ny setliste',
      id: 'setlist-name',
      initial: item?.name,
      opener,
      validate: setlistName,
      save: async name => {
        const saved = item
          ? await editing(id, () => storage.renameSetlist(id, name))
          : await create(id, name, songbookId!);
        items = [...items.filter(current => current.id !== id), saved!];
        // Som for sanger viser filteret boken den nye setlisten ble opprettet i.
        if (!item && options.selected() !== saved!.songbookId) options.select(saved!.songbookId);
        else draw();
      },
      saved: () => {
        if (item) query(`setlist-menu-${id}`).focus({preventScroll: true});
        else openSetlist(id, true);
      },
    });
  }
  /**
   * Oppretter setlisten. Er boken slettet etter bokvalget, åpnes bokvalget igjen over navnedialogen
   * med navnet beholdt, som for sanger. Avbryt der lar navnedialogen vise feilen.
   */
  async function create(id: string, name: string, songbookId: string): Promise<Setlist> {
    for (;;) {
      try {
        return (await storage.createSetlist(id, name, songbookId))!;
      } catch (cause) {
        if (!(cause instanceof MissingSongbookError) || !(await options.refreshBooks())) throw cause;
        const chosen = await new Promise<string | null>(resolve =>
          options.chooseTarget('Velg sangbok', query('setlist-name'), options.suggested(), resolve, () =>
            resolve(null),
          ),
        );
        if (!chosen) throw cause;
        songbookId = chosen;
      }
    }
  }
  function remove(opener: HTMLElement, item: Setlist) {
    const box = dialogFrame('Slett setliste', 'name-dialog');
    const heading = document.createElement('h2');
    heading.textContent = 'Slett setliste';
    const text = document.createElement('p');
    text.textContent = `Vil du slette «${item.name}»? Sangene beholdes.`;
    const error = document.createElement('p');
    error.setAttribute('role', 'alert');
    const cancel = () => {
      if (!writing) lifecycle.close();
    };
    const actions = dialogFooter([
      {id: 'cancel', label: 'Avbryt', icon: 'avbryt', run: cancel},
      {
        id: 'delete',
        label: 'Slett',
        icon: 'slett',
        primary: true,
        run: () => {
          void confirm();
        },
      },
    ]);
    box.append(heading, text, error, actions);
    const lifecycle = openDialog(box, {opener, focus: actions.querySelector('button')!, cancel});
    async function confirm() {
      if (writing) return;
      actions.querySelectorAll('button').forEach(button => {
        button.disabled = true;
      });
      writing = (async () => {
        try {
          await editing(item.id, () => storage.deleteSetlist(item.id));
          // The index counts the visible rows, which the book filter may limit.
          const rows = [...list.querySelectorAll<HTMLButtonElement>('.row-choice')],
            index = rows.findIndex(row => row.dataset.setlistId === item.id);
          items = items.filter(current => current.id !== item.id);
          draw();
          lifecycle.close();
          const remaining = list.querySelectorAll<HTMLButtonElement>('.row-choice');
          (remaining[Math.min(index, remaining.length - 1)] ?? add).focus({preventScroll: true});
        } catch (cause) {
          error.textContent = cause instanceof Error ? cause.message : 'Kunne ikke slette setlisten. Prøv igjen.';
          actions.querySelectorAll('button').forEach(button => {
            button.disabled = false;
          });
        }
      })();
      try {
        await writing;
      } finally {
        writing = undefined;
      }
    }
  }
  return {
    filterButton: filter.button,
    modeButton: detail.modeButton,
    draw,
    refresh,
    songsChanged,
    dirty: () => Boolean(nameEditor?.dirty() || writing || detail.dirty()),
    context: (): SetlistView => ({
      setlistId: selected,
      setlistsReturn: returnView,
      ...(selected && detail.editing() ? {setlistEditing: true} : {}),
      ...(selected && playing ? {setlistItemId: playing} : {}),
    }),
    /** Elementet som vises fra setlisten, også om det er fjernet fra setlisten i mellomtiden. */
    playing: () => (playing ? (playlist().find(item => item.id === playing) ?? null) : undefined),
    /**
     * #119 F26: elementet før eller etter det som vises, i setlistens rekkefølge. Ved første og siste
     * element, eller når elementet ikke lenger står i setlisten, finnes det ikke noe.
     */
    neighbour: (step: 1 | -1) => {
      const list = playlist(),
        index = list.findIndex(item => item.id === playing);
      return index < 0 ? undefined : list[index + step];
    },
    play,
    /** #119 F28: tilbake til setlisten med sist viste element markert. */
    returnToList: () => {
      const shown = playing;
      playing = undefined;
      setSetlistPlay(false);
      showPage('setlist');
      if (shown) detail.mark(shown);
    },
    reset: () => {
      playing = undefined;
      setSetlistPlay(false);
      detail.close();
      selected = undefined;
      returnView = undefined;
    },
    restore: async (view: UpdateView) => {
      if (!(await refresh())) return false;
      selected = view.setlistId;
      returnView = view.setlistsReturn;
      if (selected && !items.some(item => item.id === selected)) {
        selected = undefined;
        returnView = undefined;
        view.setlistId = undefined;
        view.setlistsReturn = undefined;
        if (view.page === 'setlist') view.page = 'setlists';
        if (view.settingsReturn?.page === 'setlist')
          view.settingsReturn = {
            ...view.settingsReturn,
            page: 'setlists',
            setlistId: undefined,
            setlistsReturn: undefined,
          };
      }
      const shown = items.find(item => item.id === selected);
      if (shown) detail.show(shown, Boolean(view.setlistEditing));
      // #124: en appoppdatering beholder elementet som vises fra setlisten, så lenge det finnes.
      playing = shown?.items.some(item => item.id === view.setlistItemId) ? view.setlistItemId : undefined;
      setSetlistPlay(Boolean(playing));
      if (!playing) delete view.setlistItemId;
      return true;
    },
    /** Tilbake fra setlisten; synken venter til oversikten vises, som når brukeren går ut av en sang. */
    back: () =>
      options.files().leave(async () => {
        detail.close();
        const view = returnView;
        selected = undefined;
        returnView = undefined;
        if (view) {
          await restoreUpdateView(view, () => currentPage() === 'setlists');
          focusUpdateView(view);
        } else {
          showPage('setlists');
          query('setlists-title').focus({preventScroll: true});
        }
      }),
    beforeUpdate: async () => {
      if (writing) await writing;
      await detail.settled();
      await nameEditor?.beforeUpdate('Du har et ulagret setlistenavn. Lagre eller avbryt før oppdatering.');
    },
  };
}
