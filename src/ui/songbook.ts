import {icon} from './controls.ts';
import {byId} from './dom.ts';
import {navigation} from './navigation.ts';
import {currentPage, showPage, type Page} from './layout.ts';
import type {Messages} from './messages.ts';
import {headerStatus} from './header-status.ts';
import {
  captureView,
  saveUpdateView,
  takeUpdateView,
  restoreUpdateView,
  focusUpdateView,
  returnToList,
  viewsBehind,
  type UpdateView,
} from './update-view.ts';
import {songStorage} from '../storage/songs.ts';
import {startSetlists} from './setlists.ts';
import {syncController} from '../sync/controller.ts';
import type {SavedConnection} from '../adapters/dropbox-saved.ts';
import {openFiles} from './open-files.ts';
import {syncPage} from './sync.ts';
import {startSongbooks} from './songbooks.ts';
import {publicationPage} from './publication.ts';
import {filesPage} from './files.ts';
import {startSongLibrary} from './song-library.ts';
import {startSongImport} from './song-import.ts';
import {startSongPage} from './song-page.ts';
import {createTempoPlayer} from './tempo-player.ts';
import {startDisplaySettings} from './display-settings.ts';
import {drawWhatsNew} from './whats-new.ts';
import {previewPage} from './preview.ts';
import {searchPage} from './search.ts';
import {setlistEntryPage} from './setlist-entry.ts';
import {setlistSwipe, slideSetlist} from './setlist-swipe.ts';
import type {SetlistItem} from '../domain/setlist.ts';
import {lastKnownDetails} from '../domain/song-details.ts';
import {showUpdated} from './app-update-messages.ts';

/**
 * Starter appen: setter sammen sidene og synkroniseringen, eier navigasjonen mellom sidene
 * og gjenoppretter visningen etter en oppdatering. `updated`: enheten har fått en ny versjon siden sist (#319).
 * `updateNow` oppdaterer appen uten egne meldinger (#313).
 */
export function startSongbook(saved: SavedConnection, messages: Messages, updated: boolean, updateNow: () => void) {
  const storage = songStorage(__APP_ENV__.namespace);
  const tempoPlayer = createTempoPlayer();
  const display = startDisplaySettings(messages, () => {
    library.rowsChanged();
    setlists.rowsChanged();
  });
  const library = startSongLibrary(storage, messages, {
    cachedPublication: () => cloud.cachedPublication(),
    accepted: snapshot => {
      bookManager.accept(snapshot);
      void readPublished();
      // Import rows show their songbook's current name.
      cloudPage.drawImports();
    },
    changed: files => {
      setlists.shown();
      if (library.readError()) bookManager.unreadable();
      // #119 F23: setlistene husker tittel og toneart til sangene som er lest eller lagret.
      if (files.songs) void setlists.songsChanged(files.songs);
      if (files.songs || library.readError()) search.update();
    },
    filterChanged: () => {
      publication.render();
      setlists.draw();
    },
    open: (song, from) => void songPage.open(song, from),
    tempoPlayer,
    rows: display.rows,
    importing: () => importer.importing(),
    blocked: () => songPage.blocked(),
    add: action => void importer.choose(action),
    chooseTarget: (...choice) => bookManager.chooseTarget(...choice),
    published: id => published.has(id),
    files: () => files,
  });
  const bookManager = startSongbooks(storage, messages, {
    changed: library.accept,
    read: library.read,
    readError: library.readError,
    account: () => cloud.account()?.id,
    shareBook: id => cloud.shareBook(id),
    imports: () => cloud.imports(),
    openBook: id => {
      library.select(id);
      void navigate('library');
    },
  });
  const setlists = startSetlists(storage, messages, {
    books: library.books,
    selected: library.selected,
    select: library.select,
    songs: library.songs,
    details: library.setlistDetails,
    missingDetails: key => lastKnownDetails(key, display.rows().setlist),
    tempo: library.setlistTempo,
    tempoPlayer,
    localBooks: library.localBooks,
    bookName: id => bookManager.bookName(id),
    chooseNew: library.chooseNew,
    library,
    show: item => showEntry(item),
    entry: item => entryPage.show(item),
    files: () => files,
    setlists: library.setlists,
    readError: library.readError,
    reading: library.reading,
    refresh: library.refresh,
    deleted: id => library.deleted('setlists', id),
    account: () => cloud.account()?.id,
    publication: () => cloud.cachedPublication(),
    publish: choices => cloud.publish(choices),
    published: id => published.has(id),
    restart: () => void restart('setlist'),
  });
  const entryPage = setlistEntryPage();
  const preview = previewPage(messages, (song, here) => {
    const from = preview.from();
    void importer.online.run(
      song,
      () => here() && !songPage.blocked(),
      search.importing(),
      async added => {
        // Tilbake fra sangen går til søket, forbi forhåndsvisningen.
        if (await songPage.open(added, from)) preview.close();
      },
    );
  });
  const search = searchPage(library, messages, {
    open: (song, from) => void songPage.open(song, from),
    preview: (entry, from) => {
      if (!songPage.blocked()) preview.open(entry, from);
    },
    published: id => published.has(id),
    updateNow,
  });
  /**
   * #119 F25: en sang i setlisten åpnes i sangvisningen, øverst. Pauser, påminnelser og sanger som
   * mangler i biblioteket, vises på elementsiden. Gir false når sangen ikke kunne åpnes (#300).
   */
  async function showEntry(item: SetlistItem): Promise<boolean> {
    const song = item.type === 'song' ? library.find(item.songId) : undefined;
    entryPage.clear();
    if (song) return songPage.open(song);
    entryPage.show(item);
    return true;
  }
  const showingFromSetlist = () =>
    setlists.playing() !== undefined &&
    (currentPage() === 'setlist-entry' || (currentPage() === 'reader' && !songPage.editing()));
  /**
   * #119 F26–F27: neste eller forrige element, bare når setlistens element vises i Visning. Steg tas
   * etter hverandre, så raske sveip og tastetrykk alle teller.
   */
  let stepping = Promise.resolve();
  function step(direction: 1 | -1) {
    stepping = stepping
      .then(async () => {
        const next = showingFromSetlist() ? setlists.neighbour(direction) : undefined;
        if (next && !songPage.switching())
          await slideSetlist(direction, async () => void (await files.leave(['song'], () => setlists.play(next))));
      })
      .catch(reportError);
  }
  setlistSwipe({active: showingFromSetlist, step});
  let pendingUpdateView = takeUpdateView(__APP_ENV__.namespace);
  /** Filen, sang eller setliste, som vises igjen etter oppdateringen. */
  let restoredId: string | null = null;
  const originalScrollRestoration = history.scrollRestoration;
  const app = byId('app');
  if (pendingUpdateView) {
    history.scrollRestoration = 'manual';
    app.style.visibility = 'hidden';
  }
  /** Visningen som Tilbake fra Innstillinger og Hva er nytt går til. */
  let settingsReturn: UpdateView | undefined;
  const nav = navigation(page => {
    void navigate(page);
  });
  const cloud = syncController(
    storage,
    {
      busy: () => files.busy() || importer.importing(),
      downloaded: library.refresh,
      notify: updateDropbox,
      connected: () => {
        void navigate('sync');
      },
      accessLost: () => {
        if (currentPage() === 'publication' || currentPage() === 'songbooks') void navigate('sync');
      },
      sharing: async consent => {
        // An empty book ID is consent asked by an import's connection test.
        if (!consent.bookId) {
          await navigate('sync');
          return;
        }
        await navigate('songbooks');
        await bookManager.copyShare(consent.bookId, consent.authorized);
      },
    },
    saved,
  );
  const files = openFiles(cloud);
  document.addEventListener('library-local-change', cloud.localChanged);
  window.addEventListener('online', cloud.online);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') cloud.visible();
  });
  /** #295: brukeren er tilbake i appen; et bibliotek som ikke kunne leses, leses på nytt. */
  const readAgain = () => {
    if (document.visibilityState === 'visible' && library.readError()) void library.refresh();
  };
  document.addEventListener('visibilitychange', readAgain);
  window.addEventListener('focus', readAgain);
  window.addEventListener('offline', cloud.offline);
  const songPage = startSongPage(storage, library, files, nav, messages, tempoPlayer, restart, () => void leaveSong());
  // Setlistesiden før sangsiden: en sang som vises fra setlisten, åpnes over den.
  files.page(setlists.file);
  files.page(songPage.file);
  const importer = startSongImport(storage, library, messages, {
    create: id => void songPage.create(id),
    imported: () => navigate('library'),
    started: () => cloud.busyChanged(),
    resume: () => cloud.resume('import'),
    preview: {button: preview.importButton, lock: preview.lock, unreadable: search.unreadable},
  });
  byId('header-actions').append(library.filterButton, setlists.filterButton, setlists.modeButton, songPage.editButton);
  byId('back').replaceChildren(icon('tilbake'));
  const cloudPage = syncPage(cloud, bookManager);
  const publication = publicationPage(cloud, messages, {
    books: library.books,
    selected: library.selected,
    choose: library.select,
    refreshed: library.publicationRefreshed,
  });
  filesPage(storage, () => cloud.account()?.id);
  const headerSync = byId('header-sync'),
    headerSyncStatus = byId('header-sync-status');
  headerSync.append(icon('synkroniser'));
  byId('header-offline').append(icon('offline'));
  // #253: bare testappen har miljømerke.
  const environment = headerSync.parentElement!.querySelector('.environment');
  let filterAccount = cloud.account()?.id;
  /**
   * #196: egne sanger og setlister i Shared, slik enheten har publiseringen lagret. Uten
   * Dropbox-tilkobling er ingen publisert. Leses når biblioteket er lest, når kontoen endres og når en
   * synkronisering eller publisering er ferdig.
   */
  let published = new Set<string>(),
    publishedRead = 0,
    wasSyncing = false;
  async function readPublished() {
    const generation = ++publishedRead;
    const view = cloud.account() ? await cloud.cachedPublication().catch(() => undefined) : undefined;
    if (generation !== publishedRead) return;
    const next = new Set(
      [...(view?.songs ?? []), ...(view?.setlists ?? [])].filter(item => item.published).map(item => item.id),
    );
    if (next.size === published.size && [...next].every(id => published.has(id))) return;
    published = next;
    library.statusesChanged();
    setlists.draw();
    search.changed();
  }
  /** #292: the lost network goes before the sync icon. */
  function showHeaderStatus() {
    const {offline, syncing, hideEnvironment, text} = headerStatus(navigator.onLine, cloud.syncing());
    headerSync.parentElement!.toggleAttribute('data-offline', offline);
    headerSync.parentElement!.toggleAttribute('data-syncing', syncing);
    environment?.setAttribute('aria-hidden', String(hideEnvironment));
    if (text !== headerSyncStatus.textContent) headerSyncStatus.textContent = text;
  }
  window.addEventListener('online', showHeaderStatus);
  window.addEventListener('offline', showHeaderStatus);
  showHeaderStatus();
  function updateDropbox() {
    const id = cloud.account()?.id;
    const syncing = cloud.syncing();
    if (id !== filterAccount) {
      filterAccount = id;
      library.forgetRemoteFilter();
      void cloudPage.refreshImports();
      void readPublished();
    } else if (wasSyncing && !syncing) void readPublished();
    wasSyncing = syncing;
    nav.publicationAvailable(Boolean(id));
    publication.accountChanged(id);
    cloudPage.render();
    showHeaderStatus();
    if (!id && currentPage() === 'publication') void navigate('library');
  }
  /** Innstillinger og Hva er nytt vises uten at brukeren går ut av sangen eller setlisten som er åpen. */
  const besideFiles = (page?: Page) => page === 'settings' || page === 'whats-new';
  async function navigate(page: Page) {
    if (songPage.blocked()) return;
    if (page === 'publication' && !cloud.account()) return;
    if (besideFiles(page)) {
      if (currentPage() !== page) {
        // Åpnes sidene fra hverandre flere ganger, går Tilbake innom hver av dem én gang.
        const behind = settingsReturn?.page === page ? settingsReturn.settingsReturn : settingsReturn;
        settingsReturn = captureView(
          document.activeElement?.id ?? null,
          files.view(),
          besideFiles(currentPage()) ? behind : undefined,
        );
      }
      showPage(page, Boolean(settingsReturn));
      songPage.editButton.hidden = true;
      byId(page === 'settings' ? 'settings-heading' : `${page}-title`).focus({preventScroll: true});
      window.scrollTo(0, 0);
      return;
    }
    if (page === currentPage()) {
      nav.close(false);
      if (page === 'publication') void publication.open();
      if (page === 'search') search.start();
      return;
    }
    // Sang og setliste: brukeren går ut av de åpne filene gjennom den felles utgangen (#180).
    const left = await files.leave(
      'all',
      async () => {
        entryPage.clear();
        preview.close();
        showPage(page);
        // Sanger, Setlister og Søk leser biblioteket på nytt, sanger og setlister sammen (#180).
        if (page === 'library' || page === 'setlists' || page === 'search') void library.refresh();
        if (page === 'songbooks') await bookManager.refresh();
        if (page === 'sync') void cloudPage.refreshImports(true);
        byId(page === 'library' ? 'library-title' : `${page}-title`).focus({preventScroll: true});
        if (page === 'search') search.start();
        window.scrollTo(0, 0);
      },
      () => (settingsReturn = undefined),
    );
    if (left && page === 'publication') void publication.open();
  }
  drawWhatsNew();
  let updateNotice: ReturnType<Messages['begin']> | undefined;
  /** #319: loggen åpnes fra Innstillinger og fra meldingen etter en oppdatering, som da er lest. */
  function openWhatsNew() {
    if (songPage.blocked()) return;
    nav.close(false);
    void navigate('whats-new');
    updateNotice?.close();
  }
  byId('open-whats-new').addEventListener('click', openWhatsNew);
  function tellUpdated() {
    updateNotice = showUpdated(messages, {label: 'Hva er nytt', run: openWhatsNew});
  }
  /**
   * #299, #300: laster appen på nytt fra en feil som gjelder en sang eller setliste, uten å spørre om
   * endringen som ikke er lagret. `unsaved` er siden feilen om lagringen gjelder. Brukeren kommer tilbake til
   * samme sted som etter en oppdatering.
   */
  let restarting = false;
  async function restart(unsaved?: string) {
    if (restarting) return;
    restarting = true;
    const focusId = document.activeElement?.id || null;
    // En annen åpen fil, som setlisten sangen vises fra, fullfører lagringen sin først.
    for (const page of [setlists.file, songPage.file]) if (page.holder !== unsaved) await page.settle().catch(() => {});
    saveUpdateView(
      __APP_ENV__.namespace,
      focusId,
      {...files.view(), search: search.view()},
      settingsReturn,
      preview.from(),
    );
    location.reload();
  }
  window.addEventListener('beforeunload', event => {
    if (restarting) return;
    if (files.dirty() || bookManager.dirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  async function load() {
    const resume = pendingUpdateView;
    pendingUpdateView = null;
    try {
      if (!(await library.refresh())) return;
      if (resume) {
        if (!cloud.account()) {
          if (resume.page === 'publication') resume.page = 'library';
          if (resume.settingsReturn?.page === 'publication') resume.settingsReturn = undefined;
        }
        settingsReturn = resume.settingsReturn;
        if (viewsBehind(resume).some(view => view.page === 'songbooks')) {
          if (!(await bookManager.refresh(true))) {
            showPage('songbooks');
            return;
          }
        }
        if (resume.search) await search.restore(resume.search);
        // Filene som var åpne, sang og setliste, åpnes igjen gjennom den felles økten (#180).
        restoredId = await files.restore(resume);
        if (restoredId === null) await restoreUpdateView(resume, () => files.activeId() === null);
      }
    } catch (error) {
      messages.begin('library').error(error instanceof Error ? error.message : 'Kunne ikke åpne sanglageret.');
    } finally {
      if (resume) {
        app.style.removeProperty('visibility');
        history.scrollRestoration = originalScrollRestoration;
        focusUpdateView(resume);
      }
    }
  }
  async function back() {
    if (besideFiles(currentPage()) && settingsReturn) {
      const view = settingsReturn;
      settingsReturn = view.settingsReturn;
      if (view.page === 'publication' && !cloud.account()) view.page = 'library';
      if (view.page === 'search') await search.refresh();
      // Er det endret hva radene viser, får de rett høyde før listen vises der den sto (#333).
      if (view.page === 'library') await library.drawn();
      await restoreUpdateView(view, () => true);
      songPage.editButton.hidden = besideFiles(view.page) || !songPage.activeId();
      focusUpdateView(view);
      if (view.page === 'publication') void publication.open();
      return;
    }
    if (currentPage() === 'setlist') {
      void setlists.back();
      return;
    }
    if (songPage.switching() || importer.online.opening()) return;
    if (currentPage() === 'preview') {
      await leavePreview();
      return;
    }
    await leaveSong();
  }
  /** Som Tilbake fra en sang åpnet fra søket: til treffet, med bare Mine sangbøker søkt på nytt (#315). */
  async function leavePreview() {
    const view = preview.from();
    await files.leave([], async () => {
      importer.online.returned();
      await library.refresh();
      await search.refresh();
      preview.close();
      await returnToList('search', view);
    });
  }
  /** Går ut av den åpne sangen dit den ble åpnet fra: Tilbake, og Slett for en sang slettet i en annen fane (#303). */
  async function leaveSong() {
    // #119 F28: fra et element i setlisten går Tilbake til setlisten.
    if (setlists.playing() !== undefined) {
      await files.leave(['song'], () => {
        entryPage.clear();
        setlists.returnToList();
      });
      return;
    }
    // Som Tilbake fra en setliste: til sangens rad, med endringene i sangen lest inn i listen (#180).
    const view = songPage.listReturn();
    await files.leave(['song'], async () => {
      await library.refresh();
      if (view?.page === 'search') {
        importer.online.returned();
        await search.refresh();
      }
      await returnToList(view?.page === 'search' ? 'search' : 'library', view);
    });
  }
  // Lytteren har ingen som venter; en feil i back() havner i konsollen som før.
  byId('back').addEventListener('click', () => void back());
  showPage('library');
  nav.publicationAvailable(Boolean(cloud.account()));
  void load().then(() => {
    if (updated) tellUpdated();
    return cloud.start(files.activeId() === restoredId ? restoredId : null);
  });
  return {
    beforeUpdateReload: async (focusId: string | null) => {
      await bookManager.beforeUpdate();
      if (importer.importing()) throw new Error('Vent til importen er fullført før oppdatering.');
      saveUpdateView(
        __APP_ENV__.namespace,
        focusId,
        {...(await files.beforeUpdate()), search: search.view()},
        settingsReturn,
        preview.from(),
      );
    },
  };
}
