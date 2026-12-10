// Synkens egen tilstand: biblioteket i Dropbox, synktilstanden per konto og
// jobbene den holder rede på. Typene som også storage/ og adapters/ bruker,
// ligger i core/sync-model.ts.
import type {Song, SongPersonal} from '../core/song.ts';
import type {FailureInfo} from '../core/failure.ts';
import type {FileKind} from './kinds.ts';
import {syncStateKey} from '../core/paths.ts';
import type {
  BookArchive,
  BookLink,
  DeleteEntry,
  FolderEntry,
  MoveEntry,
  MoveReply,
  PersonalFile,
  RemoteEntry,
  SetlistLink,
  SongLink,
  UploadJob,
} from '../core/sync-model.ts';

export interface DeletedSong {
  id: string;
  fileId?: string;
  songbookId?: string;
  /**
   * Kvittering (#167): filen er funnet i en sangboks Deleted etter slettingen i appen, eller var alt
   * borte eller tatt ut av appen da merket ble skrevet. Appen flytter den aldri (igjen).
   */
  trashed?: true;
}
export interface Manifest {
  version: 1;
  books: Record<string, BookLink>;
  songs: Record<string, SongLink>;
  deletedSongs?: Record<string, DeletedSong>;
  setlists?: Record<string, SetlistLink>;
  deletedSetlists?: Record<string, DeletedSong>;
}
type NamespaceEntry = MoveEntry | DeleteEntry | FolderEntry;
export interface NamespaceJob {
  id: string;
  kind: 'move' | 'delete' | 'folders';
  entries: NamespaceEntry[];
  submitted?: boolean;
  jobId?: string;
  attempt: number;
  reply?: MoveReply;
  quarantinedParents?: string[];
}
export interface PlacementJob {
  id?: string;
  entries: MoveEntry[];
  jobId?: string;
  retryAttempt?: number;
  reply?: MoveReply;
}
interface RemoteIndex {
  cursor: string;
  entries: Record<string, RemoteEntry>;
  beforeUpdates?: Record<string, RemoteEntry | null>;
  epoch?: number;
}
interface SongBase {
  original: string;
  personal: PersonalFile;
  contentRev: string;
  personalRev: string;
}
export interface SongConflict {
  songId: string;
  kind: 'content' | 'personal';
  title: string;
  local: Song;
  localPersonal: SongPersonal;
  remote: Song;
  remotePersonal: SongPersonal;
  remotePersonalOriginal: string;
  contentRev: string;
  personalRev: string;
  personalFile: PersonalFile;
  generation: number;
}
/** En setliste som er endret både på enheten og i Dropbox (#165), med dialog fra #134. */
export interface SetlistConflict {
  kind: 'setlist';
  setlistId: string;
  name: string;
  local: SetlistContent;
  remote: SetlistContent;
  /** Versjonsmerket til filen slik den ble lest. */
  rev: string;
  generation: number;
}
/**
 * Innhold i en sangbok som er slettet uten gjeldende målbok (#173): én post per slettet sangbok, med
 * sky-ID-ene til sangene og setlistene som venter på brukerens valg. Dialogen kommer med #170.
 */
export interface DeletedBookConflict {
  kind: 'deleted-book';
  /** Sky-ID-en til den slettede sangboken. */
  songbookId: string;
  name: string;
  songs: string[];
  setlists: string[];
}
/**
 * En sangbok som har fått ett navn på enheten og et annet i Dropbox siden sist de var enige (#171 2).
 * Til brukeren har valgt, gjelder Dropbox-navnet i biblioteket, og navnet på enheten står urørt.
 */
export interface BookNameConflict {
  kind: 'book-name';
  /** Sky-ID-en til sangboken. */
  songbookId: string;
  /** Navnet enheten og Dropbox sist var enige om. */
  name: string;
  local: string;
  remote: string;
}
export type Conflict = SongConflict | SetlistConflict | DeletedBookConflict | BookNameConflict;
/**
 * Brukerens valg i en konfliktdialog, gitt til kjøringen. For innhold i en slettet sangbok (#170) er
 * valget sletting eller en sangbok (lokal ID).
 */
export type Resolution =
  | SongDecision
  | SetlistDecision
  | {conflict: DeletedBookConflict; choice: 'delete' | {songbookId: string}}
  | BookNameDecision;
/** Valget for en sangbok med to navn (#171 2): navnet på enheten eller navnet i Dropbox. */
export type BookNameDecision = {conflict: BookNameConflict; choice: 'local' | 'dropbox'};
/** Valget for en sang, lagret i `decisions` til det er utført. */
export type SongDecision = {conflict: SongConflict; choice: 'local' | 'dropbox' | 'copy'};
/** Valget for en setliste (#134), lagret i `decisions` under `<id>:setlist` til det er utført. */
export type SetlistDecision = {conflict: SetlistConflict; choice: 'local' | 'dropbox'};
/**
 * Konflikten kontrolleren åpner en dialog for: den første i listen, sang eller setliste (#134). Posten
 * for innhold i en slettet sangbok står bak de andre konfliktene. Den og en sangbok med to navn
 * (#171 2) spørres bare om etter Synkroniser (`manual`, #170).
 */
export const offeredConflict = (conflicts: Conflict[], manual = false) =>
  conflicts.find(conflict => (conflict.kind !== 'deleted-book' && conflict.kind !== 'book-name') || manual);
/** Konfliktlisten med nye sang- eller setlistekonflikter foran postene for slettede sangbøker (#170). */
export const withConflicts = (conflicts: Conflict[], added: Conflict[]) => [
  ...conflicts.filter(conflict => conflict.kind !== 'deleted-book'),
  ...added,
  ...conflicts.filter(conflict => conflict.kind === 'deleted-book'),
];
/** Setlisten slik den sammenlignes og lastes opp: uten tittel og toneart, som bare er enhetens egen kopi. */
export interface SetlistContent {
  name: string;
  createdAt: number;
  /** Sky-ID-en til sangboken. */
  songbookId: string;
  items: (
    | {id: string; type: 'song'; songId: string}
    | {id: string; type: 'pause'; minutes: number | null}
    | {id: string; type: 'reminder'; text: string}
  )[];
}
/**
 * Setlistefilen i sangbokens Private- eller Shared-mappe, som sangenes `reservations`. Stien reserveres før første
 * skriving; fil-ID-en kommer med skrivingen, eller fra koblingen i biblioteket.
 */
interface SetlistReservation {
  id: string;
  path: string;
  fileId?: string;
  songbookId?: string;
}
/** Det enheten sist var enig med Dropbox om, som sangenes `bases`: innholdet og filens rev. */
interface SetlistBase {
  content?: SetlistContent;
  rev?: string;
}
/** One file in an import's shared folder and the song or setlist it was fetched to (#101 F13, #128 F07). */
export interface ImportSourceFile {
  /** The ID of the song or setlist; older code named only songs. */
  songId: string;
  /** The file kind; without it the file is a song, as older code stored it. */
  field?: FileKind['field'];
  /** Path relative to the shared folder, as the source shows it: `/Viser/Sang.cho`. */
  path: string;
  /** The source's content_hash. */
  hash: string;
  /** The copy in the songbook's Import folder and the source hash it was written from. */
  own?: {id: string; rev: string; hash: string};
  /** Removed from the source; a song is kept (#101 F12), a setlist removed (#128 F10). */
  gone?: boolean;
}
export interface ImportSource {
  files: Record<string, ImportSourceFile>;
  /** Listed folders by path key, with the cursor that continues each listing. */
  folders: Record<string, {path: string; cursor: string}>;
}
/** /.app/import-state.json */
export interface ImportStateFile {
  version: 1;
  imports: Record<string, ImportSource>;
}
export interface SyncState {
  id: string;
  version: 1;
  accountId: string;
  manifest: Manifest;
  bases: Record<string, SongBase>;
  conflicts: Conflict[];
  pending: boolean;
  awaitingDownload?: boolean;
  localGeneration?: number;
  error?: string;
  lastManual?: string;
  failure?: FailureInfo;
  // Durable reservations make retry after a lost response use the same names/identities.
  decisions: Record<string, SongDecision | SetlistDecision>;
  renames?: Record<string, {from: string; to: string}>;
  reservations: Record<string, SongLink>;
  folders: Record<string, BookLink>;
  remote?: RemoteIndex;
  library?: {rev: string; id: string; value: Manifest};
  originals?: Record<string, boolean>;
  uploads?: Record<string, UploadJob>;
  placement?: PlacementJob;
  namespaceJob?: NamespaceJob;
  mutationOwner?: string;
  mutationFileId?: string;
  mutationPending?: boolean;
  /** The lock file as this device released it. While its rev is current, nobody has taken the lock since. */
  mutationRelease?: {rev: string; libraryRev: string | null};
  /** This device has written the lock with itself as owner and not released it (#171 4). */
  mutationHeld?: boolean;
  /** The lock was held here and has another owner now: own unfinished work is discarded before the plan. */
  mutationLost?: boolean;
  /** Another device's lock as this device first saw it, by its own clock: unchanged for 3 minutes, its owner is gone. */
  mutationSeen?: {rev: string; since: number};
  /** Other devices' unfinished first uploads as this device first saw them, by its own clock, with the lock free. */
  uploadsSeen?: {rev: string; since: number};
  /** The owner of the lock this device took over, whose first uploads are completed or discarded. */
  mutationTakenFrom?: string;
  movedSongs?: Record<string, SongLink>;
  movedSetlists?: Record<string, SetlistLink>;
  /** Kvitteringer for publiseringsflyttinger, under filtypens nøkkel (`itemKey`). */
  movedPublications?: Record<string, SongLink | SetlistLink>;
  movedBooks?: Record<string, BookLink>;
  createdBooks?: Record<string, BookLink>;
  abandoned?: {path: string; fileId?: string; rev?: string}[];
  cleanupProofs?: Record<string, string>;
  cleanupPending?: boolean;
  archivePending?: boolean;
  archiveIntents?: Record<string, Omit<BookArchive, 'done'> & {folderId: string}>;
  uploadIndex?: {id: string; rev: string; value: UploadIndex};
  skipped?: Record<string, boolean>;
  held?: Record<string, boolean>;
  joined?: boolean;
  publicationContent?: Record<string, {rev: string; title: string; key: string | null; time: string | null}>;
  // Account-local links preserve local IDs while using one cloud identity.
  bindings?: {books: Record<string, string>; songs: Record<string, string>; setlists?: Record<string, string>};
  /** The last read import state file, and each import's fetch status on this device (#101 F15). */
  /** Setlistefilene i Dropbox, etter setlistens sky-ID (#125). */
  setlistReservations?: Record<string, SetlistReservation>;
  /** Grunnlaget for hver setliste med fil, etter sky-ID. */
  setlistBases?: Record<string, SetlistBase>;
  /**
   * Filer som er lest ved oppdagingen og avvist, for alle filtyper: for eksempel en setlistefil som
   * ikke er en setliste (#147). Fil-ID til rev; filen leses på nytt når rev endres.
   */
  ignoredFiles?: Record<string, string>;
  /**
   * Slettede sangbøker der innholdet enhetens egen sletting flyttet, har fulgt målboken som først
   * ble lagret i biblioteket (#161). Det skjer én gang; senere flyttinger er brukerens egne.
   */
  followedDeletions?: string[];
  sharedImports?: {
    file?: {id: string; rev: string; value: ImportStateFile};
    status: Record<string, {synced?: string; failed?: boolean}>;
    /** Imports whose copy folder this run may delete (#101 F17); authorizes the delete job. */
    removing?: Record<string, true>;
  };
}
export const emptyManifest = (): Manifest => ({version: 1, books: {}, songs: {}});
export const newSyncState = (accountId: string): SyncState => ({
  id: syncStateKey(accountId),
  version: 1,
  accountId,
  manifest: emptyManifest(),
  bases: {},
  conflicts: [],
  pending: true,
  decisions: {},
  reservations: {},
  folders: {},
});
export interface UploadClaim {
  operationId: string;
  /** Filtypen filen hører til (#177), som i opplastingsjobben. */
  field: 'songs' | 'setlists';
  role: 'content' | 'original';
  /** Koblingen filen lastes opp for: sangens eller setlistens. */
  song: SongLink | SetlistLink;
  book: BookLink;
  stagePath: string;
  target: string;
  fileId: string;
  rev: string;
  /** The lock owner of the device that uploads the file (#171 4). Older code wrote claims without one. */
  owner?: string;
}
export interface UploadIndex {
  version: 1;
  entries: Record<string, UploadClaim>;
  libraryRev?: string | null;
}
