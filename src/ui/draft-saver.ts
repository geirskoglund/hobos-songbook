import {byId, element} from './dom.ts';
import {confirmLeave} from './leave-dialog.ts';
import type {SongLibrary} from './song-library.ts';
import type {OpenFiles} from './open-files.ts';
import type {SongPersonal} from '../core/song.ts';
import {MissingSongbookError} from '../domain/songbook.ts';
import {SyncFailure} from '../core/failure.ts';
import type {Messages} from './messages.ts';
import {ReplacedFile, type FileField, type LibraryFiles} from '../storage/songs.ts';

/** Brukeren utsetter et valg lagringen trenger: utkastet står ulagret, og spørsmålet kommer igjen (#302). */
export class ChoicePostponed extends Error {}

/** Utkastet til en åpen fil, sang eller setliste, slik den felles lagringen ser det. */
export interface FileDraft<S> {
  /** Utkastet har endringer som ikke er lagret. */
  dirty(): boolean;
  /** Utkastet slik det lagres nå. */
  snapshot(): S;
  /** Utkastet er lagret slik det var i `snapshot`. */
  markSaved(snapshot: S): void;
}

/** Pausene før lagringen prøves på nytt når den mislykkes (#299). */
const retryPauses = [200, 300, 500];
/**
 * Hva brukeren kan gjøre når lagringen mislykkes: frigjøre plass, lukke den andre fanen, eller ingen av
 * delene. De to første hjelper det ikke å prøve på nytt for før brukeren har vært ute av appen.
 */
function failureCause(error: unknown): 'full' | 'blocked' | 'other' {
  if (error instanceof SyncFailure && error.info.action === 'close-tabs') return 'blocked';
  return error instanceof Error && error.cause instanceof DOMException && error.cause.name === 'QuotaExceededError'
    ? 'full'
    : 'other';
}

/** Feilen fra lagringen i meldingsboksen, og det appen trenger for å prøve på nytt selv (#299). */
interface SaveMessage {
  messages: Messages;
  /** Filtypen i teksten, som «setlisten». */
  name: string;
  /** Laster appen på nytt uten endringen som ikke er lagret. */
  restart: () => void;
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
  status?: HTMLElement;
  /** Feilen vises i meldingsboksen i stedet, og appen prøver lagringen på nytt selv. */
  message?: SaveMessage;
  /** Feilen når siden fortsatt har noe ulagret før appen lastes på nytt. */
  unsaved: string;
  /**
   * Skriver utkastet gjennom den felles lagringen, og svarer filen og laget biblioteket får (F1 c).
   * Kaster feilen fra lagringen.
   */
  write(draft: D, snapshot: S): Promise<{file: LibraryFiles[K][number]; personal?: SongPersonal}>;
  /**
   * Den lagrede filen er endret eller slettet i en annen fane: spør brukeren og gjør utkastet klart til å
   * lagres på nytt etter valget, eller uten endringer når det ikke skal lagres (#302). `leaving` sier om
   * brukeren er på vei ut av filen. Kaster ChoicePostponed når brukeren utsetter valget.
   */
  replaced?(draft: D, stored: LibraryFiles[K][number] | undefined, leaving: () => boolean): Promise<void>;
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
 * lagring pågår, venter på den. En mislykket lagring lar utkastet stå. Med `message` prøver appen på nytt
 * selv i omtrent ett sekund før feilen vises, og når brukeren kommer tilbake til appen hvis enheten er
 * full eller en annen fane sperrer (#299).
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
  /** Brukeren har endret noe eller går ut, så en lagring som mislykkes, skal vises. */
  let tell = false,
    /** Lagringen venter på at enheten får plass eller den andre fanen lukkes. */
    waiting = false,
    /** Brukeren går ut av filen. */
    asking = false,
    /** Brukeren har utsatt valget den siste lagringen trengte. */
    postponed = false;
  /** Årsaken i feilen som sist ble vist. */
  let told: ReturnType<typeof failureCause> | undefined;
  const message = kind.message?.messages.begin(`save:${kind.holder}`);
  const retry = element('button', 'Prøv lagring igjen');
  retry.type = 'button';
  retry.hidden = true;
  if (status) {
    const errorBar = element('div', undefined, 'song-error');
    status.before(errorBar);
    errorBar.append(status, retry);
  }
  retry.addEventListener('click', () => {
    void flush();
  });
  function notify(message: string, error = false) {
    if (!status) return;
    status.textContent = message;
    status.dataset.error = String(error);
  }
  /** Lagringen mislyktes. Har brukeren lukket feilen, viser ikke appens egne forsøk den igjen. */
  function failed(error: unknown) {
    if (!kind.message || !message) return;
    const cause = failureCause(error),
      {name, restart} = kind.message;
    waiting = cause !== 'other';
    if (!tell && (!message.open() || cause === told)) return;
    told = cause;
    if (cause === 'full')
      message.error(`Kunne ikke lagre ${name}. Hvis du frigjør plass på enheten, prøver jeg igjen.`);
    else if (cause === 'blocked')
      message.error(`Kunne ikke lagre ${name}. Hvis du lukker de andre app-fanene, prøver jeg igjen.`);
    else
      message.error(`Kunne ikke lagre ${name}. Hvis du restarter, må du gjøre den siste endringen på nytt.`, {
        label: 'Restart appen',
        run: restart,
      });
  }
  /** Appens eget forsøk, ikke mens brukeren går ut: da avgjør brukeren om endringen skal lagres. */
  function retryWaiting() {
    if (waiting && !asking) void flush(false, true);
  }
  if (kind.message) {
    const returned = () => {
      if (document.visibilityState === 'visible') retryWaiting();
    };
    document.addEventListener('visibilitychange', returned);
    window.addEventListener('focus', returned);
  }
  /** `own`: appen prøver på nytt selv, uten at brukeren har gjort noe. */
  async function flush(rawCommit = false, own = false): Promise<boolean> {
    const submitting = options.draft();
    if (!submitting || (rawOpen() && !rawCommit)) return false;
    if (!own) tell = true;
    if (saving) return saving;
    postponed = false;
    saving = (async () => {
      let pauses = [...retryPauses];
      const saveOnce = async () => {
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
      };
      try {
        while (submitting.dirty()) {
          try {
            await saveOnce();
            pauses = [...retryPauses];
          } catch (error) {
            if (kind.replaced && error instanceof ReplacedFile) {
              await kind.replaced(submitting, error.stored, () => asking);
              continue;
            }
            if (error instanceof ChoicePostponed) throw error;
            const pause = kind.message && failureCause(error) === 'other' ? pauses.shift() : undefined;
            if (pause === undefined) throw error;
            await new Promise(resolve => setTimeout(resolve, pause));
          }
        }
        retry.hidden = true;
        notify('');
        waiting = false;
        message?.end();
        options.saved?.();
        return true;
      } catch (error) {
        if (error instanceof ChoicePostponed) {
          // En tidligere feil gjelder ikke lenger, og appen spør ikke igjen av seg selv.
          postponed = true;
          waiting = false;
          message?.end();
          return false;
        }
        notify(error instanceof Error ? error.message : 'Kunne ikke lagre. Prøv igjen.', true);
        retry.hidden = false;
        failed(error);
        return false;
      }
    })();
    try {
      return await saving;
    } finally {
      saving = undefined;
      tell = false;
    }
  }
  /**
   * Fullfører en pågående lagring og lagrer utkastet. Når brukeren går ut, lagres det bare hvis ingen
   * kontroll holder på en endring. Utsetter brukeren et valg i lagringen som pågår, kommer det ikke igjen.
   */
  async function finish(leaving: boolean) {
    postponed = false;
    if (saving) await saving;
    if (postponed) return;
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
     * skal lagres. Utsetter brukeren et valg lagringen trenger, blir brukeren uten å bli spurt om mer
     * (#302). Gir false hvis brukeren blir.
     */
    async leave(): Promise<boolean> {
      asking = true;
      try {
        await finish(true);
        if (!options.dirty()) return true;
        if (postponed) return false;
        const choice = await confirmLeave();
        // Det brukeren forkaster, lagrer ikke appen selv senere.
        if (choice === 'discard') waiting = false;
        if (choice !== 'cancel') return choice === 'discard' || (await flush());
      } finally {
        asking = false;
      }
      // Kom brukeren tilbake til appen mens den spurte, prøver den nå.
      retryWaiting();
      return false;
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
      waiting = false;
      message?.end();
    },
  };
}
