import {LyricsWait} from '../domain/lyrics.ts';
import {shownHits} from '../domain/song-search.ts';

// Reglene for treffene fra LRCLIB på søkesiden (#317), uten side og nettleser. Siden er search.ts.

export type LyricsState<Hit> =
  {status: 'searching'} | {status: 'failed'} | {status: 'done'; hits: Hit[]; more: boolean};

/**
 * Søket hos LRCLIB. Det sendes bare når brukeren trykker Søk eller Enter, og bare én gang for samme søk, unntatt etter
 * en feil. `changed` kalles når det som skal vises, er endret, og `cleared` når treffene fjernes eller et nytt søk
 * sendes.
 */
export function lyricsSearch<Hit>(
  ask: (query: string, left: AbortSignal) => Promise<{hits: Hit[]; more: boolean}>,
  changed: () => void,
  cleared: () => void = () => {},
) {
  /** Teksten som ble sendt, uten mellomrom i starten og slutten. */
  let sent = '',
    state: LyricsState<Hit> | undefined,
    stop = () => {},
    /** Tiden LRCLIB har bedt appen vente til. */
    waitUntil = 0;
  function clear() {
    stop();
    stop = () => {};
    sent = '';
    state = undefined;
    cleared();
  }
  return {
    state: () => state,
    /**
     * Teksten i feltet. En annen tekst enn den som ble sendt, også bare med andre store og små bokstaver, aksenter eller
     * apostrofer, fjerner treffene, så de aldri hører til et annet søk.
     */
    type(text: string) {
      if (state && text.trim() !== sent) clear();
    },
    /** Brukeren trykker Søk eller Enter. `now` er søkeordene, og `text` det som står i feltet. */
    ask(now: readonly string[], text: string) {
      if (!now.length || (text.trim() === sent && state?.status !== 'failed')) return;
      clear();
      sent = text.trim();
      if (Date.now() < waitUntil) {
        state = {status: 'failed'};
        changed();
        return;
      }
      const left = new AbortController();
      stop = () => left.abort();
      state = {status: 'searching'};
      changed();
      ask(sent, left.signal).then(
        found => {
          if (left.signal.aborted) return;
          state = {status: 'done', ...found};
          changed();
        },
        (error: unknown) => {
          if (left.signal.aborted) return;
          if (error instanceof LyricsWait) waitUntil = Date.now() + error.seconds * 1000;
          state = {status: 'failed'};
          changed();
        },
      );
    },
  };
}

/** Uten treff, og før brukeren har søkt på det som står i feltet. */
const typeAndPress =
  'Ingen treff. Her må du skrive hele ord. Søk skjer ikke mens du skriver, du må trykke søkeknappen eller enter.';

/**
 * Gruppen Sangtekster på nettet: teksten ved overskriften, radene, Vis flere og tekstene i gruppen. Før brukeren har
 * søkt på det som står i feltet, er gruppen tom, med (0).
 */
export function lyricsView(
  state: LyricsState<{title: string; artist: string; album: string}> | undefined,
  limit: number,
) {
  const hits = state?.status === 'done' ? state.hits : [],
    {count, left, next} = shownHits(hits.length, limit),
    rows = hits.slice(0, count).map(({title, artist, album}, index) => ({
      id: `lyrics-${index}`,
      title,
      details: [artist, album].filter(Boolean),
      source: 'LRCLIB',
    }));
  const detail = state?.status === 'searching' ? 'Søker…' : state?.status === 'failed' ? '' : `(${hits.length})`,
    notes =
      state?.status === 'failed'
        ? ['Fikk ikke svar.']
        : state?.status !== 'searching' && !hits.length
          ? [typeAndPress]
          : state?.status === 'done' && state.more && !left
            ? ['Det kan finnes flere. Skriv mer av tittelen for å finne dem.']
            : [];
  return {detail, rows, left, next, notes};
}
