import {actionButton, icon, textInput} from './controls.ts';
import {dialogFrame, openDialog} from './dialog.ts';
import {placeOverlay} from './layout.ts';
export function valueControl(options: {
  name: string;
  icon: string;
  anchor: HTMLElement;
  value: string;
  submitOnly?: boolean;
  point?: {x: number; y: number};
  numeric?: {
    min: number;
    max: number;
  };
  change: (value: string, submitted: boolean) => void;
  closed: () => void;
}) {
  const box = dialogFrame(options.name, 'value-control'),
    symbol = icon(options.icon),
    error = document.createElement('p');
  error.className = 'field-error';
  error.setAttribute('role', 'alert');
  let invalid = false,
    timer = 0,
    closing = false,
    lastCommitted = options.value;
  let pending = () => false;
  const commit = (value: string, submitted = false) => {
    try {
      options.change(value, submitted);
      if (!options.submitOnly || submitted) lastCommitted = value;
      invalid = false;
      error.textContent = '';
      return true;
    } catch (e) {
      invalid = true;
      error.textContent = e instanceof Error ? e.message : 'Kontroller verdien.';
      return false;
    }
  };
  let focus: HTMLElement,
    finish = () => true;
  if (options.numeric) {
    const number = numericValue({
      name: options.name,
      ...options.numeric,
      value: Number(options.value),
      change: value => commit(String(value)),
    });
    box.append(symbol, number.element, error);
    focus = number.focus;
    commit(String(Number(options.value)));
  } else {
    const input = textInput('value-input', options.value, options.name);
    let edited = false;
    input.autocomplete = 'off';
    input.spellcheck = false;
    pending = () => edited && input.value !== lastCommitted;
    input.addEventListener('input', () => {
      edited = true;
      clearTimeout(timer);
      timer = window.setTimeout(() => commit(input.value), 180);
    });
    finish = () => {
      clearTimeout(timer);
      return !edited || commit(input.value, true);
    };
    input.addEventListener('keydown', rawEvent => {
      const event = rawEvent as KeyboardEvent;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (finish()) lifecycle.close();
      }
    });
    box.append(symbol, input, error);
    focus = input;
  }
  const rect = options.anchor.getBoundingClientRect();
  const close = () => {
    if (closing) return;
    finish();
    lifecycle.close();
  };
  box.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') event.preventDefault();
    if (event.key === 'Escape' && invalid) {
      event.preventDefault();
      event.stopImmediatePropagation();
      lifecycle.close();
    }
  });
  const lifecycle = openDialog(box, {
    opener: options.anchor,
    focus,
    place: () =>
      placeOverlay(box, undefined, {
        width: options.numeric ? 230 : 320,
        point: options.point ?? {
          x: rect.left,
          y:
            Math.max(
              rect.bottom,
              options.anchor.closest('.edit-toolbar')?.getBoundingClientRect().bottom ?? rect.bottom,
            ) + 12,
        },
      }),
    outside: true,
    cancel: close,
    closed: () => {
      closing = true;
      clearTimeout(timer);
      options.closed();
    },
  });
  return {
    close,
    discard: () => lifecycle.close(),
    dirty: () => invalid || pending(),
  };
}

/**
 * D07: minus, et rent tall og pluss, med piltaster, Home og End. Capo og pausens varighet bruker
 * samme kontroll.
 */
export function numericValue(options: {
  name: string;
  min: number;
  max: number;
  value: number;
  change: (value: number) => void;
  /** Det skjermleseren sier i stedet for tallet, for eksempel når 0 betyr ingen verdi. */
  spoken?: (value: number) => string | undefined;
}) {
  const {min, max} = options;
  let value = options.value;
  const element = document.createElement('div');
  element.className = 'numeric-value';
  const number = document.createElement('span');
  number.tabIndex = 0;
  number.setAttribute('role', 'spinbutton');
  number.setAttribute('aria-label', options.name);
  number.setAttribute('aria-valuemin', String(min));
  number.setAttribute('aria-valuemax', String(max));
  const less = actionButton('−', () => set(value - 1)),
    more = actionButton('+', () => set(value + 1));
  less.setAttribute('aria-label', `Reduser ${options.name.toLowerCase()}`);
  more.setAttribute('aria-label', `Øk ${options.name.toLowerCase()}`);
  function show() {
    number.textContent = String(value);
    number.setAttribute('aria-valuenow', String(value));
    const spoken = options.spoken?.(value);
    if (spoken) number.setAttribute('aria-valuetext', spoken);
    else number.removeAttribute('aria-valuetext');
    less.disabled = value === min;
    more.disabled = value === max;
  }
  function set(n: number) {
    if (n < min || n > max) return;
    value = n;
    show();
    options.change(value);
  }
  element.addEventListener('keydown', event => {
    const n =
      event.key === 'Home'
        ? min
        : event.key === 'End'
          ? max
          : ['ArrowUp', 'ArrowRight'].includes(event.key)
            ? value + 1
            : ['ArrowDown', 'ArrowLeft'].includes(event.key)
              ? value - 1
              : undefined;
    if (n !== undefined) {
      event.preventDefault();
      set(n);
    }
  });
  element.append(less, number, more);
  show();
  return {element, focus: number, value: () => value};
}
