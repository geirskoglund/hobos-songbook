import type {Song} from '../core/song.ts';
import {parseChordPro} from '../domain/chordpro.ts';
import {
  addNote,
  addSongs,
  changeNote,
  moveItem,
  noteTitle,
  receivedSetlist,
  removeItem,
  setlistSongIds,
  type Setlist,
  type SetlistItem,
} from '../domain/setlist.ts';
import {MissingSongbookError, type Songbook} from '../domain/songbook.ts';
import type {songStorage} from '../storage/songs.ts';
import {actionButton, controlHeading, dialogFooter, dialogFrame, icon} from './controls.ts';
import {askConflict, openDialog} from './dialog.ts';
import {byId} from './dom.ts';
import {placeOverlay, readingTop, setPageTitle} from './layout.ts';
import {
  arrowNavigation,
  contextMenu,
  floatingAction,
  listRow,
  selectableRow,
  setRowSelected,
  songbookFilter,
} from './list-controls.ts';
import {rowHandle} from './row-drag.ts';
import {noteDialog} from './setlist-note-dialog.ts';
import type {OpenFiles} from './open-files.ts';
import {confirmLeave} from './leave-dialog.ts';
import {ChoicePostponed, createDraftSaver, type DraftKind} from './draft-saver.ts';
import type {SongLibrary} from './song-library.ts';
import type {Messages} from './messages.ts';

/**
 * Utkastet til den åpne setlisten: hver endring vises med en gang og lagres gjennom den felles
 * lagringen av utkastet, som en sangs redigeringsøkt (#180 5).
 */
function setlistDraft(saved: Setlist) {
  let draft = saved,
    baseline = saved;
  /**
   * Hva neste lagring gjør: lagrer endringen, henter versjonen fra den andre fanen i stedet for utkastet,
   * eller lagrer en slettet setliste på nytt (#302).
   */
  let next: 'change' | 'fetch' | 'keep' = 'change';
  return {
    get setlist() {
      return draft;
    },
    change(change: (items: SetlistItem[]) => SetlistItem[]) {
      draft = {...draft, items: change(draft.items)};
      if (next === 'fetch') next = 'change';
    },
    /**
     * Den lagrede setlisten; utkastet følger den når det ikke har ulagrede endringer. Har det det, står
     * grunnlaget, så en setliste fra en annen fane ikke skrives over uten at brukeren har valgt (#302).
     */
    stored(setlist: Setlist) {
      if (draft === baseline) draft = baseline = setlist;
    },
    /** Den lagrede setlisten utkastet startet fra; lagringen skriver ikke over en annen (K13). */
    get baseline() {
      return baseline;
    },
    dirty: () => draft !== baseline,
    snapshot: () => draft,
    markSaved(snapshot: Setlist) {
      baseline = snapshot;
      next = 'change';
    },
    next: () => next,
    /** Valget er ikke tatt; neste lagring prøver endringen igjen. */
    ask() {
      next = 'change';
    },
    /** Denne fanen: utkastet lagres over `stored`, versjonen fra den andre fanen. */
    overwrite(stored: Setlist) {
      baseline = stored;
    },
    /** Den andre fanen: versjonen derfra hentes, og utkastet forkastes. */
    fetch() {
      next = 'fetch';
    },
    /** Behold: den slettede setlisten lagres som en ny, med en ny ID. */
    keep() {
      draft = {...draft, id: crypto.randomUUID()};
      next = 'keep';
    },
    /** Slett: endringene forkastes. */
    discard() {
      draft = baseline;
    },
  };
}
type SetlistDraft = ReturnType<typeof setlistDraft>;

/**
 * Setlistens detaljside med Visning og Rediger (#119 F01–F05). Endringer lagres med en gang, og
 * oversikten får den lagrede setlisten tilbake.
 */
export function setlistPage(
  storage: ReturnType<typeof songStorage>,
  library: Pick<SongLibrary, 'saved' | 'saveInBook'>,
  options: {
    songs: () => readonly Song[];
    /** #119 F08: samme undertekst som sangraden i Sanger. */
    details: (song: Song) => string[];
    books: () => readonly Songbook[];
    /** #119 F25: radtrykk i Visning åpner elementet. */
    open: (item: SetlistItem) => void;
    /** Den åpne filen og redigeringsøkten, felles med sangene: setlisten lastes opp når brukeren går ut av den (#180). */
    files: () => OpenFiles;
    /** #299: feilen når setlisten ikke kan lagres, og omlastingen den tilbyr. */
    messages: Messages;
    restart: () => void;
    /** #302: brukeren beholdt setlisten som ble slettet i en annen fane; den har fått ID-en `id`. */
    kept: (id: string) => void;
    /** #302: brukeren lar setlisten være slettet. `leaving`: og er alt på vei ut av den. */
    deleted: (leaving: boolean) => void;
  },
) {
  const section = byId('setlist'),
    heading = byId('setlist-title');
  const status = document.createElement('p');
  status.id = 'setlist-status';
  status.setAttribute('role', 'status');
  const list = document.createElement('ul');
  list.id = 'setlist-items';
  list.className = 'song-list';
  let draft: SetlistDraft | undefined,
    editing = false;
  const current = () => draft?.setlist;
  /** Innholdet listen sist ble tegnet med, og om en ny tegning venter på at en rad slippes. */
  let drawn = '',
    waiting = false;
  /** #119 F28: elementet som sist ble vist fra setlisten, markert til setlisten åpnes på nytt. */
  let marked: string | undefined;

  /** F01: samme midtstilte headerhandling som sangvisningen. */
  const mode = actionButton('Rediger', () => setEditing(!editing), 'rediger');
  mode.id = 'setlist-mode';
  mode.dataset.pageAction = 'setlist';
  mode.hidden = true;
  /** F07: H01 åpner H04 med elementtypene. */
  const add = floatingAction('Legg til', () =>
    contextMenu(add, [
      {name: 'Sanger', icon: 'legg-til', run: chooseSongs},
      {name: 'Pause', icon: 'pause', run: () => addNoteRow('pause')},
      {name: 'Påminnelse', icon: 'paaminnelse', run: () => addNoteRow('reminder')},
    ]),
  );
  add.id = 'add-setlist-item';
  add.setAttribute('aria-haspopup', 'menu');
  add.setAttribute('aria-expanded', 'false');
  section.append(status, list, add);
  /** Setlisten som filtype for den felles lagringen av utkastet (#180 5). */
  const kind: DraftKind<SetlistDraft, Setlist, 'setlists'> = {
    field: 'setlists',
    holder: 'setlist',
    message: {
      messages: options.messages,
      name: 'setlisten',
      restart: options.restart,
    },
    unsaved: 'Kunne ikke lagre. Prøv igjen.',
    async write(draft, snapshot) {
      if (draft.next() === 'fetch') return {file: await storage.storedSetlist(snapshot.id)};
      if (draft.next() === 'keep') return {file: await keep(draft, snapshot)};
      return {file: await storage.saveSetlist(snapshot, draft.baseline)};
    },
    async replaced(draft, stored, leaving) {
      draft.ask();
      const {name} = draft.setlist;
      if (stored) {
        const choice = await askConflict<'here' | 'there'>(
          'Endret i en annen fane',
          `Setlisten "${name}" er endret både her og i en annen fane. Hvilken versjon skal gjelde?`,
          [
            {id: 'here', label: 'Denne fanen', value: 'here'},
            {id: 'there', label: 'Den andre fanen', value: 'there', primary: true},
          ],
        );
        if (!choice) throw new ChoicePostponed();
        if (choice === 'here') draft.overwrite(stored);
        else draft.fetch();
        return;
      }
      const choice = await askConflict<'delete' | 'keep'>(
        'Slettet i en annen fane',
        `Setlisten "${name}" er slettet i en annen fane. Vil du beholde den?`,
        [
          {id: 'delete', label: 'Slett', value: 'delete'},
          {id: 'keep', label: 'Behold', value: 'keep', primary: true},
        ],
      );
      if (!choice) throw new ChoicePostponed();
      if (choice === 'keep') draft.keep();
      else {
        draft.discard();
        options.deleted(leaving());
      }
    },
  };
  /**
   * Behold (#302): setlisten lagres på nytt i sangboken sin. Er sangboken også slettet, åpnes bokvalget som
   * for en ny sang, og Avbryt der utsetter valget.
   */
  async function keep(draft: SetlistDraft, setlist: Setlist) {
    let saved: Setlist | null;
    try {
      saved = await storage.keepSetlist(setlist, setlist.songbookId);
    } catch (error) {
      if (!(error instanceof MissingSongbookError)) throw error;
      saved = await library.saveInBook(
        setlist.songbookId,
        () => mode,
        book => storage.keepSetlist(setlist, book),
      );
    }
    if (!saved) {
      draft.ask();
      throw new ChoicePostponed();
    }
    options.kept(saved.id);
    return saved;
  }
  const saver = createDraftSaver(kind, library, options.files, {
    draft: () => draft,
    dirty: () => Boolean(draft?.dirty()),
    confirmLeave,
  });

  function setEditing(next: boolean) {
    editing = next;
    marked = undefined;
    mode.replaceChildren(icon(editing ? 'visning' : 'rediger'), textSpan(editing ? 'Visning' : 'Rediger'));
    mode.setAttribute('aria-label', editing ? 'Visning' : 'Rediger');
    draw();
  }
  function draw() {
    const setlist = current();
    if (!setlist) return;
    heading.textContent = setlist.name;
    setPageTitle('setlist', setlist.name);
    add.hidden = !editing;
    // F03/F04: radtrykk åpner elementet i Visning og gjør ingenting i Rediger. Radmenyen og
    // flyttehåndtaket finnes bare i Rediger.
    const contents = rowContents(setlist);
    drawn = shownContent(setlist, contents);
    waiting = false;
    const count = setlist.items.length;
    list.replaceChildren(
      ...setlist.items.map((item, index) => {
        const content = contents[index];
        if (!editing) {
          const {row, main} = listRow({...content, choose: () => options.open(item)});
          row.dataset.itemId = item.id;
          main.id = `setlist-row-${item.id}`;
          if (item.id === marked) {
            main.classList.add('row-selected');
            main.setAttribute('aria-current', 'true');
          }
          return row;
        }
        const {row, more} = listRow({...content, menu: opener => itemMenu(opener, item)});
        row.dataset.itemId = item.id;
        more.id = `setlist-item-menu-${item.id}`;
        // F21/F22: flyttehåndtaket står ytterst til venstre, bare i Rediger.
        const handle = rowHandle(
          row,
          `Flytt ${content.title}, plass ${index + 1} av ${count}`,
          to => void moveRow(item, to),
          // En oppdatering som kom under flyttingen, tegnes når raden slippes. Ble raden flyttet,
          // tegnes listen etter lagringen.
          moved => {
            if (waiting && !moved) redraw();
          },
        );
        handle.id = `setlist-item-handle-${item.id}`;
        row.prepend(handle);
        return row;
      }),
    );
    drawStatus();
  }
  /** Teksten for en tom setliste. */
  function drawStatus() {
    const setlist = current();
    if (!setlist) return;
    status.classList.toggle('empty-library', !setlist.items.length);
    status.textContent = setlist.items.length
      ? ''
      : editing
        ? 'Setlisten er tom. Bruk plussknappen for å legge til sanger.'
        : receivedSetlist(setlist)
          ? 'Setlisten er tom.'
          : 'Setlisten er tom. Velg Rediger for å legge til sanger.';
  }

  function rowContents(setlist: Setlist) {
    const songs = new Map(options.songs().map(song => [song.id, song]));
    return setlist.items.map(item => rowContent(item, songs));
  }
  const shownContent = (setlist: Setlist, contents: ReturnType<typeof rowContents>) =>
    JSON.stringify([editing, marked, setlist.name, setlist.items.map(item => item.id), contents]);
  /**
   * Tegner listen på nytt bare når det den viser, er endret, og aldri midt i en flytting, så fokus,
   * åpne menyer og flyttingen beholdes.
   */
  function redraw() {
    const setlist = current();
    if (!setlist) return;
    if (list.classList.contains('list-dragging')) {
      waiting = true;
      return;
    }
    if (shownContent(setlist, rowContents(setlist)) !== drawn) draw();
    else waiting = false;
  }
  /** F08/F09: sangrader har undertekst; pauser og påminnelser har ikon foran teksten. */
  function rowContent(item: SetlistItem, songs: ReadonlyMap<string, Song>) {
    if (item.type === 'pause') return {title: noteTitle(item), details: [], note: 'pause'};
    if (item.type === 'reminder') return {title: noteTitle(item), details: [], note: 'paaminnelse'};
    const song = songs.get(item.songId);
    return {
      title: song?.title ?? item.title,
      // F23: en sang som mangler i biblioteket, viser tittelen og den sist kjente tonearten.
      details: song ? options.details(song) : item.key ? [item.key] : [],
    };
  }
  /** F18/F19: nye pauser og påminnelser legges nederst. */
  function addNoteRow(type: 'pause' | 'reminder') {
    if (!draft) return;
    noteDialog({
      type,
      opener: add,
      save: note => save(items => addNote(items, note, crypto.randomUUID())),
    });
  }
  /** F20: Endre åpner samme dialog med gjeldende verdier. */
  function editNoteRow(opener: HTMLButtonElement, item: SetlistItem & {type: 'pause' | 'reminder'}) {
    if (!draft) return;
    noteDialog({
      type: item.type,
      initial: item,
      opener,
      save: note => save(items => changeNote(items, item.id, note)),
      // Raden tegnes på nytt, så fokus går til den nye radmenyen.
      saved: () => document.getElementById(`setlist-item-menu-${item.id}`)?.focus({preventScroll: true}),
    });
  }
  /**
   * F12–F17: Legg til sanger er fast fullskjerm, som Råtekst. Sangbokfilteret står i en egen seksjon
   * øverst, sanglisten fyller resten og E03 står nederst, så dialogen aldri endrer størrelse.
   */
  function chooseSongs() {
    const setlist = current();
    if (!setlist) return;
    const books = [...options.books()].sort((a, b) => a.name.localeCompare(b.name, 'nb'));
    // F13: filteret starter på setlistens egen sangbok, og valget lagres ikke.
    let book: string | null = books.some(known => known.id === setlist.songbookId) ? setlist.songbookId : null;
    /** F16: rekkefølgen sangene ble valgt i. */
    const chosen: string[] = [];
    const present = setlistSongIds(setlist.items);
    const available = options
      .songs()
      .filter(song => !present.has(song.id))
      .sort((a, b) => a.title.localeCompare(b.title, 'nb') || a.id.localeCompare(b.id));
    const box = dialogFrame('Legg til sanger', 'original-editor add-songs');
    const filter = songbookFilter(
      'add-songs-songbook',
      null,
      () => books,
      () => book,
      id => {
        book = id;
        filter.render();
        drawSongs();
      },
    );
    filter.render();
    const filterSection = document.createElement('div');
    filterSection.className = 'add-songs-filter';
    filterSection.append(filter.button);
    const songList = document.createElement('div');
    songList.className = 'song-choices';
    songList.setAttribute('role', 'listbox');
    songList.setAttribute('aria-label', 'Sanger');
    songList.setAttribute('aria-multiselectable', 'true');
    arrowNavigation(songList, () => [...songList.querySelectorAll<HTMLButtonElement>('.selectable-row')]);
    const empty = document.createElement('p');
    empty.className = 'add-songs-empty';
    const cancel = () => {
      if (!saving) lifecycle.close();
    };
    const actions = dialogFooter([
      {id: 'cancel', label: 'Avbryt', icon: 'avbryt', run: cancel},
      {id: 'add', label: 'Legg til', icon: 'legg-til', primary: true, disabled: true, run: () => void confirm()},
    ]);
    const confirmButton = actions.querySelector<HTMLButtonElement>('[data-action=add]')!;
    let saving = false;
    function drawSongs() {
      const names = new Map(books.map(known => [known.id, known.name]));
      const shown = available.filter(song => book === null || song.songbookId === book);
      const rows = shown.map(song => {
        const row = selectableRow(
          song.title,
          chosen.includes(song.id),
          () => {
            const index = chosen.indexOf(song.id);
            if (index < 0) chosen.push(song.id);
            else chosen.splice(index, 1);
            setRowSelected(row, index < 0, 'aria-selected');
            confirmButton.disabled = !chosen.length;
          },
          // F14: ved Alle står sangboken under tittelen.
          {compact: true, detail: book === null ? names.get(song.songbookId) : undefined},
        );
        row.dataset.songId = song.id;
        row.tabIndex = -1;
        return row;
      });
      if (rows[0]) rows[0].tabIndex = 0;
      songList.replaceChildren(...rows);
      songList.scrollTop = 0;
      empty.textContent = rows.length
        ? ''
        : available.length
          ? 'Ingen flere sanger i denne sangboken. Velg en annen sangbok.'
          : 'Alle sangene står allerede i setlisten.';
      songList.hidden = !rows.length;
      empty.hidden = Boolean(rows.length);
    }
    function setBusy(busy: boolean) {
      saving = busy;
      box.toggleAttribute('aria-busy', busy);
      filter.button.disabled = busy;
      actions.querySelectorAll('button').forEach(button => {
        button.disabled = busy;
      });
      if (!busy) confirmButton.disabled = !chosen.length;
    }
    async function confirm() {
      if (saving || !chosen.length) return;
      setBusy(true);
      const songs = chosen.map(id => available.find(song => song.id === id)!);
      await save(items =>
        addSongs(
          items,
          songs.map(song => ({id: song.id, title: song.title, key: parseChordPro(song.original, song.title).key})),
          () => crypto.randomUUID(),
        ),
      );
      saving = false;
      lifecycle.close();
    }
    drawSongs();
    box.append(controlHeading('Legg til sanger', 'legg-til'), filterSection, songList, empty, actions);
    document.body.classList.add('original-open');
    const lifecycle = openDialog(box, {
      opener: add,
      focus: filter.button,
      place: () => placeOverlay(box, undefined, {fullscreen: true}),
      cancel,
      closed: () => document.body.classList.remove('original-open'),
    });
  }
  /** F10: Fjern på alle elementer, og Endre på pauser og påminnelser. */
  function itemMenu(opener: HTMLButtonElement, item: SetlistItem) {
    const remove = {name: 'Fjern', icon: 'fjern', run: () => void removeRow(item)};
    contextMenu(
      opener,
      item.type === 'song'
        ? [remove]
        : [{name: 'Endre', icon: 'rediger', run: () => editNoteRow(opener, item)}, remove],
      'below',
    );
  }
  /** F21/F22: den nye rekkefølgen lagres med en gang, og fokus blir på radens håndtak. */
  async function moveRow(item: SetlistItem, to: number) {
    const focused = document.activeElement?.id === `setlist-item-handle-${item.id}`;
    const saved = save(items => moveItem(items, item.id, to));
    if (focused) document.getElementById(`setlist-item-handle-${item.id}`)?.focus({preventScroll: true});
    await saved;
  }
  async function removeRow(item: SetlistItem) {
    const setlist = current();
    if (!setlist) return;
    const index = setlist.items.findIndex(known => known.id === item.id);
    const saved = save(items => removeItem(items, item.id));
    // Fokus går til menyen på raden som tok plassen, ellers forrige rad, ellers plussknappen.
    const menus = [...list.querySelectorAll<HTMLButtonElement>('.row-menu')];
    (menus[Math.min(index, menus.length - 1)] ?? add).focus();
    await saved;
  }
  /**
   * F05: hver endring vises og lagres med en gang, gjennom den felles lagringen av utkastet som en
   * sangs endring (#180 5). En mislykket lagring lar endringen stå.
   */
  async function save(change: (items: SetlistItem[]) => SetlistItem[]) {
    if (!draft) return;
    draft.change(change);
    draw();
    saver.edited();
    await saver.flush();
  }

  return {
    modeButton: mode,
    /**
     * F02: en tom setliste åpner i Rediger, en med innhold i Visning. En mottatt setliste har bare
     * Visning (#128 F08).
     */
    show(setlist: Setlist, edit: boolean) {
      const received = receivedSetlist(setlist);
      draft = setlistDraft(setlist);
      marked = undefined;
      // The page shows its header action; a received setlist has none.
      if (received) delete mode.dataset.pageAction;
      else mode.dataset.pageAction = 'setlist';
      mode.hidden = received;
      setEditing(edit && !received);
      void options
        .files()
        .open('setlist', setlist.id, edit)
        // Kan synkpausen ikke lagres, kan brukeren arbeide videre uten melding (#299).
        .catch(() => {});
    },
    editing: () => editing,
    /**
     * #119 F28: setlisten vises igjen med elementet markert og plassert nær vertikal midtstilling,
     * innenfor listens naturlige grenser og uten scrollanimasjon. Raden får fokus.
     */
    mark(itemId: string) {
      marked = itemId;
      draw();
      const row = document.getElementById(`setlist-row-${itemId}`);
      if (!row) {
        window.scrollTo({top: 0, behavior: 'instant'});
        heading.focus({preventScroll: true});
        return;
      }
      const rect = row.getBoundingClientRect(),
        top = readingTop(),
        centre = top + (innerHeight - top) / 2,
        limit = document.documentElement.scrollHeight - innerHeight;
      window.scrollTo({
        top: Math.max(0, Math.min(limit, scrollY + rect.top + rect.height / 2 - centre)),
        behavior: 'instant',
      });
      row.focus({preventScroll: true});
    },
    /** Viser lagret innhold og bibliotekets gjeldende sanger, bare der noe er endret. */
    update(setlist: Setlist) {
      if (current()?.id !== setlist.id) return;
      draft!.stored(setlist);
      redraw();
    },
    /**
     * Før brukeren går ut av setlisten, som for en sang: lagringen fullføres, og er noe fortsatt
     * ulagret, spør appen om det skal lagres. Gir false hvis brukeren blir. Lagringen kan prøves i
     * omtrent ett sekund, og imens kan setlisten verken endres eller forlates en gang til (#299).
     */
    async leave() {
      if (!draft) return true;
      if (section.inert) return false;
      section.inert = true;
      try {
        return await saver.leave();
      } finally {
        section.inert = false;
      }
    },
    /** Lukker setlisten; utgangen venter på at økten lukkes (#180). */
    async close() {
      draft = undefined;
      saver.reset();
      setPageTitle('setlist', undefined);
      editing = false;
      mode.hidden = true;
      list.replaceChildren();
      await options.files().close('setlist');
    },
    dirty: () => Boolean(draft?.dirty() || saver.pending()),
    settled: () => saver.settle(),
  };
}

function textSpan(text: string) {
  const span = document.createElement('span');
  span.textContent = text;
  return span;
}
