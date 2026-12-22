import {SyncFailure} from '../core/failure.ts';
import {NewerStorage, type LibrarySnapshot} from '../storage/songs.ts';
import type {Messages} from './message-rules.ts';

// #295: reglene for sanglisten som ikke trenger skjermen: lesingen av biblioteket, teksten når det ikke kan
// leses, sangbokvalget og feilene fra Flytt og Kopier til sangbok.

/** Pausene før biblioteket leses på nytt når lesingen mislykkes. */
const retryPauses = [200, 300, 500];

/** Hvorfor biblioteket ikke kan leses. */
const newer = (cause: unknown) => cause instanceof NewerStorage,
  otherTab = (cause: unknown) => cause instanceof SyncFailure && cause.info.action === 'close-tabs';

/** Teksten på listens plass når biblioteket ikke kan leses. */
export function unreadable(cause: unknown) {
  if (newer(cause))
    return 'Sangene er lagret av en nyere versjon av appen. De er trygge, men kan ikke åpnes i denne versjonen.';
  return otherTab(cause)
    ? 'Kunne ikke åpne sanglageret. Hvis du lukker de andre app-fanene, prøver jeg igjen.'
    : 'Kunne ikke åpne sanglageret. Lukk appen helt og åpne den igjen.';
}

/** Feilen i meldingsboksen på søkesiden når biblioteket ikke kan leses, med teksten på knappen om den har en (#313). */
export function searchError(cause: unknown): {text: string; button?: string} {
  if (newer(cause)) return {text: 'Dette krever den nyeste versjonen av appen', button: 'Oppdater nå'};
  return {text: otherTab(cause) ? 'Lukk de andre fanene med appen.' : 'Kunne ikke lese sangene. Start appen på nytt.'};
}

/**
 * Leser biblioteket med `read`. Endrer brukeren noe mens det leses (`edits` øker), kan svaret være eldre enn
 * endringen, og det leses igjen. Mislykkes lesingen, prøver appen igjen i omtrent ett sekund før den gir opp.
 * Gir ingenting når en nyere lesing har tatt over (`current` er usann).
 */
export async function readLibrary(
  read: () => Promise<LibrarySnapshot>,
  edits: () => number,
  current: () => boolean,
): Promise<PromiseSettledResult<LibrarySnapshot> | undefined> {
  const pauses = [...retryPauses];
  for (;;) {
    const seen = edits();
    const [result] = await Promise.allSettled([read()]);
    if (!current()) return undefined;
    if (result.status === 'fulfilled' ? seen === edits() : !pauses.length) return result;
    if (result.status === 'fulfilled') continue;
    const pause = pauses.shift();
    await new Promise(resolve => setTimeout(resolve, pause));
    if (!current()) return undefined;
  }
}

/** Sangbokvalget fra forrige gang. Kan det ikke hentes, vises alle sanger, og brukeren får vite det. */
export function savedFilter(read: () => string | null, messages: Messages) {
  try {
    return read();
  } catch {
    messages.begin('songbook-filter').error('Sangbokvalget kunne ikke hentes. Viser alle sanger.');
    return null;
  }
}

/**
 * Flytt eller Kopier til sangbok for én sang (`topic`). Feilen vises i meldingsboksen, og neste forsøk på samme
 * sang fjerner den. `fallback` er teksten når årsaken ikke har en.
 */
export async function transfer(messages: Messages, topic: string, fallback: string, work: () => Promise<void>) {
  const message = messages.begin(topic);
  try {
    await work();
  } catch (cause) {
    message.error(cause instanceof Error ? cause.message : fallback);
  }
}
