import {actionButton, icon} from './controls.ts';
import {byId, element} from './dom.ts';
import {currentPage, showPage} from './layout.ts';
import {openRawEditor} from './original-editor.ts';
import {createSongEditor} from './song-editor.ts';
import {renderSongView, type SongView} from './song-view.ts';
import {createTempoPlayer} from './tempo-player.ts';
import {ChoicePostponed, createDraftSaver, failureCause, retryPauses, type DraftKind} from './draft-saver.ts';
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
import {copyPersonal, importedSong} from '../domain/song.ts';
import {MissingSongbookError} from '../domain/songbook.ts';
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
  /** Raden i Sanger sangen ble åpnet fra; Tilbake går dit (#180). */
  let listView: UpdateView | undefined;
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
  let sessionEdited = false,
    creating = false,
    leaving = false,
    switchingMode = false;
  /**
   * Hva neste lagring gjør (#303): lagrer endringen, henter sangen fra den andre fanen i stedet for utkastet,
   * eller lagrer utkastet som en ny sang, ved Opprett ny fil eller Behold.
   */
  let next: 'change' | 'fetch' | 'copy' | 'keep' = 'change';
  /** Denne fanen (#303): sangen fra den andre fanen, som utkastet lagres over. */
  let against: Song | undefined;
  const personalState = () => session!.personal;
  const dirty = () => Boolean(session?.dirty() || editor?.dirty() || originalModal?.dirty());
  /** Sangen som filtype for den felles lagringen av utkastet (#180 5). */
  const kind: DraftKind<EditSession, ReturnType<EditSession['snapshot']>, 'songs'> = {
    field: 'songs',
    holder: 'song',
    message: {messages, name: 'sangen', restart: () => void restart('song')},
    unsaved: 'Fullfør Råtekst eller den åpne kontrollen, og kontroller lokal lagring før oppdatering.',
    async write(draft, snapshot) {
      if (next === 'fetch') return fetchStored(draft, snapshot.song.id);
      if (next !== 'change') return keep(draft, snapshot, next);
      await storage.saveDraft(snapshot.song, against ?? draft.baselineSong, draft.pendingChange());
      against = undefined;
      return {file: snapshot.song, personal: snapshot.personal};
    },
    async replaced(draft, stored, leaving) {
      next = 'change';
      against = undefined;
      const {id, title} = draft.song;
      if (stored) {
        const choice = await askConflict<'here' | 'there' | 'copy'>(
          'Endret i en annen fane',
          `Sangen "${title}" er endret både her og i en annen fane. Hvilken versjon skal gjelde?`,
          [
            {id: 'here', label: 'Denne fanen', value: 'here'},
            {id: 'there', label: 'Den andre fanen', value: 'there', primary: true},
            {id: 'copy', label: 'Opprett ny fil', value: 'copy'},
          ],
        );
        if (!choice) throw new ChoicePostponed();
        if (choice === 'here') against = stored;
        else next = choice === 'there' ? 'fetch' : 'copy';
        return;
      }
      const choice = await askConflict<'delete' | 'keep'>(
        'Slettet i en annen fane',
        `Sangen "${title}" er slettet i en annen fane. Vil du beholde den?`,
        [
          {id: 'delete', label: 'Slett', value: 'delete'},
          {id: 'keep', label: 'Behold', value: 'keep', primary: true},
        ],
      );
      if (!choice) throw new ChoicePostponed();
      if (choice === 'keep') next = 'keep';
      else {
        // Endringene forkastes.
        draft.markSaved(draft.snapshot());
        library.deleted('songs', id);
        if (!leaving()) deleted();
      }
    },
    created: {
      book: (draft, snapshot) => (draft.baselineSong ? null : snapshot.song.songbookId),
      assign: (draft, id) => draft.assignNewSongbook(id),
    },
  };
  /** Den andre fanen (#303): sangen derfra vises, og utkastet forkastes. */
  async function fetchStored(draft: EditSession, id: string) {
    const stored = await storage.storedSong(id);
    next = 'change';
    draft.reload(stored.song, stored.personal);
    redraw();
    return {file: stored.song, personal: stored.personal, saved: draft.snapshot()};
  }
  /**
   * Opprett ny fil og Behold (#303): utkastet lagres som en ny sang med det personlige laget, og brukeren
   * fortsetter i den. Er sangboken slettet, åpnes bokvalget som for en ny sang, og Avbryt der utsetter valget.
   */
  async function keep(draft: EditSession, snapshot: ReturnType<EditSession['snapshot']>, how: 'copy' | 'keep') {
    const old = snapshot.song.id,
      id = crypto.randomUUID();
    // Den nye sangen er en egen sang, som ved Opprett ny fil ved synkkonflikt. En importert sang med ny ID
    // ville synken ellers ikke lagre i Dropbox.
    const song: Song = {...snapshot.song, id, origin: {...snapshot.song.origin, kind: 'local'}};
    const personal = copyPersonal(snapshot.personal, id);
    let saved: Song | null;
    try {
      saved = await storage.keepSong(song, personal, song.songbookId);
    } catch (error) {
      if (!(error instanceof MissingSongbookError)) throw error;
      saved = await library.saveInBook(
        song.songbookId,
        () => (originalModal?.isOpen() ? byId('original-text') : editMenu),
        book => storage.keepSong(song, personal, book),
      );
    }
    next = 'change';
    if (!saved) throw new ChoicePostponed();
    draft.moveTo(saved);
    active = draft.song;
    if (how === 'keep') {
      library.deleted('songs', old);
      // Tilbake går til raden sangen har nå.
      if (listView?.focusId === `song-row-${old}`) listView.focusId = `song-row-${id}`;
      if (listView?.anchor?.itemId === old) listView.anchor.itemId = id;
    }
    // Kan synkpausen ikke lagres, kan brukeren arbeide videre uten melding (#300).
    void files.replaced(kind.holder, id).catch(() => {});
    redraw();
    return {file: saved, personal, saved: {song: saved, personal}};
  }
  const saver = createDraftSaver(kind, library, () => files, {
    draft: () => (active ? session : undefined),
    dirty,
    holding: () => Boolean(editor?.dirty()),
    rawOpen: () => Boolean(originalModal?.isOpen()),
    saved: () => editor?.markSaved(),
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
      next = 'change';
      against = undefined;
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
      pauses = [...retryPauses],
      message = messages.begin('open:song');
    for (;;) {
      let personal: SongPersonal | undefined, pause: number | undefined;
      try {
        // Mens en annen fane sperrer, svarer ikke synkpausen.
        if (!storage.blocked()) {
          if (active?.id !== song.id) await files.open('song', song.id, sessionEdited || Boolean(editing));
          personal = draft ?? (await storage.personal(song.id)) ?? {songId: song.id, chorus: {}, version: 3};
        }
      } catch (error) {
        if (failureCause(error) === 'other') pause = pauses.shift();
      }
      if (!personal && pause !== undefined) await new Promise(resolve => setTimeout(resolve, pause));
      if (turn !== opening) return;
      const left = page !== currentPage();
      if (personal && !left) return personal;
      if (!left && pause !== undefined) continue;
      listView = undefined;
      // Feilen venter ikke på økten: sperrer en annen fane, svarer den ikke.
      void files.close('song').catch(() => {});
      if (!left) message.error('Kunne ikke åpne sangen.', {label: 'Restart appen', run: () => void restart()});
      return;
    }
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
      next = 'change';
      against = undefined;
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
    next = 'change';
    against = undefined;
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
      listView = from;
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
        listView = undefined;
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
        listView = view.libraryReturn;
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
