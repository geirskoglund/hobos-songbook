import type {Song} from '../core/song.ts';
import {parseChordPro} from '../domain/chordpro.ts';
import {addSongs, type Setlist} from '../domain/setlist.ts';
import type {Songbook} from '../domain/songbook.ts';
import type {songStorage} from '../storage/songs.ts';
import {actionButton, controlHeading, dialogFooter, dialogFrame, icon} from './controls.ts';
import {openDialog} from './dialog.ts';
import {byId} from './dom.ts';
import {
  arrowNavigation,
  choiceControl,
  contextMenu,
  floatingAction,
  listRow,
  selectableRow,
  setRowSelected,
} from './list-controls.ts';

/**
 * Setlistens detaljside med Visning og Rediger (#119 F01–F05). Endringer lagres med en gang, og
 * oversikten får den lagrede setlisten tilbake.
 */
export function setlistPage(
  storage: ReturnType<typeof songStorage>,
  options: {
    songs: () => readonly Song[];
    books: () => readonly Songbook[];
    /** Sangbokvalget som Sanger, Setlister og Publisering deler. */
    selectedBook: () => string | null;
    changed: (setlist: Setlist) => void;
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
  let current: Setlist | undefined,
    editing = false,
    writing: Promise<unknown> | undefined;

  /** F01: samme midtstilte headerhandling som sangvisningen. */
  const mode = actionButton('Rediger', () => setEditing(!editing), 'rediger');
  mode.id = 'setlist-mode';
  mode.dataset.pageAction = 'setlist';
  mode.hidden = true;
  /** F07: H01 åpner H04 med elementtypene. Pause og Påminnelse kommer i del 2. */
  const add = floatingAction('Legg til', () =>
    contextMenu(add, [
      {name: 'Sanger', icon: 'legg-til', run: chooseSongs},
      {name: 'Pause', icon: 'pause', run: () => undefined, disabled: true},
      {name: 'Påminnelse', icon: 'paaminnelse', run: () => undefined, disabled: true},
    ]),
  );
  add.id = 'add-setlist-item';
  add.setAttribute('aria-haspopup', 'menu');
  add.setAttribute('aria-expanded', 'false');
  section.append(status, list, add);

  function setEditing(next: boolean) {
    editing = next;
    mode.replaceChildren(icon(editing ? 'visning' : 'rediger'), textSpan(editing ? 'Visning' : 'Rediger'));
    mode.setAttribute('aria-label', editing ? 'Visning' : 'Rediger');
    draw();
  }
  function draw() {
    if (!current) return;
    heading.textContent = current.name;
    add.hidden = !editing;
    // F03/F04: radtrykk åpner elementet i Visning (del 5) og gjør ingenting i Rediger.
    const songs = new Map(options.songs().map(song => [song.id, song]));
    list.replaceChildren(
      ...current.items.map(item => {
        const {row} = listRow({title: songs.get(item.songId)?.title ?? item.title, details: []});
        row.dataset.itemId = item.id;
        return row;
      }),
    );
    status.textContent = current.items.length
      ? ''
      : editing
        ? 'Setlisten er tom. Bruk plussknappen for å legge til sanger.'
        : 'Setlisten er tom. Velg Rediger for å legge til sanger.';
    status.classList.toggle('empty-library', !current.items.length);
    status.hidden = Boolean(current.items.length);
  }

  /** F12–F17: Legg til sanger, bygget som D10 med verdifelt, valgliste og E03-footer. */
  function chooseSongs() {
    const setlist = current;
    if (!setlist) return;
    const books = [...options.books()].sort((a, b) => a.name.localeCompare(b.name, 'nb'));
    const remembered = options.selectedBook();
    let book = books.some(known => known.id === remembered) ? remembered : null;
    /** F16: rekkefølgen sangene ble valgt i. */
    const chosen: string[] = [];
    const present = new Set(setlist.items.map(item => item.songId));
    const available = options
      .songs()
      .filter(song => !present.has(song.id))
      .sort((a, b) => a.title.localeCompare(b.title, 'nb') || a.id.localeCompare(b.id));
    const box = dialogFrame('Legg til sanger', 'choice-picker add-songs');
    const control = choiceControl({
      name: 'Sangbok',
      choices: [{id: null, name: 'Alle'}, ...books],
      selected: book,
      // F13: valget i dialogen endrer ikke det lagrede sangbokvalget.
      choose: id => {
        book = id;
        control.update({choices: [{id: null, name: 'Alle'}, ...books], selected: book});
        drawSongs();
      },
    });
    const songList = document.createElement('div');
    songList.className = 'choice-list song-choices';
    songList.setAttribute('role', 'listbox');
    songList.setAttribute('aria-label', 'Sanger');
    songList.setAttribute('aria-multiselectable', 'true');
    arrowNavigation(songList, () => [...songList.querySelectorAll<HTMLButtonElement>('.selectable-row')]);
    const empty = document.createElement('p'),
      error = document.createElement('p');
    error.setAttribute('role', 'alert');
    const body = document.createElement('div');
    body.className = 'choice-picker-body';
    body.append(control.element, songList, empty, error);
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
      songList.hidden = !rows.length;
      empty.textContent = rows.length
        ? ''
        : available.length
          ? 'Ingen flere sanger i denne sangboken. Velg en annen sangbok.'
          : 'Alle sangene står allerede i setlisten.';
    }
    async function confirm() {
      if (saving || !chosen.length) return;
      saving = true;
      actions.querySelectorAll('button').forEach(button => {
        button.disabled = true;
      });
      control.setDisabled(true);
      error.textContent = '';
      const songs = chosen.map(id => available.find(song => song.id === id)!);
      try {
        await save(setlist!.id, items =>
          addSongs(
            items,
            songs.map(song => ({id: song.id, title: song.title, key: parseChordPro(song.original, song.title).key})),
            () => crypto.randomUUID(),
          ),
        );
        lifecycle.close();
      } catch (cause) {
        error.textContent = cause instanceof Error ? cause.message : 'Kunne ikke legge til sangene. Prøv igjen.';
        actions.querySelectorAll('button').forEach(button => {
          button.disabled = false;
        });
        control.setDisabled(false);
      } finally {
        saving = false;
      }
    }
    drawSongs();
    box.append(controlHeading('Legg til sanger', 'legg-til'), body, actions);
    const lifecycle = openDialog(box, {opener: add, focus: control.value, cancel});
  }
  /** F05: hver endring lagres med en gang. */
  async function save(id: string, change: Parameters<typeof storage.changeSetlistItems>[1]) {
    const pending = storage.changeSetlistItems(id, change);
    writing = pending;
    try {
      const saved = await pending;
      if (current?.id === saved.id) current = saved;
      options.changed(saved);
      draw();
    } finally {
      if (writing === pending) writing = undefined;
    }
  }

  return {
    modeButton: mode,
    /** F02: en ny, tom setliste åpner i Rediger, en eksisterende i Visning. */
    show(setlist: Setlist, edit: boolean) {
      current = setlist;
      mode.hidden = false;
      setEditing(edit);
    },
    editing: () => editing,
    close() {
      current = undefined;
      editing = false;
      mode.hidden = true;
      list.replaceChildren();
    },
    dirty: () => Boolean(writing),
    settled: async () => {
      await writing?.catch(() => undefined);
    },
  };
}

function textSpan(text: string) {
  const span = document.createElement('span');
  span.textContent = text;
  return span;
}
