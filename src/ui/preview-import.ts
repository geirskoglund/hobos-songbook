import type {Messages} from './message-rules.ts';
import {importFailure, importFiles} from '../domain/import.ts';
import type {Song} from '../core/song.ts';

// Reglene for importen fra forhåndsvisningen (#316), uten side og nettleser. Sangen går gjennom den samme importen som
// en fil; her spørres det om kopi før sangbok.

export function previewImport(
  messages: Pick<Messages, 'begin'>,
  parts: {
    /** Leser biblioteket på nytt. Usann når det ikke kan leses. */
    read: () => Promise<boolean>;
    /** Sier hvorfor biblioteket ikke kan leses. */
    unreadable: () => void;
    existing: () => Promise<Song[]>;
    /** Filen er importert før: importer en kopi? */
    copy: (filename: string) => Promise<boolean>;
    /** Sangboken brukeren velger, eller null når brukeren avbryter. */
    book: () => Promise<string | null>;
    /** Lagrer sangen i sangboken den har, som filimporten. Null når brukeren avbryter. */
    save: (song: Song) => Promise<string | null>;
    /** En import begynner eller er ferdig. */
    importing: (value: boolean) => void;
  },
) {
  let running = false,
    /** Brukeren er fortsatt i forhåndsvisningen mens den lagrede sangen åpnes. */
    opening = () => false,
    /** Meldingen om at en sang er importert. */
    notice: ReturnType<Messages['begin']> | undefined;
  /**
   * Importerer sangen slik den ble vist. `here`: brukeren er fortsatt i forhåndsvisningen; ellers blir brukeren der
   * brukeren er. `saved` kjøres når sangen er lagret, og `open` åpner den.
   */
  async function run(shown: Song, here: () => boolean, saved: (song: Song) => void, open: (song: Song) => unknown) {
    if (running) return;
    running = true;
    parts.importing(true);
    let message = messages.begin('import'),
      progress = '',
      added: Song | undefined;
    // Det brukeren svarer på, gjelder biblioteket slik det er nå.
    const ready = async () => {
      const read = await parts.read();
      if (!here()) return false;
      if (!read) parts.unreadable();
      return read;
    };
    try {
      if (await ready()) {
        const bytes = new TextEncoder().encode(shown.original),
          file = {name: shown.origin.filename, size: bytes.length, read: async () => bytes};
        const {error} = await importFiles([file], '', {
          existing: parts.existing,
          progress: text => (progress = text),
          copy: async filename => ((await parts.copy(filename)) ? 'import' : 'stop'),
          problem: async () => 'stop',
          async save(song) {
            const book = (await ready()) ? await parts.book() : null;
            if (!book) return null;
            // Statusen gjelder lagringen, ikke tiden brukeren brukte på spørsmålene.
            message = messages.begin('import');
            message.status(progress);
            song.songbookId = book;
            const stored = await parts.save(song);
            if (stored) {
              added = song;
              opening = here;
            }
            return stored;
          },
        });
        if (error) throw new Error(error);
      }
      if (!added) {
        // En eldre melding om en importert sang står, og lukkes fortsatt av Tilbake.
        message.cancel();
        if (notice) notice = message;
        return;
      }
      message.info(`«${added.title}» er importert`);
      notice = message;
      saved(added);
      if (here()) await open(added);
    } catch (error) {
      notice = undefined;
      message.error(importFailure(error));
    } finally {
      running = false;
      opening = () => false;
      parts.importing(false);
    }
  }
  return {
    run,
    /** Sangen er lagret og blir åpnet: Tilbake gjør ingenting til den er åpen. */
    opening: () => opening(),
    /** Brukeren har gått tilbake til søket. */
    returned() {
      // Avslutter også en melding som venter på statusen.
      notice?.end();
      notice?.close();
      notice = undefined;
    },
  };
}
