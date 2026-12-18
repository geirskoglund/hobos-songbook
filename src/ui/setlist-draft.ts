import type {Setlist, SetlistItem} from '../domain/setlist.ts';
import {MissingSongbookError} from '../domain/songbook.ts';
import type {songStorage} from '../storage/songs.ts';
import {ChoicePostponed, type DraftKind} from './draft-saver.ts';
import type {Messages} from './messages.ts';
import type {SongLibrary} from './song-library.ts';

/**
 * Utkastet til den åpne setlisten: hver endring vises med en gang og lagres gjennom den felles
 * lagringen av utkastet, som en sangs redigeringsøkt (#180 5).
 */
export function setlistDraft(saved: Setlist) {
  let draft = saved,
    baseline = saved;
  /**
   * Hva neste lagring gjør: lagrer endringen, henter versjonen fra den andre fanen i stedet for utkastet,
   * eller lagrer en slettet setliste på nytt (#302).
   */
  let next: 'change' | 'fetch' | 'keep' = 'change';
  return {
    get setlist() {
      return draft;
    },
    change(change: (items: SetlistItem[]) => SetlistItem[]) {
      draft = {...draft, items: change(draft.items)};
      if (next === 'fetch') next = 'change';
    },
    /**
     * Den lagrede setlisten; utkastet følger den når det ikke har ulagrede endringer. Har det det, står
     * grunnlaget, så en setliste fra en annen fane ikke skrives over uten at brukeren har valgt (#302).
     */
    stored(setlist: Setlist) {
      if (draft === baseline) draft = baseline = setlist;
    },
    /** Den lagrede setlisten utkastet startet fra; lagringen skriver ikke over en annen (K13). */
    get baseline() {
      return baseline;
    },
    dirty: () => draft !== baseline,
    snapshot: () => draft,
    markSaved(snapshot: Setlist) {
      baseline = snapshot;
      next = 'change';
    },
    next: () => next,
    /** Valget er ikke tatt; neste lagring prøver endringen igjen. */
    ask() {
      next = 'change';
    },
    /** Denne fanen: utkastet lagres over `stored`, versjonen fra den andre fanen. */
    overwrite(stored: Setlist) {
      baseline = stored;
    },
    /** Den andre fanen: versjonen derfra hentes, og utkastet forkastes. */
    fetch() {
      next = 'fetch';
    },
    /** Behold: den slettede setlisten lagres som en ny, med en ny ID. */
    keep() {
      draft = {...draft, id: crypto.randomUUID()};
      next = 'keep';
    },
    /** Slett: endringene forkastes. */
    discard() {
      draft = baseline;
    },
  };
}
export type SetlistDraft = ReturnType<typeof setlistDraft>;

/** Spørsmålet når filen er endret eller slettet i en annen fane (dialog.ts). Gir null når brukeren utsetter det. */
export type AskConflict = <T>(
  title: string,
  question: string,
  actions: {id: string; label: string; value: T; primary?: boolean}[],
) => Promise<T | null>;

/**
 * Setlisten som filtype for den felles lagringen av utkastet (#180 5), med spørsmålet når den er endret
 * eller slettet i en annen fane (#302).
 */
export function setlistKind(
  storage: Pick<ReturnType<typeof songStorage>, 'storedSetlist' | 'keepSetlist' | 'saveSetlist'>,
  library: Pick<SongLibrary, 'saveInBook'>,
  options: {
    /** #299: feilen når setlisten ikke kan lagres, og omlastingen den tilbyr. */
    messages: Messages;
    restart: () => void;
    ask: AskConflict;
    /** Kontrollen bokvalget åpnes fra når sangboken er slettet. */
    opener: () => HTMLElement;
    /** #302: brukeren beholdt setlisten som ble slettet i en annen fane; den har fått ID-en `id`. */
    kept: (id: string) => void;
    /** #302: brukeren lar setlisten være slettet. `leaving`: og er alt på vei ut av den. */
    deleted: (leaving: boolean) => void;
  },
): DraftKind<SetlistDraft, Setlist, 'setlists'> {
  /**
   * Behold (#302): setlisten lagres på nytt i sangboken sin. Er sangboken også slettet, åpnes bokvalget som
   * for en ny sang, og Avbryt der utsetter valget.
   */
  async function keep(draft: SetlistDraft, setlist: Setlist) {
    let saved: Setlist | null;
    try {
      saved = await storage.keepSetlist(setlist, setlist.songbookId);
    } catch (error) {
      if (!(error instanceof MissingSongbookError)) throw error;
      saved = await library.saveInBook(setlist.songbookId, options.opener, book => storage.keepSetlist(setlist, book));
    }
    if (!saved) {
      draft.ask();
      throw new ChoicePostponed();
    }
    options.kept(saved.id);
    return saved;
  }
  return {
    field: 'setlists',
    holder: 'setlist',
    message: {
      messages: options.messages,
      name: 'setlisten',
      restart: options.restart,
    },
    unsaved: 'Kunne ikke lagre. Prøv igjen.',
    async write(draft, snapshot) {
      if (draft.next() === 'fetch') return {file: await storage.storedSetlist(snapshot.id)};
      if (draft.next() === 'keep') return {file: await keep(draft, snapshot)};
      return {file: await storage.saveSetlist(snapshot, draft.baseline)};
    },
    async replaced(draft, stored, leaving) {
      draft.ask();
      const {name} = draft.setlist;
      if (stored) {
        const choice = await options.ask<'here' | 'there'>(
          'Endret i en annen fane',
          `Setlisten "${name}" er endret både her og i en annen fane. Hvilken versjon skal gjelde?`,
          [
            {id: 'here', label: 'Denne fanen', value: 'here'},
            {id: 'there', label: 'Den andre fanen', value: 'there', primary: true},
          ],
        );
        if (!choice) throw new ChoicePostponed();
        if (choice === 'here') draft.overwrite(stored);
        else draft.fetch();
        return;
      }
      const choice = await options.ask<'delete' | 'keep'>(
        'Slettet i en annen fane',
        `Setlisten "${name}" er slettet i en annen fane. Vil du beholde den?`,
        [
          {id: 'delete', label: 'Slett', value: 'delete'},
          {id: 'keep', label: 'Behold', value: 'keep', primary: true},
        ],
      );
      if (!choice) throw new ChoicePostponed();
      if (choice === 'keep') draft.keep();
      else {
        draft.discard();
        options.deleted(leaving());
      }
    },
  };
}
