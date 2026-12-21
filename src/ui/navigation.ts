import {icon} from './controls.ts';
import {currentPage, mainDestination, type Page} from './layout.ts';
export function navigation(choose: (page: Page) => void) {
  const button = document.getElementById('menu-button') as HTMLButtonElement,
    panel = document.getElementById('main-menu')!,
    backdrop = document.getElementById('menu-backdrop')!;
  const content = document.querySelector('main')!,
    left = document.querySelector<HTMLElement>('.nav-left')!,
    actions = document.getElementById('header-actions')!;
  const destinations: [Page, string, string][] = [
    ['library', 'Sanger', 'songlist'],
    ['setlists', 'Setlister', 'setliste'],
    ['sync', 'Synkronisering', 'synkroniser'],
    ['songbooks', 'Sangbøker', 'sangbok'],
    ['publication', 'Publisering', 'publiser'],
    ['files', 'Filer', 'fil-sang'],
    ['search', 'Søk', 'sok'],
    ['settings', 'Innstillinger', 'innstillinger'],
  ];
  for (const [page, name, glyph] of destinations) {
    const item = document.createElement('button');
    item.type = 'button';
    item.dataset.destination = page;
    item.hidden = page === 'publication';
    item.append(icon(glyph), document.createTextNode(name));
    item.addEventListener('click', () => {
      close(false);
      choose(page);
    });
    panel.append(item);
  }
  const publication = panel.querySelector<HTMLButtonElement>('[data-destination=publication]')!;
  function publicationAvailable(available: boolean) {
    const focused = document.activeElement === publication;
    publication.hidden = !available;
    if (!available && focused) button.focus();
  }
  function close(focus = true) {
    panel.hidden = backdrop.hidden = true;
    content.inert = left.inert = actions.inert = false;
    button.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('menu-open');
    if (focus) button.focus({preventScroll: true});
  }
  function open() {
    panel.hidden = backdrop.hidden = false;
    content.inert = left.inert = actions.inert = true;
    button.setAttribute('aria-expanded', 'true');
    document.body.classList.add('menu-open');
    const active = mainDestination(currentPage());
    (panel.querySelector<HTMLElement>(`[data-destination="${active}"]:not([hidden])`) ?? button).focus({
      preventScroll: true,
    });
  }
  button.addEventListener('click', () => (panel.hidden ? open() : close()));
  let down: {x: number; y: number} | undefined;
  backdrop.addEventListener('pointerdown', event => {
    down = {x: event.clientX, y: event.clientY};
  });
  backdrop.addEventListener('pointercancel', () => {
    down = undefined;
  });
  backdrop.addEventListener('click', event => {
    if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) < 8) close();
    down = undefined;
  });
  document.addEventListener('keydown', event => {
    if (panel.hidden || document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
    if (event.key === 'Tab') {
      const nodes = [
          button,
          ...panel.querySelectorAll<HTMLButtonElement>('button:not([hidden])'),
          // Meldingene ligger over menyen. En som toner ut, er ikke med.
          ...document.querySelectorAll<HTMLButtonElement>('.message-slot:not([inert]) button'),
        ],
        index = nodes.indexOf(document.activeElement as HTMLButtonElement);
      event.preventDefault();
      nodes[(index + (event.shiftKey ? -1 : 1) + nodes.length) % nodes.length].focus();
    }
  });
  return {open, close, publicationAvailable};
}
