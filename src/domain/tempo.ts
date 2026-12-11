/** Høyeste tempo i slag per minutt. 0 betyr ingen tempo. */
export const maxTempo = 1200;
/** Lengre tid mellom to trykk enn dette starter en ny måling, og så lenge etter siste trykk lagres målingen. */
const tapPause = 2000;
/** Så mange av de siste tidene mellom trykk teller i målingen. */
const counted = 8;

/** BPM fra trykktidene i millisekunder, eller undefined før andre trykk. */
export function tappedTempo(times: number[]): number | undefined {
  const last = times.slice(-(counted + 1));
  if (last.length < 2) return undefined;
  const span = last[last.length - 1] - last[0];
  const bpm = span > 0 ? Math.round((60000 * (last.length - 1)) / span) : maxTempo;
  return Math.min(maxTempo, Math.max(1, bpm));
}

export interface TempoClock {
  now(): number;
  /** Kjører `run` om `ms` millisekunder og gir tilbake en funksjon som avbryter det. */
  later(run: () => void, ms: number): () => void;
}

/**
 * Tempokontrollens tilstand: trykk takten, minus/pluss og langt trykk. `save` kalles for hver verdi
 * som skal lagres, `show` hver gang den viste verdien endres av en måling eller et langt trykk.
 */
export function createTempoMeter(options: {
  value: number;
  clock: TempoClock;
  save: (value: number) => void;
  show: (value: number) => void;
}) {
  const {clock} = options;
  let value = options.value,
    before = value,
    taps: number[] = [],
    measured = false,
    cancel = () => {};
  function display(next: number) {
    value = next;
    options.show(value);
  }
  /** Avslutter målingen; en målt, ulagret verdi lagres først. */
  function finish() {
    cancel();
    cancel = () => {};
    taps = [];
    if (measured) {
      measured = false;
      options.save(value);
    }
  }
  function measure() {
    const bpm = tappedTempo(taps);
    if (bpm === undefined) {
      measured = false;
      if (value !== before) display(before);
    } else {
      measured = true;
      if (bpm !== value) display(bpm);
    }
  }
  return {
    value: () => value,
    /** Målt verdi som ikke er lagret ennå. */
    pending: () => measured,
    /** Et trykk på trykkflaten, i det fingeren eller museknappen går ned. */
    tap() {
      const now = clock.now();
      if (taps.length && now - taps[taps.length - 1] > tapPause) finish();
      if (!taps.length) before = value;
      taps.push(now);
      measure();
      cancel();
      cancel = clock.later(() => {
        cancel = () => {};
        if (measured) {
          measured = false;
          options.save(value);
        }
      }, tapPause);
    },
    /** Det siste trykket ble et langt trykk: det tas ut av målingen. */
    untap() {
      taps.pop();
      measure();
    },
    /** Minus, pluss eller piltast: målingen avsluttes, og den nye verdien lagres med en gang. */
    set(next: number) {
      finish();
      value = next;
      options.save(value);
    },
    /** Langt trykk: målingen avsluttes, og tempo settes til «Uten tempo». */
    clear() {
      finish();
      display(0);
      options.save(0);
    },
    /** Kontrollen lukkes: en løpende måling lagres. */
    close: finish,
    /** Kontrollen er fjernet uten å lukkes: ingenting mer lagres. */
    stop() {
      cancel();
      taps = [];
      measured = false;
    },
  };
}
