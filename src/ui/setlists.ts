import type {songStorage} from '../storage/songs.ts';
import type {Song} from '../core/song.ts';
import {rowStatuses, songHead} from '../domain/song-details.ts';
import {receivedSetlist, setlistName, setlistSongCount, type Setlist, type SetlistItem} from '../domain/setlist.ts';
import {shortTurns} from './turns.ts';
import type {Songbook} from '../domain/songbook.ts';
import {MissingSongbookError} from '../domain/songbook.ts';
import {nameDialog} from './name-dialog.ts';
import {deleteDialog} from './delete-dialog.ts';
import {contextMenu, floatingAction, listRow, songbookFilter, songCount} from './list-controls.ts';
import {setSetlistPlay, showPage} from './layout.ts';
import {setlistPage} from './setlist-page.ts';
import {listReturn, returnToList, restoreUpdateView, type UpdateView} from './update-view.ts';
import type {FilePage, OpenFiles} from './open-files.ts';
import type {Messages} from './messages.ts';
import type {SongLibrary} from './song-library.ts';
import type {PublicationChoice, PublicationResult, PublicationView} from '../sync/model.ts';
import {publicationError} from '../sync/publication.ts';

/**
 * Setlisteoversikten. Sangbokfilteret (D09) deler lagret valg med Sanger og Publisering, og en ny
 * setliste opprettes i en sangbok valgt med D10 (#119 F34–F36).
 */
export function startSetlists(
  storage: ReturnType<typeof songStorage>,
  messages: Messages,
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
    /** Bokvalget for en ny setliste, med steget før og forslaget som for en ny sang (D23, #180). */
    chooseNew: (title: string, opener: HTMLElement, accepted: (id: string) => void) => Promise<void>;
    /**
     * Biblioteket: en ny setliste lagres i valgt sangbok som en ny sang, med bokvalget igjen hvis boken
     * er slettet, og en lagret setliste vises i biblioteket som en lagret sang (#180).
     */
    library: Pick<SongLibrary, 'saved' | 'saveInBook'>;
    /** #119 F25: viser elementet i sangvisningen eller på elementsiden. Gir false når sangen ikke kunne åpnes (#300). */
    show: (item: SetlistItem) => Promise<boolean>;
    /** #124: viser elementet på elementsiden igjen etter en oppdatering. */
    entry: (item: SetlistItem) => void;
    /** Den åpne filen og redigeringsøkten, felles med sangene (#180). */
    files: () => OpenFiles;
    /**
     * Setlistene slik biblioteket sist leste dem, sammen med sangene, også etter en henting (#180).
     * Ingen når lesingen mislyktes eller ikke er gjort.
     */
    setlists: () => readonly Setlist[] | undefined;
    /** Feilen fra siste lesing av setlistene. */
    readError: () => string | undefined;
    /** Biblioteket leses; en ny setliste venter til setlistene er lest. */
    reading: () => boolean;
    /** Leser biblioteket på nytt, sanger og setlister. */
    refresh: () => Promise<boolean>;
    /** En setliste er slettet; biblioteket viser det. */
    deleted: (id: string) => void;
    /** Dropbox-kontoen: Publiser og Avpubliser vises bare med konto, som Kopier delingslenke. */
    account: () => string | undefined;
    /** Publiseringsstatus slik enheten har den lagret, også uten nett. */
    publication: () => Promise<PublicationView>;
    /** Samme publisering som Utfør i Publisering (#128 F16). */
    publish: (choices: PublicationChoice[]) => Promise<PublicationResult>;
    /** #196: den egne setlisten ligger i Shared og Dropbox er tilkoblet. */
    published: (id: string) => boolean;
    /** Laster appen på nytt uten endringen i åpen setliste som ikke er lagret (#299). */
    restart: () => void;
  },
) {
  const query = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const list = query('setlist-list'),
    status = query('setlists-status');
  let selected: string | undefined, returnView: UpdateView | undefined;
  /** #124: elementet i åpen setliste som vises i sangvisningen eller på elementsiden. */
  let playing: string | undefined;
  /** #300: elementet er en sang som ikke kunne åpnes; det vises ikke igjen når appen lastes på nytt. */
  let unopened = false;
  const items = () => options.setlists() ?? [];
  /** Det radene i oversikten sist ble tegnet med. */
  let drawn = '';
  let writing: Promise<void> | undefined, nameEditor: ReturnType<typeof nameDialog> | undefined;
  /**
   * #185: valgene i Publiser og Avpubliser som mislyktes, etter setlistens ID, med feilmeldingen. Feilen
   * forsvinner når valget er fullført, også når Synkroniser fullfører det, eller setlisten er slettet.
   */
  const unfinished = new Map<string, {published: boolean; message: ReturnType<Messages['begin']>}>();
  let publishing = false,
    opening = false;
  const filter = songbookFilter('setlist-songbook-filter', 'setlists', options.books, options.selected, options.select);
  const add = floatingAction('Ny setliste', () => {
    void options.chooseNew('Opprett i sangbok', add, id => edit(add, undefined, id));
  });
  const detail = setlistPage(storage, options.library, {
    songs: options.songs,
    details: options.details,
    books: options.localBooks,
    open: item => void play(item),
    files: options.files,
    messages,
    restart: options.restart,
    kept(id) {
      const old = selected!;
      selected = id;
      // Tilbake går til raden setlisten har nå.
      if (returnView?.focusId === `setlist-${old}`) returnView.focusId = `setlist-${id}`;
      if (returnView?.anchor?.itemId === old) returnView.anchor.itemId = id;
      options.deleted(old);
      // Kan synkpausen ikke lagres, kan brukeren arbeide videre uten melding (#299).
      void options
        .files()
        .replaced('setlist', id)
        .catch(() => {});
    },
    deleted(leaving) {
      const view = returnView;
      options.deleted(selected!);
      // Også en sang som vises fra setlisten, lukkes.
      if (!leaving) void options.files().leave('all', () => returnToList('setlists', view));
    },
  });
  /** Endre info og Slett endrer setlisten fra oversikten, i den felles økten (#180). */
  const editing = <T>(id: string, work: () => Promise<T>) => options.files().edit(id, work);
  async function play(item: SetlistItem) {
    playing = item.id;
    setSetlistPlay(true);
    unopened = false;
    const opened = await options.show(item);
    if (playing === item.id) unopened = !opened;
  }
  /** Elementene i åpen setliste, i setlistens rekkefølge. */
  const playlist = () => items().find(item => item.id === selected)?.items ?? [];
  filter.button.disabled = true;
  add.id = 'add-setlist';
  add.disabled = true;
  query('setlists').append(add);

  function openSetlist(id: string, newlyCreated = false) {
    returnView = listReturn(`setlist-${id}`);
    if (newlyCreated) {
      returnView.scrollY = 0;
      delete returnView.anchor;
    }
    selected = id;
    // #119 F02: en tom setliste åpner i Rediger, også en som finnes fra før. En mottatt har bare Visning.
    const setlist = items().find(item => item.id === id)!;
    detail.show(setlist, !setlist.items.length && !receivedSetlist(setlist));
    showPage('setlist');
    query('setlist-title').focus({preventScroll: true});
    window.scrollTo(0, 0);
  }
  function draw() {
    void settle();
    filter.render();
    const all = options.setlists(),
      error = options.readError();
    filter.button.disabled = !all;
    add.disabled = !all || options.reading();
    if (!all) {
      // En lesing som mislyktes, viser feilen til setlistene er lest.
      list.replaceChildren();
      drawn = '';
      status.textContent = error ?? '';
      return;
    }
    const book = options.selected();
    const visible = [...all]
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .filter(item => book === null || item.songbookId === book)
      .map(item => ({
        item,
        // #119 F36: ved Alle viser raden hvilken sangbok setlisten hører til.
        details: [
          ...(book === null ? [options.bookName(item.songbookId) ?? ''] : []),
          songCount(setlistSongCount(item.items)),
        ],
        statuses: rowStatuses(item, options.published(item.id)),
      }));
    // Radene tegnes bare på nytt når det de viser, er endret, så fokus og åpne menyer beholdes når
    // biblioteket leses på nytt.
    const content = JSON.stringify(visible.map(({item, details, statuses}) => [item.id, item.name, details, statuses]));
    if (content !== drawn) {
      drawn = content;
      list.replaceChildren(...visible.map(({item, details, statuses}) => row(item, details, statuses)));
    }
    const bookName = options.books().find(known => known.id === book)?.name ?? 'Alle';
    status.textContent = visible.length
      ? ''
      : all.length
        ? `Ingen setlister i ${bookName}. Velg en annen sangbok, eller bruk plussknappen for å opprette en setliste.`
        : 'Ingen setlister ennå. Bruk plussknappen for å opprette en setliste.';
  }
  /** En rad i oversikten. */
  function row(item: Setlist, details: string[], statuses: ReturnType<typeof rowStatuses>) {
    const {row, main, more} = listRow({
      title: item.name,
      details,
      statuses,
      choose: () => openSetlist(item.id),
      menu: opener => void openMenu(opener, item),
    });
    main.id = `setlist-${item.id}`;
    main.dataset.setlistId = item.id;
    more.id = `setlist-menu-${item.id}`;
    return row;
  }
  /**
   * Radmenyen. Med Dropbox-konto har den Publiser på private setlister og Avpubliser på publiserte
   * (#128 F02), etter publiseringsstatusen enheten har lagret. Uten nett og mens en publisering
   * pågår er valget deaktivert. En mottatt setliste har bare Dupliser (#128 F08).
   */
  async function openMenu(opener: HTMLButtonElement, item: Setlist) {
    if (receivedSetlist(item)) {
      contextMenu(opener, [{name: 'Dupliser', icon: 'dupliser', run: () => void duplicate(item)}], 'below');
      return;
    }
    if (opening) return;
    opening = true;
    let publication: {name: string; icon: string; run: () => void; disabled: boolean}[] = [];
    try {
      const account = options.account();
      const view = account ? await options.publication().catch(() => undefined) : undefined;
      if (account && options.account() !== account) return;
      const published = view?.setlists.find(setlist => setlist.id === item.id)?.published;
      if (account)
        publication = [
          {
            name: published ? 'Avpubliser' : 'Publiser',
            icon: published ? 'status-privat' : 'status-delt',
            disabled: !navigator.onLine || publishing,
            run: () => void publish(item, !published),
          },
        ];
    } finally {
      opening = false;
    }
    contextMenu(
      opener,
      [
        {name: 'Endre info', icon: 'rediger', run: () => edit(opener, item)},
        {name: 'Dupliser', icon: 'dupliser', run: () => void duplicate(item)},
        ...publication,
        {name: 'Slett', icon: 'slett', run: () => remove(opener, item)},
      ],
      'below',
    );
  }
  /**
   * #128 F02, F17: Publiser og Avpubliser utføres med en gang, gjennom samme publisering som
   * Publisering. Kan den ikke bekreftes, vises feilen i meldingsboksen.
   */
  async function publish(item: Setlist, published: boolean) {
    if (publishing) return;
    publishing = true;
    unfinished.delete(item.id);
    const message = messages.begin(`publish:${item.id}`);
    let failure: string | undefined;
    try {
      failure = (await options.publish([{id: item.id, published, field: 'setlists'}])).message;
    } catch (cause) {
      failure = publicationError(cause, 'setlists');
    }
    if (failure && !(await fulfilled(item.id, published))) {
      message.error(failure);
      unfinished.set(item.id, {published, message});
    }
    publishing = false;
    draw();
  }
  /** Setlisten har publiseringsstatusen valget gjaldt, eller finnes ikke lenger. */
  async function fulfilled(id: string, published: boolean) {
    const view = await options.publication().catch(() => undefined),
      all = options.setlists();
    return (
      Boolean(all && !all.some(item => item.id === id)) ||
      view?.setlists.find(setlist => setlist.id === id)?.published === published
    );
  }
  /** Fjerner feilene om valg som er fullført. */
  async function settle() {
    for (const [id, waiting] of [...unfinished]) {
      if (!(await fulfilled(id, waiting.published)) || unfinished.get(id) !== waiting) continue;
      unfinished.delete(id);
      waiting.message.end();
    }
  }
  /** Biblioteket har lest setlistene på nytt, eller en er lagret: oversikten og åpen setliste viser dem. */
  function shown() {
    draw();
    showOpen();
  }
  /** Åpen setliste viser lagret innhold og bibliotekets gjeldende sanger. */
  function showOpen() {
    const open = items().find(item => item.id === selected);
    if (open) detail.update(open);
  }
  let remembering: Promise<unknown> = Promise.resolve();
  /**
   * #119 F23–F24: sangene er lest på nytt, eller én sang er lagret. Setlistene husker sangenes sist
   * kjente tittel og toneart, og åpen setliste viser endringer, så en sang som mangler eller kommer
   * tilbake vises riktig. Sanger som ikke er gitt, berøres ikke. Er en setliste endret, leses
   * biblioteket på nytt, som etter en henting.
   */
  async function songsChanged(songs: readonly Song[]) {
    const run = remembering
      .then(async () => {
        const turns = shortTurns(),
          known = new Map<string, {title: string; key: string | null}>();
        for (const song of songs) {
          known.set(song.id, {title: song.title, key: songHead(song).key});
          if (turns.over()) await turns.next();
        }
        return storage.rememberSetlistSongs(known);
      })
      .catch(() => false);
    remembering = run;
    if ((await run) && options.setlists()) await options.refresh();
    else showOpen();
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
        // Som for sanger viser filteret boken den nye setlisten ble opprettet i (lagringen valgte den).
        options.library.saved('setlists', saved!);
      },
      saved: () => {
        if (item) query(`setlist-menu-${id}`).focus({preventScroll: true});
        else openSetlist(id, true);
      },
    });
  }
  /**
   * Oppretter setlisten i valgt sangbok som en ny sang. Er boken slettet etter bokvalget, åpnes
   * bokvalget igjen over navnedialogen med navnet beholdt. Avbryt der lar navnedialogen vise feilen.
   * Som en ny sang åpnes setlisten i redigeringsøkten før første lagring, så synken venter fra den
   * lagres til brukeren går ut av den (#180). Lagres den ikke, avsluttes økten.
   */
  async function create(id: string, name: string, songbookId: string): Promise<Setlist> {
    const files = options.files();
    await files.open('setlist', id, true);
    try {
      const saved = await options.library.saveInBook(
        songbookId,
        () => query('setlist-name'),
        book => storage.createSetlist(id, name, book),
      );
      if (!saved) throw new MissingSongbookError();
      await files.changed('setlist');
      return saved;
    } catch (cause) {
      await files.close('setlist');
      throw cause;
    }
  }
  /**
   * #119 F32: kopien lagres som en ny setliste i samme sangbok og synkes som andre setlister.
   * Oversikten ruller til toppen, der kopien står, og kopien får fokus.
   */
  async function duplicate(item: Setlist) {
    const id = crypto.randomUUID(),
      message = messages.begin(`duplicate:${item.id}`);
    try {
      const saved = await editing(id, () => storage.duplicateSetlist(item.id, id));
      options.library.saved('setlists', saved);
      window.scrollTo(0, 0);
      // Sangbokfilteret kan være endret imens, og da står ikke kopien i oversikten.
      document.getElementById(`setlist-${id}`)?.focus({preventScroll: true});
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : 'Kunne ikke duplisere setlisten. Prøv igjen.');
    }
  }
  function remove(opener: HTMLElement, item: Setlist) {
    // The index counts the visible rows, which the book filter may limit.
    let index = -1;
    deleteDialog({
      title: 'Slett setliste',
      text: [`Vil du slette «${item.name}»? Sangene beholdes.`],
      opener,
      failure: 'Kunne ikke slette setlisten. Prøv igjen.',
      remove: async () => {
        await editing(item.id, () => storage.deleteSetlist(item.id));
        const rows = [...list.querySelectorAll<HTMLButtonElement>('.row-choice')];
        index = rows.findIndex(row => row.dataset.setlistId === item.id);
        options.deleted(item.id);
      },
      removed: () => {
        const remaining = list.querySelectorAll<HTMLButtonElement>('.row-choice');
        (remaining[Math.min(index, remaining.length - 1)] ?? add).focus({preventScroll: true});
      },
      writing: work => {
        writing = work;
      },
    });
  }
  return {
    filterButton: filter.button,
    modeButton: detail.modeButton,
    draw,
    shown,
    songsChanged,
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
    /** Tilbake fra setlisten: brukeren går ut av den som av en sang, og oversikten vises. */
    back: async () => {
      const view = returnView;
      await options.files().leave(['setlist'], () => returnToList('setlists', view));
    },
    /** Setlistesiden i den felles økten: utgangen, ulagret-vernet og gjenopprettingen etter en oppdatering (#180). */
    file: {
      holder: 'setlist',
      leave: () => detail.leave(),
      /** Lukker setlisten uten å vise oversikten; som for en sang venter utgangen på at økten lukkes. */
      async close() {
        playing = undefined;
        setSetlistPlay(false);
        selected = undefined;
        returnView = undefined;
        await detail.close();
      },
      file: view => view.setlistId,
      dirty: () => Boolean(nameEditor?.dirty() || writing || detail.dirty()),
      settle: async () => {
        if (writing) await writing;
        await detail.settled();
        await nameEditor?.beforeUpdate('Du har et ulagret setlistenavn. Lagre eller avbryt før oppdatering.');
      },
      view: () => ({
        setlistId: selected,
        setlistsReturn: returnView,
        ...(selected && detail.editing() ? {setlistEditing: true} : {}),
        ...(selected && playing && !unopened ? {setlistItemId: playing} : {}),
      }),
      async reopen(id, view, shown) {
        const open = items().find(item => item.id === id),
          views = [view, view.settingsReturn];
        // #300: sangen som skulle vises fra setlisten, kunne ikke åpnes, så setlisten vises.
        if (shown)
          for (const page of views)
            if (page?.page === 'reader') {
              page.page = 'setlist';
              page.scrollY = 0;
              delete page.anchor;
              delete view.setlistItemId;
            }
        // #124: en appoppdatering beholder elementet som vises fra setlisten, så lenge det finnes.
        const item = open?.items.find(item => item.id === view.setlistItemId);
        // En sang vises over setlisten bare når den ble vist fra den.
        if (!open || (!shown && !item)) return false;
        selected = id;
        returnView = view.setlistsReturn;
        detail.show(open, Boolean(view.setlistEditing));
        playing = item?.id;
        setSetlistPlay(Boolean(playing));
        if (!playing) delete view.setlistItemId;
        if (!shown) return true;
        for (const page of views)
          if (page?.page === 'setlist-entry') {
            if (item) options.entry(item);
            else page.page = 'setlist';
          }
        await restoreUpdateView(view, () => options.files().activeId() === id);
        return true;
      },
      forget(view) {
        playing = undefined;
        setSetlistPlay(false);
        // Filen ble ikke åpnet igjen, så det er ingen økt å vente på.
        void detail.close();
        selected = undefined;
        returnView = undefined;
        delete view.setlistId;
        delete view.setlistsReturn;
        delete view.setlistEditing;
        delete view.setlistItemId;
        if (view.page === 'setlist' || view.page === 'setlist-entry') view.page = 'setlists';
      },
    } satisfies FilePage,
  };
}
