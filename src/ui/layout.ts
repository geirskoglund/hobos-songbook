/** Shared viewport and app geometry. Consumers never copy header/toolbar heights. */
export const pages = [
  'library',
  'reader',
  'settings',
  'whats-new',
  'setlists',
  'setlist',
  'setlist-entry',
  'songbooks',
  'sync',
  'publication',
  'files',
  'search',
  'preview',
] as const;
export type Page = (typeof pages)[number];
const pageNames: Record<Page, string> = {
  library: 'Sanger',
  reader: '',
  settings: 'Innstillinger',
  'whats-new': 'Hva er nytt',
  setlists: 'Setlister',
  setlist: 'Setliste',
  'setlist-entry': '',
  songbooks: 'Sangbøker',
  sync: 'Synkronisering',
  publication: 'Publisering',
  files: 'Filer',
  search: 'Søk',
  preview: 'Forhåndsvisning',
};
/** A page may show its own content in the shared title, such as the open setlist's name. */
const pageTitles: Partial<Record<Page, string>> = {};
export function setPageTitle(page: Page, title: string | undefined) {
  if (title === undefined) delete pageTitles[page];
  else pageTitles[page] = title;
  if (currentPage() === page) showTitle(page);
}
function showTitle(page: Page) {
  const title = document.getElementById('page-title')!;
  title.textContent = pageTitles[page] ?? pageNames[page];
  if (pageTitles[page]) title.title = pageTitles[page];
  else title.removeAttribute('title');
}
let layoutFrame = 0;
function flushLayout() {
  cancelAnimationFrame(layoutFrame);
  layoutFrame = 0;
  document.dispatchEvent(new Event('app-layout'));
}
export function requestLayout() {
  if (!layoutFrame) layoutFrame = requestAnimationFrame(flushLayout);
}
export function currentPage(): Page {
  return (document.documentElement.dataset.page as Page) || 'library';
}
/**
 * Sangvisningen og elementsiden viser et element i en setliste (#124). Tilbake går da til setlisten,
 * og hovedmenyen viser Setlister som gjeldende side.
 */
let playingSetlist = false;
export function setSetlistPlay(playing: boolean) {
  playingSetlist = playing;
  document.documentElement.toggleAttribute('data-setlist-play', playing);
}
/** Sangen er åpnet fra et treff i søket (#313). Tilbake går da til søket, og hovedmenyen viser Søk. */
let fromSearch = false;
export function setFromSearch(from: boolean) {
  fromSearch = from;
}
export function showPage(page: Page, canGoBack = ['reader', 'setlist', 'setlist-entry', 'preview'].includes(page)) {
  document.documentElement.dataset.page = page;
  document
    .querySelector('.topbar')!
    .classList.toggle('has-center-action', ['library', 'reader', 'publication', 'setlists', 'setlist'].includes(page));
  document.getElementById('back')!.hidden = !canGoBack;
  document
    .getElementById('back')!
    .setAttribute(
      'aria-label',
      page === 'setlist'
        ? 'Tilbake til Setlister'
        : page === 'setlist-entry' || (page === 'reader' && playingSetlist)
          ? 'Tilbake til setlisten'
          : page === 'settings' || page === 'whats-new'
            ? 'Tilbake'
            : page === 'preview' || (page === 'reader' && fromSearch)
              ? 'Tilbake til søket'
              : '← Mine sanger',
    );
  for (const id of pages) document.getElementById(id)!.hidden = id !== page;
  showTitle(page);
  document.body.classList.toggle('reader-active', page === 'reader');
  document.querySelectorAll<HTMLElement>('[data-page-action]').forEach(node => {
    node.hidden = node.dataset.pageAction !== page;
  });
  document.querySelectorAll<HTMLElement>('[data-destination]').forEach(node => {
    const selected = node.dataset.destination === mainDestination(page);
    if (selected) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  });
  flushLayout();
}
export function mainDestination(page: Page) {
  if (page === 'setlist' || page === 'setlist-entry' || (page === 'reader' && playingSetlist)) return 'setlists';
  if (page === 'whats-new') return 'settings';
  if (page === 'preview') return 'search';
  if (page === 'reader') return fromSearch ? 'search' : 'library';
  return page;
}
export function overlayWidth(kind: 'grid' | 'value' | 'note') {
  return parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue(
      kind === 'grid' ? '--content-width' : kind === 'value' ? '--popup-value-width' : '--popup-note-width',
    ),
  );
}
function viewport() {
  const v = visualViewport;
  return {x: v?.offsetLeft ?? 0, y: v?.offsetTop ?? 0, width: v?.width ?? innerWidth, height: v?.height ?? innerHeight};
}
export function placeOverlay(
  box: HTMLElement,
  anchor?: HTMLElement,
  options: {
    width?: number;
    align?: 'start' | 'end' | 'center';
    side?: 'above' | 'below';
    height?: number;
    fullscreen?: boolean;
    point?: {x: number; y: number};
  } = {},
) {
  const v = viewport(),
    styles = getComputedStyle(document.documentElement);
  const unit = (name: string, fallback = 0) => parseFloat(styles.getPropertyValue(name)) || fallback;
  const gap = unit('--space-3', 12),
    leftGap = Math.max(gap, unit('--safe-left')),
    rightGap = Math.max(gap, unit('--safe-right')),
    topGap = Math.max(gap, unit('--safe-top')),
    bottomGap = Math.max(gap, unit('--safe-bottom'));
  if (options.fullscreen) {
    // E01 covers the app frame: its width, centred like #app, and the full height.
    const width = Math.min(v.width, unit('--frame-width', v.width));
    Object.assign(box.style, {
      left: `${v.x + (v.width - width) / 2}px`,
      top: `${v.y}px`,
      width: `${width}px`,
      height: `${v.height}px`,
    });
    return;
  }
  box.style.maxWidth = `${v.width - leftGap - rightGap}px`;
  box.style.maxHeight = `${Math.max(80, v.height - topGap - bottomGap)}px`;
  if (options.width) box.style.width = `${Math.min(options.width, v.width - leftGap - rightGap)}px`;
  if (options.height)
    box.style.maxHeight = `${Math.max(80, Math.min(v.height - topGap - bottomGap, v.height * options.height))}px`;
  const rect = anchor?.getBoundingClientRect();
  const left =
    options.point?.x ??
    (options.align === 'center' || !rect
      ? v.x + (v.width - box.offsetWidth) / 2
      : options.align === 'end'
        ? rect.right - box.offsetWidth
        : rect.left);
  box.style.left = `${Math.max(v.x + leftGap, Math.min(left, v.x + v.width - box.offsetWidth - rightGap))}px`;
  const top = rect
    ? options.side === 'above'
      ? rect.top - gap - box.offsetHeight
      : rect.bottom + 8
    : v.y + (v.height - box.offsetHeight) / 2;
  box.style.top = `${Math.max(v.y + topGap, Math.min(options.point?.y ?? top, v.y + v.height - box.offsetHeight - bottomGap))}px`;
}
export function readingTop() {
  let top = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0;
  for (const selector of ['.edit-toolbar', '#chart-dock[data-sticky="true"]']) {
    const rect = document.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
    if (rect?.height && rect.top <= top + 1) top = Math.max(top, rect.bottom);
  }
  return top;
}
export function startLayout() {
  const root = document.documentElement,
    header = document.querySelector<HTMLElement>('.topbar')!;
  let toolbar: HTMLElement | null = null;
  const measure = () => {
    root.style.setProperty('--header-height', `${header.getBoundingClientRect().height}px`);
    root.style.setProperty('--toolbar-height', `${toolbar?.getBoundingClientRect().height ?? 0}px`);
  };
  const sizes = new ResizeObserver(measure);
  sizes.observe(header);
  const sync = () => {
    const next = document.querySelector<HTMLElement>('.edit-toolbar');
    // Nye størrelser melder ResizeObserver. Å måle etter hver endring i appen stanser en treg telefon når
    // sanglisten er lang (#282).
    if (next === toolbar) return;
    if (toolbar) sizes.unobserve(toolbar);
    toolbar = next;
    if (toolbar) sizes.observe(toolbar);
    measure();
  };
  new MutationObserver(sync).observe(document.getElementById('app')!, {childList: true, subtree: true});
  window.addEventListener('resize', measure);
  document.fonts.addEventListener('loadingdone', requestLayout);
  measure();
  sync();
}
