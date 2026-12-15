/**
 * Det Dropbox-forbindelsen lagrer på enheten: tilkoblingen (`auth`) og ventetelleren (`rate`). Verdiene
 * ligger i en egen lokal database som både skjermen og en arbeidstråd når (#281), ikke i localStorage.
 * Hver del av appen holder siste kjente verdi i minnet; en endring meldes til de andre, som leser den på
 * nytt.
 */
export type SavedName = 'auth' | 'rate';
const savedNames: SavedName[] = ['auth', 'rate'];

export interface SavedStore {
  read(name: SavedName): Promise<string | null>;
  /** Lagrer verdien og svarer om den var en annen enn den som lå der. */
  write(name: SavedName, value: string | null): Promise<boolean>;
  /** Lagrer verdien bare hvis den som ligger der, er `expected`, og svarer om det ble gjort. */
  replace(name: SavedName, expected: string, value: string): Promise<boolean>;
}
interface SavedChannel {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
}
export type SavedConnection = ReturnType<typeof savedConnection>;

export function savedConnection(
  store: SavedStore,
  channel?: SavedChannel,
  initial: Partial<Record<SavedName, string | null>> = {},
) {
  const values: Record<SavedName, string | null> = {auth: initial.auth ?? null, rate: initial.rate ?? null};
  const listeners: ((name: SavedName) => void)[] = [];
  const changes: Record<SavedName, number> = {auth: 0, rate: 0},
    sets: Record<SavedName, number> = {auth: 0, rate: 0};
  let writing = Promise.resolve();
  /** Lagrer verdien; den gjelder i denne delen av appen straks, og hos de andre når den er lagret. */
  function set(name: SavedName, value: string | null) {
    values[name] = value;
    changes[name]++;
    sets[name]++;
    const done = writing.then(async () => {
      // Som localStorage: de andre hører bare om en endring, ikke om samme verdi lagret på nytt.
      if (await store.write(name, value)) channel?.postMessage(name);
    });
    writing = done.catch(() => {});
    return done;
  }
  /**
   * Lagrer en ny verdi for `expected`, og svarer om det ble gjort. Er verdien endret eller fjernet imens,
   * her eller i en annen del av appen, gjelder det i stedet (#282).
   */
  function replace(name: SavedName, expected: string, value: string) {
    const set = sets[name];
    const done = writing.then(async () => {
      if (sets[name] !== set || !(await store.replace(name, expected, value))) return false;
      if (sets[name] === set) {
        values[name] = value;
        changes[name]++;
      }
      channel?.postMessage(name);
      return true;
    });
    writing = done.then(
      () => {},
      () => {},
    );
    return done;
  }
  /** Leser verdien slik den er lagret nå, også av en annen fane eller arbeidstråd. */
  async function read(name: SavedName) {
    const ticket = ++changes[name],
      set = sets[name];
    await writing;
    const stored = await store.read(name);
    // En verdi satt her er nyere enn det lesingen fant; en lesing startet senere får siste ord i minnet.
    if (changes[name] === ticket) values[name] = stored;
    return sets[name] === set ? stored : values[name];
  }
  if (channel)
    channel.onmessage = event => {
      const name = event.data as SavedName;
      if (!savedNames.includes(name)) return;
      void read(name)
        .catch(() => {})
        .then(() => {
          for (const listener of listeners) listener(name);
        });
    };
  return {
    /** Siste kjente verdi i denne delen av appen. */
    get: (name: SavedName) => values[name],
    read,
    set,
    replace,
    /** Synkens arbeidstråd har lagret verdien: den leses på nytt her, og de andre fanene får vite det (#282). */
    async told(name: SavedName) {
      channel?.postMessage(name);
      await read(name).catch(() => {});
    },
    /** Kalles når en annen fane eller arbeidstråd har endret en verdi. */
    changed(listener: (name: SavedName) => void) {
      listeners.push(listener);
    },
  };
}

const legacyKeys = (namespace: string): Record<SavedName, string> => ({
  auth: `${namespace}:dropbox-auth-v1`,
  rate: `${namespace}:dropbox-rate-v1`,
});
/**
 * Flytter det eldre versjoner lagret i localStorage. En verdi som allerede er flyttet, erstattes aldri av
 * en gammel kopi; den gamle kopien fjernes uansett.
 */
export async function moveLegacySaved(
  store: SavedStore,
  legacy: Pick<Storage, 'getItem' | 'removeItem'>,
  namespace: string,
) {
  for (const [name, key] of Object.entries(legacyKeys(namespace)) as [SavedName, string][]) {
    const value = legacy.getItem(key);
    if (value === null) continue;
    if ((await store.read(name)) === null) await store.write(name, value);
    legacy.removeItem(key);
  }
}

/** Den lokale databasen for forbindelsen. Tilkoblingen holdes åpen og slippes hvis en ny versjon ber om det. */
function databaseStore(namespace: string): SavedStore {
  let opening: Promise<IDBDatabase> | undefined;
  function database() {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`${namespace}-dropbox`, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('values');
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          opening = undefined;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Dropbox-lagringen er blokkert.'));
    }).catch(cause => {
      opening = undefined;
      throw cause;
    });
    return opening;
  }
  function transaction<T>(
    mode: IDBTransactionMode,
    work: (values: IDBObjectStore) => IDBRequest | undefined,
  ): Promise<T> {
    return database().then(
      db =>
        new Promise<T>((resolve, reject) => {
          const tx = db.transaction('values', mode),
            request = work(tx.objectStore('values'));
          tx.oncomplete = () => resolve(request?.result as T);
          tx.onabort = tx.onerror = () => reject(tx.error);
        }),
    );
  }
  /** Leser og skriver i samme transaksjon, så ingen annen fane eller arbeidstråd kommer imellom. */
  function writeIf(name: SavedName, value: string | null, allowed: (current: string | null) => boolean) {
    return database().then(
      db =>
        new Promise<boolean>((resolve, reject) => {
          const tx = db.transaction('values', 'readwrite'),
            values = tx.objectStore('values'),
            current = values.get(name);
          let changed = false;
          current.onsuccess = () => {
            changed = allowed((current.result as string | undefined) ?? null);
            if (!changed) return;
            if (value === null) values.delete(name);
            else values.put(value, name);
          };
          tx.oncomplete = () => resolve(changed);
          tx.onabort = tx.onerror = () => reject(tx.error);
        }),
    );
  }
  return {
    read: name => transaction<string | undefined>('readonly', values => values.get(name)).then(value => value ?? null),
    write: (name, value) => writeIf(name, value, current => current !== value),
    replace: (name, expected, value) => writeIf(name, value, current => current === expected),
  };
}

/**
 * Åpner det forbindelsen har lagret, etter å ha flyttet det eldre versjoner lagret i localStorage.
 * Feiler lagringen, starter appen likevel uten tilkobling. Synkens arbeidstråd gir `tell`: skjermen får
 * vite om det tråden lagrer, og melder det videre med `told` (#282).
 */
export async function openSavedConnection(namespace: string, tell?: (name: SavedName) => void) {
  const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(`${namespace}:dropbox`);
  if (channel && tell) channel.postMessage = name => tell(name as SavedName);
  return startSavedConnection(
    databaseStore(namespace),
    channel,
    typeof localStorage === 'undefined' ? undefined : localStorage,
    namespace,
  );
}

export async function startSavedConnection(
  store: SavedStore,
  channel: SavedChannel | undefined,
  legacy: Pick<Storage, 'getItem' | 'removeItem'> | undefined,
  namespace: string,
) {
  // Lytter før første lesing: en endring en annen fane gjør mens denne starter, kommer da fram.
  const connection = savedConnection(store, channel);
  try {
    if (legacy) await moveLegacySaved(store, legacy, namespace);
    for (const name of savedNames) await connection.read(name);
  } catch {
    /* Without its storage the app starts unconnected; saving a connection then reports the failure. */
  }
  return connection;
}
