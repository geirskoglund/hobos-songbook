import {songbookName} from '../domain/songbook.ts';
import type {BookLink, MoveEntry, FolderEntry} from '../core/sync-model.ts';
import type {BookNameDecision, Manifest} from './state.ts';
import {failureCodes, SyncFailure, RetrySync} from '../core/failure.ts';
import {pathKey} from './remote.ts';
import {maxFileBytes} from '../core/limits.ts';
import type {SyncSession} from './session.ts';
import {fileKinds, type FileKind, type FileLink, type Published} from './kinds.ts';
import {
  appFolder,
  bookAreas,
  bookPath,
  isBookPath,
  personalFolder,
  renameStagingPath,
  songbooksFolder,
} from '../core/paths.ts';
function remoteBookName(value: string, books: BookLink[], ownId?: string) {
  try {
    return songbookName(value, books, ownId);
  } catch (cause) {
    throw new SyncFailure(
      {code: failureCodes.bookName, stage: 'sync.book-name', action: 'remote-book-names'},
      'Ugyldig sangboknavn i Dropbox.',
      cause,
    );
  }
}
export async function refreshBookNames(s: SyncSession, remote: Manifest) {
  for (const book of Object.values(remote.books).filter(book => !book.deleted && book.folderId)) {
    const current = await s.step(() => s.files.locateFolder(book.folderId!));
    if (!current)
      throw new SyncFailure(
        {code: failureCodes.missingFolder, stage: 'sync.book-state'},
        'Kjent sangbokmappe mangler.',
      );
    const intent = s.state.renames?.[book.id];
    if (intent) {
      if (![intent.from, intent.to, renameStagingPath(book.id)].includes(current.path))
        throw new SyncFailure(
          {code: failureCodes.bookChanges, stage: 'sync.book-state'},
          'Sangbokmappen er endret under en uferdig navneendring.',
        );
      // A folder already at its new name has the name in Dropbox, as any book folder below, also when the
      // answer to its move was lost (#171 1).
      if (current.path !== intent.to) continue;
    }
    // A late first step of a name that only changes upper and lower case can leave the folder at its
    // staging path after the rename is done: the book keeps its name, and the folder is moved back to it
    // (#171 1).
    else if (current.path === renameStagingPath(book.id)) continue;
    if (!isBookPath(current.path))
      throw new SyncFailure(
        {code: failureCodes.bookChanges, stage: 'sync.book-state'},
        'En kjent sangbokmappe ligger utenfor Songbooks.',
      );
    if (book.path === current.path && book.name === current.path.split('/').at(-1)!) continue;
    const previousPath = book.path ?? bookPath(book.name);
    book.name = remoteBookName(
      current.path.split('/').at(-1)!,
      Object.values(remote.books).filter(other => !other.deleted),
      book.id,
    );
    book.path = current.path;
    for (const kind of fileKinds)
      for (const link of Object.values(kind.links(remote)))
        if (link.songbookId === book.id && link.path.toLowerCase().startsWith(previousPath.toLowerCase() + '/'))
          link.path = current.path + link.path.slice(previousPath.length);
    s.state.folders[book.id] = {...book};
    await s.save();
  }
}
/**
 * Svaret på en sangbok med to navn (#171 2), tatt inn før flettingen. Svaret gjelder bare navnene
 * dialogen viste: er boken slettet eller har fått et annet navn siden, gjelder det ikke, og flettingen
 * spør på nytt om det trengs. «Lokal versjon» bruker Dropbox-navnet som grunnlag, så navnet på enheten
 * blir en vanlig navneendring. «Dropbox» gir boken Dropbox-navnet på enheten.
 */
export async function answerName(
  s: SyncSession,
  remote: Manifest,
  base: Manifest,
  {conflict, choice}: BookNameDecision,
) {
  const id = conflict.songbookId,
    book = remote.books[id],
    local = s.snapshot.songbooks.find(item => item.id === id);
  if (!book || book.deleted || !local || book.name !== conflict.remote || local.name !== conflict.local) return;
  if (choice === 'local') {
    base.books[id] = {...book, ...base.books[id], name: book.name};
    return;
  }
  local.name = book.name;
  await s.save({books: [local]});
}
export async function ensureBooks(s: SyncSession, merged: Manifest) {
  await s.namespace.folders([appFolder, personalFolder, songbooksFolder].map(path => ({key: path, path})));
  const active = Object.values(merged.books).filter(book => !book.deleted),
    blocked = new Set<string>();
  for (const book of active) {
    const target = bookPath(book.name),
      prior = Object.values(merged.books).find(
        other => other.id !== book.id && pathKey(other.path ?? '') === pathKey(target),
      ),
      occupying = s.index.find(target);
    if (prior && occupying && (!prior.folderId || occupying.id === prior.folderId)) {
      if (prior.deleted) {
        blocked.add(book.id);
        continue;
      }
      throw new SyncFailure(
        {code: failureCodes.bookName, stage: 'sync.book-name', action: 'book-names'},
        'Mappen tilhører en annen sangbok.',
      );
    }
  }
  const renames: MoveEntry[] = [],
    cases: MoveEntry[] = [],
    creates: FolderEntry[] = [];
  for (const book of active) {
    const target = bookPath(book.name),
      known = s.state.folders[book.id] ?? s.state.manifest.books[book.id] ?? book;
    if (known.folderId) {
      const actual = await s.step(() => s.files.locateFolder(known.folderId!));
      if (!actual)
        throw new SyncFailure(
          {code: failureCodes.missingFolder, stage: 'sync.book-state'},
          'Kjent sangbokmappe mangler.',
        );
      if (actual.path !== target) {
        (s.state.renames ??= {})[book.id] = {from: known.path ?? actual.path, to: target};
        if (!blocked.has(book.id)) {
          const plan = {
            key: `book:${book.id}`,
            from: known.folderId,
            to: target,
            fileId: known.folderId,
            folder: true,
            book: {...book},
          };
          if (pathKey(actual.path) === pathKey(target))
            cases.push({...plan, key: plan.key + ':case', to: renameStagingPath(book.id), book: undefined});
          renames.push(plan);
        }
      }
      if (blocked.has(book.id)) {
        book.path = actual.path;
        s.state.folders[book.id] = {...book, folderId: known.folderId};
      }
    } else {
      let path = target;
      if (blocked.has(book.id)) {
        const base = renameStagingPath(book.id);
        path = s.state.renames?.[book.id]?.from ?? base;
        let n = 1;
        while (
          s.index.find(path) ||
          Object.values(merged.books).some(
            other => other.deleted && other.path && pathKey(other.path) === pathKey(path),
          )
        )
          path = base + '-' + ++n;
        (s.state.renames ??= {})[book.id] = {from: path, to: target};
      }
      s.state.folders[book.id] = {...book, path};
      book.path = path;
      creates.push({key: book.id, path, book: {...book}, ...(blocked.has(book.id) ? {temporary: true} : {})});
    }
  }
  await s.save();
  if (cases.length) await s.namespace.move(cases);
  if (renames.length) await s.namespace.move(renames);
  await s.namespace.folders(creates);
  const children: FolderEntry[] = [];
  for (const book of active) {
    const target = blocked.has(book.id) ? s.state.folders[book.id].path! : bookPath(book.name),
      known = s.state.folders[book.id] ?? book,
      binding = await s.folder(target, known.folderId);
    book.folderId = binding.id;
    book.path = binding.path;
    s.state.folders[book.id] = {...book};
    if (!blocked.has(book.id)) delete s.state.renames?.[book.id];
    for (const kind of bookAreas) children.push({key: book.id + ':' + kind, path: binding.path + '/' + kind});
  }
  await s.save();
  await s.namespace.folders(children);
  return blocked;
}
export async function finishBookNames(s: SyncSession, merged: Manifest) {
  const moves: MoveEntry[] = [];
  let waiting = false;
  for (const id of Object.keys(s.state.renames ?? {})) {
    const local = s.snapshot.songbooks.find(book => book.id === id),
      book = merged.books[id];
    if (!local) {
      if (book?.deleted && (!book.folderId || book.archive?.done)) delete s.state.renames?.[id];
      continue;
    }
    if (!book) {
      waiting = true;
      continue;
    }
    if (book.deleted) continue;
    const target = bookPath(local.name),
      current = book.folderId ? s.index.find(book.folderId) : undefined,
      occupying = s.index.find(target);
    if (!current || !current.id) throw new RetrySync();
    if (occupying && occupying.id !== current.id) {
      waiting = true;
      continue;
    }
    if (pathKey(current.path) !== pathKey(target))
      moves.push({
        key: 'book:' + id,
        from: current.id,
        fileId: current.id,
        to: target,
        folder: true,
        book: {...book, name: local.name},
      });
    else {
      book.name = local.name;
      book.path = current.path;
      delete s.state.renames?.[id];
    }
  }
  if (moves.length) {
    s.state.archivePending = true;
    await s.save();
    await s.namespace.move(moves);
    for (const move of moves) {
      const book = merged.books[move.book!.id],
        current = s.index.find(move.fileId);
      if (!current || pathKey(current.path) !== pathKey(move.to)) throw new RetrySync();
      book.name = move.book!.name;
      book.path = current.path;
      s.state.folders[book.id] = {...book};
      delete s.state.renames?.[book.id];
    }
    // Every link, of every file kind, gets the path its file has in the renamed folder (#179).
    for (const kind of fileKinds)
      for (const link of Object.values(kind.links(merged))) {
        const current = s.index.find(link.fileId ?? link.path),
          location = current && kind.locate(current.path);
        if (
          current?.id === link.fileId &&
          location &&
          pathKey(location.bookPath) === pathKey(merged.books[link.songbookId].path!)
        )
          link.path = current!.path;
      }
    // The original is a song's own (F1 c).
    for (const link of Object.values(merged.songs))
      if (link.originalFile) {
        const original = s.index.find(link.originalFile.fileId);
        if (original) link.originalFile.path = original.path;
      }
  }
  return {waiting, changed: Boolean(moves.length)};
}
/**
 * Tar en ny fil i sangboken inn, likt for alle filtyper (#166): svarer med koblingen den får, eller
 * undefined når filen ikke er av filtypen etter innholdet. En filtype med ID-en i filen (F1 b) leser
 * filen først; en fil som ikke kan leses som filtypen, huskes som avvist til den endres, og ID-en i filen
 * gjelder når den er ledig. Ellers får filen en ny ID uten å leses.
 */
async function adopt(
  s: SyncSession,
  kind: FileKind,
  file: {id: string; path: string},
  book: BookLink,
  library: Manifest,
) {
  let link: FileLink = {id: crypto.randomUUID(), songbookId: book.id, fileId: file.id, path: file.path};
  if (kind.identify) {
    const taken = (id: string) =>
      Boolean(kind.links(library)[id] || library[kind.deletedField]?.[id] || kind.reservations(s.state)[id]?.fileId);
    const value = await s.step(() => s.files.read(file.id)),
      id = value ? kind.identify(value.text, taken) : undefined;
    if (!value || !id) {
      if (value) (s.state.ignoredFiles ??= {})[value.id] = value.rev;
      await s.save();
      return undefined;
    }
    s.found.set(value.id, value);
    link = {id, songbookId: book.id, fileId: value.id, path: value.path};
  }
  return kind.adopt(s, link);
}
export async function discover(s: SyncSession, remote: Manifest, published: Published) {
  for (const entry of await s.step(() => s.files.list(songbooksFolder))) {
    if (
      !entry.folder ||
      Object.values(remote.books).some(book =>
        book.folderId ? book.folderId === entry.id : book.path?.toLowerCase() === entry.path.toLowerCase(),
      )
    )
      continue;
    let known = Object.values(s.state.folders).find(book => book.folderId === entry.id);
    if (!known) {
      const name = entry.path.split('/').at(-1)!;
      remoteBookName(
        name,
        Object.values(remote.books).filter(b => !b.deleted),
      );
      known = {id: crypto.randomUUID(), name, path: entry.path, folderId: entry.id};
      s.state.folders[known.id] = known;
      await s.save();
    }
    remote.books[known.id] = {...known};
    await s.namespace.folders(
      bookAreas.map(kind => ({
        key: entry.id + ':' + kind,
        path: `${entry.path}/${kind}`,
      })),
    );
  }
  // Discover unregistered song and setlist files in Private/, in one listing. A file with a deletion
  // mark the app has not moved yet is on its way to Deleted; after the receipt, a file put back by hand
  // is new (#167). A file read and turned down is read again when it changes.
  const ignored = s.state.ignoredFiles ?? {};
  for (const book of Object.values(remote.books).filter(book => !book.deleted)) {
    const files = await s.step(() => s.files.list(`${book.path ?? bookPath(book.name)}/Private`));
    for (const file of files.sort((a, b) => (pathKey(a.path) < pathKey(b.path) ? -1 : 1))) {
      const kind = fileKinds.find(kind => kind.isFile(file.path));
      if (!kind || file.folder) continue;
      const entry = s.index.find(file.id);
      if ((entry?.size ?? 0) > maxFileBytes) continue;
      if (s.claims.some(claim => claim.role === 'content' && claim.fileId === file.id)) continue;
      const links = kind.links(remote);
      if (
        Object.values(links).some(
          link =>
            link.fileId === file.id ||
            (published[kind.field].has(link.id) && link.path.toLowerCase() === file.path.toLowerCase()),
        ) ||
        Object.values(remote[kind.deletedField] ?? {}).some(mark => mark.fileId === file.id && !mark.trashed) ||
        (entry?.rev && ignored[file.id] === entry.rev)
      )
        continue;
      const known =
        Object.values(kind.reservations(s.state)).find(
          link => link.fileId === file.id && !remote[kind.deletedField]?.[link.id],
        ) ?? (await adopt(s, kind, file, book, remote));
      if (!known) continue;
      (remote[kind.field] ??= {})[known.id] = {...kind.linkOf(known, book.id), fileId: file.id} as never;
    }
  }
  // Files no longer in Dropbox are forgotten.
  for (const fileId of Object.keys(ignored)) if (!s.index.find(fileId)) delete ignored[fileId];
}

/**
 * Sangboken innholdet i en slettet sangbok skal til: målboken som ble lagret først i Dropbox, ellers
 * enhetens egen sletting, fulgt videre gjennom senere slettinger av målboken (#161, #171 3). Ingen når
 * sangboken ikke er slettet, eller ble slettet uten en målbok som finnes.
 */
export function deletionTarget(library: Manifest, own: SyncSession['snapshot']['journal']['deletedBooks'], id: string) {
  // The library as this device will write it: its own deletions not yet there are added.
  const view = (id: string) => (library.books[id]?.deleted || !own[id] ? library.books[id] : own[id]);
  const seen = new Set<string>();
  let book = view(id);
  while (book?.deleted && typeof book.target === 'string' && !seen.has(book.id)) {
    seen.add(book.id);
    const next = view(book.target);
    if (next && !next.deleted) return book.target;
    book = next;
  }
  return undefined;
}

/**
 * Sletter en annen enhet samme sangbok først, gjelder målboken den lagret (#161). Sangene og
 * setlistene enhetens egen sletting flyttet, og som ennå står i enhetens eget mål, flyttes dit,
 * også de som aldri er lastet opp. Det samme gjelder dem enhetens egne senere slettinger, som ennå ikke
 * er fulgt, har flyttet videre fra målet (#171 3); en flytting for hånd underveis bryter kjeden. Har en
 * annen enhet alt flyttet elementet i Dropbox, gjelder stedet det har der. Annet innhold i boken røres
 * ikke. Det skjer én gang per sletting; senere flyttinger er brukerens egne. Har enheten selv slettet
 * målboken, følges dens egen sletting videre. Er målboken ny for enheten, tar enheten flyttingen inn når
 * Synkroniser har hentet boken. Gjelder sanger og setlister likt.
 */
export async function followStoredTargets(s: SyncSession, library: Manifest, base: Manifest, manual: boolean) {
  const own = s.snapshot.journal.deletedBooks,
    followed = new Set(s.state.followedDeletions ?? []),
    done = new Set(followed),
    known = new Set(s.snapshot.songbooks.map(book => book.id));
  const target = (id: string) => deletionTarget(library, own, id);
  // This device's deletions followed in this run: the book its deletion moved items to, and the target
  // stored first. An item in a book the device does not have is placed in another book when the app
  // reads it: the run follows the target, and the device takes the move in when Synkroniser has fetched
  // the book.
  const moves: {id: string; from: string; to: string; moved: Record<FileKind['field'], string[]>}[] = [];
  for (const [id, book] of Object.entries(own)) {
    if (followed.has(id) || !library.books[id]?.deleted) continue;
    const to = target(id);
    if (manual || !to || known.has(to)) followed.add(id);
    if (!book.target || !book.moved || !to || to === book.target) continue;
    moves.push({id, from: book.target, to, moved: book.moved});
  }
  // Whether the device's own deletions not followed before this run moved the item on from the book to
  // where it stands, the last of them being the last deletion that moved it. A move by hand ends the chain.
  const movedOn = (kind: FileKind, item: {id: string; songbookId: string}, from: string) => {
    const last = Object.values(own)
      .filter(book => book.target && book.moved?.[kind.field].includes(item.id))
      .at(-1);
    const seen = new Set<string>();
    let at = from,
      step: (typeof own)[string] | undefined;
    while (at !== item.songbookId) {
      step = seen.has(at) || done.has(at) ? undefined : own[at];
      if (!step?.target || !step.moved?.[kind.field].includes(item.id)) return false;
      seen.add(at);
      at = step.target;
    }
    return step !== undefined && step === last;
  };
  // The deletion the item follows: the last that moved it, when the item still stands in its target, as
  // before; otherwise the first whose target the device's own later deletions moved the item on from.
  const follows = (kind: FileKind, item: {id: string; songbookId: string}) => {
    const mine = moves.filter(move => move.moved[kind.field].includes(item.id)),
      last = mine.at(-1);
    return last && last.from === item.songbookId ? last : mine.find(move => movedOn(kind, item, move.from));
  };
  const changes = Object.fromEntries(
    fileKinds.map(kind => [
      kind.field,
      kind.items(s.snapshot).flatMap(item => {
        const move = follows(kind, item);
        if (!move) return [];
        // Another device has moved the item in Dropbox since this device synchronised: it stays there.
        const there = kind.links(library)[item.id]?.songbookId,
          before = kind.links(base)[item.id]?.songbookId,
          to =
            there && before && there !== before && library.books[there] && !library.books[there].deleted
              ? there
              : move.to;
        if (to === item.songbookId) return [];
        const store = manual || known.has(to);
        if (!store) followed.delete(move.id);
        return [{item: {...item, songbookId: to}, store}];
      }),
    ]),
  ) as Record<FileKind['field'], {item: {id: string; songbookId: string}; store: boolean}[]>;
  const snapshot = s.snapshot as unknown as Record<FileKind['field'], {id: string}[]>;
  for (const kind of fileKinds)
    snapshot[kind.field] = snapshot[kind.field].map(
      item => changes[kind.field].find(other => other.item.id === item.id)?.item ?? item,
    );
  const stored = fileKinds.flatMap(kind => {
    const items = changes[kind.field].filter(change => change.store).map(change => change.item);
    return items.length ? [[kind.field, items] as const] : [];
  });
  if (followed.size === (s.state.followedDeletions?.length ?? 0) && !stored.length) return;
  s.state.followedDeletions = [...followed];
  await s.save(Object.fromEntries(stored));
}
