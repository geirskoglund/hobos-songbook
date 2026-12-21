import type {Messages} from './message-rules.ts';
import type {UpdateView} from './update-view.ts';

// Reglene for forhåndsvisningen av en sang fra nettet (#315), uten side og nettleser. Siden er preview.ts.

/** Henter én sang om gangen, og sier fra når det tar tid eller ikke går. */
export function previewLoader<Entry, Found>(
  messages: Pick<Messages, 'begin'>,
  parts: {
    /** Kaster når sangen ikke kan vises, uansett årsak. `left` stanser hentingen. */
    load: (entry: Entry, left: AbortSignal) => Promise<Found>;
    draw: (entry: Entry, song: Found) => void;
  },
) {
  let leave = () => {};
  async function open(entry: Entry) {
    leave();
    const left = new AbortController(),
      message = messages.begin('preview');
    leave = () => {
      left.abort();
      // Avslutter også en status som ikke er vist ennå.
      message.end();
      message.close();
    };
    message.status('Henter sangen…');
    try {
      const song = await parts.load(entry, left.signal);
      if (left.signal.aborted) return;
      parts.draw(entry, song);
      message.end();
    } catch {
      if (!left.signal.aborted) message.error('Kunne ikke hente sangen.');
    }
  }
  return {
    open: (entry: Entry) => void open(entry),
    /** Brukeren har gått ut av forhåndsvisningen. */
    leave: () => leave(),
  };
}

/**
 * Visningen som lagres når appen oppdateres. Sangen i forhåndsvisningen er ikke lagret på enheten, så brukeren
 * kommer til søket den ble åpnet fra, også når Innstillinger ligger over.
 */
export function withoutPreview(view: UpdateView, from: UpdateView | undefined): UpdateView {
  if (view.page === 'preview' && from) return view.search ? {...from, search: view.search} : from;
  return view.settingsReturn ? {...view, settingsReturn: withoutPreview(view.settingsReturn, from)} : view;
}
