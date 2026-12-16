import {parseChordPro} from '../domain/chordpro.ts';
import {parseManifest, same, type PublicationChoice, type PublicationResult} from './model.ts';
import type {FileValue, MoveEntry, SetlistLink, SongLink} from '../core/sync-model.ts';
import type {Song} from '../core/song.ts';
import type {SyncState} from './state.ts';
import {
  DeferredSync,
  failureCodes,
  failureInfo,
  SyncFailure,
  RetrySync,
  PublicationInProgress,
} from '../core/failure.ts';
import {pathKey} from './remote.ts';
import {SkippedFile} from '../core/limits.ts';
import {numberedPath} from './filenames.ts';
import {
  choicesField,
  publicationCatalog,
  publicationError,
  publicationMessage,
  publicationView,
  shownRecords,
} from './publication.ts';
import {kindAt, keyedKind, namedKind, type FileKind} from './kinds.ts';
import type {SyncSession} from './session.ts';
import {hasUnconfirmedNamespaceChanges} from './local-work.ts';
import {run} from './run.ts';
import {libraryPath} from '../core/paths.ts';
async function readPublicationInventory(s: SyncSession, fenced = false) {
  await s.step(() => s.index.refresh());
  const value = await s.step(() => (fenced ? s.files.inspectFile!(libraryPath) : s.files.read(libraryPath)));
  if (value) s.state.library = {id: value.id, rev: value.rev, value: parseManifest(value.text)};
  else if (s.state.library)
    throw new SyncFailure({code: failureCodes.manifest, stage: 'sync.manifest'}, 'Kjent bibliotekmetadata mangler.');
  return publicationCatalog(s.snapshot);
}
export async function refreshPublication(s: SyncSession) {
  s.manualRecovery = true;
  await s.start();
  const catalog = await readPublicationInventory(s);
  const previous = s.state.publicationContent ?? {};
  const content: NonNullable<SyncState['publicationContent']> = {};
  await s.parallel(shownRecords(catalog), async record => {
    const {id, entry} = record,
      local = record.local as Song | undefined,
      link = record.link as SongLink | undefined;
    if (!entry?.id || !entry.rev || !link) return;
    const basis = s.state.bases[id];
    if (local && (!basis || local.original !== basis.original || entry.rev === basis.contentRev)) return;
    const known = previous[entry.id];
    if (known?.rev === entry.rev) {
      content[entry.id] = known;
      return;
    }
    let value: FileValue | null;
    try {
      value = await s.read(entry.id);
    } catch (error) {
      if (error instanceof SkippedFile || error instanceof TypeError) return;
      throw error;
    }
    if (!value || value.id !== entry.id || pathKey(value.path) !== pathKey(entry.path)) throw new RetrySync();
    const {title, key, time} = parseChordPro(
      value.text,
      (link.origin.filename || entry.path.split('/').at(-1)!).replace(/\.[^.]+$/, ''),
    );
    content[entry.id] = {rev: value.rev, title, key, time};
  });
  s.state.publicationContent = content;
  const view = publicationView(s.snapshot, s.identities);
  await s.save();
  return view;
}
/**
 * Fører flyttingene Dropbox har bekreftet inn i biblioteket, for alle filtyper. Kvitteringene står
 * under filtypens nøkkel (`itemKey`), så en sangs kvittering lagret av eldre kode leses som før.
 */
async function savePublicationMoves(s: SyncSession) {
  const receipts = s.state.movedPublications ?? {};
  if (!Object.keys(receipts).length) return;
  const {manifest, records} = publicationCatalog(s.snapshot);
  const value = structuredClone(manifest);
  const acknowledged: {key: string; kind: FileKind; id: string}[] = [];
  for (const [key, receipt] of Object.entries(receipts)) {
    const kind = keyedKind(key, receipt.id),
      entry = records.get(key)?.entry,
      links = kind && (value[kind.field] ??= {}),
      link = links?.[receipt.id];
    if (!kind || link?.fileId !== receipt.fileId || !entry || entry.id !== receipt.fileId) continue;
    links![receipt.id] = {...link, path: entry.path} as never;
    acknowledged.push({key, kind, id: receipt.id});
  }
  if (!same(value, manifest)) {
    const text = JSON.stringify(value);
    parseManifest(text);
    await s.write(libraryPath, text, s.state.library?.rev ?? null);
  }
  for (const {key, kind, id} of acknowledged) {
    const link = kind.links(value)[id],
      known = kind.links(s.state.manifest);
    if (known[id]?.fileId === link.fileId) known[id] = link;
    kind.reservations(s.state)[id] = kind.plan.reserve(link);
    delete receipts[key];
  }
  await s.save();
}
async function settlePublication(s: SyncSession, work: () => Promise<void>) {
  if (s.files.withMoveReceipt) await s.files.withMoveReceipt(work);
  else await work();
}
export async function executePublication(
  s: SyncSession,
  choices: PublicationChoice[],
  retryConflicts = false,
  confirmedMoves = new Set<string>(),
): Promise<PublicationResult> {
  s.manualRecovery = true;
  await s.start();
  s.publicationMoves = confirmedMoves;
  let verified = false,
    acquired = false,
    conflict = false,
    failure: unknown;
  // The choices by the kind's key for the item's cloud ID. A choice without a kind is a song's.
  const desired = () =>
    new Map(
      choices.map(choice => {
        const kind = namedKind(choice.field)!,
          id = s.identities.wireId(kind.field, choice.id);
        return [kind.itemKey(id), {kind, id, published: choice.published}];
      }),
    );
  try {
    const preliminary = await readPublicationInventory(s);
    verified = true;
    const needsFirstUpload = [...desired()].some(
      ([key, {kind, id, published}]) =>
        published &&
        preliminary.records.get(key)?.local &&
        !kind.links(preliminary.manifest)[id] &&
        !kind.links(s.state.manifest)[id]?.fileId &&
        !preliminary.manifest[kind.deletedField]?.[id],
    );
    if (needsFirstUpload && !s.snapshot.journal.recoveryRequired && !s.state.namespaceJob) {
      // The ordinary, already authorized outbox prepares the initial Private
      // file and sidecar. Publication never creates a replacement in Shared.
      await run(s, false);
      s.manualRecovery = true;
      await s.start();
    }
    await s.fence.acquire();
    acquired = true;
    await readPublicationInventory(s, true);
    await s.namespace.recover();
    const {records, roots, find} = publicationCatalog(s.snapshot);
    const targets = new Set<string>();
    const moves: MoveEntry[] = [];
    for (const [key, {kind, id, published}] of desired()) {
      const item = records.get(key),
        entry = item?.entry,
        link = item?.link;
      if (!entry?.id || !entry.rev || !link) continue;
      const location = kind.locate(entry.path)!;
      const area = published ? 'Shared' : 'Private';
      if (location.area === area) {
        if (link.path !== entry.path)
          (s.state.movedPublications ??= {})[key] = {...link, path: entry.path} as SongLink | SetlistLink;
        continue;
      }
      const root = roots.get(link.songbookId)!;
      const parent = find(`${root.path}/${area}`);
      if (!parent?.folder || !parent.id) continue;
      if (
        Object.values(s.state.uploads ?? {}).some(
          job => job.field === kind.field && job.songId === id && job.kind === 'content' && job.status === 'committing',
        )
      )
        continue;
      // A local change to the file not yet uploaded is moved only when the file in Dropbox has it, or is
      // as the base. Only the file counts, not what only songs have beside it: a file whose text is the
      // base's is unchanged, and otherwise the kind compares its content.
      const basis = kind.bases(s.state)[id] as never,
        local = item.local;
      const changed = (base: never) =>
        kind.plan.text(s, local!) !== kind.plan.baseText(base, id) && !kind.plan.unchanged(s, local!, link, base);
      if (local && (!basis || (changed(basis) && entry.rev !== kind.plan.rev(basis)))) {
        let current: FileValue | null;
        try {
          current = await s.read(entry.id);
        } catch (error) {
          if (error instanceof SkippedFile) {
            conflict = true;
            continue;
          }
          throw error;
        }
        if (
          current?.id !== entry.id ||
          current.rev !== entry.rev ||
          (current.text !== kind.plan.text(s, local) && (!basis || current.text !== kind.plan.baseText(basis, id)))
        ) {
          conflict = true;
          continue;
        }
      }
      const base = `${parent.path}/${location.name}`;
      let target = base,
        number = 1;
      while (targets.has(pathKey(target)) || find(target)) target = numberedPath(base, ++number);
      targets.add(pathKey(target));
      moves.push({
        key: `publication:${key}`,
        from: entry.id,
        fileId: entry.id,
        to: target,
        toReference: `${parent.id}/${target.split('/').at(-1)}`,
        link: {...link, path: target} as MoveEntry['link'],
        publication: {sourcePath: entry.path, rev: entry.rev},
      });
    }
    if (moves.length) await s.namespace.move(moves);
    await savePublicationMoves(s);
    await s.save();
  } catch (error) {
    failure = error;
    const pending = s.state.namespaceJob;
    if (
      acquired &&
      failureInfo(error).code === failureCodes.network &&
      pending?.submitted &&
      pending.kind === 'move' &&
      pending.entries.every(entry => (entry as MoveEntry).publication)
    ) {
      // The reply can be lost while metadata is still reachable. Only check
      // the submitted operation. Never re-send the choices after this failure.
      try {
        await s.namespace.recover();
        failure = undefined;
      } catch (cause) {
        failure = cause;
      }
    }
    // A terminated partial batch can have receipts from earlier chunks. If
    // Dropbox is unreachable their journal remains under the shared fence.
    if (
      acquired &&
      (!(failure instanceof DeferredSync) || failure instanceof PublicationInProgress) &&
      failureInfo(failure).code !== failureCodes.network
    ) {
      try {
        await settlePublication(s, () => savePublicationMoves(s));
      } catch (cause) {
        failure ??= cause;
      }
    }
    try {
      await s.save();
    } catch {
      /* Do not acknowledge a newer local s.generation. */
    }
  } finally {
    s.publicationMoves = undefined;
    if (acquired && !s.state.placement && !hasUnconfirmedNamespaceChanges(s)) {
      try {
        await s.fence.release();
      } catch (error) {
        failure ??= error;
      }
    }
  }
  if (retryConflicts && failure instanceof RetrySync) throw failure;
  const {records} = publicationCatalog(s.snapshot);
  const completed = verified
    ? choices.flatMap(choice => {
        const kind = namedKind(choice.field)!,
          entry = records.get(kind.itemKey(s.identities.wireId(kind.field, choice.id)))?.entry;
        return entry && (kind.locate(entry.path)?.area === 'Shared') === choice.published
          ? [kind.itemKey(choice.id)]
          : [];
      })
    : [];
  const pending = s.state.namespaceJob;
  if (pending?.kind === 'move' && pending.reply && 'entries' in pending.reply) {
    pending.reply.entries.forEach((result, i) => {
      const entry = pending.entries[i] as MoveEntry,
        kind = entry && kindAt(entry.to);
      if (
        entry?.publication &&
        entry.link &&
        kind &&
        'value' in result &&
        result.value.id === entry.fileId &&
        pathKey(result.value.path) === pathKey(entry.to)
      ) {
        confirmedMoves.add(kind.itemKey(s.identities.localId(kind.field, entry.link.id)));
      }
    });
  }
  const unavailable =
    (failure instanceof DeferredSync && failure.reason === 'connection') ||
    [failureCodes.network, failureCodes.authentication, failureCodes.permission].some(
      code => code === failureInfo(failure).code,
    );
  const field = choicesField(choices);
  const message = failure
    ? publicationError(failure, field)
    : conflict
      ? publicationMessage(field, 'conflict')
      : completed.length !== choices.length
        ? publicationMessage(field, 'incomplete')
        : undefined;
  return {
    view: publicationView(s.snapshot, s.identities),
    completed,
    moved: completed.filter(id => confirmedMoves.has(id)),
    message,
    unavailable,
  };
}
export async function withSharedFolder(
  s: SyncSession,
  localBookId: string,
  link: (folder: {id: string; path: string}, verifyTarget: () => Promise<void>) => Promise<string>,
) {
  s.manualRecovery = true;
  await s.start();
  if (s.state.placement || hasUnconfirmedNamespaceChanges(s)) {
    throw new SyncFailure(
      {code: failureCodes.changed, stage: 'publication.shared-folder'},
      'Fullfør den ventende Dropbox-flyttingen før du kopierer delingslenken.',
    );
  }
  let completed = false;
  try {
    // Hold the same account-wide fence as book moves through link lookup and
    // creation. A stable folder ID can otherwise follow a book into Deleted.
    await s.fence.acquire();
    const catalog = await readPublicationInventory(s, true);
    const bookId = s.identities.wireId('books', localBookId);
    const root = catalog.roots.get(bookId);
    const shared = root && catalog.find(`${root.path}/Shared`);
    if (!shared?.folder || !shared.id) {
      throw new SyncFailure(
        {code: failureCodes.missingFolder, stage: 'publication.shared-folder'},
        'Sangboken må synkroniseres før den kan få en delingslenke.',
      );
    }
    const target = {id: shared.id, path: shared.path};
    // Creating the link changes something in Dropbox, so the control comes right before it, as in a sync (#269).
    const verifyTarget = async () => {
      await s.control();
      const actual = await s.rawFiles.locateFolder(target.id);
      await s.check();
      if (actual?.id !== target.id || pathKey(actual.path) !== pathKey(target.path)) {
        throw new SyncFailure(
          {code: failureCodes.changed, stage: 'publication.shared-folder'},
          'Sangbokens delingsmappe har flyttet seg. Kontroller sangboken og prøv igjen.',
        );
      }
    };
    const url = await link(target, verifyTarget);
    await verifyTarget();
    completed = true;
    return url;
  } finally {
    try {
      await s.fence.release();
    } catch (error) {
      // eslint-disable-next-line no-unsafe-finally -- a failed release after a completed publication must reach the caller
      if (completed) throw error;
    }
  }
}
