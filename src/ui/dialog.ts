import {placeOverlay} from './layout.ts';
import {dialogFrame, dialogFooter, controlHeading} from './controls.ts';
export {dialogFrame, dialogFooter};
interface DialogOptions {
  opener?: HTMLElement;
  focus?: HTMLElement;
  place?: () => void;
  outside?: boolean;
  cancel?: () => void;
  closed?: () => void;
}
/** Each dialog owns its focus, activation and lifecycle; no document-wide button interception. */
export function openDialog(box: HTMLDialogElement, options: DialogOptions = {}) {
  let closed = false,
    down: {x: number; y: number; scroll: number} | undefined;
  const place = () => {
    if (!closed) {
      if (options.place) options.place();
      else placeOverlay(box);
    }
  };
  const observer = new ResizeObserver(place);
  function close() {
    if (closed) return;
    closed = true;
    observer.disconnect();
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', place);
    visualViewport?.removeEventListener('resize', place);
    visualViewport?.removeEventListener('scroll', place);
    box.close();
    box.remove();
    options.closed?.();
    if (options.opener?.isConnected) options.opener.focus({preventScroll: true});
  }
  const cancel = () => {
    if (options.cancel) options.cancel();
    else close();
  };
  box.addEventListener('cancel', event => {
    event.preventDefault();
    event.stopPropagation();
    cancel();
  });
  box.addEventListener(
    'pointerdown',
    event => {
      const action = (event.target as Element).closest('.popup-actions button, [data-preserve-field-focus]');
      // Keep the active field and keyboard until a completed click has read the draft.
      if (action) event.preventDefault();
      down = {x: event.clientX, y: event.clientY, scroll: scrollY};
    },
    true,
  );
  box.addEventListener(
    'touchstart',
    event => {
      if ((event.target as Element).closest('.popup-actions button:disabled, [data-preserve-field-focus]:disabled'))
        event.preventDefault();
    },
    {capture: true, passive: false},
  );
  box.addEventListener('pointercancel', () => {
    down = undefined;
  });
  box.addEventListener('click', event => {
    const started = down;
    down = undefined;
    if (
      !options.outside ||
      event.target !== box ||
      !started ||
      Math.hypot(event.clientX - started.x, event.clientY - started.y) >= 8 ||
      Math.abs(scrollY - started.scroll) >= 2
    )
      return;
    const rect = box.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      cancel();
  });
  document.body.append(box);
  box.showModal();
  place();
  observer.observe(box);
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, {passive: true});
  visualViewport?.addEventListener('resize', place);
  visualViewport?.addEventListener('scroll', place);
  options.focus?.focus({preventScroll: true});
  return {close, cancel};
}

export function confirmImportCopy(filename: string, opener: HTMLElement): Promise<boolean> {
  return new Promise(resolve => {
    const box = dialogFrame('Importer kopi', 'edit-popup import-copy');
    const text = document.createElement('p');
    text.textContent = `Fil ${filename} er allerede importert. Vil du importere en kopi?`;
    const finish = (accepted: boolean) => {
      dialog.close();
      resolve(accepted);
    };
    const actions = dialogFooter([
      {id: 'cancel', label: 'Avbryt', run: () => finish(false), icon: 'kryss'},
      {id: 'import', label: 'Importer', primary: true, run: () => finish(true), icon: 'importer'},
    ]);
    box.append(text, actions);
    const dialog = openDialog(box, {
      opener,
      focus: actions.querySelector('button')!,
      outside: true,
      cancel: () => finish(false),
    });
  });
}
/** Filtypen i spørsmålet om en mulig kopi når en sangbok slettes, som ord i teksten. */
const transferNouns = {songs: ['Sangen', 'sangen'], setlists: ['Setlisten', 'setlisten']} as const;
export function confirmTransferCopy(
  field: keyof typeof transferNouns,
  title: string,
  filename: string,
  book: string,
  opener: HTMLElement,
): Promise<boolean> {
  return new Promise(resolve => {
    const box = dialogFrame('Flytt kopi', 'edit-popup import-copy'),
      text = document.createElement('p');
    const [noun, inline] = transferNouns[field];
    text.textContent = `${noun} «${title}» (${filename}) finnes også i «${book}». Vil du beholde begge og flytte denne ${inline} dit?`;
    const finish = (value: boolean) => {
      lifecycle.close();
      resolve(value);
    };
    const actions = dialogFooter([
      {id: 'cancel', label: 'Avbryt', icon: 'kryss', run: () => finish(false)},
      {id: 'move', label: 'Behold begge', primary: true, run: () => finish(true)},
    ]);
    box.append(controlHeading('Flytt kopi', 'sangbok'), text, actions);
    const lifecycle = openDialog(box, {
      opener,
      focus: actions.querySelector('button')!,
      outside: true,
      cancel: () => finish(false),
    });
  });
}
