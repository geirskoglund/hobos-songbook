import {songbookName, type Songbook} from '../domain/songbook.ts';
import {
  byField,
  fileFields,
  type FileField,
  type LibraryFiles,
  type LibrarySnapshot,
  type songStorage,
} from '../storage/songs.ts';
import {controlHeading, dialogFooter, dialogFrame, textInput} from './controls.ts';
import {openDialog, confirmTransferCopy} from './dialog.ts';
import {choiceControl, contextMenu, floatingAction, listRow, songCount} from './list-controls.ts';
import {nameDialog} from './name-dialog.ts';
import {currentPage} from './layout.ts';
import type {Messages} from './messages.ts';
import {copyText} from './clipboard.ts';
import {SyncFailure} from '../core/failure.ts';
import {songbookDownload} from '../domain/download.ts';
import {downloadFile} from './download.ts';

export function startSongbooks(
  storage: ReturnType<typeof songStorage>,
  messages: Messages,
  options: {
    changed: (snapshot: LibrarySnapshot) => void;
    /** Leser biblioteket på nytt, med sangene og setlistene; det leste kommer gjennom `accept`. */
    read: () => Promise<boolean>;
    /** Hvorfor biblioteket ikke kan leses, til det er lest. */
    readError: () => string | undefined;
    openBook: (id: string) => void;
    account: () => string | undefined;
    shareBook: (id: string) => Promise<string | undefined>;
    /** The account's imports, with this device's songbook IDs. */
    imports: () => Promise<{songbookId: string}[]>;
  },
) {
  const list = document.getElementById('songbook-list')!,
    status = document.getElementById('songbooks-status')!;
  let snapshot: LibrarySnapshot = {songs: [], songbooks: [], personal: [], setlists: []},
    writing: Promise<void> | undefined,
    nameEditor: ReturnType<typeof nameDialog> | undefined,
    sharing = false;
  const add = floatingAction('Ny sangbok', () => edit(add));
  add.id = 'add-songbook';
  add.disabled = true;
  document.getElementById('songbooks')!.append(add);
  const books = (exclude?: string) =>
    snapshot.songbooks.filter(book => book.id !== exclude).sort((a, b) => a.name.localeCompare(b.name, 'nb'));
  /** Filene av filtypen i sangboken. */
  const filesIn = (field: FileField, id: string) =>
    (snapshot[field] as {songbookId: string}[]).filter(file => file.songbookId === id);
  /** Hvor mange filer av hver filtype sangboken har. */
  const counts = (id: string) => byField(field => filesIn(field, id).length);
  /** Ordet for én og flere filer av filtypen, i spørsmålet før slettingen. */
  const fileWords: Record<FileField, [string, string]> = {
    songs: ['sang', 'sanger'],
    setlists: ['setliste', 'setlister'],
  };
  function draw() {
    list.replaceChildren();
    const error = options.readError();
    status.textContent = error ?? '';
    if (error) {
      add.disabled = true;
      return;
    }
    for (const book of books()) {
      const {row, main, more} = listRow({
        title: book.name,
        details: [songCount(filesIn('songs', book.id).length)],
        choose: () => options.openBook(book.id),
        menu: opener =>
          contextMenu(
            opener,
            [
              {name: 'Endre navn', icon: 'rediger', run: () => edit(opener, book)},
              ...(options.account()
                ? [
                    {
                      name: 'Kopier delingslenke',
                      icon: 'status-delt',
                      disabled: !navigator.onLine || sharing,
                      run: () => {
                        void copyShare(book.id);
                      },
                    },
                  ]
                : []),
              {name: 'Last ned', icon: 'eksporter', run: () => void download(book)},
              {name: 'Slett', icon: 'slett', run: () => void remove(opener, book)},
            ],
            'below',
          ),
      });
      main.id = `songbook-${book.id}`;
      main.dataset.songbookId = book.id;
      more.id = `songbook-menu-${book.id}`;
      list.append(row);
    }
    add.disabled = false;
  }
  /**
   * #207: Last ned gir sangbokens sanger slik de ligger på enheten nå, som én ZIP med `.cho`-filer, uten
   * setlister og personlige lag. Dropbox-stien fra synken på enheten gir fast rekkefølge når to sanger
   * får samme filnavn.
   */
  async function download(book: Songbook) {
    const library = await storage.library();
    const ids = library.songs.filter(song => song.songbookId === book.id).map(song => song.id);
    const paths = await storage.songPaths(ids, options.account()).catch(() => ({}));
    const file = songbookDownload(library, book.id, paths);
    downloadFile(file.filename, file.data);
  }
  function accept(next: LibrarySnapshot) {
    snapshot = next;
    // En lesefeil fjernes også når en annen side er åpen, så den ikke vises når brukeren kommer hit.
    if (currentPage() === 'songbooks' || status.textContent) draw();
  }
  async function refresh(render = currentPage() === 'songbooks') {
    add.disabled = true;
    const read = await options.read();
    if (render && currentPage() !== 'songbooks') draw();
    return read;
  }
  /**
   * Kopier delingslenke. Status og resultat vises i meldingsboksen. Går brukeren ut av Sangbøker før lenken
   * er klar, er forsøket avbrutt, også om brukeren kommer tilbake før svaret (#297).
   */
  async function copyShare(id: string, authorized = true) {
    if (!authorized) {
      messages
        .begin('share-link')
        .error('Dropbox ga ikke tilgang til delingslenker. Velg Kopier delingslenke for å prøve igjen.');
      return;
    }
    const account = options.account();
    if (!account || sharing || !navigator.onLine || currentPage() !== 'songbooks') return;
    sharing = true;
    const message = messages.begin('share-link');
    let left = false;
    const leave = () => {
      if (currentPage() === 'songbooks') return;
      left = true;
      message.cancel();
    };
    document.addEventListener('app-layout', leave);
    const linkDone = () => document.removeEventListener('app-layout', leave);
    const stillHere = () => options.account() === account && !left;
    message.status('Henter delingslenke fra Dropbox…');
    try {
      const url = await options.shareBook(id);
      linkDone();
      if (!stillHere()) return message.cancel();
      if (!url) return message.end();
      try {
        await copyText(url, document.getElementById('songbooks')!);
        message.info('Delingslenken er kopiert.');
      } catch {
        message.end();
        if (options.account() !== account || currentPage() !== 'songbooks') return;
        const box = dialogFrame('Delingslenke', 'name-dialog');
        const heading = controlHeading('Kopier delingslenken', 'status-delt');
        const content = document.createElement('div');
        const hint = document.createElement('p');
        hint.textContent = 'Kopier lenken fra feltet nedenfor.';
        const field = textInput('manual-share-link', url, 'Delingslenke');
        field.readOnly = true;
        field.dataset.copyable = '';
        content.append(hint, field);
        const actions = dialogFooter([{id: 'close', label: 'Lukk', icon: 'kryss', run: () => lifecycle.close()}]);
        box.append(heading, content, actions);
        const lifecycle = openDialog(box, {
          opener: document.getElementById(`songbook-menu-${id}`) ?? add,
          focus: field,
        });
        field.select();
      }
    } catch (error) {
      if (!stillHere()) message.cancel();
      else
        message.error(
          error instanceof SyncFailure && /^(dropbox\.sharing-|publication\.shared-folder)/.test(error.info.stage)
            ? error.message
            : navigator.onLine
              ? 'Kunne ikke hente delingslenken fra Dropbox. Prøv igjen.'
              : 'Uten nett. Delingslenken krever forbindelse til Dropbox.',
        );
    } finally {
      linkDone();
      sharing = false;
    }
  }
  function edit(opener: HTMLElement, book?: Songbook, selected?: (id: string) => void) {
    const id = book?.id ?? crypto.randomUUID();
    nameEditor = nameDialog({
      title: book ? 'Endre navn på sangbok' : 'Ny sangbok',
      id: 'songbook-name',
      initial: book?.name,
      opener,
      validate: value => songbookName(value, snapshot.songbooks, book?.id),
      save: async name => {
        const saved = await (book ? storage.renameSongbook(id, name) : storage.createSongbook(id, name));
        snapshot = {...snapshot, songbooks: [...snapshot.songbooks.filter(item => item.id !== id), saved]};
        accept(snapshot);
        options.changed(snapshot);
        // A committed write remains committed even if the follow-up read fails.
        await refresh();
      },
      saved: () => {
        if (selected) selected(id);
        else (document.getElementById(`songbook-menu-${id}`) ?? add).focus({preventScroll: true});
      },
    });
  }
  function targetControl(initial: string | null, change: () => void, exclude?: string) {
    let selected = initial;
    const control = choiceControl({
      name: 'Sangbok',
      choices: books(exclude),
      selected,
      choose: id => {
        selected = id;
        update();
      },
      create: () =>
        edit(control.value, undefined, id => {
          selected = id;
          update();
        }),
    });
    const valid = () => books(exclude).some(book => book.id === selected);
    const update = () => {
      control.update({choices: books(exclude), selected});
      change();
    };
    return {...control, update, valid, selected: () => (valid() ? selected : null)};
  }
  /**
   * Continue runs directly in the click handler, preserving Safari file-picker activation. `exclude` is a
   * songbook that cannot be chosen (#201: the song's own).
   */
  function chooseTarget(
    title: string,
    opener: HTMLElement,
    initial: string | null,
    accepted: (id: string) => void,
    cancelled?: () => void,
    exclude?: string,
  ) {
    const box = dialogFrame(title, 'choice-picker');
    const target = targetControl(
      initial,
      () => {
        proceed.disabled = !target.valid();
      },
      exclude,
    );
    const cancel = () => {
      lifecycle.close();
      cancelled?.();
    };
    const actions = dialogFooter([
      {id: 'cancel', label: 'Avbryt', icon: 'avbryt', run: cancel},
      {
        id: 'continue',
        label: 'Fortsett',
        icon: 'ok',
        primary: true,
        run: () => {
          const id = target.selected();
          if (id) {
            lifecycle.close();
            accepted(id);
          }
        },
      },
    ]);
    const proceed = actions.querySelector<HTMLButtonElement>('[data-action=continue]')!;
    target.update();
    box.append(controlHeading(title, 'sangbok'), target.element, actions);
    const lifecycle = openDialog(box, {opener, focus: target.value, cancel});
  }
  async function remove(opener: HTMLElement, book: Songbook) {
    // #108: an import follows its songbook to the target, so a songbook with one is never empty.
    const imports = (await options.imports().catch(() => [])).filter(item => item.songbookId === book.id).length;
    const box = dialogFrame('Slett sangbok', 'choice-picker');
    const heading = controlHeading('Slett sangbok', 'sangbok');
    const content = document.createElement('div'),
      text = document.createElement('p'),
      error = document.createElement('p');
    content.className = 'choice-picker-body';
    error.setAttribute('role', 'alert');
    let affected = counts(book.id),
      last = snapshot.songbooks.length <= 1;
    const target = targetControl(null, update, book.id);
    const targetArea = target.element;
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
    const deleteButton = actions.querySelector<HTMLButtonElement>('[data-action=delete]')!;
    function update() {
      // #119 F37: en sangbok med filer er ikke tom; filene av hver filtype følger til målboken.
      const contents = [
        ...fileFields.flatMap(field =>
          affected[field] ? [`${affected[field]} ${fileWords[field][affected[field] === 1 ? 0 : 1]}`] : [],
        ),
        ...(imports ? [`${imports} ${imports === 1 ? 'import' : 'importer'}`] : []),
      ];
      const songs = affected.songs;
      text.textContent = last
        ? 'Den siste sangboken kan ikke slettes. Opprett en annen sangbok først.'
        : contents.length
          ? `Slett «${book.name}» og overfør ${contents.join(' og ')} til en annen sangbok.${(songs || affected.setlists) && options.account() ? ' Egne sanger og setlister blir private i målboken.' : ''} ${songs ? 'Sanginnhold, tilpasninger og setlister beholdes.' : affected.setlists ? 'Setlistene beholdes.' : ''}`.trimEnd()
          : `Vil du slette den tomme sangboken «${book.name}»?`;
      targetArea.hidden = !contents.length || last;
      deleteButton.disabled = last || Boolean(contents.length && !target.valid());
    }
    target.update();
    content.append(text, targetArea, error);
    box.append(heading, content, actions);
    const lifecycle = openDialog(box, {opener, focus: actions.querySelector('button')!, cancel});
    async function confirm() {
      if (writing || deleteButton.disabled) return;
      actions.querySelectorAll('button').forEach(button => {
        button.disabled = true;
      });
      target.setDisabled(true);
      writing = (async () => {
        try {
          const accountId = options.account(),
            plan = await storage.prepareTransfer(book.id, target.selected(), accountId);
          const destination = snapshot.songbooks.find(item => item.id === target.selected())?.name ?? '';
          for (const match of plan.matches)
            if (!(await confirmTransferCopy(match.field, match.title, match.filename, destination, deleteButton))) {
              lifecycle.close();
              return;
            }
          await storage.deleteSongbook(book.id, target.selected(), {plan, accountId});
          const index = books().findIndex(item => item.id === book.id);
          // Filene av hver filtype står i målboken, som i lageret.
          snapshot = {
            ...snapshot,
            ...(byField(field =>
              (snapshot[field] as {songbookId: string}[]).map(file =>
                file.songbookId === book.id ? {...file, songbookId: target.selected()!} : file,
              ),
            ) as unknown as LibraryFiles),
            songbooks: snapshot.songbooks.filter(item => item.id !== book.id),
          };
          draw();
          options.changed(snapshot);
          lifecycle.close();
          await refresh();
          (
            list.querySelectorAll<HTMLButtonElement>('.row-choice')[Math.min(index, snapshot.songbooks.length - 1)] ??
            add
          ).focus({preventScroll: true});
        } catch (cause) {
          await refresh();
          affected = counts(book.id);
          last = snapshot.songbooks.length <= 1;
          error.textContent = cause instanceof Error ? cause.message : 'Kunne ikke slette sangboken. Prøv igjen.';
          actions.querySelectorAll('button').forEach(button => {
            button.disabled = false;
          });
          target.setDisabled(false);
          target.update();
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
    accept,
    /** Biblioteket kan ikke leses: listen er tom, med årsaken på listens plass. */
    unreadable: draw,
    refresh,
    chooseTarget,
    targetControl,
    bookName: (id: string) => snapshot.songbooks.find(book => book.id === id)?.name,
    copyShare,
    dirty: () => Boolean(writing || nameEditor?.dirty()),
    beforeUpdate: async () => {
      if (writing) await writing;
      await nameEditor?.beforeUpdate('Du har et ulagret sangboknavn. Lagre eller avbryt før oppdatering.');
    },
  };
}
