import type {Song, SongPersonal} from './song.ts';
import type {FailureInfo, RateInfo} from './failure.ts';
import {journalKey} from './paths.ts';

/** Wire formats deliberately exclude credentials and local operation/session state. */
export interface BookArchive {
  at: string;
  basePath: string;
  path: string;
  parentId: string;
  done?: boolean;
}
export interface BookLink {
  id: string;
  name: string;
  deleted?: boolean;
  /**
   * Målboken brukeren valgte da boken ble slettet (#161), som sky-ID. Lagres med slettingen; en
   * eldre appversjon leser og bevarer feltet uten å bruke det.
   */
  target?: string;
  folderId?: string;
  path?: string;
  archive?: BookArchive;
}
/** En sangbok slettet på enheten. */
interface DeletedBook extends BookLink {
  /** Sangene og setlistene slettingen flyttet til målboken (#161). Bare lokalt; skrives ikke til biblioteket. */
  moved?: {songs: string[]; setlists: string[]};
}
export interface SongLink {
  id: string;
  songbookId: string;
  origin: Song['origin'];
  fileId?: string;
  path: string;
  originalFile?: {fileId: string; path: string};
}
/** Setlistens kobling i biblioteket: hvilken setliste, hvilken sangbok, hvilken fil. */
export interface SetlistLink {
  id: string;
  songbookId: string;
  fileId: string;
  /** `.setlist`-filen direkte i sangbokens Private eller Shared, eller kopien under en import i Import. */
  path: string;
  /** En mottatt setliste har importen som opprinnelse, som en importert sang (#128 F07). Uten er den egen. */
  origin?: Song['origin'];
}
export interface PersonalFile {
  version: 1;
  songId: string;
  original: {rev: string; hash: string};
  data: SongPersonal;
}
export interface FileValue {
  text: string;
  rev: string;
  id: string;
  path: string;
  /** Dropbox' content_hash, when the reply gave one. */
  hash?: string;
}
export interface RemoteEntry {
  id?: string;
  path: string;
  folder?: boolean;
  rev?: string;
  deleted?: boolean;
  size?: number;
  /** Dropbox' content_hash, when the listing or the reply gave one. */
  hash?: string;
}
export interface UploadIntent {
  key: string;
  /** Filtypen filen hører til (#177): feltet filtypen har i biblioteket. */
  field: 'songs' | 'setlists';
  /** Sangen eller setlisten filen hører til (#177: også en setliste). */
  songId: string;
  kind: 'content' | 'personal' | 'original' | 'seed';
  path: string;
  text: string;
  rev: string | null;
  fileId?: string;
  /**
   * Koblingen filen lastes opp for, slik planen har den (#177): sangboken en ny fil plasseres i og
   * kravet i opplastingsindeksen navngir, for alle filtyper.
   */
  link?: SongLink | {id: string; songbookId: string; fileId?: string; path: string};
  /**
   * Det sanger laster opp sammen med innholdet (F1 c); setlister har det ikke. Sangteksten står bare i
   * personfilens jobb, og bare når grunnlaget ikke allerede har den (#267).
   */
  base?: {original?: string; personal: PersonalFile};
}
/** En fil slik Dropbox bekreftet den, uten teksten: ID, rev, sti og fingeravtrykk (#267). */
export type FileReceipt = Omit<FileValue, 'text'>;
interface UploadSession {
  id: string;
  created: number;
}
export interface UploadJob extends Omit<UploadIntent, 'text'> {
  /** Teksten som lastes opp. En ferdig opplasting har den ikke (#267). */
  text?: string;
  /** Fingeravtrykket til teksten, som Dropbox' content_hash (#267). */
  hash?: string;
  status: 'planned' | 'committing' | 'done';
  session?: UploadSession;
  value?: FileReceipt;
  creation?: {
    path: string;
    basePath: string;
    number: number;
    file?: FileReceipt;
    attempted?: boolean;
    collision?: boolean;
    failure?: FailureInfo;
    discarded?: boolean;
    folderId?: string;
    book?: BookLink;
  };
}
/** The fields a batch commit needs from an upload job. */
type CommitJob = Pick<UploadJob, 'session' | 'path' | 'rev'> & {text: string};
/** One entry in a shared folder's listing. Dropbox gives no path for these, only the name. */
export type SharedEntry =
  | {kind: 'file'; id: string; name: string; hash: string; size: number}
  | {kind: 'folder'; id: string; name: string}
  | {kind: 'deleted'; name: string};
export interface SharedListing {
  entries: SharedEntry[];
  cursor: string;
  /** The listing starts over: entries the folder no longer reports are gone. */
  reset: boolean;
}
type BeginUploadResult = {session: UploadSession} | {failure: FailureInfo};
export type UploadResult = {value: FileValue} | {failure: FailureInfo; resetSession?: boolean};
export interface MoveEntry {
  key: string;
  from: string;
  to: string;
  fileId: string;
  toReference?: string;
  folder?: boolean;
  /** The song or setlist the file belongs to; a setlist link moves only a `.setlist` file (#168). */
  link?: SongLink | SetlistLink;
  book?: BookLink;
  archive?: {bookId: string; sourcePath: string};
  sourceBookFolderId?: string;
  publication?: {sourcePath: string; rev: string};
  /** A file with a deletion mark in the library, to Deleted in the songbook folder it lies in (#167). */
  trash?: true;
}
export type MoveResult =
  | {value: {id: string; path: string; rev?: string; folder?: boolean; /** Dropbox' content_hash. */ hash?: string}}
  | {failure: FailureInfo; collision?: boolean; missing?: boolean; verifyEffect?: boolean};
export type MoveReply = {entries: MoveResult[]} | {asyncJobId: string} | {inProgress: true} | {jobExpired: true};
export interface DeleteEntry {
  key: string;
  path: string;
  fileId: string;
  rev?: string;
  folder?: boolean;
  /** `import`: an import's copy folder `Import/<import>`, deleted with its content (#101 F17). */
  category: 'personal' | 'staging' | 'folder' | 'import';
  sourcePath?: string;
  bookId?: string;
}
export interface FolderEntry {
  key: string;
  path: string;
  parentId?: string;
  book?: BookLink;
  temporary?: boolean;
}
interface NamespaceBatchOptions {
  revalidateAfterWait: boolean;
}
export interface RemoteFiles {
  read(path: string, knownPath?: string): Promise<FileValue | null>;
  write(path: string, text: string, rev: string | null): Promise<FileValue>;
  releaseMutation?(text: string, rev: string): Promise<FileValue>;
  beginUpload?(text: string): Promise<UploadSession>;
  beginUploadBatch?(texts: string[]): Promise<BeginUploadResult[]>;
  commitBatch?(jobs: CommitJob[]): Promise<UploadResult[]>;
  moveBatch?(entries: MoveEntry[], retryAttempt?: number, options?: NamespaceBatchOptions): Promise<MoveReply>;
  withMoveReceipt?(work: () => Promise<void>): Promise<void>;
  checkMoveBatch?(id: string, retryAttempt?: number): Promise<MoveReply>;
  deleteBatch?(entries: DeleteEntry[], retryAttempt?: number, options?: NamespaceBatchOptions): Promise<MoveReply>;
  checkDeleteBatch?(id: string, retryAttempt?: number): Promise<MoveReply>;
  createFoldersBatch?(
    entries: FolderEntry[],
    retryAttempt?: number,
    options?: NamespaceBatchOptions,
  ): Promise<MoveReply>;
  checkCreateFoldersBatch?(id: string, retryAttempt?: number): Promise<MoveReply>;
  metadata?(path: string): Promise<RemoteEntry | null>;
  /** Complete, freshly paginated metadata, detached from later local receipts. */
  metadataSnapshot?(): Promise<RemoteEntry[]>;
  inspectFile?(path: string): Promise<FileValue | null>;
  folder(path: string, expectedId?: string, knownMissing?: boolean): Promise<{id: string; path: string}>;
  locateFolder(id: string): Promise<{id: string; path: string} | null>;
  move(from: string, to: string, known?: {id: string; path: string}): Promise<{id: string; path: string}>;
  list(path: string): Promise<{id: string; path: string; folder: boolean}[]>;
  removeEmpty(path: string): Promise<boolean>;
  deleteFile?(path: string, rev: string): Promise<void>;
  deleteFiles?(entries: DeleteEntry[]): Promise<void>;
  /** Lists one folder of a shared link, path relative to the link; continues from `cursor` when given. */
  listShared?(url: string, path: string, cursor?: string): Promise<SharedListing>;
  /** Downloads one file of a shared link, path relative to the link. */
  readShared?(url: string, path: string): Promise<string>;
  changes?(cursor?: string): Promise<{entries: RemoteEntry[]; cursor: string; reset: boolean}>;
}
export interface LocalJournal {
  id: typeof journalKey;
  version: 1;
  generation: number;
  recoveryRequired?: boolean;
  deletedBooks: Record<string, DeletedBook>;
  /**
   * Sangene og setlistene slettet på enheten (#179), etter filtypens felt. Synken setter slettemerke
   * bare for disse: en kobling uten innhold på enheten er ikke en sletting.
   */
  deleted?: Partial<Record<'songs' | 'setlists', string[]>>;
  sessions: Record<string, {songId: string; edited: boolean}>;
}
export const emptyJournal = (): LocalJournal => ({
  id: journalKey,
  version: 1,
  generation: 0,
  deletedBooks: {},
  sessions: {},
});
export interface ApiContext {
  batchSize?: number;
  resource?: 'personal' | 'staging' | 'folder' | 'content' | 'control' | 'mixed' | 'other';
  requestId?: string;
}
export interface ApiEvent extends RateInfo, ApiContext {
  operation: string;
  status: number;
  durationMs: number;
  retryAttempt?: number;
  entryLimit?: boolean;
  transport?: 'network' | 'abort' | 'timeout';
}
