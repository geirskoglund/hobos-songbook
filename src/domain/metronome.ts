/** Så mange klikk spilles før avspillingen stopper av seg selv. */
export const metronomeClicks = 16;
/** Første klikk planlegges så mange millisekunder etter trykket, så lydkilden rekker det. */
const lead = 10;
/** Så lenge etter siste klikk ventes det før avspillingen regnes som ferdig uten at lydkilden har meldt det. */
const settle = 250;
/** Over dette tempoet vises ingen puls. */
const pulseMaxBpm = 240;
/** Så lenge toner pulsen ut etter et slag, i millisekunder, men aldri lenger enn denne andelen av tiden til neste. */
const pulseFade = 700,
  pulseShare = 0.8;

/** Lydkilden: tiden den planlegger klikk etter, i millisekunder. */
export interface ClickSound {
  now(): number;
  /** Tiden for det som høres akkurat nå: `now` minus forsinkelsen ut til høyttaleren. */
  heard(): number;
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
 * avspillingen starter eller stopper. Hvert pulsslag starter i samme tid som klikkene,
 * men toner ut etter `clock`, så det toner ut også om lydkildens tid stanser.
 */
export function createMetronome(options: {
  sound: ClickSound;
  changed: (playing: boolean) => void;
  wait?: Wait;
  clock?: () => number;
}) {
  const {sound} = options,
    wait = options.wait ?? timeout,
    clock = options.clock ?? (() => performance.now());
  let current: {owner: string; bpm: number; cancel?: () => void} | undefined;
  /**
   * Slagene pulsen følger; de står til siste slag er tonet ut, også når avspillingen er ferdig. `shown` er
   * nummeret på slaget som vises, og `lit` når det lyste opp etter `clock`.
   */
  let beats: {owner: string; bpm: number; first: number; shown: number; lit: number} | undefined;
  function stop() {
    beats = undefined;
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
        if (time >= last + settle) ended();
        else if (time === seen) stop();
        else {
          seen = time;
          run.cancel = wait(check, last + settle - time);
        }
      };
      run.cancel = wait(check, last + settle - seen);
      current = run;
      if (bpm <= pulseMaxBpm) beats = {owner, bpm, first, shown: -1, lit: 0};
      options.changed(true);
    },
    stop,
    /** Styrken på pulsen nå, fra 1 på slaget til 0 når det er tonet ut; undefined når ingen puls går. */
    pulse(): number | undefined {
      if (!beats) return undefined;
      const gap = 60000 / beats.bpm,
        fade = Math.min(pulseFade, gap * pulseShare),
        time = sound.heard() - beats.first,
        beat = Math.min(Math.floor(time / gap), metronomeClicks - 1);
      // Et slag lyser bare opp én gang, selv om tiden går bakover når forsinkelsen ut til høyttaleren blir kjent.
      if (beat > beats.shown) {
        beats.shown = beat;
        beats.lit = clock() - (time - beat * gap);
      }
      if (beats.shown < 0) return 0;
      const left = Math.max(0, 1 - (clock() - beats.lit) / fade);
      if (!left && beats.shown === metronomeClicks - 1) {
        beats = undefined;
        return undefined;
      }
      return left * left * (3 - 2 * left);
    },
    /** Sangvisningen viser `owner` med tempoet `bpm`: avspilling av en annen sang eller et annet tempo stopper. */
    shown(owner: string | null, bpm: number) {
      const run = current ?? beats;
      if (run && (run.owner !== owner || run.bpm !== bpm)) stop();
    },
  };
}
