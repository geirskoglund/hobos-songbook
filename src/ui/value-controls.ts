import {actionButton, icon, textInput} from './controls.ts';
import {dialogFrame, openDialog} from './dialog.ts';
import {placeOverlay} from './layout.ts';
import {createTempoMeter, maxTempo} from '../domain/tempo.ts';
import {tempoText} from '../domain/song-details.ts';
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
  /** Tempokontrollen: D07 med trykkflaten «Trykk takten». */
  tempo?: boolean;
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
    finish = () => true,
    settle = () => {},
    stop = () => {};
  if (options.tempo) {
    const tempo = tempoValue({
      name: options.name,
      value: Number(options.value),
      change: value => commit(String(value)),
    });
    box.classList.add('tempo-control');
    box.append(symbol, tempo.row, tempo.pad, error);
    focus = tempo.focus;
    pending = tempo.pending;
    finish = () => {
      tempo.close();
      return true;
    };
    settle = tempo.close;
    stop = tempo.stop;
  } else if (options.numeric) {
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
        width: options.tempo ? 280 : options.numeric ? 230 : 320,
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
      stop();
      options.closed();
    },
  });
  return {
    close,
    discard: () => lifecycle.close(),
    /** Brukeren går ut: en løpende tempomåling lagres som ved lukking. */
    settle: () => settle(),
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
  /** Det som vises i stedet for tallet, for eksempel «120 BPM». */
  text?: (value: number) => string;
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
    number.textContent = options.text?.(value) ?? String(value);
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
  preventTapZoom(element);
  show();
  return {
    element,
    focus: number,
    value: () => value,
    /** Viser en verdi som er endret utenfra, uten å melde den som en endring. */
    display(n: number) {
      value = n;
      show();
    },
  };
}

/** Samme varighet som de andre lange trykkene i appen. */
const holdTime = 450;

/** Så langt kan fingeren gli, i piksler, og fortsatt regnes som et trykk, omtrent som i nettleserne. */
const tapSlop = 15;

/**
 * Raske trykk skal ikke zoome (#286); noen mobilnettlesere zoomer ved dobbelttrykk tross touch-action.
 * Å stoppe standardhandlingen hindrer også nettleserens klikk og fokus, så begge gjøres herfra. Lange trykk,
 * drag og flere fingre er ikke dobbelttrykk og overlates til nettleseren.
 */
function preventTapZoom(element: HTMLElement) {
  let tap: {x: number; y: number; time: number} | undefined;
  // En finger til, også utenfor kontrollen, gjør at det ikke er et trykk.
  const forget = () => {
    tap = undefined;
    document.removeEventListener('touchstart', forget, true);
  };
  element.addEventListener(
    'touchstart',
    event => {
      if (event.touches.length !== 1) return;
      const [touch] = event.touches;
      tap = {x: touch.clientX, y: touch.clientY, time: event.timeStamp};
      document.addEventListener('touchstart', forget, {capture: true, passive: true});
    },
    {passive: true},
  );
  element.addEventListener(
    'touchmove',
    event => {
      const [touch] = event.changedTouches;
      if (tap && Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) > tapSlop) forget();
    },
    {passive: true},
  );
  element.addEventListener('touchcancel', forget);
  element.addEventListener(
    'touchend',
    event => {
      const started = tap;
      forget();
      if (!started || !event.cancelable || event.timeStamp - started.time >= holdTime) return;
      event.preventDefault();
      const target = event.target as Element;
      // Fokus flyttes som nettleseren ellers ville gjort: til det som ble trykket, eller til dialogen når
      // knappen er deaktivert. Enter og mellomrom virker da på det brukeren sist trykket på.
      (target.closest<HTMLElement>('button:enabled, [tabindex]') ?? element.closest('dialog'))?.focus({
        preventScroll: true,
      });
      target.closest('button')?.click();
    },
    {passive: false},
  );
}

/** Kaller `run` når et trykk med finger eller venstre museknapp holdes i `holdTime`. */
function onHold(target: HTMLElement, run: () => void, down?: () => void) {
  let timer = 0;
  const stop = () => clearTimeout(timer);
  target.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    stop();
    down?.();
    timer = window.setTimeout(run, holdTime);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave'] as const) target.addEventListener(type, stop);
  target.addEventListener('contextmenu', event => event.preventDefault());
  return stop;
}

/**
 * Tempokontrollen: D07 med «120 BPM» eller «Uten tempo» og trykkflaten «Trykk takten» under. Langt
 * trykk på verdien eller trykkflaten gir «Uten tempo».
 */
function tempoValue(options: {name: string; value: number; change: (value: number) => void}) {
  const text = (value: number) => (value ? tempoText(value) : 'Uten tempo');
  const number = numericValue({
    name: options.name,
    min: 0,
    max: maxTempo,
    value: options.value,
    text,
    spoken: text,
    change: value => meter.set(value),
  });
  const meter = createTempoMeter({
    value: options.value,
    clock: {
      now: () => performance.now(),
      later(run, ms) {
        const timer = window.setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    },
    save: options.change,
    show: number.display,
  });
  const pad = document.createElement('div');
  pad.className = 'tempo-tap';
  pad.textContent = 'Trykk takten';
  // Raske trykk skal ikke zoome; noen mobilnettlesere zoomer ved dobbelttrykk tross touch-action.
  pad.addEventListener('touchend', event => event.preventDefault(), {passive: false});
  let flash = 0;
  const stopValue = onHold(number.focus, () => meter.clear()),
    stopPad = onHold(
      pad,
      () => {
        meter.untap();
        meter.clear();
      },
      () => {
        meter.tap();
        // Kort synlig respons på hvert trykk.
        clearTimeout(flash);
        pad.classList.add('tapped');
        flash = window.setTimeout(() => pad.classList.remove('tapped'), 150);
      },
    );
  return {
    row: number.element,
    pad,
    focus: number.focus,
    pending: meter.pending,
    close: meter.close,
    /** Kontrollen er borte: ventende tidtakere stoppes. */
    stop() {
      stopValue();
      stopPad();
      clearTimeout(flash);
      meter.stop();
    },
  };
}
