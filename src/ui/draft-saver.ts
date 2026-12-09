import {byId, element} from './dom.ts';
import {confirmLeave} from './leave-dialog.ts';
import type {SongLibrary} from './song-library.ts';
import type {OpenFiles} from './open-files.ts';
import type {SongPersonal} from '../core/song.ts';
import {MissingSongbookError} from '../domain/songbook.ts';
import type {FileField, LibraryFiles} from '../storage/songs.ts';

/** Utkastet til en åpen fil, sang eller setliste, slik den felles lagringen ser det. */
export interface FileDraft<S> {
  /** Utkastet har endringer som ikke er lagret. */
  dirty(): boolean;
  /** Utkastet slik det lagres nå. */
  snapshot(): S;
  /** Utkastet er lagret slik det var i `snapshot`. */
  markSaved(snapshot: S): void;
}

/**
 * Det lagringen av utkastet skiller på mellom filtypene (#180 5): navnet filen er åpen under, hvordan
 * utkastet skrives gjennom den felles lagringen, og hvor feilen vises. Resten er felles.
 */
export interface DraftKind<D extends FileDraft<S>, S, K extends FileField> {
  field: K;
  /** Navnet siden åpner filen under i den felles økten. */
  holder: string;
  /** Statusfeltet i skjermbildet, som får feilen og Prøv lagring igjen. */
  status: HTMLElement;
  /** Feilen når siden fortsatt har noe ulagret før appen lastes på nytt. */
  unsaved: string;
  /**
   * Skriver utkastet gjennom den felles lagringen, og svarer filen og laget biblioteket får (F1 c).
   * Kaster feilen fra lagringen.
   */
  write(draft: D, snapshot: S): Promise<{file: LibraryFiles[K][number]; personal?: SongPersonal}>;
  /**
   * En ny fil som ikke er lagret ennå: sangboken den lagres i, og hvordan den får en annen bok fra
   * bokvalget. Bare en ny sang lagres første gang fra økten; en ny setliste lagres fra oversikten.
   */
  created?: {
    book(draft: D, snapshot: S): string | null;
    assign(draft: D, id: string): void;
  };
}

/**
 * Lagrer utkastet til den åpne filen, sang eller setliste, med Prøv lagring igjen ved feil, og
 * biblioteket får den lagrede filen (#180 5). Bare én lagring kjører om gangen; et nytt kall mens en
 * lagring pågår, venter på den. En mislykket lagring lar utkastet stå.
 */
export function createDraftSaver<D extends FileDraft<S>, S, K extends FileField>(
  kind: DraftKind<D, S, K>,
  library: Pick<SongLibrary, 'saved' | 'saveInBook'>,
  files: () => OpenFiles,
  options: {
    /** Utkastet til den åpne filen, om noen. */
    draft: () => D | undefined;
    /** Siden har noe som ikke er lagret, også utenfor utkastet. */
    dirty: () => boolean;
    /** En kontroll på siden holder på en endring som ikke er gitt til utkastet ennå. */
    holding?: () => boolean;
    /** Råtekst er åpen: utkastet lagres bare når Råtekst lagrer. */
    rawOpen?: () => boolean;
    saved?: () => void;
  },
) {
  const status = kind.status;
  const rawOpen = () => Boolean(options.rawOpen?.());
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
  function notify(message: string, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
  }
  async function flush(rawCommit = false): Promise<boolean> {
    const submitting = options.draft();
    if (!submitting || (rawOpen() && !rawCommit)) return false;
    if (saving) return saving;
    saving = (async () => {
      try {
        while (submitting.dirty()) {
          let snapshot = submitting.snapshot();
          const write = async () => {
            snapshot = submitting.snapshot();
            return kind.write(submitting, snapshot);
          };
          // En ny fil lagres i sangboken brukeren valgte, med bokvalget igjen hvis den er slettet.
          const created = kind.created,
            book = created?.book(submitting, snapshot);
          const saved =
            created && book
              ? await library.saveInBook(
                  book,
                  () => (rawOpen() ? byId('original-text') : retry),
                  id => {
                    if (id !== created.book(submitting, submitting.snapshot())) created.assign(submitting, id);
                    return write();
                  },
                )
              : await write();
          if (!saved) throw new MissingSongbookError();
          submitting.markSaved(snapshot);
          library.saved(kind.field, saved.file, saved.personal);
        }
        retry.hidden = true;
        notify('');
        options.saved?.();
        return true;
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Kunne ikke lagre. Prøv igjen.', true);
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
  /**
   * Fullfører en pågående lagring og lagrer utkastet. Når brukeren går ut, lagres det bare hvis ingen
   * kontroll holder på en endring.
   */
  async function finish(leaving: boolean) {
    if (saving) await saving;
    if (options.draft()?.dirty() && !rawOpen() && !(leaving && options.holding?.())) await flush();
  }
  return {
    flush,
    notify,
    /** Lagringen som pågår, om noen. */
    pending: () => saving,
    /** Utkastet er endret: filen lastes opp når brukeren går ut av den. */
    edited() {
      void files()
        .changed(kind.holder)
        .catch(error => notify(error instanceof Error ? error.message : 'Synkpausen kunne ikke lagres.', true));
    },
    /**
     * Før brukeren går ut av filen: lagringen fullføres, og er noe fortsatt ulagret, spør appen om det
     * skal lagres. Gir false hvis brukeren blir.
     */
    async leave(): Promise<boolean> {
      await finish(true);
      if (!options.dirty()) return true;
      const choice = await confirmLeave();
      return choice === 'discard' || (choice === 'save' && (await flush()));
    },
    /** Før appen lastes på nytt: lagringen fullføres; kaster hvis noe fortsatt er ulagret. */
    async settle() {
      await finish(false);
      if (options.dirty()) throw new Error(kind.unsaved);
    },
    /** Filen er lukket: feilen og Prøv lagring igjen fjernes. */
    reset() {
      notify('');
      retry.hidden = true;
    },
  };
}
