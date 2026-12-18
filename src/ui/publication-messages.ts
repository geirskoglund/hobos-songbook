import type {Messages} from './message-rules.ts';

type Attempt = ReturnType<Messages['begin']>;

/**
 * #298: hva Publisering viser i meldingsboksen. Siden sier fra når den leser, utfører og når nettet kommer og
 * går; her avgjøres hvilken melding det gir. `online` sier om nettet er der.
 */
export function publicationMessages(messages: Messages, online: () => boolean) {
  let read: Attempt | undefined, perform: Attempt | undefined, offline: Attempt | undefined;
  /** Vises bare på siden, hver gang den åpnes uten nett og når nettet forsvinner mens den er åpen. */
  function showOffline() {
    offline = messages.begin('publication-offline');
    offline.info('Uten nett. Publisering og avpublisering krever forbindelse til Dropbox.');
  }
  return {
    /** Siden åpnes, også på nytt fra menyen mens den vises. */
    opened() {
      if (!online() && !offline?.open()) showOffline();
    },
    /** Oversikten leses på nytt. Et nytt forsøk fjerner feilen fra forrige. */
    reading() {
      const attempt = (read = messages.begin('publication-read'));
      return {
        /**
         * Lesingen ga en feil. Uten nett er det boksen for uten nett som gjelder. Er lesingen bare avbrutt fordi
         * brukeren åpnet en sang (`paused`), sies det bare fra mens siden vises.
         */
        failed(text: string, {visible, paused}: {visible: boolean; paused?: boolean}) {
          if (online() && (visible || !paused)) attempt.error(text);
        },
        broke() {
          attempt.error('Kunne ikke lese publiseringsoversikten. Åpne Publisering igjen for å prøve på nytt.');
        },
      };
    },
    /** Utfør. Det som står igjen, står til neste Utfør. */
    performing() {
      const attempt = (perform = messages.begin('publication-perform'));
      return {
        done(remaining: number, text?: string) {
          const problem = remaining ? `${remaining} gjenstår.${text ? ` ${text}` : ''}` : text;
          if (problem) attempt.error(problem);
        },
        broke() {
          attempt.error('Kunne ikke kontrollere Dropbox-resultatet. De valgte handlingene er beholdt.');
        },
      };
    },
    /** Brukeren har gått til siden eller ut av den. Boksen for uten nett går med en gang brukeren går. */
    shown(visible: boolean) {
      if (!visible) offline?.close();
      else if (!online()) showOffline();
    },
    online() {
      offline?.end();
    },
    offline(visible: boolean) {
      if (visible) showOffline();
    },
    /** En annen konto: det som ble lest og utført, gjelder ikke lenger. */
    accountChanged() {
      read?.end();
      perform?.end();
    },
  };
}
