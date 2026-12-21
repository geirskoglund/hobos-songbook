import {actionButton, icon} from './controls.ts';
import {byId, element} from './dom.ts';
import {currentPage, setFromSearch, showPage} from './layout.ts';
import {openRawEditor} from './original-editor.ts';
import {createSongEditor} from './song-editor.ts';
import {renderSongView, type SongView} from './song-view.ts';
import {createTempoPlayer} from './tempo-player.ts';
import {confirmLeave} from './leave-dialog.ts';
import {createDraftSaver, retried} from './draft-saver.ts';
import {songKind} from './song-draft.ts';
import {askConflict} from './dialog.ts';
import {attachAnnotationGeometry} from './annotations.ts';
import {attachSongSpacing} from './song-spacing.ts';
import {attachDynamicsProfile} from './dynamics-profile.ts';
import {captureView, restoreUpdateView, type UpdateView} from './update-view.ts';
import type {SongLibrary} from './song-library.ts';
import type {navigation} from './navigation.ts';
import type {Messages} from './messages.ts';
import {parseChordPro} from '../domain/chordpro.ts';
import {createEditSession, type EditSession} from '../domain/edit-session.ts';
import {newSong} from '../domain/original.ts';
import {shownTempo} from '../domain/song-details.ts';
import {importedSong} from '../domain/song.ts';
import type {Song, SongPersonal} from '../core/song.ts';
import type {songStorage} from '../storage/songs.ts';
import type {FilePage, OpenFiles} from './open-files.ts';

/**
 * Sangsiden: den åpne sangen, visningen av den og redigeringsløpet (Rediger/Visning, Råtekst,
 * lagring av utkast og spørsmålet om ulagrede endringer). Eier all tilstand om den åpne sangen.
 */
export function startSongPage(
  storage: ReturnType<typeof songStorage>,
  library: SongLibrary,
  files: OpenFiles,
  nav: ReturnType<typeof navigation>,
  messages: Messages,
  /** Laster appen på nytt; `unsaved` er siden som har en endring som ikke kan lagres (#300). */
  restart: (unsaved?: string) => Promise<void>,
  /** #303: brukeren lar sangen være slettet i en annen fane, og går dit sangen ble åpnet fra. */
  deleted: () => void,
) {
  const reader = byId('reader'),
    article = byId('song-content');
  let active: Song | null = null;
  let session: EditSession | undefined;
  let editing: UpdateView['editor'] | undefined;
  /** Raden i Sanger eller Søk sangen ble åpnet fra; Tilbake går dit (#180). */
  let listView: UpdateView | undefined;
  function returnTo(view: UpdateView | undefined) {
    listView = view;
    setFromSearch(view?.page === 'search');
  }
  let editor: ReturnType<typeof createSongEditor> | undefined;
  let originalModal: ReturnType<typeof openRawEditor> | undefined;
  let disposeView = () => {};
  /** Sangflaten som vises nå; en endring i redigeringen fylles inn i den (#220). */
  let shownView: SongView | undefined;
  let renderFrame = 0,
    repaintFrame = 0,
    visualPersonal = '',
    chartReleasedState = false;
  const chorusWrites = new Set<Promise<unknown>>();
  const tempoPlayer = createTempoPlayer();
  document.addEventListener('app-layout', () => {
    if (currentPage() !== 'reader') tempoPlayer.stop();
  });
  let sessionEdited = false,
    creating = false,
    leaving = false,
    switchingMode = false;
  const personalState = () => session!.personal;
  const dirty = () => Boolean(session?.dirty() || editor?.dirty() || originalModal?.dirty());
  const {kind, reset: resetNext} = songKind(storage, library, files, {
    messages,
    restart: () => void restart('song'),
    ask: askConflict,
    opener: () => (originalModal?.isOpen() ? byId('original-text') : editMenu),
    redraw: () => redraw(),
    moved: draft => (active = draft.song),
    deleted,
  });
  const saver = createDraftSaver(kind, library, () => files, {
    draft: () => (active ? session : undefined),
    dirty,
    holding: () => Boolean(editor?.dirty()),
    rawOpen: () => Boolean(originalModal?.isOpen()),
    saved: () => editor?.markSaved(),
    confirmLeave,
  });
  const {flush} = saver;
  const editMenu = actionButton(
    'Rediger',
    () => {
      if (!active || switchingMode || files.leaving()) return;
      switchingMode = true;
      editMenu.disabled = true;
      void (editing ? finishEdit() : beginEdit(active, 'reader')).finally(() => {
        switchingMode = false;
        editMenu.disabled = false;
      });
    },
    'rediger',
  );
  editMenu.id = 'edit-song';
  editMenu.hidden = true;

  function redraw() {
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      if (!active || !session) return;
      const view = captureView(null, {songId: active.id});
      view.chartReleased = chartReleasedState;
      void openSong(session.song, view, true);
    });
  }
  /** Tegner endringen inn i den viste sangflaten, uten å skjule, tømme eller rulle den (#220). */
  function repaint() {
    if (repaintFrame) return;
    repaintFrame = requestAnimationFrame(() => {
      repaintFrame = 0;
      if (!active || !session || !shownView) return;
      active = session.song;
      paintSong(session.song, session.personal, shownView);
    });
  }
  /** Editoren har endret økten. `source` betyr at originalteksten er endret. */
  function changed(source = false) {
    sessionEdited = true;
    if (active) saver.edited();
    const state = session!.personal,
      key = JSON.stringify([state.capo, state.chordGrid, state.tempo]);
    const tuning = reader.querySelector('.song-tuning');
    if (tuning) tuning.textContent = state.tuning || 'Standard stemming';
    if (source || visualPersonal !== key) {
      visualPersonal = key;
      repaint();
    } else editor?.refresh();
    void flush();
  }
  function showOriginal(first = false) {
    if (!active || !editor || originalModal?.isOpen()) return;
    editor.unmount();
    originalModal = openRawEditor(
      session!,
      async () => {
        const ok = await flush(true);
        if (ok) {
          const view = captureView(null, {songId: active!.id});
          view.chartReleased = chartReleasedState;
          await openSong(session!.song, view, true);
        }
        return ok;
      },
      () => {
        originalModal = undefined;
        if (first) {
          editing = undefined;
          void resetSong().then(() => {
            showPage('library');
            void library.refresh();
          });
        } else if (active && session) redraw();
      },
      editor.element.querySelector<HTMLElement>('[data-editor-tool=raw]')!,
    );
  }
  async function beginEdit(song: Song, from: 'reader' | 'library') {
    const returnView = captureView(from === 'reader' ? 'edit-song' : null, {
      songId: from === 'reader' ? song.id : null,
    });
    returnView.menu.open = false;
    nav.close(false);
    editing = {from, returnView};
    await openSong(song, from === 'reader' ? returnView : undefined, true);
    if (!document.body.classList.contains('editing-active')) editing = undefined;
  }
  async function finishEdit() {
    if (!active || leaving) return;
    leaving = true;
    try {
      if (session?.dirty() && !(await flush())) return;
      const view = captureView('edit-song', {songId: active.id});
      view.chartReleased = chartReleasedState;
      delete view.editor;
      editing = undefined;
      await openSong(session!.song, view, true);
    } finally {
      leaving = false;
    }
  }
  async function beginNewSong(songbookId: string) {
    if (blocked()) return;
    creating = true;
    nav.close(false);
    try {
      if (session && !(await saver.leave())) return;
      const song = newSong(songbookId);
      resetNext();
      session = createEditSession(song, {songId: song.id, chorus: {}, version: 3}, null);
      editing = {from: 'library'};
      await openSong(song, undefined, true);
      if (active) showOriginal(true);
      else {
        session = undefined;
        editing = undefined;
      }
    } finally {
      creating = false;
    }
  }
  /** Lagrer om refrenget er åpent. Kan valget ikke lagres, gjelder det så lenge sangen er åpen (#300). */
  function saveChorus(song: Song, occurrence: string, expanded: boolean) {
    session!.updateView({...session!.personal.chorus, [occurrence]: expanded});
    const write = storage
      .updatePersonal(song.id, current => ({...current, chorus: {...current.chorus, [occurrence]: expanded}}))
      .catch(() => {})
      .finally(() => chorusWrites.delete(write));
    chorusWrites.add(write);
  }
  /** Nummeret på siste åpning; går brukeren videre mens sangen åpnes, gjelder ikke åpningen lenger. */
  let opening = 0;
  /**
   * Setter synken på pause og henter det personlige laget før sangen vises. Mislykkes det, prøver appen på
   * nytt selv som når en endring skal lagres, før feilen vises (#300). Gir ingenting når sangen ikke skal
   * vises.
   */
  async function prepare(song: Song, draft?: SongPersonal): Promise<SongPersonal | undefined> {
    const turn = ++opening,
      page = currentPage(),
      message = messages.begin('open:song');
    const personal = await retried<SongPersonal>(
      async () => {
        // Mens en annen fane sperrer, svarer ikke synkpausen.
        if (storage.blocked()) return;
        if (active?.id !== song.id) await files.open('song', song.id, sessionEdited || Boolean(editing));
        return draft ?? (await storage.personal(song.id)) ?? {songId: song.id, chorus: {}, version: 3};
      },
      () => turn !== opening || page !== currentPage(),
    );
    if (turn !== opening) return;
    const left = page !== currentPage();
    if (personal && !left) return personal;
    returnTo(undefined);
    // Feilen venter ikke på økten: sperrer en annen fane, svarer den ikke.
    void files.close('song').catch(() => {});
    if (!left) message.error('Kunne ikke åpne sangen.', {label: 'Restart appen', run: () => void restart()});
  }
  async function openSong(song: Song, resume?: UpdateView, draft = false) {
    let personal = draft ? session?.personal : undefined;
    if (active?.id !== song.id || !personal) {
      personal = await prepare(song, personal);
      if (!personal) return;
    }
    if (resume?.editor) editing = resume.editor;
    if (!session || session.song.id !== song.id) {
      editor?.dispose();
      editor = undefined;
      resetNext();
      session = createEditSession(song, personal);
      chartReleasedState = Boolean(resume?.chartReleased);
    }
    const shown = session.song;
    personal = session.personal;
    active = shown;
    visualPersonal = JSON.stringify([personal.capo, personal.chordGrid, personal.tempo]);
    editMenu.hidden = false;
    editMenu.replaceChildren(icon(editing ? 'visning' : 'rediger'), element('span', editing ? 'Visning' : 'Rediger'));
    editMenu.setAttribute('aria-label', editing ? 'Visning' : 'Rediger');
    document.body.classList.toggle('editing-active', Boolean(editing));
    if (resume) reader.style.visibility = 'hidden';
    const view = paintSong(shown, personal);
    if (resume) await restoreUpdateView(resume, () => active?.id === shown.id);
    else {
      view.title.focus({preventScroll: true});
      window.scrollTo(0, 0);
    }
    reader.style.removeProperty('visibility');
  }
  /**
   * Tegner sangen og kobler redigeringen og visningshjelperne til den. Med `previous` fylles den
   * viste sangflaten på stedet; verktøylinjen og siden står da som de er.
   */
  function paintSong(shown: Song, personal: SongPersonal, previous?: SongView) {
    const parsed = parseChordPro(shown.original, shown.title);
    tempoPlayer.shown(shown.id, shownTempo(parsed.tempo, personal, importedSong(shown)) ?? 0);
    disposeView();
    editor?.unmount();
    if (!previous) editor?.element.remove();
    if (!editor) editor = createSongEditor(session!, changed, () => showOriginal(), messages);
    if (!editing) editor.leave();
    const view = renderSongView(
      article,
      {
        song: shown,
        parsed,
        personal,
        current: personalState,
        toolbar: editing ? editor.element : undefined,
        tempoButton: bpm => tempoPlayer.button(shown.id, bpm),
        chartReleased: chartReleasedState,
        chartChanged: released => (chartReleasedState = released),
        saveChorus: (occurrence, expanded) => saveChorus(shown, occurrence, expanded),
      },
      previous,
    );
    shownView = view;
    const body = view.body;
    if (!previous && editing?.annotation) {
      const selection = editing.annotation;
      const line = [...body.querySelectorAll<HTMLElement>('.song-line[data-occurrence]')].find(
        line => line.dataset.occurrence === selection.occurrence,
      );
      if (line) editor.select(line, personalState(), selection);
    }
    if (editing) editor.mount(body);
    if (!previous) showPage('reader');
    const disposeSpacing = attachSongSpacing(body);
    const disposeProfile = attachDynamicsProfile(body, parsed.hasDynamics);
    if (editing) body.dataset.editing = 'true';
    const disposeAnnotations = attachAnnotationGeometry(body);
    disposeView = () => {
      disposeSpacing();
      disposeProfile();
      view.disposeChart();
      disposeAnnotations();
    };
    return view;
  }
  async function resetSong() {
    opening++;
    await Promise.all(chorusWrites);
    sessionEdited = false;
    tempoPlayer.stop();
    cancelAnimationFrame(renderFrame);
    cancelAnimationFrame(repaintFrame);
    renderFrame = repaintFrame = 0;
    shownView = undefined;
    editMenu.hidden = true;
    document.body.classList.remove('editing-active');
    disposeView();
    disposeView = () => {};
    editor?.dispose();
    editor = undefined;
    article.replaceChildren();
    session = undefined;
    active = null;
    resetNext();
    saver.reset();
    await files.close('song');
  }
  /** En ny sang opprettes, sangen skifter til Visning, eller brukeren går ut av en fil. */
  const blocked = () => creating || leaving || files.leaving();
  return {
    editButton: editMenu,
    activeId: () => active?.id ?? null,
    editing: () => editing,
    blocked,
    /** Brukeren går ut av en fil, eller sangen skifter mellom Visning og Rediger. */
    switching: () => leaving || switchingMode || files.leaving(),
    dirty,
    /** Åpner sangen; `from` er listen sangen ble åpnet fra, som Tilbake går til. Gir false når den ikke åpnes. */
    open: async (song: Song, from?: UpdateView) => {
      // En ny sang er i ferd med å åpnes.
      if (creating) return false;
      returnTo(from);
      await openSong(song);
      return active?.id === song.id;
    },
    listReturn: () => listView,
    create: beginNewSong,
    /** Sangsiden i den felles økten: utgangen, ulagret-vernet og gjenopprettingen etter en oppdatering (#180). */
    file: {
      holder: kind.holder,
      /**
       * Lagringen kan prøves i omtrent ett sekund, og imens kan sangen verken endres eller forlates en gang
       * til, som en setliste (#300).
       */
      async leave() {
        editor?.settle();
        if (!session) return true;
        const focused = document.activeElement as HTMLElement | null;
        let left = false;
        reader.inert = true;
        try {
          return (left = await saver.leave());
        } finally {
          reader.inert = false;
          if (!left && reader.contains(focused)) focused!.focus({preventScroll: true});
        }
      },
      async close() {
        editing = undefined;
        returnTo(undefined);
        await resetSong();
      },
      file: view => view.songId,
      dirty,
      /** Avslutter lagring og refrengvalg før appen lastes på nytt. */
      async settle() {
        await saver.settle();
        await Promise.all(chorusWrites);
      },
      view: () => ({
        songId: active?.id ?? null,
        libraryReturn: listView,
        editor: editing ? {...editing, annotation: editor?.selection()} : undefined,
      }),
      async reopen(id, view) {
        const song = library.find(id);
        returnTo(view.libraryReturn);
        if (!song) return false;
        await openSong(song, view);
        return active?.id === id || 'unopened';
      },
      forget(view) {
        view.songId = null;
        delete view.editor;
        delete view.libraryReturn;
        if (view.page === 'reader') view.page = 'library';
      },
    } satisfies FilePage,
  };
}
