/**
 * One connection to the local storage, held while a sync run is under way (#269). Without a hold, each use
 * opens the storage and closes it after. With one, the first use opens it and every use shares it until
 * the run ends, or until a new version of the app asks for the storage: it is let go at once then, and the
 * next use opens it again.
 */
export function sharedConnection(open: () => Promise<IDBDatabase>) {
  let holds = 0,
    held: Promise<IDBDatabase> | undefined,
    heldDb: IDBDatabase | undefined;
  function database(): Promise<IDBDatabase> {
    if (!holds) return open();
    if (!held) {
      const opening: Promise<IDBDatabase> = open().then(
        db => {
          // A hold that ended meanwhile does not keep it: it is closed after this use.
          if (held !== opening) return db;
          heldDb = db;
          db.addEventListener('versionchange', () => {
            if (heldDb !== db) return;
            heldDb = undefined;
            held = undefined;
            db.close();
          });
          return db;
        },
        cause => {
          if (held === opening) held = undefined;
          throw cause;
        },
      );
      held = opening;
    }
    return held;
  }
  /** Closes a connection after use, unless it is the one held. */
  function done(db: IDBDatabase) {
    if (db !== heldDb) db.close();
  }
  /** Holds one connection while `work` runs. */
  async function hold<T>(work: () => Promise<T>): Promise<T> {
    holds++;
    try {
      return await work();
    } finally {
      if (!--holds) {
        heldDb?.close();
        heldDb = undefined;
        held = undefined;
      }
    }
  }
  return {database, done, hold};
}
