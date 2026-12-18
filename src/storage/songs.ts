import type {Song, SongPersonal} from '../core/song.ts';
import {cleanPersonal, reconcilePersonal} from '../domain/annotations.ts';
import {standardSongbook, songbookName, MissingSongbookError, withSongbook, type Songbook} from '../domain/songbook.ts';
import {
  duplicateSetlist,
  readSetlist,
  rememberSongs,
  setlistName,
  type Setlist,
  type SetlistItem,
} from '../domain/setlist.ts';
import {rememberDeleted, restoreDeleted, trackLocal} from './journal.ts';
import {copySong, importedSong} from '../domain/song.ts';
import {readOnlyImport} from '../domain/edit-session.ts';
import {failureCodes, SyncFailure} from '../core/failure.ts';
import {transferPlan, type TransferFiles, type TransferNames, type TransferPlan} from '../domain/transfer.ts';
import {syncStateKey} from '../core/paths.ts';
import {sharedConnection} from './connection.ts';
const schemaVersion = 5;
/** Filene på enheten, sanger og setlister, hver filtype under sitt felt (F1 d). */
export interface LibraryFiles {
  songs: Song[];
  setlists: Setlist[];
}
export interface LibrarySnapshot extends LibraryFiles {
  songbooks: Songbook[];
  personal: Pick<SongPersonal, 'songId' | 'capo' | 'tuning' | 'tempo'>[];
}
/** Det sanglageret leser fra synktilstanden i lageret `sync`: filnavnet hver fil har i Dropbox. */
interface SyncedFileNames {
  bindings?: Partial<Record<keyof typeof storedKinds, Record<string, string>>>;
  reservations: Record<string, {path: string}>;
  setlistReservations?: Record<string, {path: string}>;
  manifest: Partial<Record<keyof typeof storedKinds, Record<string, {path: string}>>>;
}
/** En setliste slik den ligger i lageret, også fra før elementene fantes. */
type StoredSetlist = Omit<Setlist, 'items'> & {items?: SetlistItem[]; songIds?: string[]};
/**
 * Det lagringen på enheten skiller på mellom filtypene: lageret og feltet for slettingene i synkens
 * endringer (F1 d), lesingen av formatet (F1 b), innholdet et utkast sammenlignes med (K13), lagene
 * som hører til elementet og skrives og slettes med det, og hvor synken fører filene enheten har
 * skrevet (F1 d). Bare sanger har et personlig lag (F1 c). Den felles koden for lesing, lagring,
 * synkens lagring og flytting spør beskrivelsen.
 */
export const storedKinds = {
  songs: {
    layers: ['personal'],
    remove: 'deleteSongs',
    read: (stored: Song): Song => stored,
    content: (song: Song) => song.original,
    reservations: (state: SyncedFileNames) => state.reservations,
  },
  setlists: {
    layers: [],
    remove: 'deleteSetlists',
    read: (stored: StoredSetlist): Setlist => readSetlist(stored),
    content: (setlist: Setlist) =>
      JSON.stringify([
        setlist.name,
        setlist.items.map(item => (item.type === 'song' ? {...item, title: undefined, key: undefined} : item)),
      ]),
    reservations: (state: SyncedFileNames) => state.setlistReservations,
  },
} as const satisfies {
  [K in keyof LibraryFiles]: {
    layers: readonly string[];
    remove: string;
    read(stored: never): LibraryFiles[K][number];
    /** Innholdet i filen; tittel og toneart i en setliste er bare enhetens egen kopi. */
    content(item: never): string;
    reservations(state: SyncedFileNames): Record<string, {path: string}> | undefined;
  };
};
export type FileField = keyof typeof storedKinds;
/** Filtypene, i den rekkefølgen den felles koden går gjennom dem. */
export const fileFields = Object.keys(storedKinds) as FileField[];
/** Leser filtypens elementer slik de ligger i lageret, med filtypens format (F1 b). */
export function readFiles<K extends FileField>(field: K, stored: unknown[]): LibraryFiles[K] {
  return stored.map(item => storedKinds[field].read(item as never)) as LibraryFiles[K];
}
/** Hver filtype under sitt felt, laget av `make`. */
export function byField<T>(make: (field: FileField) => T): Record<FileField, T> {
  return Object.fromEntries(fileFields.map(field => [field, make(field)])) as Record<FileField, T>;
}
/** Én skriving av en fil på enheten, slik den felles lagringen tar den (#180 5). */
interface FileWrite<T> {
  /** Feilen når lagringen ikke lykkes. */
  problem: string;
  /** Sangboken som må finnes; ellers lagres ingenting (MissingSongbookError). */
  songbookId?: string;
  /** Alle elementene i lageret leses også, og gis som `all`. */
  all?: boolean;
  /** Lagene til elementet `from` leses også, og gis som `from` (#202: sangen som kopieres). */
  from?: string;
  /**
   * Svarer elementet som lagres, null når elementet slettes, eller undefined når det står urørt.
   * `refuse` stopper hele skrivingen med feilen; `put` skriver et lag som hører til elementet.
   */
  next(
    current: T | undefined,
    context: {
      refuse(reason: string | Error): never;
      all: T[];
      layers: Record<string, unknown>;
      from: Record<string, unknown>;
      put(layer: string, value: unknown): void;
      /**
       * Den lagrede filen er en annen enn `baseline`, den skjermbildet startet fra, eller finnes ikke:
       * utkastet skal ikke skrives over den (K13).
       */
      replaced(baseline: T): boolean;
    },
  ): T | null | undefined;
}

/**
 * Den lagrede filen er endret i en annen fane siden skjermbildet leste den, eller slettet. `stored` er den
 * lagrede filen, og mangler når den er slettet (#302).
 */
export class ReplacedFile<T> extends Error {
  readonly stored?: T;
  constructor(stored?: T) {
    super(stored ? 'Filen er endret i en annen fane.' : 'Filen er slettet i en annen fane.');
    this.stored = stored;
  }
}
/**
 * Lagringen avviser endringen av en årsak appen kjenner: teksten sier hva som er galt, og det hjelper ikke å
 * prøve på nytt (#300).
 */
export class RefusedChange extends Error {}
/** Sanglageret er lagret av en nyere versjon av appen. */
export class NewerStorage extends Error {}

export function songStorage(namespace: string) {
  if (!['hobos-songbook-production', 'hobos-songbook-test'].includes(namespace))
    throw new Error('Ugyldig lagringsmiljø.');
  const blockedStorage = () =>
    new SyncFailure(
      {code: failureCodes.storage, stage: 'app.storage', action: 'close-tabs'},
      'Sanglageret er blokkert. Lukk andre faner med appen og prøv igjen.',
    );
  /** Finnes mens en annen fane sperrer åpningen, og er ferdig når den ikke lenger gjør det. */
  let blocked: Promise<void> | undefined;
  async function connect(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      let failed = false,
        unblock = () => {};
      const newerDatabase = () =>
        new NewerStorage(
          'Sanglageret er opprettet av en nyere apputgave som denne utgaven ikke støtter. Lagrede data er beholdt. Åpne apputgaven som opprettet lageret.',
        );
      function connect(existingVersion = false) {
        let request: IDBOpenDBRequest;
        try {
          request = existingVersion ? indexedDB.open(namespace) : indexedDB.open(namespace, schemaVersion);
        } catch {
          reject(new Error('Kunne ikke åpne sanglageret. Nettleseren tillater ikke lokal lagring.'));
          return;
        }
        request.onupgradeneeded = event => {
          // A database removed between attempts must not be replaced with a new v1 store.
          if (existingVersion) {
            request.transaction!.abort();
            return;
          }
          const db = request.result;
          // Additive, versioned schema: never reset existing data.
          if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', {keyPath: 'id'});
          if (!db.objectStoreNames.contains('personal')) db.createObjectStore('personal', {keyPath: 'songId'});
          if (!db.objectStoreNames.contains('songbooks')) {
            const books = db.createObjectStore('songbooks', {keyPath: 'id'});
            books.add({...standardSongbook});
          }
          if (!db.objectStoreNames.contains('setlists')) db.createObjectStore('setlists', {keyPath: 'id'});
          if (!db.objectStoreNames.contains('sync')) db.createObjectStore('sync', {keyPath: 'id'});
          // v5: a song or setlist stored before files belonged to a songbook gets one in the same
          // upgrade transaction, for every file type alike (#119 F38, #180 6). Not journaled.
          if (event.oldVersion < 5)
            for (const field of fileFields) {
              const cursor = request.transaction!.objectStore(field).openCursor();
              cursor.onsuccess = () => {
                const entry = cursor.result;
                if (!entry) return;
                if (!entry.value.songbookId) entry.update(withSongbook(entry.value));
                entry.continue();
              };
            }
        };
        request.onblocked = () => {
          failed = true;
          reject(blockedStorage());
          const waiting = new Promise<void>(resolve => {
            unblock = () => {
              if (blocked === waiting) blocked = undefined;
              resolve();
            };
          });
          blocked = waiting;
        };
        request.onerror = event => {
          if (!failed && !existingVersion && request.error?.name === 'VersionError') {
            event.preventDefault();
            connect(true);
            return;
          }
          unblock();
          reject(
            new Error('Kunne ikke åpne sanglageret. Kontroller at nettleseren tillater lokal lagring, og prøv igjen.', {
              cause: request.error,
            }),
          );
        };
        request.onsuccess = () => {
          const db = request.result;
          if (failed) {
            db.close();
            unblock();
            return;
          }
          {
            // v5 is additive; legacy sync entries and unknown metadata remain untouched.
            const stores = [
              ['songs', 'id'],
              ['personal', 'songId'],
              ['songbooks', 'id'],
              ['setlists', 'id'],
              ['sync', 'id'],
            ] as const;
            try {
              if (db.version !== schemaVersion || stores.some(([name]) => !db.objectStoreNames.contains(name)))
                throw newerDatabase();
              const tx = db.transaction(
                stores.map(([name]) => name),
                'readonly',
              );
              if (
                stores.some(([name, key]) => {
                  const store = tx.objectStore(name);
                  return store.keyPath !== key || store.autoIncrement;
                })
              )
                throw newerDatabase();
            } catch {
              db.close();
              reject(newerDatabase());
              return;
            }
          }
          db.onversionchange = () => db.close();
          resolve(db);
        };
      }
      connect();
    });
  }
  /** Held while a sync run is under way, so the run opens the storage once (#269). */
  const connection = sharedConnection(connect),
    open = connection.database;
  async function transaction<T>(
    store: string,
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await open();
    return new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(mode === 'readwrite' && store === 'personal' ? ['personal', 'sync'] : store, mode);
        if (mode === 'readwrite' && store === 'personal') trackLocal(tx);
        const request = operation(tx.objectStore(store));
        tx.oncomplete = () => {
          connection.done(db);
          resolve(request.result);
        };
        tx.onabort = tx.onerror = () => {
          connection.done(db);
          reject(
            new Error(
              'Kunne ikke lese eller lagre sangdata. Lagringen kan være full eller utilgjengelig. Prøv igjen; tidligere sanger er beholdt.',
            ),
          );
        };
      } catch {
        connection.done(db);
        reject(new Error('Sanglageret er utilgjengelig. Prøv igjen uten å slette nettleserdata.'));
      }
    });
  }
  async function updatePersonal(
    songId: string,
    change: (current: SongPersonal) => SongPersonal,
  ): Promise<SongPersonal> {
    // En ny åpning ville stått i kø bak den sperrede uten å svare.
    if (blocked) throw blockedStorage();
    const db = await open();
    return new Promise((resolve, reject) => {
      let next: SongPersonal;
      try {
        const tx = db.transaction(['personal', 'sync'], 'readwrite'),
          store = tx.objectStore('personal');
        trackLocal(tx);
        const request = store.get(songId);
        request.onsuccess = () => {
          try {
            next = cleanPersonal(change(cleanPersonal(request.result ?? {songId, chorus: {}})));
            store.put({...next, songId});
          } catch {
            try {
              tx.abort();
            } catch {
              /* An injected or browser abort may already have ended the transaction. */
            }
          }
        };
        tx.oncomplete = () => {
          connection.done(db);
          resolve(next);
        };
        tx.onerror = tx.onabort = () => {
          connection.done(db);
          reject(new Error('Kunne ikke lagre personlige endringer. Prøv igjen; tidligere data er beholdt.'));
        };
      } catch {
        connection.done(db);
        reject(new Error('Personlig lagring er utilgjengelig. Prøv igjen.'));
      }
    });
  }
  async function readPersonal(songId: string): Promise<SongPersonal | undefined> {
    if (blocked) throw blockedStorage();
    const db = await open();
    return new Promise((resolve, reject) => {
      let result: SongPersonal | undefined;
      const tx = db.transaction('personal', 'readwrite'),
        store = tx.objectStore('personal'),
        request = store.get(songId);
      request.onsuccess = () => {
        if (!request.result) return;
        result = cleanPersonal(request.result);
        if (JSON.stringify(result) !== JSON.stringify(request.result)) store.put(result);
      };
      tx.oncomplete = () => {
        connection.done(db);
        resolve(result);
      };
      tx.onerror = tx.onabort = () => {
        connection.done(db);
        // Nettleserens årsak, så den som viser feilen, kan skille ut en full enhet (#300).
        reject(new Error('Kunne ikke lese personlige data. Prøv igjen.', {cause: tx.error}));
      };
    });
  }
  /**
   * Den ene lagringen av en fil på enheten, for sanger og setlister (#180 5): opprette, endre, gi nytt
   * navn, slette og oppdatere sist kjent tittel og toneart. Alt skrives i én transaksjon som føres i
   * journalen og varsler synken (`trackLocal`); en sletting føres i slettejournalen (#179), og et element som
   * lagres på nytt under samme ID, tas ut av den (#302, #303). Filtypen
   * skiller bare i lagene som hører til elementet (F1 c). `id` er elementet som skrives; uten `id`
   * gjelder `next` hvert element i lageret. Svarer elementene som ble lagret.
   */
  async function writeFile<T extends {id: string}>(
    field: keyof typeof storedKinds,
    id: string | null,
    write: FileWrite<T>,
  ): Promise<T[]> {
    const kind = storedKinds[field],
      layers = kind.layers;
    const db = await open();
    return new Promise((resolve, reject) => {
      let problem: Error = new Error(write.problem);
      const saved: T[] = [];
      const refuse = (reason: string | Error): never => {
        problem = typeof reason === 'string' ? new Error(reason) : reason;
        throw problem;
      };
      try {
        const tx = db.transaction([field, 'songbooks', 'sync', ...layers], 'readwrite'),
          store = tx.objectStore(field);
        const reads: IDBRequest[] = [];
        const read = <R>(request: IDBRequest<R>) => (reads.push(request), request);
        const items = id === null || write.all ? read(store.getAll()) : undefined,
          current = id === null ? undefined : read(store.get(id)),
          book = write.songbookId === undefined ? undefined : read(tx.objectStore('songbooks').get(write.songbookId)),
          stored = id === null ? [] : layers.map(layer => [layer, read(tx.objectStore(layer).get(id))] as const),
          from =
            write.from === undefined
              ? []
              : layers.map(layer => [layer, read(tx.objectStore(layer).get(write.from!))] as const);
        let done = 0;
        const ready = () => {
          if (++done !== reads.length) return;
          try {
            if (book && !book.result) refuse(new MissingSongbookError());
            const puts: [string, unknown][] = [];
            const content = (item: T) => kind.content(kind.read(item as never) as never);
            const context = {
              refuse,
              all: (items?.result ?? []) as T[],
              layers: Object.fromEntries(stored.map(([layer, request]) => [layer, request.result])),
              from: Object.fromEntries(from.map(([layer, request]) => [layer, request.result])),
              put: (layer: string, value: unknown) => void puts.push([layer, value]),
              replaced: (baseline: T) => !current?.result || content(current.result as T) !== content(baseline),
            };
            const targets: (T | undefined)[] = id === null ? context.all : [current!.result as T | undefined];
            let removed = false;
            const added: string[] = [];
            for (const target of targets) {
              const next = write.next(target, context);
              if (next === null) {
                store.delete(id!);
                for (const layer of layers) tx.objectStore(layer).delete(id!);
                removed = true;
              } else if (next) {
                // A new item is added, so an item stored meanwhile is never overwritten.
                if (target) store.put(next);
                else {
                  store.add(next);
                  added.push(next.id);
                }
                saved.push(next);
              }
            }
            for (const [layer, value] of puts) tx.objectStore(layer).put(value);
            // Et element lagret på nytt under en slettet ID, som ved Behold (#302, #303), er ikke lenger slettet.
            if (removed || saved.length || puts.length)
              trackLocal(tx, journal => {
                if (removed) rememberDeleted(journal, field, id!);
                for (const item of added) restoreDeleted(journal, field, item);
              });
          } catch {
            try {
              tx.abort();
            } catch {
              /* Already aborted by the browser. */
            }
          }
        };
        for (const request of reads) request.onsuccess = ready;
        tx.oncomplete = () => {
          connection.done(db);
          resolve(saved);
        };
        tx.onabort = tx.onerror = event => {
          connection.done(db);
          // Nettleserens årsak, så den som viser feilen, kan skille ut en full enhet (#299).
          problem.cause ??= tx.error ?? (event.target as IDBRequest | IDBTransaction).error;
          reject(problem);
        };
      } catch {
        connection.done(db);
        reject(problem);
      }
    });
  }
  /** Oppretter, gir nytt navn til eller sletter en setliste gjennom den felles lagringen (#180 5). */
  async function writeSetlist(id: string, name?: string, create?: {songbookId: string}): Promise<Setlist | undefined> {
    const normalized = name === undefined ? undefined : setlistName(name);
    const [saved] = await writeFile<StoredSetlist>('setlists', id, {
      problem: 'Kunne ikke lagre setlisten. Prøv igjen; tidligere data og navneutkastet er beholdt.',
      ...(create ? {songbookId: create.songbookId, all: true} : {}),
      next(current, {refuse, all}) {
        if (normalized === undefined) return null;
        if (create)
          return {
            id,
            name: normalized,
            // Monotonic creation order also covers two saves in the same millisecond.
            createdAt: all.reduce((time, item) => Math.max(time, item.createdAt + 1), Date.now()),
            items: [],
            songbookId: create.songbookId,
          };
        if (!current) refuse('Setlisten finnes ikke lenger. Avbryt og åpne oversikten på nytt.');
        return {...current!, name: normalized};
      },
    });
    return saved && readSetlist(saved);
  }
  /**
   * #119 F32: lagrer en kopi av den lagrede setlisten `sourceId` som en ny setliste `id`, i samme
   * sangbok og øverst i oversikten.
   */
  async function duplicateStoredSetlist(sourceId: string, id: string): Promise<Setlist> {
    const [saved] = await writeFile<StoredSetlist>('setlists', id, {
      problem: 'Kunne ikke duplisere setlisten. Prøv igjen.',
      all: true,
      next(_current, {refuse, all}) {
        const source = all.find(item => item.id === sourceId);
        if (!source) refuse('Setlisten finnes ikke lenger. Åpne oversikten på nytt.');
        return duplicateSetlist(
          source!,
          id,
          all.reduce((time, item) => Math.max(time, item.createdAt + 1), Date.now()),
        );
      },
    });
    return readSetlist(saved!);
  }
  /**
   * Lagrer den åpne setlistens navn og elementer (#119 F05), gjennom den felles lagringen. Eldre
   * `songIds` erstattes av elementene; andre felt beholdes. Lagringen avvises med ReplacedFile når den
   * lagrede setlisten er en annen enn `baseline`, den skjermbildet startet fra, eller er slettet (K13, #302).
   */
  async function saveSetlist({id, name, items}: Setlist, baseline: Setlist): Promise<Setlist> {
    // En ny åpning ville stått i kø bak den sperrede uten å svare.
    if (blocked) throw blockedStorage();
    const [saved] = await writeFile<StoredSetlist>('setlists', id, {
      problem: 'Kunne ikke lagre setlisten. Prøv igjen; endringen er beholdt.',
      next(current, {refuse, replaced}) {
        if (!current) refuse(new ReplacedFile());
        if (replaced(baseline)) refuse(new ReplacedFile(readSetlist(current!)));
        return {...readSetlist(current!), name, items};
      },
    });
    return saved as Setlist;
  }
  /** Setlisten slik den er lagret nå; ReplacedFile når den er slettet (#302). */
  async function storedSetlist(id: string): Promise<Setlist> {
    if (blocked) throw blockedStorage();
    const stored = await transaction<StoredSetlist | undefined>('setlists', 'readonly', store => store.get(id));
    if (!stored) throw new ReplacedFile();
    return readSetlist(stored);
  }
  /**
   * Lagrer en setliste som ble slettet mens den var åpen, på nytt i sangboken `songbookId` (#302), med samme
   * ID. Da er den ikke lenger slettet, og synken sletter den ikke igjen.
   */
  async function keepSetlist(setlist: Setlist, songbookId: string): Promise<Setlist> {
    if (blocked) throw blockedStorage();
    const problem = 'Kunne ikke lagre setlisten. Prøv igjen; endringen er beholdt.';
    const [saved] = await writeFile<StoredSetlist>('setlists', setlist.id, {
      problem,
      songbookId,
      next: (current, {refuse}) => (current ? refuse(problem) : {...setlist, songbookId}),
    });
    return saved as Setlist;
  }
  /**
   * #119 F23: setlistene husker tittel og toneart slik sangene sist var i biblioteket, skrevet gjennom
   * den felles lagringen. Bare setlister med elementer og endrede verdier skrives; at det ikke er en
   * endring av setlisten, avgjør synkens sammenligning (F1 a). Svarer om noen setliste ble endret.
   */
  async function rememberSetlistSongs(
    known: ReadonlyMap<string, {title: string; key: string | null}>,
  ): Promise<boolean> {
    const saved = await writeFile<StoredSetlist>('setlists', null, {
      problem: 'Kunne ikke oppdatere sangene i setlistene.',
      next(stored) {
        // Eldre setlister med bare `songIds` skrives ikke om før de endres.
        if (!stored?.items) return undefined;
        const current = readSetlist(stored),
          items = rememberSongs(current.items, known);
        return items === current.items ? undefined : {...current, items: [...items]};
      },
    });
    return saved.length > 0;
  }

  async function writeSongbook(id: string, name: string, create: boolean): Promise<Songbook> {
    const db = await open();
    return new Promise((resolve, reject) => {
      let result: Songbook;
      let problem = new Error('Kunne ikke lagre sangboken. Prøv igjen; tidligere data og navneutkastet er beholdt.');
      try {
        const tx = db.transaction(['songbooks', 'sync'], 'readwrite'),
          store = tx.objectStore('songbooks'),
          request = store.getAll();
        trackLocal(tx);
        request.onsuccess = () => {
          try {
            const books = request.result as Songbook[],
              current = books.find(book => book.id === id);
            if (!create && !current) {
              problem = new MissingSongbookError();
              tx.abort();
              return;
            }
            const normalized = songbookName(name, books, create ? undefined : id);
            result = {...current, id, name: normalized};
            if (create) store.add(result);
            else store.put(result);
          } catch (error) {
            if (error instanceof Error && !(error instanceof DOMException)) problem = error;
            try {
              tx.abort();
            } catch {
              /* Already aborted by the browser. */
            }
          }
        };
        tx.oncomplete = () => {
          connection.done(db);
          resolve(result);
        };
        tx.onabort = () => {
          connection.done(db);
          reject(problem);
        };
      } catch {
        connection.done(db);
        reject(problem);
      }
    });
  }
  /** Stien filen med ID-en på enheten har i Dropbox, når synken kjenner den. */
  function knownPath(field: FileField, id: string, state?: SyncedFileNames) {
    const wire = state?.bindings?.[field]?.[id] ?? id,
      link = (state && storedKinds[field].reservations(state)?.[wire]) ?? state?.manifest[field]?.[wire];
    return link?.path || undefined;
  }
  /** Filnavnet hver fil har i Dropbox, for hver filtype, etter ID-en på enheten. */
  function transferNames(files: TransferFiles, state?: SyncedFileNames): TransferNames {
    const names: TransferNames = {};
    for (const field of fileFields) {
      const known: Record<string, string> = (names[field] = {});
      for (const item of files[field] ?? []) {
        const path = knownPath(field, item.id, state);
        if (path) known[item.id] = path.split('/').at(-1)!;
      }
    }
    return names;
  }
  /**
   * #207: stien hver av sangene har i Dropbox, etter ID-en på enheten, når synken på enheten kjenner den.
   * Uten konto er ingen sti kjent. Leser bare enheten.
   */
  async function songPaths(ids: string[], accountId?: string): Promise<Record<string, string>> {
    if (!accountId) return {};
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('sync'),
        state = tx.objectStore('sync').get(syncStateKey(accountId));
      tx.oncomplete = () => {
        connection.done(db);
        const paths: Record<string, string> = {};
        for (const id of ids) {
          const path = knownPath('songs', id, state.result as SyncedFileNames | undefined);
          if (path) paths[id] = path;
        }
        resolve(paths);
      };
      tx.onabort = tx.onerror = () => {
        connection.done(db);
        reject(new Error('Kunne ikke lese sangene for nedlasting.'));
      };
    });
  }
  /**
   * Kontrollen før overføringen når en sangbok slettes: mulige duplikater i målboken, for alle filtypene.
   * Med `song` gjelder den bare den ene sangen i Flytt til sangbok, sammenlignet på tittel (#201).
   */
  async function prepareTransfer(
    sourceId: string,
    targetId: string | null,
    accountId?: string,
    song?: {songId: string},
  ): Promise<TransferPlan> {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([...fileFields, 'sync']),
        reads = byField(field => tx.objectStore(field).getAll()),
        state = accountId ? tx.objectStore('sync').get(syncStateKey(accountId)) : undefined;
      tx.oncomplete = () => {
        connection.done(db);
        const files = byField(field => reads[field].result) as TransferFiles;
        resolve(transferPlan(files, sourceId, targetId, transferNames(files, state?.result), song));
      };
      tx.onabort = tx.onerror = () => {
        connection.done(db);
        reject(new Error('Kunne ikke kontrollere sangene før flytting.'));
      };
    });
  }
  async function deleteSongbook(
    id: string,
    targetId: string | null,
    approval?: {plan: TransferPlan; accountId?: string},
  ): Promise<void> {
    const db = await open();
    return new Promise((resolve, reject) => {
      let problem = new Error('Kunne ikke slette sangboken. Ingen sanger er flyttet; prøv igjen.');
      try {
        const tx = db.transaction([...fileFields, 'songbooks', 'sync'], 'readwrite'),
          books = tx.objectStore('songbooks');
        const readBooks = books.getAll(),
          fileReads = byField(field => tx.objectStore(field).getAll()),
          readState = approval?.accountId ? tx.objectStore('sync').get(syncStateKey(approval.accountId)) : undefined;
        const requests: IDBRequest[] = [readBooks, ...Object.values(fileReads), ...(readState ? [readState] : [])];
        let reads = 0;
        const ready = () => {
          if (++reads !== requests.length) return;
          try {
            const currentBooks = readBooks.result as Songbook[];
            if (!currentBooks.some(book => book.id === id)) throw new MissingSongbookError();
            if (currentBooks.length <= 1)
              throw new Error('Den siste sangboken kan ikke slettes. Opprett en annen sangbok først.');
            // #119 F37: filene av hver filtype følger til målboken, og en bok med filer er ikke tom.
            const affected = byField(field =>
              (fileReads[field].result as {id: string; songbookId: string}[]).filter(file => file.songbookId === id),
            );
            if (
              fileFields.some(field => affected[field].length) &&
              (targetId === id || !currentBooks.some(book => book.id === targetId))
            )
              throw new Error('Velg en annen sangbok som sangene og setlistene skal overføres til.');
            if (approval) {
              const files = byField(field => fileReads[field].result) as TransferFiles;
              const current = transferPlan(files, id, targetId, transferNames(files, readState?.result));
              if (current.signature !== approval.plan.signature)
                throw new Error('Sanglisten er endret. Kontroller flyttingen og prøv igjen.');
            }
            for (const field of fileFields)
              for (const file of affected[field]) tx.objectStore(field).put({...file, songbookId: targetId!});
            books.delete(id);
            trackLocal(tx, journal => {
              const book = currentBooks.find(book => book.id === id)!;
              // #161: målboken lagres med slettingen, så alle enheter bruker den.
              const target = targetId && currentBooks.some(b => b.id === targetId);
              journal.deletedBooks[id] = {
                id,
                name: book.name,
                deleted: true,
                ...(target
                  ? {
                      target: targetId,
                      moved: byField(field => affected[field].map(file => file.id)),
                    }
                  : {}),
              };
            });
          } catch (error) {
            if (error instanceof Error && !(error instanceof DOMException)) problem = error;
            try {
              tx.abort();
            } catch {
              /* Already aborted by the browser. */
            }
          }
        };
        for (const request of requests) request.onsuccess = ready;
        tx.oncomplete = () => {
          connection.done(db);
          resolve();
        };
        tx.onabort = () => {
          connection.done(db);
          reject(problem);
        };
      } catch {
        connection.done(db);
        reject(problem);
      }
    });
  }
  return {
    /** Åpner sanglageret. Synkens egne lagre i det leses og skrives av sync/store.ts. */
    database: open,
    /** Lukker en tilkobling etter bruk, men ikke den som holdes for en synkkjøring (#269). */
    done: connection.done,
    /** Holder én tilkobling åpen mens en synkkjøring pågår (#269). */
    hold: connection.hold,
    createSongbook: (id: string, name: string) => writeSongbook(id, name, true),
    renameSongbook: (id: string, name: string) => writeSongbook(id, name, false),
    deleteSongbook,
    prepareTransfer,
    songPaths,
    createSetlist: (id: string, name: string, songbookId: string) => writeSetlist(id, name, {songbookId}),
    renameSetlist: (id: string, name: string) => writeSetlist(id, name),
    deleteSetlist: (id: string) => writeSetlist(id),
    duplicateSetlist: duplicateStoredSetlist,
    saveSetlist,
    storedSetlist,
    keepSetlist,
    rememberSetlistSongs,
    updatePersonal,
    /** Ferdig når en annen fane ikke lenger sperrer sanglageret; ingen når det ikke er sperret. */
    blocked: () => blocked,
    async library(): Promise<LibrarySnapshot> {
      // En ny åpning ville stått i kø bak den sperrede uten å svare.
      if (blocked) throw blockedStorage();
      const db = await open();
      return new Promise((resolve, reject) => {
        const problem = () => new Error('Kunne ikke lese sanglisten og metadata. Prøv igjen; lagrede data er beholdt.');
        try {
          const tx = db.transaction([...fileFields, 'songbooks', 'personal'], 'readonly');
          tx.onabort = tx.onerror = () => {
            connection.done(db);
            reject(problem());
          };
          const files = byField(field => tx.objectStore(field).getAll()),
            books = tx.objectStore('songbooks').getAll();
          const metadata: LibrarySnapshot['personal'] = [];
          const cursor = tx.objectStore('personal').openCursor();
          cursor.onsuccess = () => {
            const entry = cursor.result;
            if (!entry) return;
            const {songId, capo, tuning, tempo} = entry.value as SongPersonal;
            metadata.push({songId, capo, tuning, tempo});
            entry.continue();
          };
          tx.oncomplete = () => {
            connection.done(db);
            try {
              resolve({
                // Hver filtype leses med sitt format (F1 b), alle i samme lesing (#180 8).
                ...(byField(field => readFiles(field, files[field].result)) as LibraryFiles),
                songbooks: books.result,
                personal: metadata,
              });
            } catch {
              reject(problem());
            }
          };
        } catch {
          // A transaction ended while it is set up: the abort handler or this rejects, once.
          connection.done(db);
          reject(problem());
        }
      });
    },
    async saveDraft(
      song: Song,
      baseline: Song | null,
      change?: (current: SongPersonal) => SongPersonal,
    ): Promise<void> {
      if (blocked) throw blockedStorage();
      await writeFile<Song>('songs', song.id, {
        problem: 'Kunne ikke lagre sangen og personlige endringer. Prøv igjen; utkastet er beholdt.',
        ...(baseline ? {} : {songbookId: song.songbookId}),
        next(current, {refuse, layers, put, replaced}) {
          const stored = layers.personal as SongPersonal | undefined;
          const personal = cleanPersonal(stored ?? {songId: song.id, chorus: {}});
          const projected = current ? reconcilePersonal(current, song, personal) : personal;
          const next = cleanPersonal(change ? change(projected) : projected);
          let result: Song | undefined;
          if (!baseline) {
            if (current)
              refuse(new RefusedChange('Sangen er allerede opprettet. Åpne den på nytt før videre redigering.'));
            result = song;
          } else if (baseline.original !== song.original) {
            if (current && importedSong(current)) refuse(new RefusedChange(readOnlyImport));
            if (replaced(baseline)) refuse(new ReplacedFile(current));
            if (!song.title.trim()) refuse(new RefusedChange('Skriv en tittel før sangen lagres.'));
            result = {...current!, original: song.original, title: song.title, key: song.key};
          } else if (change && replaced(baseline)) {
            refuse(new ReplacedFile(current));
          }
          if (change || current?.original !== song.original || JSON.stringify(personal) !== JSON.stringify(stored))
            put('personal', {...next, songId: song.id});
          return result;
        },
      });
    },
    /** Sangen og det personlige laget slik de er lagret nå; ReplacedFile når sangen er slettet (#303). */
    async storedSong(id: string): Promise<{song: Song; personal: SongPersonal}> {
      if (blocked) throw blockedStorage();
      const song = await transaction<Song | undefined>('songs', 'readonly', store => store.get(id));
      if (!song) throw new ReplacedFile();
      return {song, personal: (await readPersonal(id)) ?? {songId: id, chorus: {}, version: 3}};
    },
    /**
     * Lagrer en åpen sang med det personlige laget i sangboken `songbookId` (#303): som en ny sang med ny ID
     * ved Opprett ny fil, og på nytt med samme ID ved Behold når sangen ble slettet mens den var åpen. Da er
     * den ikke lenger slettet, og synken sletter den ikke igjen.
     */
    async keepSong(song: Song, personal: SongPersonal, songbookId: string): Promise<Song> {
      if (blocked) throw blockedStorage();
      const problem = 'Kunne ikke lagre sangen. Prøv igjen; endringen er beholdt.';
      const [saved] = await writeFile<Song>('songs', song.id, {
        problem,
        songbookId,
        next(current, {refuse, put}) {
          if (current) refuse(problem);
          put('personal', cleanPersonal(personal));
          return {...song, songbookId};
        },
      });
      return saved!;
    },
    list: () => transaction<Song[]>('songs', 'readonly', store => store.getAll()),
    async add(song: Song): Promise<void> {
      const problem =
        'Kunne ikke lagre sangen. Lagringen kan være full eller utilgjengelig. Prøv igjen; tidligere data er beholdt.';
      await writeFile<Song>('songs', song.id, {
        problem,
        songbookId: song.songbookId,
        next: (current, {refuse}) => (current ? refuse(problem) : song),
      });
    },
    /**
     * #201: Flytt til sangbok. Sangen bytter sangbok i den felles lagringen, som når en sangbok slettes, og
     * beholder ID, innhold og personlig lag; synken flytter filen til Private i den nye sangboken.
     * Kontrollen av sanger med samme tittel (`plan`) gjøres på nytt i transaksjonen.
     */
    async moveSong(id: string, targetId: string, plan: TransferPlan): Promise<Song> {
      const [saved] = await writeFile<Song>('songs', id, {
        problem: 'Kunne ikke flytte sangen. Prøv igjen; sangen er beholdt.',
        songbookId: targetId,
        all: true,
        next(current, {refuse, all}) {
          if (!current) refuse('Sangen finnes ikke lenger. Åpne sanglisten på nytt.');
          if (importedSong(current!) || current!.songbookId === targetId || current!.songbookId !== plan.sourceId)
            refuse('Sangen kan ikke flyttes til denne sangboken.');
          if (transferPlan({songs: all}, plan.sourceId, targetId, {}, {songId: id}).signature !== plan.signature)
            refuse('Sanglisten er endret. Kontroller flyttingen og prøv igjen.');
          return {...current!, songbookId: targetId};
        },
      });
      return saved!;
    },
    /**
     * #202: Kopier til sangbok. Kopien `copyId` er en ny sang i sangboken `targetId`, lagret med et identisk
     * personlig lag gjennom den felles lagringen, som en ny sang; synken laster den opp til Private.
     * Kontrollen av sanger med samme tittel (`plan`) gjøres på nytt i transaksjonen.
     */
    async copySong(
      id: string,
      copyId: string,
      targetId: string,
      plan: TransferPlan,
    ): Promise<{song: Song; personal?: SongPersonal}> {
      let personal: SongPersonal | undefined;
      const [saved] = await writeFile<Song>('songs', copyId, {
        problem: 'Kunne ikke kopiere sangen. Prøv igjen.',
        songbookId: targetId,
        all: true,
        from: id,
        next(current, {refuse, all, from, put}) {
          const song = all.find(item => item.id === id);
          if (current) refuse('Kunne ikke kopiere sangen. Prøv igjen.');
          if (!song) refuse('Sangen finnes ikke lenger. Åpne sanglisten på nytt.');
          if (song!.songbookId === targetId || song!.songbookId !== plan.sourceId)
            refuse('Sangen kan ikke kopieres til denne sangboken.');
          if (transferPlan({songs: all}, plan.sourceId, targetId, {}, {songId: id}).signature !== plan.signature)
            refuse('Sanglisten er endret. Kontroller kopieringen og prøv igjen.');
          const stored = from.personal as SongPersonal | undefined;
          const copy = copySong(song!, stored && cleanPersonal(stored), copyId, targetId);
          personal = copy.personal;
          if (personal) put('personal', personal);
          return copy.song;
        },
      });
      return {song: saved!, personal};
    },
    /**
     * Sletter en sang med det personlige laget gjennom den felles lagringen, og fører den i
     * slettejournalen, så synken gir den slettemerke som en setliste (#179). Slett i sanglisten bruker
     * den (#200).
     */
    async deleteSong(id: string): Promise<void> {
      await writeFile<Song>('songs', id, {
        problem: 'Kunne ikke slette sangen. Prøv igjen; sangen er beholdt.',
        next: () => null,
      });
    },
    personal: readPersonal,
    savePersonal: (state: SongPersonal) =>
      transaction('personal', 'readwrite', store => store.put(cleanPersonal(state))),
  };
}
