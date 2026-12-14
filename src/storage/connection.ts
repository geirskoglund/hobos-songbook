/**
 * One connection to the local storage, held while a sync run is under way (#269). Without a hold, each use
 * opens the storage and closes it after. With one, the first use opens it and every use shares it until
 * the run ends and the last use is done, or until a new version of the app asks for the storage: it is let
 * go at once then, and the next use opens it again.
 */
export function sharedConnection(open: () => Promise<IDBDatabase>) {
  let holds = 0,
    /** The uses of the held connection not yet done. */
    using = 0,
    held: Promise<IDBDatabase> | undefined,
    heldDb: IDBDatabase | undefined;
  function release() {
    heldDb?.close();
    heldDb = undefined;
    held = undefined;
    using = 0;
  }
  function database(): Promise<IDBDatabase> {
    if (!holds) return open();
    if (!held) {
      const opening: Promise<IDBDatabase> = open().then(
        db => {
          // A hold that ended meanwhile does not keep it: it is closed after this use.
          if (held !== opening) return db;
          heldDb = db;
          db.addEventListener('versionchange', () => {
            if (heldDb === db) release();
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
    return held.then(db => {
      if (db === heldDb) using++;
      return db;
    });
  }
  /** Closes a connection after use; the held one stays open while the run or another use needs it. */
  function done(db: IDBDatabase) {
    if (db !== heldDb) db.close();
    else if (!--using && !holds) release();
  }
  /** Holds one connection while `work` runs. */
  async function hold<T>(work: () => Promise<T>): Promise<T> {
    holds++;
    try {
      return await work();
    } finally {
      if (!--holds && !using) release();
    }
  }
  return {database, done, hold};
}
