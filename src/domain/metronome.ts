/** Så mange klikk spilles før avspillingen stopper av seg selv. */
export const metronomeClicks = 16;
/** Første klikk planlegges så mange millisekunder etter trykket, så lydkilden rekker det. */
const lead = 10;

/** Lydkilden: tiden den planlegger klikk etter, i millisekunder. */
export interface ClickSound {
  now(): number;
  /** Planlegger ett klikk ved tiden `at`. */
  play(at: number): void;
  /** Klikk som ikke er spilt ennå, høres ikke. */
  silence(): void;
}

/**
 * Klikk i tempoet, som en enkel metronom. Alle klikk planlegges i lydkildens egen tid når avspillingen
 * starter, så avstanden mellom dem ikke avhenger av hva skjermen gjør. `changed` kalles når avspillingen
 * starter eller stopper.
 */
export function createMetronome(options: {
  sound: ClickSound;
  later: (run: () => void, ms: number) => () => void;
  changed: (playing: boolean) => void;
}) {
  const {sound} = options;
  let current: {owner: string; bpm: number; cancel: () => void} | undefined;
  function stop() {
    if (!current) return;
    current.cancel();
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
      for (let i = 0; i < metronomeClicks; i++) sound.play(first + i * gap);
      const cancel = options.later(
        () => {
          if (current?.cancel === cancel) stop();
        },
        lead + (metronomeClicks - 1) * gap + 1,
      );
      current = {owner, bpm, cancel};
      options.changed(true);
    },
    stop,
    /** Sangvisningen viser `owner` med tempoet `bpm`: avspilling av en annen sang eller et annet tempo stopper. */
    shown(owner: string | null, bpm: number) {
      if (current && (current.owner !== owner || current.bpm !== bpm)) stop();
    },
  };
}
