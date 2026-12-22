import type {Song} from '../core/song.ts';
import {createMetronome} from '../domain/metronome.ts';
import type {SetlistItem} from '../domain/setlist.ts';

// #332: reglene for tempoavspillingen på radene i Sanger, på radene i setlisten og i sangen, uten skjerm.

/** Sidene som har avspillere. */
export type TempoPlace = 'library' | 'setlist' | 'reader';

/** Det en avspiller viser. */
interface TempoView {
  /** Stopp mens den spiller, ellers play. */
  playing(on: boolean): void;
  /** Styrken på pulsen fra 0 til 1; undefined når ingen puls går. */
  pulse(strength: number | undefined): void;
}

/** Tempoet avspilleren på raden i Sanger viser, for sangene i listen; 0 for en sang som ikke står der. */
export function libraryTempo(listed: readonly Song[], tempo: (song: Song) => number) {
  return (id: string) => {
    const song = listed.find(known => known.id === id);
    return song ? tempo(song) : 0;
  };
}

/** Tempoet avspilleren på raden i setlisten viser; 0 gir ingen avspiller. Rediger har ingen. */
export function setlistTempo(
  item: SetlistItem,
  song: Song | undefined,
  editing: boolean,
  tempo: (song: Song) => number,
): number {
  return item.type === 'song' && song && !editing ? tempo(song) : 0;
}

/**
 * Én avspilling for hele appen. Den hører til siden og raden den ble startet på, og overlever at avspilleren
 * tegnes på nytt der med samme tempo. `frame` kjører noe ved neste bilde på skjermen; det som returneres,
 * avlyser det.
 */
export function tempoPlayback({
  frame,
  ...source
}: Omit<Parameters<typeof createMetronome>[0], 'changed'> & {frame: (run: () => void) => () => void}) {
  /** Avspilleren som viser avspillingen. */
  let active: TempoView | undefined,
    cancel = () => {};
  const metronome = createMetronome({
    ...source,
    changed: playing => {
      active?.playing(playing);
      pulse();
    },
  });
  const key = (place: TempoPlace, id: string) => `${place}:${id}`;
  /** Viser pulsen, bilde for bilde til den er ferdig. */
  function pulse() {
    cancel();
    const strength = metronome.pulse();
    active?.pulse(strength);
    if (strength !== undefined) cancel = frame(pulse);
  }
  function stop() {
    metronome.stop();
    pulse();
  }
  return {
    /** En avspiller er tegnet. Svaret starter eller stopper den. */
    add(place: TempoPlace, id: string, bpm: number, view: TempoView): () => void {
      const own = key(place, id);
      if (metronome.owner() === own) {
        metronome.shown(own, bpm);
        if (metronome.owner()) active = view;
      }
      view.playing(active === view && metronome.playing());
      return () => {
        const playing = active === view && metronome.playing();
        stop();
        if (playing) return;
        active = view;
        metronome.start(own, bpm);
      };
    },
    /** Siden `place` viser nå tempoene `tempo` gir, 0 for det den ikke viser: er tempoet et annet, stopper det. */
    shown(place: TempoPlace, tempo: (id: string) => number) {
      const owner = metronome.owner();
      if (!owner?.startsWith(key(place, ''))) return;
      metronome.shown(owner, tempo(owner.slice(key(place, '').length)));
      pulse();
    },
    /** Siden `page` vises: avspilling fra en annen side stopper. */
    page(page: string) {
      const owner = metronome.owner();
      if (owner && !owner.startsWith(`${page}:`)) stop();
    },
    stop,
  };
}
