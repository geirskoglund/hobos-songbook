import type {SyncSnapshot} from './store.ts';
import type {Conflict, Manifest, SyncState} from './state.ts';
import type {BookLink, SongLink} from '../core/sync-model.ts';
import type {SyncSession} from './session.ts';
import {ownSong, setlistPath, songLocation} from './model.ts';
import {adoptSetlistFile} from './setlists.ts';

/** En kobling slik den felles koden leser den: sangens eller setlistens. */
export type FileLink = {id: string; songbookId: string; fileId?: string; path: string};

/**
 * Beskrivelsen av en filtype i synken. Sanger og setlister synkes likt (#152); den felles koden spør
 * beskrivelsen om det som skiller dem: hvor filtypens poster ligger i bokføringen og i biblioteket,
 * formatet (filendelse, mappene filtypen kan ligge i, og ID-en i setlistefilen), og det bare sanger har.
 */
export interface FileKind {
  /** Filtypens felt i biblioteket, i ID-koblingene og på enheten. */
  field: 'songs' | 'setlists';
  /** Feltet for slettemerkene i biblioteket. */
  deletedField: 'deletedSongs' | 'deletedSetlists';
  /** Feltet i endringene til enheten som fjerner elementer. */
  removeField: 'deleteSongs' | 'deleteSetlists';
  /** Elementene på enheten. */
  items(snapshot: Pick<SyncSnapshot, 'songs' | 'setlists'>): {id: string; songbookId: string}[];
  /** Koblingene i et bibliotek, etter sky-ID. */
  links(manifest: Manifest): Record<string, FileLink>;
  /** Filene enheten har reservert eller skrevet, etter sky-ID. */
  reservations(state: SyncState): Record<string, {id: string; fileId?: string; path: string}>;
  /** Grunnlagene, etter sky-ID. */
  bases(state: SyncState): Record<string, unknown>;
  /** Nøklene elementets valg i konfliktdialogen lagres under i `decisions`. */
  decisions(id: string): string[];
  /** Elementet konfliktposten gjelder, når posten gjelder filtypen. */
  conflict(conflict: Conflict): string | undefined;
  /** En fil av filtypen, i en mappe filtypen kan ligge i: filendelsen og stedet i sangboken. */
  isFile(path: string): boolean;
  /** Sangboken og området en fil av filtypen ligger i, når stien er et sted filtypen kan ligge. */
  locate(path: string): {bookPath: string; area: 'Private' | 'Shared' | 'Import'} | undefined;
  /** Koblingen en reservasjon gir for en fil funnet i sangboken `bookId`. */
  linkOf(reservation: {id: string; fileId?: string; path: string}, bookId: string): FileLink;
  /** Feltet står bare i biblioteket når filtypen har koblinger. */
  optional: boolean;
  /** Koblingen kan stå i biblioteket: formatet krever fil-ID og en gyldig sti for setlister. */
  linkable(link: FileLink): boolean;
  /** Elementet på enheten synkes som egen fil; en importert sang hører til importen. */
  own(item: object): boolean;
  /** Feltene koblingen har bare for sanger: opprinnelsen. */
  extra(item: object): object;
  /**
   * Tar en ny fil i sangboken inn: lager reservasjonen og svarer med den, eller undefined når filen
   * ikke er av filtypen etter innholdet.
   */
  adopt(
    s: SyncSession,
    file: {id: string; path: string},
    book: BookLink,
    library: Manifest,
  ): Promise<FileLink | undefined>;
  /** Glemmer det bare sanger har: originalen og opplastingsjobbene. */
  forgetOwn?(state: SyncState, id: string): void;
}

export const songKind: FileKind = {
  field: 'songs',
  deletedField: 'deletedSongs',
  removeField: 'deleteSongs',
  items: snapshot => snapshot.songs,
  links: manifest => manifest.songs,
  reservations: state => state.reservations,
  bases: state => state.bases,
  decisions: id => [`${id}:content`, `${id}:personal`],
  conflict: conflict => ('songId' in conflict ? conflict.songId : undefined),
  isFile: path => Boolean(songLocation(path)),
  locate: path => songLocation(path),
  // A song reservation is a link with its own book.
  linkOf: reservation => ({...(reservation as SongLink)}),
  optional: false,
  linkable: () => true,
  own: item => ownSong(item as SongLink),
  extra: item => ({origin: (item as SongLink).origin}),
  async adopt(s, file, book) {
    const link: SongLink = {
      id: crypto.randomUUID(),
      songbookId: book.id,
      fileId: file.id,
      path: file.path,
      origin: {kind: 'local', filename: file.path.split('/').at(-1)!, importedAt: new Date().toISOString()},
    };
    s.state.reservations[link.id] = link;
    await s.save();
    return link;
  },
  forgetOwn(state, id) {
    delete state.originals?.[id];
    for (const [key, job] of Object.entries(state.uploads ?? {})) if (job.songId === id) delete state.uploads![key];
  },
};

/** En `.setlist`-fil direkte i en sangboks Private, med sangbokens sti. */
const setlistPathParts = /^(\/Songbooks\/[^/]+)\/Private\/[^/]+\.setlist$/i;

/** Nøkkelen setlistens valg i konfliktdialogen lagres under i `decisions` (#134). */
export const setlistDecision = (id: string) => `${id}:setlist`;

const setlistKind: FileKind = {
  field: 'setlists',
  deletedField: 'deletedSetlists',
  removeField: 'deleteSetlists',
  items: snapshot => snapshot.setlists ?? [],
  links: manifest => manifest.setlists ?? {},
  reservations: state => (state.setlistReservations ??= {}),
  bases: state => (state.setlistBases ??= {}),
  decisions: id => [setlistDecision(id)],
  conflict: conflict => (conflict.kind === 'setlist' ? conflict.setlistId : undefined),
  isFile: path => setlistPath.test(path),
  locate(path) {
    const match = setlistPathParts.exec(path);
    return match ? {bookPath: match[1], area: 'Private'} : undefined;
  },
  // A setlist reservation names no book: the book is the one its file was found in.
  linkOf: (reservation, bookId) => ({...reservation, songbookId: bookId}),
  optional: true,
  linkable: link => Boolean(link.fileId && setlistPath.test(link.path)),
  own: () => true,
  extra: () => ({}),
  adopt: (s, file, book, library) => adoptSetlistFile(s, file, book, library),
};

export const fileKinds = [songKind, setlistKind];
