import {emptyJournal, type LocalJournal} from '../core/sync-model.ts';
import {journalKey} from '../core/paths.ts';
/**
 * Called inside every local data-write transaction: the outbox cannot miss a committed write. The
 * write counts as an edit in the open file's session, and the sync is told when it is committed, for
 * songs and setlists alike (#180).
 */
export function trackLocal(tx: IDBTransaction, change?: (journal: LocalJournal) => void) {
  const store = tx.objectStore('sync'),
    read = store.get(journalKey);
  read.onsuccess = () => {
    const journal: LocalJournal = read.result ?? emptyJournal();
    if (journal.version !== 1) {
      tx.abort();
      return;
    }
    journal.generation++;
    for (const session of Object.values(journal.sessions)) session.edited = true;
    change?.(journal);
    store.put(journal);
  };
  tx.addEventListener('complete', () => {
    document.dispatchEvent(new Event('library-local-change'));
  });
}

/** Fører en sang eller setliste slettet på enheten i slettejournalen for innhold (#179). */
export function rememberDeleted(journal: LocalJournal, field: 'songs' | 'setlists', id: string) {
  const ids = ((journal.deleted ??= {})[field] ??= []);
  if (!ids.includes(id)) ids.push(id);
}

/**
 * En sang eller setliste som er lagret på nytt under sin ID etter slettingen, med Behold når den ble slettet
 * i en annen fane (#302, #303), er ikke lenger slettet: synken skal ikke slette den igjen.
 */
export function restoreDeleted(journal: LocalJournal, field: 'songs' | 'setlists', id: string) {
  const ids = journal.deleted?.[field];
  if (ids?.includes(id)) ids.splice(ids.indexOf(id), 1);
}
