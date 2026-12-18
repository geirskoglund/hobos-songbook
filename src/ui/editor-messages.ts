import type {Messages} from './message-rules.ts';

/**
 * #301: feil og veiledning under redigering av en sang vises i meldingsboksen. En feil som viser til Råtekst, får
 * knappen «Råtekst», som kjører `openRaw`.
 */
export function editorMessages(messages: Messages, openRaw: () => void) {
  let message: ReturnType<Messages['begin']> | undefined;
  return {
    info(text: string) {
      message = messages.begin('edit:song');
      message.info(text);
    },
    error(text: string) {
      message = messages.begin('edit:song');
      message.error(text, text.includes('Råtekst') ? {label: 'Råtekst', run: openRaw} : undefined);
    },
    /** Feilen eller veiledningen gjelder ikke lenger, og forsvinner av seg selv. */
    clear() {
      message?.end();
      message = undefined;
    },
  };
}

/** Teksten når et refreng ikke kan endres: feilens egen tekst, uten «Error:» foran. */
export const chorusError = (error: unknown) => (error instanceof Error ? error.message : 'Kunne ikke endre refrenget.');
