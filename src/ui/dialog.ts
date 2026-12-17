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

/**
 * Et spørsmål under importen, Flytt til sangbok eller Kopier til sangbok (#201, #202), med svaret fra
 * footeren. Escape og trykk utenfor gir `cancel`.
 */
function askQuestion<T>(
  name: string,
  question: string,
  actions: {id: string; label: string; value: T; icon?: string; primary?: boolean}[],
  cancel: T,
  opener: HTMLElement,
): Promise<T> {
  return new Promise(resolve => {
    const box = dialogFrame(name, 'edit-popup import-copy');
    const text = document.createElement('p');
    text.textContent = question;
    const finish = (value: T) => {
      dialog.close();
      resolve(value);
    };
    const footer = dialogFooter(actions.map(({value, ...action}) => ({...action, run: () => finish(value)})));
    box.append(text, footer);
    const dialog = openDialog(box, {
      opener,
      focus: footer.querySelector('button')!,
      outside: true,
      cancel: () => finish(cancel),
    });
  });
}
/**
 * Spørsmålet når den samme filen er endret eller slettet to steder: ved synkkonflikt og når en åpen fil er
 * endret eller slettet i en annen fane (#302). Overskriften har startfokus, så Enter avgjør ingenting.
 * Escape og trykk utenfor utsetter valget og gir null.
 */
export function askConflict<T>(
  title: string,
  question: string,
  actions: {id: string; label: string; value: T; primary?: boolean}[],
  opener?: HTMLElement,
): Promise<T | null> {
  return new Promise(resolve => {
    const box = dialogFrame(title, 'name-dialog sync-dialog');
    const heading = controlHeading(title, 'synkroniser');
    heading.tabIndex = -1;
    const text = document.createElement('p');
    text.textContent = question;
    const finish = (value: T | null) => {
      lifecycle.close();
      resolve(value);
    };
    box.append(
      heading,
      text,
      dialogFooter(actions.map(({value, ...action}) => ({...action, run: () => finish(value)}))),
    );
    const lifecycle = openDialog(box, {
      opener: document.activeElement instanceof HTMLElement ? document.activeElement : opener,
      focus: heading,
      outside: true,
      cancel: () => finish(null),
    });
  });
}
const copyQuestion = (filename: string) => `Fil ${filename} er allerede importert. Vil du importere en kopi?`;
export function confirmImportCopy(filename: string, opener: HTMLElement): Promise<boolean> {
  return askQuestion(
    'Importer kopi',
    copyQuestion(filename),
    [
      {id: 'cancel', label: 'Avbryt', value: false, icon: 'kryss'},
      {id: 'import', label: 'Importer', value: true, primary: true, icon: 'importer'},
    ],
    false,
    opener,
  );
}
/** Kopispørsmålet når brukeren har valgt flere filer (#190). */
export function askImportCopy(filename: string, opener: HTMLElement) {
  return askQuestion<'stop' | 'skip' | 'import'>(
    'Importer kopi',
    copyQuestion(filename),
    [
      {id: 'stop', label: 'Avslutt', value: 'stop'},
      {id: 'skip', label: 'Hopp over', value: 'skip'},
      {id: 'import', label: 'Importer', value: 'import', primary: true},
    ],
    'stop',
    opener,
  );
}
/** En fil som ikke blir sang når brukeren har valgt flere filer (#190). */
export function askImportProblem(problem: string, opener: HTMLElement) {
  return askQuestion<'stop' | 'continue'>(
    'Importer',
    problem,
    [
      {id: 'stop', label: 'Avslutt', value: 'stop', icon: 'avbryt'},
      {id: 'continue', label: 'Fortsett', value: 'continue', primary: true, icon: 'ok'},
    ],
    'stop',
    opener,
  );
}
/**
 * #201: spørsmålene i Flytt til sangbok, med Avbryt først: om avpublisering før sangbokvalget, og om en
 * sang med samme tittel i den nye sangboken. Svarer om flyttingen skal fortsette.
 */
export const confirmMove = (question: 'unpublish' | 'same-title', opener: HTMLElement) =>
  askQuestion(
    'Flytt til sangbok',
    question === 'unpublish'
      ? 'Dette medfører at sangen avpubliseres.'
      : 'En sang med samme navn ligger allerede i den nye sangboken.',
    [
      {id: 'cancel', label: 'Avbryt', value: false, icon: 'avbryt'},
      question === 'unpublish'
        ? {id: 'ok', label: 'OK', value: true, primary: true, icon: 'ok'}
        : {id: 'add', label: 'Legg til', value: true, primary: true, icon: 'legg-til'},
    ],
    false,
    opener,
  );
/**
 * #202: spørsmålet i Kopier til sangbok om en sang med samme tittel i den nye sangboken, med Avbryt først.
 * Svarer om kopieringen skal fortsette.
 */
export const confirmCopy = (opener: HTMLElement) =>
  askQuestion(
    'Kopier til sangbok',
    'En sang med samme navn ligger allerede i den nye sangboken.',
    [
      {id: 'cancel', label: 'Avbryt', value: false, icon: 'avbryt'},
      {id: 'add', label: 'Legg til', value: true, primary: true, icon: 'legg-til'},
    ],
    false,
    opener,
  );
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
