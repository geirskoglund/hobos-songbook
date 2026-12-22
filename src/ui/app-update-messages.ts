import type {MessageButton, Messages} from './message-rules.ts';

/** Sakene for meldingen om en ny versjon og for «Appen er oppdatert.» (#325). */
export const updateCase = 'update',
  updatedCase = 'updated';

/**
 * Viser «Appen er oppdatert.» med `button` (#319), men ikke mens en nyere versjon er meldt: de to meldingene står
 * aldri samtidig (#325).
 */
export function showUpdated(messages: Messages, button: MessageButton) {
  const notice = messages.begin(updatedCase);
  if (!messages.open(updateCase)) notice.info('Appen er oppdatert.', button);
  return notice;
}
