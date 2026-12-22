import {askImportCopy, askImportProblem, confirmImportCopy} from './dialog.ts';
import {byId} from './dom.ts';
import type {Messages} from './messages.ts';
import type {SongLibrary} from './song-library.ts';
import {previewImport} from './preview-import.ts';
import {importFailure, importFiles} from '../domain/import.ts';
import type {Song} from '../core/song.ts';
import type {songStorage} from '../storage/songs.ts';

/** Legg til sang: valg av sangbok, og import av én eller flere tekstfiler (#190). Eier importtilstanden. */
export function startSongImport(
  storage: ReturnType<typeof songStorage>,
  library: SongLibrary,
  messages: Messages,
  options: {
    create: (songbookId: string) => void;
    imported: () => Promise<void>;
    started: () => void;
    resume: () => void;
    /** Importer i forhåndsvisningen: knappen, og hvorfor sangene ikke kan leses (#316). */
    preview: {button: HTMLElement; lock: (importing: boolean) => void; unreadable: () => void};
  },
) {
  const file = byId<HTMLInputElement>('song-file');
  let importing = false,
    importBook: string | null = null;
  async function choose(action: 'create' | 'import') {
    await library.chooseNew(action === 'create' ? 'Opprett i sangbok' : 'Importer i sangbok', library.addButton, id => {
      if (action === 'create') options.create(id);
      else {
        importBook = id;
        file.click();
      }
    });
  }
  function setImporting(value: boolean) {
    importing = value;
    file.disabled = value;
    library.lockImport(value);
    options.preview.lock(value);
  }
  /** Lagrer sangen i sangboken den har, eller en annen når den er slettet i mellomtiden. */
  async function save(song: Song, opener: HTMLElement) {
    const book = await library.saveInBook(
      song.songbookId,
      () => opener,
      async id => {
        song.songbookId = id;
        await storage.add(song);
        return id;
      },
    );
    if (book) library.saved('songs', song);
    return book;
  }
  async function importSelected() {
    const selected = [...(file.files ?? [])];
    if (!selected.length || importing || !importBook) return;
    setImporting(true);
    const message = messages.begin('import');
    options.started();
    const several = selected.length > 1;
    try {
      const result = await importFiles(
        selected.map(chosen => ({
          name: chosen.name,
          size: chosen.size,
          read: async () => new Uint8Array(await chosen.arrayBuffer()),
        })),
        importBook,
        {
          existing: () => storage.list(),
          progress: text => message.status(text),
          copy: async filename =>
            several
              ? askImportCopy(filename, library.addButton)
              : (await confirmImportCopy(filename, library.addButton))
                ? 'import'
                : 'stop',
          problem: text => askImportProblem(text, library.addButton),
          save: song => save(song, library.addButton),
        },
      );
      if (result.error) message.error(result.error);
      else message.end();
      if (result.saved) await options.imported();
    } catch (error) {
      message.error(importFailure(error));
    } finally {
      setImporting(false);
      file.value = '';
      options.resume();
    }
  }
  // importSelected() viser selv feilen, og lytteren har ingen som venter.
  file.addEventListener('change', () => void importSelected());
  const {button} = options.preview;
  const online = previewImport(messages, {
    read: library.read,
    unreadable: options.preview.unreadable,
    existing: () => storage.list(),
    copy: filename => confirmImportCopy(filename, button),
    book: () => new Promise(resolve => library.chooseBook('Importer i sangbok', button, resolve, () => resolve(null))),
    save: song => save(song, button),
    importing(value) {
      setImporting(value);
      if (value) options.started();
      else options.resume();
    },
  });
  return {
    choose,
    /** Importen fra forhåndsvisningen. */
    online,
    importing: () => importing,
  };
}
