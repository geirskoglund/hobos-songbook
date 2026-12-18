import type {Song} from '../core/song.ts';
import type {EditSession} from '../domain/edit-session.ts';
import {copyPersonal} from '../domain/song.ts';
import {MissingSongbookError} from '../domain/songbook.ts';
import type {songStorage} from '../storage/songs.ts';
import {ChoicePostponed, type DraftKind} from './draft-saver.ts';
import type {Messages} from './messages.ts';
import type {OpenFiles} from './open-files.ts';
import type {AskConflict} from './setlist-draft.ts';
import type {SongLibrary} from './song-library.ts';
import type {UpdateView} from './update-view.ts';

/**
 * Sangen som filtype for den felles lagringen av utkastet (#180 5), med spørsmålet når den er endret eller
 * slettet i en annen fane (#303). `reset` gjør neste lagring til en vanlig lagring av endringen.
 */
export function songKind(
  storage: Pick<ReturnType<typeof songStorage>, 'saveDraft' | 'storedSong' | 'keepSong'>,
  library: Pick<SongLibrary, 'saveInBook' | 'deleted'>,
  files: Pick<OpenFiles, 'replaced'>,
  options: {
    messages: Messages;
    /** Laster appen på nytt uten endringen som ikke er lagret (#300). */
    restart: () => void;
    ask: AskConflict;
    /** Kontrollen bokvalget åpnes fra når sangboken er slettet. */
    opener: () => HTMLElement;
    /** Sangen vises på nytt etter utkastet. */
    redraw: () => void;
    /** Utkastet er lagret som en ny sang, og brukeren fortsetter i den. */
    moved: (draft: EditSession) => void;
    /** Raden sangen ble åpnet fra; Tilbake går dit. */
    listView: () => UpdateView | undefined;
    /** #303: brukeren lar sangen være slettet i en annen fane, og går dit sangen ble åpnet fra. */
    deleted: () => void;
  },
) {
  /**
   * Hva neste lagring gjør (#303): lagrer endringen, henter sangen fra den andre fanen i stedet for utkastet,
   * eller lagrer utkastet som en ny sang, ved Opprett ny fil eller Behold.
   */
  let next: 'change' | 'fetch' | 'copy' | 'keep' = 'change';
  /** Denne fanen (#303): sangen fra den andre fanen, som utkastet lagres over. */
  let against: Song | undefined;
  /** Den andre fanen (#303): sangen derfra vises, og utkastet forkastes. */
  async function fetchStored(draft: EditSession, id: string) {
    const stored = await storage.storedSong(id);
    next = 'change';
    draft.reload(stored.song, stored.personal);
    options.redraw();
    return {file: stored.song, personal: stored.personal, saved: draft.snapshot()};
  }
  /**
   * Opprett ny fil og Behold (#303): utkastet lagres som en ny sang med det personlige laget, og brukeren
   * fortsetter i den. Er sangboken slettet, åpnes bokvalget som for en ny sang, og Avbryt der utsetter valget.
   */
  async function keep(draft: EditSession, snapshot: ReturnType<EditSession['snapshot']>, how: 'copy' | 'keep') {
    const old = snapshot.song.id,
      id = crypto.randomUUID();
    // Den nye sangen er en egen sang, som ved Opprett ny fil ved synkkonflikt. En importert sang med ny ID
    // ville synken ellers ikke lagre i Dropbox.
    const song: Song = {...snapshot.song, id, origin: {...snapshot.song.origin, kind: 'local'}};
    const personal = copyPersonal(snapshot.personal, id);
    let saved: Song | null;
    try {
      saved = await storage.keepSong(song, personal, song.songbookId);
    } catch (error) {
      if (!(error instanceof MissingSongbookError)) throw error;
      saved = await library.saveInBook(song.songbookId, options.opener, book => storage.keepSong(song, personal, book));
    }
    next = 'change';
    if (!saved) throw new ChoicePostponed();
    draft.moveTo(saved);
    options.moved(draft);
    if (how === 'keep') {
      library.deleted('songs', old);
      // Tilbake går til raden sangen har nå.
      const listView = options.listView();
      if (listView?.focusId === `song-row-${old}`) listView.focusId = `song-row-${id}`;
      if (listView?.anchor?.itemId === old) listView.anchor.itemId = id;
    }
    // Kan synkpausen ikke lagres, kan brukeren arbeide videre uten melding (#300).
    void files.replaced(kind.holder, id).catch(() => {});
    options.redraw();
    return {file: saved, personal, saved: {song: saved, personal}};
  }
  const kind: DraftKind<EditSession, ReturnType<EditSession['snapshot']>, 'songs'> = {
    field: 'songs',
    holder: 'song',
    message: {messages: options.messages, name: 'sangen', restart: options.restart},
    unsaved: 'Fullfør Råtekst eller den åpne kontrollen, og kontroller lokal lagring før oppdatering.',
    async write(draft, snapshot) {
      if (next === 'fetch') return fetchStored(draft, snapshot.song.id);
      if (next !== 'change') return keep(draft, snapshot, next);
      await storage.saveDraft(snapshot.song, against ?? draft.baselineSong, draft.pendingChange());
      against = undefined;
      return {file: snapshot.song, personal: snapshot.personal};
    },
    async replaced(draft, stored, leaving) {
      next = 'change';
      against = undefined;
      const {id, title} = draft.song;
      if (stored) {
        const choice = await options.ask<'here' | 'there' | 'copy'>(
          'Endret i en annen fane',
          `Sangen "${title}" er endret både her og i en annen fane. Hvilken versjon skal gjelde?`,
          [
            {id: 'here', label: 'Denne fanen', value: 'here'},
            {id: 'there', label: 'Den andre fanen', value: 'there', primary: true},
            {id: 'copy', label: 'Opprett ny fil', value: 'copy'},
          ],
        );
        if (!choice) throw new ChoicePostponed();
        if (choice === 'here') against = stored;
        else next = choice === 'there' ? 'fetch' : 'copy';
        return;
      }
      const choice = await options.ask<'delete' | 'keep'>(
        'Slettet i en annen fane',
        `Sangen "${title}" er slettet i en annen fane. Vil du beholde den?`,
        [
          {id: 'delete', label: 'Slett', value: 'delete'},
          {id: 'keep', label: 'Behold', value: 'keep', primary: true},
        ],
      );
      if (!choice) throw new ChoicePostponed();
      if (choice === 'keep') next = 'keep';
      else {
        // Endringene forkastes.
        draft.markSaved(draft.snapshot());
        library.deleted('songs', id);
        if (!leaving()) options.deleted();
      }
    },
    created: {
      book: (draft, snapshot) => (draft.baselineSong ? null : snapshot.song.songbookId),
      assign: (draft, id) => draft.assignNewSongbook(id),
    },
  };
  return {
    kind,
    /** En annen sang åpnes, eller sangen lukkes: neste lagring er en vanlig lagring. */
    reset() {
      next = 'change';
      against = undefined;
    },
  };
}
