import {byId, element} from './dom.ts';
import type {SongLibrary} from './song-library.ts';
import type {EditSession} from '../domain/edit-session.ts';
import {MissingSongbookError} from '../domain/songbook.ts';
import type {songStorage} from '../storage/songs.ts';

/**
 * Lagrer redigeringsøktens utkast lokalt, med Prøv lagring igjen ved feil. Bare én lagring
 * kjører om gangen; et nytt kall mens en lagring pågår, venter på den.
 */
export function createDraftSaver(
  storage: ReturnType<typeof songStorage>,
  library: SongLibrary,
  options: {
    /** Økten til den åpne sangen, om noen. */
    session: () => EditSession | undefined;
    rawOpen: () => boolean;
    saved: () => void;
    notify: (message: string, error?: boolean) => void;
  },
) {
  const status = byId('song-status');
  let saving: Promise<boolean> | undefined;
  const retry = element('button', 'Prøv lagring igjen');
  retry.type = 'button';
  retry.hidden = true;
  const errorBar = element('div', undefined, 'song-error');
  status.before(errorBar);
  errorBar.append(status, retry);
  retry.addEventListener('click', () => {
    void flush();
  });
  async function flush(rawCommit = false): Promise<boolean> {
    const submitting = options.session();
    if (!submitting || (options.rawOpen() && !rawCommit)) return false;
    if (saving) return saving;
    saving = (async () => {
      try {
        while (submitting.dirty()) {
          let snapshot = submitting.snapshot();
          const write = async () => {
            snapshot = submitting.snapshot();
            await storage.saveDraft(snapshot.song, submitting.baselineSong, submitting.pendingChange());
            return true;
          };
          // En ny sang lagres i sangboken brukeren valgte, med bokvalget igjen hvis den er slettet.
          const saved = submitting.baselineSong
            ? await write()
            : await library.saveInBook(
                snapshot.song.songbookId,
                () => (options.rawOpen() ? byId('original-text') : retry),
                id => {
                  if (id !== submitting.snapshot().song.songbookId) submitting.assignNewSongbook(id);
                  return write();
                },
              );
          if (!saved) throw new MissingSongbookError();
          submitting.markSaved(snapshot);
          library.saved('songs', snapshot.song, snapshot.personal);
        }
        retry.hidden = true;
        options.saved();
        options.notify('');
        return true;
      } catch (error) {
        options.notify(error instanceof Error ? error.message : 'Kunne ikke lagre. Prøv igjen.', true);
        retry.hidden = false;
        return false;
      }
    })();
    try {
      return await saving;
    } finally {
      saving = undefined;
    }
  }
  return {
    flush,
    /** Lagringen som pågår, om noen. */
    pending: () => saving,
    hideRetry() {
      retry.hidden = true;
    },
  };
}
