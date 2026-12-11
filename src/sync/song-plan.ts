import {parseChordPro} from '../domain/chordpro.ts';
import {reconcilePersonal} from '../domain/annotations.ts';
import type {Song, SongPersonal} from '../core/song.ts';
import {direction, hash, parsePersonal, personalData, same, type Choice} from './model.ts';
import type {FileValue, PersonalFile, SongLink, UploadIntent} from '../core/sync-model.ts';
import {
  withConflicts,
  type Conflict,
  type SongConflict,
  type SongDecision,
  type Manifest,
  type SyncState,
} from './state.ts';
import {failureCodes, SyncFailure, RetrySync} from '../core/failure.ts';
import {pathKey} from './remote.ts';
import {checkSize, SkippedFile, textBytes} from '../core/limits.ts';
import type {FileDecision, FileKind, FileLink, FilePlan, PlanContext, PlanHooks} from './kinds.ts';
import {originalFilename} from './filenames.ts';
import type {SyncSession} from './session.ts';
import {personalOf} from './local-work.ts';
import {bookPath, personalPath} from '../core/paths.ts';
import {answered} from './shared-imports.ts';
function fromRemote(link: SongLink, text: string): Song {
  const parsed = parseChordPro(text, link.origin.filename.replace(/\.[^.]+$/, ''));
  return {
    id: link.id,
    songbookId: link.songbookId,
    origin: link.origin,
    original: text,
    title: parsed.title,
    key: parsed.key,
  };
}
function project(personal: SongPersonal, source: Song, target: Song) {
  return personalData(source.original === target.original ? personal : reconcilePersonal(source, target, personal));
}
async function personalFile(
  s: SyncSession,
  link: SongLink,
  content: FileValue,
  fresh: boolean,
): Promise<{file: PersonalFile; value: FileValue | null; original: string}> {
  const value = await s.read(personalPath(link.id));
  if (!value) {
    if (!fresh)
      throw new SyncFailure(
        {code: failureCodes.personal, stage: 'sync.personal'},
        'Personfilen for en kjent sang mangler.',
      );
    return {
      value: null,
      original: content.text,
      file: {
        version: 1,
        songId: link.id,
        original: {rev: content.rev, hash: await hash(content.text)},
        data: {songId: link.id, version: 3, chorus: {}},
      },
    };
  }
  const file = parsePersonal(value.text, link.id);
  let original = content.text;
  if ((await hash(content.text)) !== file.original.hash) {
    const previous = await s.read(`rev:${file.original.rev}`);
    if (!previous || (await hash(previous.text)) !== file.original.hash)
      throw new SyncFailure(
        {code: failureCodes.original, stage: 'sync.original'},
        'Persondataenes originalgrunnlag er utilgjengelig.',
      );
    original = previous.text;
  }
  return {value, file, original};
}
/**
 * Planen for én fil, for alle filtyper (#176): innholdet her, i Dropbox og grunnlaget avgjør hvert lag
 * med `direction`. Et valg i konfliktdialogen lagres før noe skrives, og gjelder bare versjonene
 * dialogen viste (#134). En fil som ikke kan leses som filtypen, hoppes over som en fil som er for stor.
 * Svarer false når filen er i konflikt.
 */
export async function prepareFile(
  s: SyncSession,
  kind: FileKind,
  link: FileLink,
  remoteKnown: boolean,
  manual: boolean,
  resolution?: FileDecision,
): Promise<FilePlan | false> {
  const local = kind.items(s.snapshot).find(item => item.id === link.id) as PlanContext['local'],
    basis = kind.bases(s.state)[link.id];
  // The choice is stored before anything is read or written, so it survives an interruption (#134).
  if (resolution) {
    s.state.decisions[`${link.id}:${resolution.conflict.kind}`] = resolution;
    await s.save();
  }
  // A readable path without a confirmed ID may belong to another importer.
  // Only the durable creation journal can acknowledge a new physical file.
  // A file read when it was found in this run is not read again (#176).
  const found = link.fileId ? s.found.get(link.fileId) : undefined;
  if (found) s.found.delete(link.fileId!);
  const content = !link.fileId && local && !remoteKnown ? null : (found ?? (await s.read(link.fileId ?? link.path)));
  if (!content && (remoteKnown || !local)) throw new RetrySync();
  const read = content && (await kind.plan.read(s, link, content, !remoteKnown));
  if (content && !read) throw new SkippedFile();
  // Synkroniser takes the linked file in as the file of an item here that has none yet, also while
  // the item waits in a conflict (#147).
  const reservations = kind.reservations(s.state);
  if (manual && content && local && !reservations[link.id]) {
    reservations[link.id] = kind.plan.reserve({...link, path: content.path, fileId: content.id});
    await s.save();
  }
  const context: PlanContext = {link, local, content, read: read || null, basis, layers: []};
  context.layers = kind.plan.layers(s, context);
  const shows = (conflict: FileDecision['conflict']) => kind.plan.shows(conflict, context);
  if (resolution && (!content || !shows(resolution.conflict))) {
    // A dialog choice belongs to the displayed snapshots, never to a later revision.
    for (const key of kind.decisions(link.id)) delete s.state.decisions[key];
  }
  let choices = context.layers.map(layer => direction(layer.local, layer.remote, layer.base, manual));
  // Each layer's key holds only choices for that layer of this kind.
  const decisions = context.layers.map(layer => {
    const decision = s.state.decisions[`${link.id}:${layer.name}`] as FileDecision | undefined;
    if (!decision || shows(decision.conflict)) return decision;
    delete s.state.decisions[`${link.id}:${decision.conflict.kind}`];
    return undefined;
  });
  choices = choices.map((choice, i) => {
    const decision = decisions[i];
    return decision ? (decision.choice === 'local' ? 'upload' : 'download') : choice;
  });
  // An imported song or a received setlist belongs to the import: its content is never uploaded from
  // here, also after a choice in the conflict dialog. The import's version stands (#101 F14, #128 F08).
  if (local && !kind.own(local) && (choices[0] === 'upload' || choices[0] === 'conflict')) {
    if (!context.read) throw new SkippedFile();
    choices[0] = manual ? 'download' : 'remote';
  }
  const previous = s.state.conflicts.filter(conflict => kind.conflict(conflict) === link.id);
  s.state.conflicts = s.state.conflicts.filter(conflict => kind.conflict(conflict) !== link.id);
  // A post showing the same versions as before stays as it is.
  const unchanged = (post: Conflict) =>
    previous.find(old => same({...old, generation: 0}, {...post, generation: 0})) ?? post;
  const conflicts = context.layers.flatMap((layer, i) => {
    const post = choices[i] === 'conflict' && kind.plan.post(s, layer.name, context);
    return post ? [unchanged(post)] : [];
  });
  if (conflicts.length) {
    s.state.conflicts = withConflicts(s.state.conflicts, conflicts);
    await s.save();
  }
  // A content choice must not silently dispose of a separate personal conflict.
  if (choices.includes('conflict')) return false;
  const waitingRemote = choices.includes('remote');
  if (waitingRemote) s.state.awaitingDownload = true;
  const own = await kind.plan.choose(s, {
    ...context,
    choices,
    decisions,
    chosen: choices[0] === 'download' || !local ? context.read!.remote : local,
  });
  checkSize(textBytes(kind.plan.text(s, own.chosen)));
  const contentIntent: UploadIntent | undefined =
    choices[0] === 'upload'
      ? {
          key: kind.jobKey('content', link.id),
          field: kind.field,
          songId: link.id,
          kind: 'content',
          path: content?.path ?? link.path,
          text: kind.plan.text(s, own.chosen),
          rev: content?.rev ?? null,
          ...(content ? {fileId: content.id} : {}),
          link: {...link},
          base: own.base as UploadIntent['base'],
        }
      : undefined;
  return {
    ...own,
    link,
    local,
    basis,
    content,
    read: context.read,
    choices,
    waitingRemote,
    apply: manual || decisions.some(Boolean),
    contentIntent,
  };
}

/** Lagrer filen planen er ferdig med som filtypens fil. Svarer med det sanger laster opp etterpå. */
export async function finishFile(s: SyncSession, kind: FileKind, plan: FilePlan) {
  const {link, content} = plan;
  if (!content)
    throw new SyncFailure(
      {code: failureCodes.missingFile, stage: 'sync.file'},
      'Ingen sangfilversjon er tilgjengelig.',
    );
  link.path = content.path;
  link.fileId = content.id;
  kind.reservations(s.state)[link.id] = kind.plan.reserve(link);
  await s.save();
  const finished: FilePlan = {...plan, content, intents: []};
  return {...finished, ...(await kind.plan.finish?.(s, finished))} as FilePlan & {intents: UploadIntent[]};
}

/** Sangens tillegg i planen (F1 c): personfilen, originalen og valget «kopi». */
export const songPlan: PlanHooks = {
  async read(s, link, content, fresh) {
    return {
      remote: fromRemote(link as SongLink, content.text),
      person: await personalFile(s, link as SongLink, content, fresh),
    };
  },
  layers(s, {local, content, read, basis}) {
    const base = basis as SongBase | undefined,
      person = read?.person as Person | undefined;
    return [
      {name: 'content', local: local?.original, remote: content?.text, base: base?.original},
      {
        name: 'personal',
        local: local && personalOf(s.snapshot, local.id),
        // A newly discovered file has no sidecar yet; establish its default remote
        // layer so the existing conflict dialog can reference a concrete revision.
        remote: person?.value ? personalData(person.file.data) : undefined,
        base: base?.personalRev ? base.personal.data : undefined,
      },
    ];
  },
  shows(conflict, {local, content, read, layers}) {
    const shown = conflict as SongConflict;
    return (
      shown.contentRev === content?.rev &&
      shown.personalRev === (read?.person as Person | undefined)?.value?.rev &&
      same(shown.local, local) &&
      same(shown.localPersonal, layers[1].local)
    );
  },
  post(s, kind, {link, local, content, read, layers}) {
    const person = read?.person as Person | undefined;
    if (!local || !read || !content || !person?.value) return undefined;
    return {
      songId: link.id,
      kind: kind as SongConflict['kind'],
      title: local.title as string,
      local: local as unknown as Song,
      localPersonal: layers[1].local as SongPersonal,
      remote: read.remote as Song,
      remotePersonal: layers[1].remote as SongPersonal,
      remotePersonalOriginal: person.original,
      contentRev: content.rev,
      personalRev: person.value.rev,
      personalFile: person.file,
      generation: s.generation,
    };
  },
  async choose(s, {link, local, content, read, choices, decisions, chosen, layers}) {
    const song = local as unknown as Song | undefined,
      songLink = link as SongLink,
      person = read?.person as Person | undefined,
      [contentChoice, personChoice] = choices,
      remoteSong = read?.remote as Song | undefined;
    // An imported song's origin comes from the library: an import can take over a kept song (#107).
    const chosenSong: Song =
      chosen !== local
        ? (chosen as Song)
        : {
            ...song!,
            songbookId: link.songbookId,
            ...(songLink.origin.kind === 'external' ? {origin: songLink.origin} : {}),
          };
    const localPersonal = layers[1].local as SongPersonal | undefined;
    const chosenPersonal =
      personChoice === 'download' || !song
        ? project(personalData(person!.file.data), {...remoteSong!, original: person!.original}, chosenSong)
        : project(localPersonal!, song, chosenSong);
    if ((decisions[0] as SongDecision | undefined)?.choice === 'copy') {
      const copyId = s.state.reservations[`copy:${link.id}`]?.id ?? crypto.randomUUID();
      if (!s.snapshot.songs.some(other => other.id === copyId) && !s.removedIds.has(copyId)) {
        const copy: Song = {...song!, id: copyId, origin: {...song!.origin, kind: 'local'}};
        const copied = structuredClone(localPersonal!);
        copied.songId = copyId;
        for (const annotation of Object.values(copied.annotations ?? {})) annotation.anchor.songId = copyId;
        s.state.reservations[`copy:${link.id}`] = {
          id: copyId,
          songbookId: copy.songbookId,
          origin: copy.origin,
          path: '',
        };
        await s.save({songs: [copy], personal: [copied]});
        s.snapshot.songs.push(copy);
        s.snapshot.personal.push(copied);
      }
    }
    const personal: PersonalFile = {
      version: 1,
      songId: link.id,
      original: {rev: content?.rev ?? '', hash: await hash(chosenSong.original)},
      data: chosenPersonal,
    };
    return {
      chosen: chosenSong,
      chosenSong,
      chosenPersonal,
      contentChoice,
      personChoice,
      person: person ?? null,
      base: {original: chosenSong.original, personal},
    };
  },
  text: (_, item) => (item as Song).original,
  reserve: link => ({...link}) as never,
  finish: (s, plan) => finishContent(s, plan as SongPlan),
  store(state, plan, results) {
    const {link, chosenSong, nextPerson, contentChoice, personChoice, referenceRev} = plan as SongPlan & Finished;
    const base = plan.basis as SongBase | undefined,
      result = results.get(`personal:${link.id}`),
      savedPerson: FileValue | null =
        (plan.savedPerson as FileValue | null) ?? (result && 'value' in result ? result.value : null);
    if (!savedPerson) return false;
    state.bases[link.id] = {
      original: contentChoice === 'remote' ? base!.original : chosenSong.original,
      personal: personChoice === 'remote' ? base!.personal : nextPerson,
      contentRev: referenceRev,
      personalRev: personChoice === 'remote' ? base!.personalRev : savedPerson.rev,
    };
    if (state.reservations[link.id]?.originalFile) link.originalFile = state.reservations[link.id].originalFile;
    return true;
  },
  uploaded(state, job, value) {
    const old = state.bases[job.songId];
    state.bases[job.songId] = {
      original: job.text,
      contentRev: value.rev,
      personal: old?.personal ?? job.base!.personal,
      personalRev: old?.personalRev ?? '',
    };
  },
  saved: plan => ({personal: [plan.chosenPersonal as SongPersonal]}),
  unchanged(s, item, link, base: SongBase) {
    const song = item as Song,
      songLink = link as SongLink;
    return (
      base.personal.original.rev === base.contentRev &&
      song.original === base.original &&
      same(personalOf(s.snapshot, song.id), base.personal.data) &&
      same(song.origin, songLink.origin) &&
      !(originalFilename(song) && !songLink.originalFile && !s.state.originals?.[song.id])
    );
  },
  rev: (base: SongBase) => base.contentRev,
  stored: (base: SongBase) => Boolean(base.personalRev),
  baseText: (base: SongBase) => base.original,
  settled: (s, link, base: SongBase) => s.index.unchangedFile(undefined, base.personalRev, personalPath(link.id)),
  personal: true,
};
type Person = Awaited<ReturnType<typeof personalFile>>;
type SongBase = SyncState['bases'][string];
type SongPlan = FilePlan & {
  link: SongLink;
  local: Song | undefined;
  chosenSong: Song;
  chosenPersonal: SongPersonal;
  contentChoice: Choice;
  personChoice: Choice;
  person: Person | null;
};
type Finished = Awaited<ReturnType<typeof finishContent>>;
/** Sangens persondata og original etter at filen er lagret (F1 c). */
async function finishContent(s: SyncSession, plan: SongPlan) {
  const {link, chosenSong, chosenPersonal, contentChoice, personChoice, person, local} = plan;
  const content = plan.content!,
    basis = plan.basis as SongBase | undefined;
  const referenceRev = contentChoice === 'remote' ? basis!.contentRev : content.rev;
  const nextPerson: PersonalFile = {
    version: 1,
    songId: link.id,
    original: {rev: referenceRev, hash: await hash(chosenSong.original)},
    data: chosenPersonal,
  };
  const savedPerson =
    personChoice === 'remote' ? person!.value! : person?.value && same(nextPerson, person.file) ? person.value : null;
  const intents: UploadIntent[] = [];
  if (!savedPerson)
    intents.push({
      key: `personal:${link.id}`,
      field: 'songs',
      songId: link.id,
      kind: 'personal',
      path: personalPath(link.id),
      text: JSON.stringify(nextPerson),
      rev: person?.value?.rev ?? null,
      ...(person?.value ? {fileId: person.value.id} : {}),
      base: {original: chosenSong.original, personal: nextPerson},
    });
  const sourceName = local && originalFilename(local);
  if (link.originalFile) {
    (s.state.originals ??= {})[link.id] = true;
    await s.uploads.discardOriginal(link.id);
  }
  if (
    local &&
    sourceName &&
    !link.originalFile &&
    !s.state.originals?.[link.id] &&
    !s.uploads.originalPending(link.id)
  ) {
    // Old generated copies are identified from their deterministic metadata
    // name; adopting their ID does not rename or rewrite the user's file.
    const stem =
      local.origin.filename
        .replace(/\.[^.]+$/, '')
        .replace(/[\\/<>:"|?*\u0000-\u001f]/g, '_')
        .slice(0, 100) || 'Sang';
    const oldLeaf = `${stem}--${await hash(link.id)}.${local.origin.filename.split('.').at(-1)}`;
    const legacy = Object.values(s.state.remote?.entries ?? {}).filter(
      entry =>
        !entry.folder &&
        /\/Originals\//i.test(entry.path) &&
        pathKey(entry.path.split('/').at(-1)!) === pathKey(oldLeaf),
    );
    if (legacy.length === 1 && legacy[0].id) {
      link.originalFile = {fileId: legacy[0].id, path: legacy[0].path};
      s.state.reservations[link.id] = {...link};
      (s.state.originals ??= {})[link.id] = true;
    }
  }
  if (
    local &&
    sourceName &&
    !link.originalFile &&
    !s.state.originals?.[link.id] &&
    !s.uploads.originalPending(link.id)
  ) {
    const prefix = `${s.state.folders[link.songbookId].path}/Originals/`,
      prior = s.state.uploads?.[`original:${link.id}`]?.path;
    const path = prior && pathKey(prior).startsWith(pathKey(prefix)) ? prior : prefix + sourceName;
    intents.push({
      key: `original:${link.id}`,
      field: 'songs',
      songId: link.id,
      kind: 'original',
      path,
      text: local.source ?? local.original,
      rev: null,
      link: {...link},
      base: {original: chosenSong.original, personal: nextPerson},
    });
  }
  for (const intent of intents) checkSize(textBytes(intent.text));
  return {referenceRev, nextPerson, savedPerson, intents};
}
/** Mappen til sangboken koblingen peker på, slik enheten kjenner den. */
const bookFolder = (s: SyncSession, link: FileLink, books: Manifest['books']) =>
  s.state.folders[link.songbookId]?.path ?? bookPath(books[link.songbookId].name);
/**
 * Mappen filen skal ligge direkte i, for alle filtyper: filen beholder området innenfor samme sangbok,
 * ellers havner den i bokens Private.
 */
export function destination(s: SyncSession, kind: FileKind, link: FileLink, books: Manifest['books']) {
  const parent = bookFolder(s, link, books);
  const currentPath = s.index.find(link.fileId ?? link.path)?.path ?? link.path,
    current = kind.locate(currentPath);
  // An imported copy stays where the import placed it; only the import moves it. A file whose import no
  // longer exists follows its songbook, with the same path in the book's Import folder (#183).
  if (current?.area === 'Import') {
    const folder = currentPath.slice(0, currentPath.lastIndexOf('/'));
    return answered(s, link) || pathKey(current.bookPath) === pathKey(parent)
      ? folder
      : parent + folder.slice(current.bookPath.length);
  }
  // Only confirmed book transfers change Shared to Private. File edits within
  // the same book stay where Dropbox currently has the file.
  const area = current && pathKey(current.bookPath) === pathKey(parent) ? current.area : 'Private';
  return `${parent}/${area}`;
}
