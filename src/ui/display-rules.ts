import {defaultPreferences, type Preferences} from '../storage/preferences.ts';
import type {Messages} from './message-rules.ts';

/**
 * Valgene i Innstillinger slik de gjelder nå, uten skjerm (#333). Kan de ikke leses ved oppstart, gjelder
 * standardvalgene, og feilen vises første gang Innstillinger åpnes. Et valg som ikke kan lagres, gjelder til
 * appen lukkes.
 */
export function displayChoices(
  {read, save}: {read: () => Preferences; save: (value: Preferences) => void},
  messages: Messages,
) {
  let current = {...defaultPreferences},
    unread = false;
  try {
    current = read();
  } catch {
    unread = true;
  }
  const begin = () => messages.begin('display-settings');
  return {
    current: () => current,
    set(value: Preferences) {
      current = value;
      const message = begin();
      try {
        save(value);
      } catch {
        message.error('Visningen er endret, men valget kunne ikke lagres til neste oppstart.');
      }
    },
    /** Innstillinger er åpnet. */
    opened() {
      if (!unread) return;
      unread = false;
      begin().error('Visningsvalg kunne ikke hentes. Endringer gjelder nå, men kan ikke loves husket.');
    },
  };
}
