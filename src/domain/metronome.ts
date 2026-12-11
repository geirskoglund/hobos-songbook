/** Så mange klikk spilles før avspillingen stopper av seg selv. */
export const metronomeClicks = 16;
/** Første klikk planlegges så mange millisekunder etter trykket, så lydkilden rekker det. */
const lead = 10;

/** Lydkilden: tiden den planlegger klikk etter, i millisekunder. */
export interface ClickSound {
  now(): number;
  /** Planlegger ett klikk ved tiden `at`; `ended` kalles når klikket er spilt ferdig. */
  play(at: number, ended?: () => void): void;
  /** Klikk som ikke er spilt ennå, høres ikke. */
  silence(): void;
}

/**
 * Klikk i tempoet, som en enkel metronom. Alle klikk planlegges i lydkildens egen tid når avspillingen
 * starter, så avstanden mellom dem ikke avhenger av hva skjermen gjør. Avspillingen er ferdig når siste
 * klikk er spilt ferdig. `changed` kalles når avspillingen starter eller stopper.
 */
export function createMetronome(options: {sound: ClickSound; changed: (playing: boolean) => void}) {
  const {sound} = options;
  let current: {owner: string; bpm: number} | undefined;
  function stop() {
    if (!current) return;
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
      const run = {owner, bpm};
      // Siste klikk er spilt ferdig: ingenting gjenstår å stilne.
      const ended = () => {
        if (current !== run) return;
        current = undefined;
        options.changed(false);
      };
      for (let i = 0; i < metronomeClicks; i++)
        sound.play(first + i * gap, i === metronomeClicks - 1 ? ended : undefined);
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
