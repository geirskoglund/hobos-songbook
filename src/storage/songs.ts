import type {Song, SongPersonal} from '../core/song.ts';
import {cleanPersonal, reconcilePersonal} from '../domain/annotations.ts';
import {standardSongbook, songbookName, MissingSongbookError, type Songbook} from '../domain/songbook.ts';
import {
  placeSetlists,
  readSetlist,
  rememberSongs,
  setlistName,
  type Setlist,
  type SetlistItem,
} from '../domain/setlist.ts';
import {rememberDeleted, trackLocal} from './journal.ts';
import {importedSong} from '../domain/song.ts';
import {readOnlyImport} from '../domain/edit-session.ts';
import {failureCodes, SyncFailure} from '../core/failure.ts';
import {transferPlan, type TransferPlan} from '../domain/transfer.ts';
import {syncStateKey} from '../core/paths.ts';
const schemaVersion = 4;
export interface LibrarySnapshot {
  songs: Song[];
  songbooks: Songbook[];
  personal: Pick<SongPersonal, 'songId' | 'capo' | 'tuning'>[];
  /** Hvilken sangbok hver setliste hører til; en sangbok med setlister er ikke tom. */
  setlists: Pick<Setlist, 'id' | 'songbookId'>[];
}
/** Det sanglageret leser fra synktilstanden i lageret `sync`: filnavnet hver sang har i Dropbox. */
interface SyncedFileNames {
  bindings?: {songs: Record<string, string>};
  reservations: Record<string, {path: string}>;
  manifest: {songs: Record<string, {path: string}>};
}
/** En setliste slik den ligger i lageret, også fra før elementene fantes. */
type StoredSetlist = Omit<Setlist, 'items'> & {items?: SetlistItem[]; songIds?: string[]};

export function songStorage(namespace: string) {
  if (!['hobos-songbook-production', 'hobos-songbook-test'].includes(namespace))
    throw new Error('Ugyldig lagringsmiljø.');
  async function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      let failed = false;
      const newerDatabase = () =>
        new Error(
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
        request.onupgradeneeded = () => {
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
            const cursor = request.transaction!.objectStore('songs').openCursor();
            cursor.onsuccess = () => {
              const entry = cursor.result;
              if (!entry) return;
              if (!entry.value.songbookId) entry.update({...entry.value, songbookId: standardSongbook.id});
              entry.continue();
            };
          }
          if (!db.objectStoreNames.contains('setlists')) db.createObjectStore('setlists', {keyPath: 'id'});
          if (!db.objectStoreNames.contains('sync')) db.createObjectStore('sync', {keyPath: 'id'});
        };
        request.onblocked = () => {
          failed = true;
          reject(
            new SyncFailure(
              {code: failureCodes.storage, stage: 'app.storage', action: 'close-tabs'},
              'Sanglageret er blokkert. Lukk andre faner med appen og prøv igjen.',
            ),
          );
        };
        request.onerror = event => {
          if (!failed && !existingVersion && request.error?.name === 'VersionError') {
            event.preventDefault();
            connect(true);
            return;
          }
          reject(
            new Error('Kunne ikke åpne sanglageret. Kontroller at nettleseren tillater lokal lagring, og prøv igjen.'),
          );
        };
        request.onsuccess = () => {
          const db = request.result;
          if (failed) {
            db.close();
            return;
          }
          {
            // v4 is additive; legacy sync entries and unknown metadata remain untouched.
            const stores = [
              ['songs', 'id'],
              ['personal', 'songId'],
              ['songbooks', 'id'],
              ['setlists', 'id'],
              ['sync', 'id'],
            ] as const;
            try {
              if (db.version !== 4 || stores.some(([name]) => !db.objectStoreNames.contains(name)))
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
          db.close();
          resolve(request.result);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(
            new Error(
              'Kunne ikke lese eller lagre sangdata. Lagringen kan være full eller utilgjengelig. Prøv igjen; tidligere sanger er beholdt.',
            ),
          );
        };
      } catch {
        db.close();
        reject(new Error('Sanglageret er utilgjengelig. Prøv igjen uten å slette nettleserdata.'));
      }
    });
  }
  async function updatePersonal(
    songId: string,
    change: (current: SongPersonal) => SongPersonal,
  ): Promise<SongPersonal> {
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
          db.close();
          resolve(next);
        };
        tx.onerror = tx.onabort = () => {
          db.close();
          reject(new Error('Kunne ikke lagre personlige endringer. Prøv igjen; tidligere data er beholdt.'));
        };
      } catch {
        db.close();
        reject(new Error('Personlig lagring er utilgjengelig. Prøv igjen.'));
      }
    });
  }
  async function readPersonal(songId: string): Promise<SongPersonal | undefined> {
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
        db.close();
        resolve(result);
      };
      tx.onerror = tx.onabort = () => {
        db.close();
        reject(new Error('Kunne ikke lese personlige data. Prøv igjen.'));
      };
    });
  }
  /** Leser setlistene og gir hver setliste uten gyldig sangbok en sangbok (#119 F38). */
  async function readSetlists(): Promise<Setlist[]> {
    const db = await open();
    return new Promise((resolve, reject) => {
      const problem = () => new Error('Kunne ikke lese setlistene. Prøv igjen; lagrede data er beholdt.');
      let result: Setlist[] = [];
      try {
        const tx = db.transaction(['setlists', 'songbooks'], 'readwrite'),
          store = tx.objectStore('setlists'),
          setlists = store.getAll(),
          books = tx.objectStore('songbooks').getAll();
        books.onsuccess = () => {
          try {
            const {placed, changed} = placeSetlists(setlists.result as StoredSetlist[], books.result as Songbook[]);
            result = placed.map(readSetlist);
            for (const setlist of changed) store.put(setlist);
          } catch {
            tx.abort();
          }
        };
        tx.oncomplete = () => {
          db.close();
          resolve(result);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(problem());
        };
      } catch {
        db.close();
        reject(problem());
      }
    });
  }
  async function writeSetlist(id: string, name?: string, create?: {songbookId: string}): Promise<Setlist | undefined> {
    const normalized = name === undefined ? undefined : setlistName(name);
    const db = await open();
    return new Promise((resolve, reject) => {
      let result: Setlist | undefined;
      let problem: Error = new Error(
        'Kunne ikke lagre setlisten. Prøv igjen; tidligere data og navneutkastet er beholdt.',
      );
      try {
        const tx = db.transaction(['setlists', 'songbooks', 'sync'], 'readwrite'),
          store = tx.objectStore('setlists');
        // A deleted setlist is remembered in the journal, so the sync gives it a deletion mark (#179).
        const deleted = !create && normalized === undefined;
        trackLocal(tx, deleted ? journal => rememberDeleted(journal, 'setlists', id) : undefined, {notify: false});
        const request = create ? store.getAll() : store.get(id),
          book = create ? tx.objectStore('songbooks').get(create.songbookId) : undefined;
        if (book)
          book.onsuccess = () => {
            if (book.result) return;
            problem = new MissingSongbookError();
            try {
              tx.abort();
            } catch {
              /* Already aborted by the browser. */
            }
          };
        request.onsuccess = () => {
          try {
            if (create) {
              const existing = request.result as Setlist[];
              // Monotonic creation order also covers two saves in the same millisecond.
              result = {
                id,
                name: normalized!,
                createdAt: existing.reduce((time, item) => Math.max(time, item.createdAt + 1), Date.now()),
                items: [],
                songbookId: create.songbookId,
              };
              store.add(result);
            } else if (normalized === undefined) store.delete(id);
            else {
              const current = request.result as StoredSetlist | undefined;
              if (!current) {
                problem = new Error('Setlisten finnes ikke lenger. Avbryt og åpne oversikten på nytt.');
                tx.abort();
                return;
              }
              store.put({...current, name: normalized});
              result = readSetlist({...current, name: normalized});
            }
          } catch {
            tx.abort();
          }
        };
        tx.oncomplete = () => {
          db.close();
          resolve(result);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(problem);
        };
      } catch {
        db.close();
        reject(problem);
      }
    });
  }
  /**
   * Endrer setlistens elementer i én transaksjon og lagrer dem med en gang (#119 F05). Eldre
   * `songIds` erstattes av elementene; andre felt beholdes.
   */
  async function changeSetlistItems(id: string, change: (items: SetlistItem[]) => SetlistItem[]): Promise<Setlist> {
    const db = await open();
    return new Promise((resolve, reject) => {
      let result: Setlist | undefined;
      let problem = new Error('Kunne ikke lagre setlisten. Prøv igjen; setlisten er uendret.');
      try {
        const tx = db.transaction(['setlists', 'sync'], 'readwrite'),
          store = tx.objectStore('setlists'),
          request = store.get(id);
        trackLocal(tx, undefined, {notify: false});
        request.onsuccess = () => {
          try {
            const current = request.result as StoredSetlist | undefined;
            if (!current) {
              problem = new Error('Setlisten finnes ikke lenger. Gå tilbake til oversikten.');
              tx.abort();
              return;
            }
            const next = readSetlist(current);
            next.items = change(next.items);
            store.put(next);
            result = next;
          } catch {
            tx.abort();
          }
        };
        tx.oncomplete = () => {
          db.close();
          resolve(result!);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(problem);
        };
      } catch {
        db.close();
        reject(problem);
      }
    });
  }
  /**
   * #119 F23: setlistene husker tittel og toneart slik sangene sist var i biblioteket. Bare setlister
   * med elementer og endrede verdier skrives. Svarer om noen setliste ble endret.
   */
  async function rememberSetlistSongs(
    known: ReadonlyMap<string, {title: string; key: string | null}>,
  ): Promise<boolean> {
    const db = await open();
    return new Promise((resolve, reject) => {
      let changed = false;
      const problem = new Error('Kunne ikke oppdatere sangene i setlistene.');
      try {
        const tx = db.transaction('setlists', 'readwrite'),
          store = tx.objectStore('setlists'),
          request = store.getAll();
        request.onsuccess = () => {
          for (const stored of request.result as StoredSetlist[]) {
            // Eldre setlister med bare `songIds` skrives ikke om før de endres.
            if (!stored.items) continue;
            const current = readSetlist(stored),
              items = rememberSongs(current.items, known);
            if (items === current.items) continue;
            store.put({...current, items});
            changed = true;
          }
        };
        tx.oncomplete = () => {
          db.close();
          resolve(changed);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(problem);
        };
      } catch {
        db.close();
        reject(problem);
      }
    });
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
          db.close();
          resolve(result);
        };
        tx.onabort = () => {
          db.close();
          reject(problem);
        };
      } catch {
        db.close();
        reject(problem);
      }
    });
  }
  function transferNames(songs: Song[], state?: SyncedFileNames) {
    const names: Record<string, string> = {};
    for (const song of songs) {
      const wire = state?.bindings?.songs[song.id] ?? song.id,
        link = state?.reservations[wire] ?? state?.manifest.songs[wire];
      if (link?.path) names[song.id] = link.path.split('/').at(-1)!;
    }
    return names;
  }
  async function prepareTransfer(sourceId: string, targetId: string | null, accountId?: string): Promise<TransferPlan> {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['songs', 'sync']),
        songs = tx.objectStore('songs').getAll(),
        state = accountId ? tx.objectStore('sync').get(syncStateKey(accountId)) : undefined;
      tx.oncomplete = () => {
        db.close();
        resolve(transferPlan(songs.result, sourceId, targetId, transferNames(songs.result, state?.result)));
      };
      tx.onabort = tx.onerror = () => {
        db.close();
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
        const tx = db.transaction(['songs', 'songbooks', 'setlists', 'sync'], 'readwrite'),
          books = tx.objectStore('songbooks'),
          songs = tx.objectStore('songs'),
          setlists = tx.objectStore('setlists');
        const readBooks = books.getAll(),
          readSongs = songs.getAll(),
          readSetlists = setlists.getAll(),
          readState = approval?.accountId ? tx.objectStore('sync').get(syncStateKey(approval.accountId)) : undefined;
        let reads = 0;
        const ready = () => {
          if (++reads !== (readState ? 4 : 3)) return;
          try {
            const currentBooks = readBooks.result as Songbook[];
            if (!currentBooks.some(book => book.id === id)) throw new MissingSongbookError();
            if (currentBooks.length <= 1)
              throw new Error('Den siste sangboken kan ikke slettes. Opprett en annen sangbok først.');
            const affected = (readSongs.result as Song[]).filter(song => song.songbookId === id),
              // #119 F37: setlistene følger sangene til målboken, og en bok med setlister er ikke tom.
              lists = placeSetlists(readSetlists.result as Setlist[], currentBooks).placed.filter(
                setlist => setlist.songbookId === id,
              );
            if (
              (affected.length || lists.length) &&
              (targetId === id || !currentBooks.some(book => book.id === targetId))
            )
              throw new Error('Velg en annen sangbok som sangene og setlistene skal overføres til.');
            if (approval) {
              const current = transferPlan(
                readSongs.result,
                id,
                targetId,
                transferNames(readSongs.result, readState?.result),
              );
              if (current.signature !== approval.plan.signature)
                throw new Error('Sanglisten er endret. Kontroller flyttingen og prøv igjen.');
            }
            for (const song of affected) songs.put({...song, songbookId: targetId!});
            for (const setlist of lists) setlists.put({...setlist, songbookId: targetId!});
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
                      moved: {songs: affected.map(song => song.id), setlists: lists.map(setlist => setlist.id)},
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
        readBooks.onsuccess = ready;
        readSongs.onsuccess = ready;
        readSetlists.onsuccess = ready;
        if (readState) readState.onsuccess = ready;
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => {
          db.close();
          reject(problem);
        };
      } catch {
        db.close();
        reject(problem);
      }
    });
  }
  return {
    /** Åpner sanglageret. Synkens egne lagre i det leses og skrives av sync/store.ts. */
    database: open,
    createSongbook: (id: string, name: string) => writeSongbook(id, name, true),
    renameSongbook: (id: string, name: string) => writeSongbook(id, name, false),
    deleteSongbook,
    prepareTransfer,
    setlists: readSetlists,
    createSetlist: (id: string, name: string, songbookId: string) => writeSetlist(id, name, {songbookId}),
    renameSetlist: (id: string, name: string) => writeSetlist(id, name),
    deleteSetlist: (id: string) => writeSetlist(id),
    changeSetlistItems,
    rememberSetlistSongs,
    updatePersonal,
    async library(): Promise<LibrarySnapshot> {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(['songs', 'songbooks', 'personal', 'setlists'], 'readonly');
        const songs = tx.objectStore('songs').getAll(),
          books = tx.objectStore('songbooks').getAll(),
          setlists = tx.objectStore('setlists').getAll();
        const metadata: LibrarySnapshot['personal'] = [];
        const cursor = tx.objectStore('personal').openCursor();
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (!entry) return;
          const {songId, capo, tuning} = entry.value as SongPersonal;
          metadata.push({songId, capo, tuning});
          entry.continue();
        };
        tx.oncomplete = () => {
          db.close();
          resolve({
            songs: songs.result,
            songbooks: books.result,
            personal: metadata,
            setlists: placeSetlists(setlists.result as StoredSetlist[], books.result).placed.map(
              ({id, songbookId}) => ({
                id,
                songbookId,
              }),
            ),
          });
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(new Error('Kunne ikke lese sanglisten og metadata. Prøv igjen; lagrede data er beholdt.'));
        };
      });
    },
    async saveDraft(
      song: Song,
      baseline: Song | null,
      change?: (current: SongPersonal) => SongPersonal,
    ): Promise<void> {
      const db = await open();
      return new Promise((resolve, reject) => {
        let problem = new Error('Kunne ikke lagre sangen og personlige endringer. Prøv igjen; utkastet er beholdt.');
        const fail = (message: string): never => {
          problem = new Error(message);
          throw problem;
        };
        try {
          const tx = db.transaction(['songs', 'personal', 'songbooks', 'sync'], 'readwrite');
          trackLocal(tx);
          const songStore = tx.objectStore('songs'),
            personalStore = tx.objectStore('personal');
          const storedSong = songStore.get(song.id),
            storedPersonal = personalStore.get(song.id),
            book = tx.objectStore('songbooks').get(song.songbookId);
          let reads = 0;
          const ready = () => {
            if (++reads !== 3) return;
            try {
              const current: Song | undefined = storedSong.result;
              const personal = cleanPersonal(storedPersonal.result ?? {songId: song.id, chorus: {}});
              const projected = current ? reconcilePersonal(current, song, personal) : personal;
              const next = cleanPersonal(change ? change(projected) : projected);
              if (!baseline) {
                if (!book.result) {
                  problem = new MissingSongbookError();
                  throw problem;
                }
                if (current) fail('Sangen er allerede opprettet. Åpne den på nytt før videre redigering.');
                songStore.add(song);
              } else if (baseline.original !== song.original) {
                if (current && importedSong(current)) fail(readOnlyImport);
                if (!current || current.original !== baseline.original)
                  fail(
                    'Originalen er endret i en annen fane. Utkastet er beholdt; åpne sangen på nytt før videre lagring.',
                  );
                if (!song.title.trim()) fail('Skriv en tittel før sangen lagres.');
                songStore.put({...current, original: song.original, title: song.title, key: song.key});
              } else if (change && (!current || current.original !== baseline.original)) {
                fail('Originalen er endret i en annen fane. Personutkastet er beholdt; åpne sangen på nytt.');
              }
              if (
                change ||
                current?.original !== song.original ||
                JSON.stringify(personal) !== JSON.stringify(storedPersonal.result)
              )
                personalStore.put({...next, songId: song.id});
            } catch {
              tx.abort();
            }
          };
          storedSong.onsuccess = ready;
          storedPersonal.onsuccess = ready;
          book.onsuccess = ready;
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(problem);
          };
        } catch {
          db.close();
          reject(problem);
        }
      });
    },
    list: () => transaction<Song[]>('songs', 'readonly', store => store.getAll()),
    async add(song: Song): Promise<void> {
      const db = await open();
      return new Promise((resolve, reject) => {
        let problem = new Error(
          'Kunne ikke lagre sangen. Lagringen kan være full eller utilgjengelig. Prøv igjen; tidligere data er beholdt.',
        );
        try {
          const tx = db.transaction(['songs', 'songbooks', 'sync'], 'readwrite'),
            book = tx.objectStore('songbooks').get(song.songbookId);
          trackLocal(tx);
          book.onsuccess = () => {
            if (!book.result) {
              problem = new MissingSongbookError();
              tx.abort();
              return;
            }
            try {
              tx.objectStore('songs').add(song);
            } catch {
              tx.abort();
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(problem);
          };
        } catch {
          db.close();
          reject(problem);
        }
      });
    },
    /**
     * Sletter en sang med det personlige laget, og fører den i slettejournalen, så synken gir den
     * slettemerke som en setliste (#179). Ingen grensesnitt bruker den ennå.
     */
    async deleteSong(id: string): Promise<void> {
      const db = await open();
      return new Promise((resolve, reject) => {
        const problem = new Error('Kunne ikke slette sangen. Prøv igjen; sangen er beholdt.');
        try {
          const tx = db.transaction(['songs', 'personal', 'sync'], 'readwrite');
          trackLocal(tx, journal => rememberDeleted(journal, 'songs', id));
          tx.objectStore('songs').delete(id);
          tx.objectStore('personal').delete(id);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = tx.onerror = () => {
            db.close();
            reject(problem);
          };
        } catch {
          db.close();
          reject(problem);
        }
      });
    },
    personal: readPersonal,
    savePersonal: (state: SongPersonal) =>
      transaction('personal', 'readwrite', store => store.put(cleanPersonal(state))),
  };
}
