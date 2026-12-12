/** Så mange klikk spilles før avspillingen stopper av seg selv. */
export const metronomeClicks = 16;
/** Første klikk planlegges så mange millisekunder etter trykket, så lydkilden rekker det. */
const lead = 10;
/** Så lenge etter siste klikk ventes det før avspillingen regnes som ferdig uten at lydkilden har meldt det. */
const settle = 250;

/** Lydkilden: tiden den planlegger klikk etter, i millisekunder. */
export interface ClickSound {
  now(): number;
  /** Planlegger ett klikk ved tiden `at`; `ended` kalles når klikket er spilt ferdig. */
  play(at: number, ended?: () => void): void;
  /** Klikk som ikke er spilt ennå, høres ikke. */
  silence(): void;
}

/** Kjører `run` om `ms` millisekunder; det som returneres, avlyser det. */
type Wait = (run: () => void, ms: number) => () => void;
const timeout: Wait = (run, ms) => {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
};

/**
 * Klikk i tempoet, som en enkel metronom. Alle klikk planlegges i lydkildens egen tid når avspillingen
 * starter, så avstanden mellom dem ikke avhenger av hva skjermen gjør. Avspillingen er ferdig når siste
 * klikk er spilt ferdig, eller når lydkilden ikke har meldt det innen siste klikk skulle vært spilt: står
 * lydkildens tid stille, eller har den passert siste klikk, stopper avspillingen. `changed` kalles når
 * avspillingen starter eller stopper.
 */
export function createMetronome(options: {sound: ClickSound; changed: (playing: boolean) => void; wait?: Wait}) {
  const {sound} = options,
    wait = options.wait ?? timeout;
  let current: {owner: string; bpm: number; cancel?: () => void} | undefined;
  function stop() {
    if (!current) return;
    current.cancel?.();
    current = undefined;
    sound.silence();
    options.changed(false);
  }
  return {
    playing: () => Boolean(current),
    /** Spiller av klikk i `bpm` for sangen `owner`. */
    start(owner: string, bpm: number) {
      stop();
      const gap = 60000 / bpm,
        first = sound.now() + lead;
      const last = first + (metronomeClicks - 1) * gap,
        run: NonNullable<typeof current> = {owner, bpm};
      // Siste klikk er spilt ferdig: ingenting gjenstår å stilne.
      const ended = () => {
        if (current !== run) return;
        run.cancel?.();
        current = undefined;
        options.changed(false);
      };
      for (let i = 0; i < metronomeClicks; i++)
        sound.play(first + i * gap, i === metronomeClicks - 1 ? ended : undefined);
      // Vakt for når lydkilden aldri melder siste klikk, som når telefonen har stengt lyden.
      let seen = sound.now();
      const check = () => {
        if (current !== run) return;
        const time = sound.now();
        if (time === seen || time >= last + settle) stop();
        else {
          seen = time;
          run.cancel = wait(check, last + settle - time);
        }
      };
      run.cancel = wait(check, last + settle - seen);
      current = run;
      options.changed(true);
    },
    stop,
    /** Sangvisningen viser `owner` med tempoet `bpm`: avspilling av en annen sang eller et annet tempo stopper. */
    shown(owner: string | null, bpm: number) {
      if (current && (current.owner !== owner || current.bpm !== bpm)) stop();
    },
  };
}
