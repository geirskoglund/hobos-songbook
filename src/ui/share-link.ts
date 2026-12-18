import {SyncFailure} from '../core/failure.ts';
import type {Messages} from './message-rules.ts';

/** Det Kopier delingslenke trenger fra appen. Gis inn, så reglene kan prøves uten nettleser. */
export interface ShareLinkParts {
  messages: Messages;
  account: () => string | undefined;
  online: () => boolean;
  /** Sangbøker er siden som vises. */
  here: () => boolean;
  /** Lytter etter at brukeren bytter side, og gir funksjonen som slutter å lytte. */
  onPageChange: (listener: () => void) => () => void;
  shareBook: (id: string) => Promise<string | undefined>;
  copy: (url: string) => Promise<void>;
  /** Lenken kunne ikke kopieres, så brukeren får den i et felt og kopierer den selv. */
  copyByHand: (id: string, url: string) => void;
}

/**
 * Kopier delingslenke. Status og resultat vises i meldingsboksen. Går brukeren ut av Sangbøker før lenken
 * er klar, er forsøket avbrutt, også om brukeren kommer tilbake før svaret (#297).
 */
export function shareLink({messages, account: currentAccount, online, here, onPageChange, ...parts}: ShareLinkParts) {
  let sharing = false;
  async function copy(id: string, authorized = true) {
    if (!authorized) {
      messages
        .begin('share-link')
        .error('Dropbox ga ikke tilgang til delingslenker. Velg Kopier delingslenke for å prøve igjen.');
      return;
    }
    const account = currentAccount();
    if (!account || sharing || !online() || !here()) return;
    sharing = true;
    const message = messages.begin('share-link');
    let left = false;
    const stopListening = onPageChange(() => {
      if (here()) return;
      left = true;
      message.cancel();
    });
    const stillHere = () => currentAccount() === account && !left;
    message.status('Henter delingslenke fra Dropbox…');
    try {
      const url = await parts.shareBook(id);
      stopListening();
      if (!stillHere()) return message.cancel();
      if (!url) return message.end();
      try {
        await parts.copy(url);
        message.info('Delingslenken er kopiert.');
      } catch {
        message.end();
        if (currentAccount() !== account || !here()) return;
        parts.copyByHand(id, url);
      }
    } catch (error) {
      if (!stillHere()) message.cancel();
      else
        message.error(
          error instanceof SyncFailure && /^(dropbox\.sharing-|publication\.shared-folder)/.test(error.info.stage)
            ? error.message
            : online()
              ? 'Kunne ikke hente delingslenken fra Dropbox. Prøv igjen.'
              : 'Uten nett. Delingslenken krever forbindelse til Dropbox.',
        );
    } finally {
      stopListening();
      sharing = false;
    }
  }
  /** `busy`: en lenke hentes, og handlingen kan ikke velges før den er ferdig. */
  return {copy, busy: () => sharing};
}
