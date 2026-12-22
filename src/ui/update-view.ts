import {withoutPreview} from './preview-rules.ts';
import {currentPage, showPage, readingTop, pages, type Page} from './layout.ts';
/** View capture is independent of the one-shot, per-tab update handoff. */
export interface UpdateView {
  version: 1;
  page?: Page;
  /** Visningen Tilbake går til fra Innstillinger og fra Hva er nytt, som kan være åpnet fra hverandre. */
  settingsReturn?: UpdateView;
  setlistId?: string;
  setlistsReturn?: UpdateView;
  /** Raden i Sanger den åpne sangen ble åpnet fra (#180). */
  libraryReturn?: UpdateView;
  /** Søket, også når en annen side vises, og treffene som var vist med Vis flere (#313), og sangene importert fra søket (#316). */
  search?: {query: string; shown: number; shownOnline?: number; imported?: string[]};
  /** Setlisten var åpen i Rediger. */
  setlistEditing?: boolean;
  /** Elementet i setlisten som vises i sangvisningen eller på elementsiden (#124). */
  setlistItemId?: string;
  editor?: {
    from: 'reader' | 'library';
    returnView?: UpdateView;
    annotation?: {occurrence: string; start: number; end: number};
  };
  songId: string | null;
  scrollY: number;
  chartReleased: boolean;
  anchor?: {index: number; offset: number; itemId?: string};
  menu: {open: boolean; scrollTop: number; infoOpen: boolean};
  focusId: string | null;
}
/** Visningen og de som ligger bak den, fra Innstillinger og Hva er nytt. */
export function viewsBehind(view: UpdateView): UpdateView[] {
  return [view, ...(view.settingsReturn ? viewsBehind(view.settingsReturn) : [])];
}
/** Det raden viser. */
const itemId = ({dataset}: HTMLElement) =>
  dataset.songId ?? dataset.setlistId ?? dataset.songbookId ?? dataset.address ?? dataset.itemId;
const stateKey = (namespace: string) => `${namespace}:update-view`;
const rows = (songId: string | null, page?: Page) => [
  ...document.querySelectorAll<HTMLElement>(
    page === 'setlists'
      ? '#setlist-list .row-choice'
      : page === 'setlist'
        ? '#setlist-items .list-row'
        : page === 'search'
          ? '#search-results .row-choice'
          : page === 'songbooks'
            ? '#songbook-list .row-choice'
            : songId || page === 'preview'
              ? '#song-body .song-line, #song-body .comment, #song-body .unknown, #song-body .chorus > h2'
              : '#song-list .row-choice',
  ),
];
/** Filene som er åpne og sidene som viser dem, slik visningen lagres (#180). */
export type OpenView = Partial<
  Pick<
    UpdateView,
    | 'songId'
    | 'editor'
    | 'libraryReturn'
    | 'setlistId'
    | 'setlistsReturn'
    | 'setlistEditing'
    | 'setlistItemId'
    | 'search'
  >
>;
export function captureView(focusId: string | null, open: OpenView = {}, settingsReturn?: UpdateView): UpdateView {
  const songId = open.songId ?? null;
  const panel = document.getElementById('main-menu')!;
  const view: UpdateView = {
    version: 1,
    page: currentPage(),
    scrollY,
    chartReleased: Boolean(songId && document.getElementById('chart-dock')?.dataset.sticky === 'false'),
    menu: {open: !panel.hidden, scrollTop: panel.scrollTop, infoOpen: true},
    focusId,
    settingsReturn,
    ...open,
    songId,
  };
  if (
    scrollY > 0 &&
    ['library', 'reader', 'setlists', 'setlist', 'songbooks', 'search', 'preview'].includes(currentPage())
  ) {
    const content = rows(songId, currentPage()),
      top = readingTop(),
      index = content.findIndex(row => {
        const r = row.getBoundingClientRect();
        return r.height > 0 && r.bottom > top && r.top < innerHeight;
      });
    if (index >= 0)
      view.anchor = {
        index,
        offset: content[index].getBoundingClientRect().top - top,
        itemId: itemId(content[index]),
      };
  }
  return view;
}
/** Listen slik den står når brukeren åpner en sang eller setliste fra raden `rowId`; Tilbake går dit (#180). */
export const listReturn = (rowId: string) => captureView(rowId);
/**
 * Tilbake fra en åpen sang eller setliste: listen vises der den sto, med raden filen ble åpnet fra i
 * fokus. Finnes ikke raden lenger, vises listen likevel. Uten en lagret liste vises toppen. Felles for
 * Sanger, Setlister og Søk (#180, #313).
 */
export async function returnToList(page: 'library' | 'setlists' | 'search', view: UpdateView | undefined) {
  if (!view) {
    showPage(page);
    document.getElementById(`${page}-title`)!.focus({preventScroll: true});
    window.scrollTo(0, 0);
    return;
  }
  await restoreUpdateView(view, () => currentPage() === page);
  focusUpdateView(view);
}
/** `previewed`: søket bak en åpen forhåndsvisning, som ikke lagres (#315). */
export function saveUpdateView(
  namespace: string,
  focusId: string | null,
  open: OpenView,
  settingsReturn?: UpdateView,
  previewed?: UpdateView,
) {
  try {
    history.replaceState(
      {...history.state, [stateKey(namespace)]: withoutPreview(captureView(focusId, open, settingsReturn), previewed)},
      '',
    );
  } catch {
    /* Unavailable history must not block an update. */
  }
}
function valid(view: UpdateView, depth = 0): boolean {
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (
    !view ||
    depth > 4 ||
    view.version !== 1 ||
    !(view.songId === null || typeof view.songId === 'string') ||
    !finite(view.scrollY) ||
    view.scrollY < 0 ||
    typeof view.chartReleased !== 'boolean' ||
    typeof view.menu?.open !== 'boolean' ||
    !finite(view.menu.scrollTop) ||
    view.menu.scrollTop < 0 ||
    typeof view.menu.infoOpen !== 'boolean' ||
    !(view.focusId === null || typeof view.focusId === 'string')
  )
    return false;
  if (view.page !== undefined && !pages.includes(view.page)) return false;
  if (view.setlistId !== undefined && typeof view.setlistId !== 'string') return false;
  if (view.setlistItemId !== undefined && typeof view.setlistItemId !== 'string') return false;
  if (view.editor && (!['reader', 'library'].includes(view.editor.from) || view.editor.returnView?.editor))
    return false;
  if (
    view.search !== undefined &&
    (typeof view.search?.query !== 'string' ||
      ![view.search.shown, view.search.shownOnline ?? 1].every(shown => Number.isInteger(shown) && shown > 0) ||
      !(Array.isArray(view.search.imported ?? []) && (view.search.imported ?? []).every(id => typeof id === 'string')))
  )
    return false;
  const a = view.editor?.annotation;
  if (
    a &&
    (typeof a.occurrence !== 'string' ||
      !Number.isInteger(a.start) ||
      !Number.isInteger(a.end) ||
      a.start < 0 ||
      a.end < a.start)
  )
    return false;
  if (
    view.anchor &&
    (!Number.isInteger(view.anchor.index) ||
      view.anchor.index < 0 ||
      !finite(view.anchor.offset) ||
      !(view.anchor.itemId === undefined || typeof view.anchor.itemId === 'string'))
  )
    return false;
  return (
    (!view.settingsReturn || valid(view.settingsReturn, depth + 1)) &&
    (!view.editor?.returnView || valid(view.editor.returnView, depth + 1)) &&
    (!view.setlistsReturn || valid(view.setlistsReturn, depth + 1)) &&
    (!view.libraryReturn || valid(view.libraryReturn, depth + 1))
  );
}
export function takeUpdateView(namespace: string): UpdateView | null {
  try {
    const state = {...history.state},
      key = stateKey(namespace);
    if (!Object.hasOwn(state, key)) return null;
    const view = state[key] as UpdateView;
    delete state[key];
    history.replaceState(Object.keys(state).length ? state : null, '');
    if (!valid(view)) return null;
    // Today's master stored its settings modal above an underlying song/list.
    if (view.page === undefined) {
      view.page = view.songId ? 'reader' : 'library';
      if (view.menu.open) {
        view.settingsReturn = {...view, menu: {...view.menu, open: false}};
        view.page = 'settings';
        view.scrollY = view.menu.scrollTop;
        delete view.anchor;
        view.menu = {...view.menu, open: false};
      }
    }
    return view;
  } catch {
    return null;
  }
}
export async function restoreUpdateView(view: UpdateView, isCurrent: () => boolean) {
  showPage(
    view.page ?? (view.songId ? 'reader' : 'library'),
    Boolean(view.songId || view.setlistId || view.settingsReturn) || view.page === 'preview',
  );
  await document.fonts.ready;
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  if (!isCurrent()) return;
  window.scrollTo(0, view.scrollY);
  if (view.anchor) {
    const content = rows(view.songId, view.page),
      chosen = view.anchor.itemId
        ? content.find(row => itemId(row) === view.anchor!.itemId)
        : content[view.anchor.index],
      row = chosen?.closest('[hidden]') ? chosen.closest('.reference')?.querySelector('h2') : chosen,
      rect = row?.getBoundingClientRect();
    if (rect?.height) window.scrollTo(0, Math.max(0, scrollY + rect.top - readingTop() - view.anchor.offset));
  }
  const menu = document.getElementById('main-menu')!;
  if (view.menu.open && menu.hidden) document.getElementById('menu-button')!.click();
  menu.scrollTop = view.menu.scrollTop;
}
export function focusUpdateView(view: UpdateView) {
  const old = view.focusId ? document.getElementById(view.focusId) : null;
  const page = view.page ?? (view.songId ? 'reader' : 'library'),
    id =
      page === 'reader' || (page === 'preview' && document.getElementById('song-title'))
        ? 'song-title'
        : page === 'library'
          ? 'library-title'
          : page === 'settings'
            ? 'settings-heading'
            : `${page}-title`;
  const target = old?.getClientRects().length ? old : document.getElementById(id);
  target?.focus({preventScroll: true});
}
