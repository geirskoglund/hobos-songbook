import {primaryButton} from './controls.ts';
import {byId, element} from './dom.ts';
import {attachDynamicsProfile} from './dynamics-profile.ts';
import {currentPage, showPage} from './layout.ts';
import {previewLoader} from './preview-rules.ts';
import {attachSongSpacing} from './song-spacing.ts';
import {renderSongView} from './song-view.ts';
import type {Messages} from './messages.ts';
import type {UpdateView} from './update-view.ts';
import {fetchSongFile} from '../adapters/song-files.ts';
import {parseChordPro} from '../domain/chordpro.ts';
import {onlineSong} from '../domain/online-song.ts';
import {tempoText} from '../domain/song-details.ts';
import {addressFilename, sourceLabel} from '../domain/song-sources.ts';
import type {Song, SongPersonal} from '../core/song.ts';
import type {RegisterEntry} from '../domain/song-register.ts';

/** Forhåndsvisningen av en sang fra nettet (#315). Sangen vises som i appen, men lagres ikke og kan ikke endres. */
export function previewPage(
  messages: Messages,
  /** Importer: `here` sier om brukeren fortsatt er i denne forhåndsvisningen (#316). */
  importSong: (song: Song, here: () => boolean) => void,
) {
  const section = byId('preview'),
    heading = byId('preview-title'),
    article = element('article'),
    bar = element('aside'),
    origin = element('p');
  let shown: Song | undefined;
  const button = primaryButton(
    'Importer',
    () => {
      const opened = from;
      if (shown && opened) importSong(shown, () => currentPage() === 'preview' && from === opened);
    },
    'importer',
  );
  button.id = 'import-preview';
  article.id = 'preview-content';
  bar.className = 'preview-origin';
  bar.hidden = true;
  bar.append(origin, button);
  section.append(article, bar);
  new ResizeObserver(() =>
    section.style.setProperty('--preview-origin-height', `${bar.getBoundingClientRect().height}px`),
  ).observe(bar);

  let from: UpdateView | undefined,
    dispose = () => {};
  function clear() {
    dispose();
    dispose = () => {};
    article.replaceChildren();
    shown = undefined;
    bar.hidden = true;
    heading.hidden = false;
  }
  function draw({artist, source}: RegisterEntry, song: Song) {
    const parsed = parseChordPro(song.original, song.title),
      personal: SongPersonal = {songId: song.id, chorus: {}};
    const {title, body, disposeChart} = renderSongView(article, {
      song,
      parsed,
      personal,
      current: () => personal,
      tempoButton: bpm => element('span', tempoText(bpm), 'song-key'),
      chartReleased: false,
      chartChanged: () => {},
      saveChorus: () => {},
    });
    const disposeSpacing = attachSongSpacing(body),
      disposeProfile = attachDynamicsProfile(body, parsed.hasDynamics);
    dispose = () => {
      disposeSpacing();
      disposeProfile();
      disposeChart();
    };
    origin.textContent = [artist, sourceLabel(source)].filter(Boolean).join(' · ');
    shown = song;
    bar.hidden = false;
    // Brukeren kan være i Innstillinger når sangen kommer.
    if (document.activeElement === heading) title.focus({preventScroll: true});
    heading.hidden = true;
  }
  const loader = previewLoader(messages, {
    load: async (entry: RegisterEntry, left) =>
      onlineSong(addressFilename(entry.url), await fetchSongFile(entry, left)),
    draw,
  });
  return {
    importButton: button,
    /** En import pågår, og ingen ny kan begynne. */
    lock(importing: boolean) {
      button.disabled = importing;
      // Knappen mistet fokus da den ble slått av.
      if (!importing && currentPage() === 'preview' && document.activeElement === document.body)
        button.focus({preventScroll: true});
    },
    /** Åpner sangen fra et treff; `search` er søket Tilbake går til. */
    open(entry: RegisterEntry, search: UpdateView) {
      if (currentPage() !== 'search') return;
      from = search;
      clear();
      showPage('preview');
      heading.focus({preventScroll: true});
      window.scrollTo(0, 0);
      loader.open(entry);
    },
    /** Søket sangen ble åpnet fra, så lenge forhåndsvisningen er åpen. */
    from: () => from,
    close() {
      loader.leave();
      clear();
      from = undefined;
    },
  };
}
