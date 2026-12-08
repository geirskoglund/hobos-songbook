import type {Setlist} from '../domain/setlist.ts';
import type {FileValue, MoveEntry, RemoteEntry, SetlistLink, UploadResult} from '../core/sync-model.ts';
import {failureCodes, SyncFailure} from '../core/failure.ts';
import {same, songLocation, storedTarget, validId} from './model.ts';
import {pathKey} from './remote.ts';
import {filePlacement} from './removals.ts';
import {numberedPath, setlistFilename} from './filenames.ts';
import type {Manifest, SetlistConflict, SetlistContent, SyncState} from './state.ts';
import type {SyncSession} from './session.ts';
import {fileKinds, setlistDecision, type FilePlan, type PlanHooks} from './kinds.ts';
import {bookFolder} from './song-plan.ts';

/**
 * Setlister i sangbokens Private-mappe, ført som sanger. Hver setliste er én fil, `<navn>.setlist`,
 * med sin egen ID og sangene referert med sky-ID. Filnavnet settes når filen lages; navnet inne i
 * filen gjelder. Koblingen (setliste, sangbok, fil) og slettemerket står i biblioteket, filen i
 * setlistens reservasjon og grunnlaget i setlistens grunnlag på enheten, etter sky-ID som for sanger.
 *
 * Opplasting (#165): med filens versjonsmerke, så en fil som er endret i Dropbox, aldri overskrives.
 * Første opplasting skrives direkte, fordi filen bærer setlistens ID.
 * Henting (#166), bare ved Synkroniser: koblingen sier hvilken fil som er hvilken setliste, og
 * innholdet sammenlignes som for sanger. En kopi av en fil blir en egen setliste. Endret begge steder
 * gir en konflikt som løses i konfliktdialogen med Lokal versjon eller Dropbox (#134).
 * Plassering (#172), som for sanger: en fil som er borte eller tatt ut av appen, gir slettemerke, og
 * Synkroniser fjerner setlisten, også når den er endret på enheten. Bokvalget følger filen.
 * Sletting (#167, #170): en slettet setliste får slettemerke i biblioteket, og filen flyttes til
 * sangbokens Deleted, også når den er endret et annet sted.
 * Sangbok som slettes (#168, #169, #173): koblingen får gjeldende målbok, sangenes flytter flytter
 * filen, og bokmappen arkiveres når ingen kobling peker på boken. Uten målbok venter setlisten på
 * svaret på spørsmålet om innhold i en slettet sangbok. Andre enheter følger koblingen ved
 * Synkroniser.
 */

interface SetlistFile {
  version: 1;
  id: string;
  name: string;
  createdAt: number;
  items: Setlist['items'];
}

/** Setlistens fil og grunnlag slik setlistekoden leser dem: reservasjonen og grunnlaget sammen. */
interface SetlistRecord {
  path: string;
  fileId?: string;
  rev?: string;
  /** Sist opplastede innhold. */
  base?: SetlistContent;
}

/** Postene for setlistene med reservasjon, etter sky-ID. */
function setlistRecords(state: SyncState): Record<string, SetlistRecord> {
  const bases = state.setlistBases ?? {};
  return Object.fromEntries(
    Object.entries(state.setlistReservations ?? {}).map(([id, {path, fileId}]) => {
      const {rev, content} = bases[id] ?? {};
      return [id, {path, ...(fileId ? {fileId} : {}), ...(rev ? {rev} : {}), ...(content ? {base: content} : {})}];
    }),
  );
}

/** Lagrer posten som reservasjon og grunnlag. */
function putRecord(state: SyncState, id: string, {path, fileId, rev, base}: SetlistRecord) {
  (state.setlistReservations ??= {})[id] = {id, path, ...(fileId ? {fileId} : {})};
  if (rev || base) (state.setlistBases ??= {})[id] = {...(rev ? {rev} : {}), ...(base ? {content: base} : {})};
  else delete state.setlistBases?.[id];
}

function dropRecord(state: SyncState, id: string) {
  delete state.setlistReservations?.[id];
  delete state.setlistBases?.[id];
}

/** Innholdet som avgjør om setlisten er endret. Tittel og toneart er bare enhetens egen kopi. */
function setlistContent(setlist: Pick<Setlist, 'name' | 'createdAt' | 'songbookId' | 'items'>): SetlistContent {
  return {
    name: setlist.name,
    createdAt: setlist.createdAt,
    songbookId: setlist.songbookId,
    items: setlist.items.map(item =>
      item.type === 'song'
        ? {id: item.id, type: 'song', songId: item.songId}
        : item.type === 'pause'
          ? {id: item.id, type: 'pause', minutes: item.minutes}
          : {id: item.id, type: 'reminder', text: item.text},
    ),
  };
}

const fileText = (setlist: Setlist) =>
  JSON.stringify({
    version: 1,
    id: setlist.id,
    name: setlist.name,
    createdAt: setlist.createdAt,
    items: setlist.items,
  } satisfies SetlistFile);

const isText = (value: unknown): value is string => typeof value === 'string';
/** Elementet slik det står i filen, eller undefined når det ikke er et gyldig element. */
function readItem(value: unknown): Setlist['items'][number] | undefined {
  const item = value as Record<string, unknown> | null;
  if (!item || !isText(item.id)) return undefined;
  if (item.type === 'song' && isText(item.songId))
    return {
      id: item.id,
      type: 'song',
      songId: item.songId,
      title: isText(item.title) ? item.title : '',
      key: isText(item.key) ? item.key : null,
    };
  if (item.type === 'pause' && (item.minutes === null || typeof item.minutes === 'number'))
    return {id: item.id, type: 'pause', minutes: item.minutes};
  if (item.type === 'reminder' && isText(item.text)) return {id: item.id, type: 'reminder', text: item.text};
  return undefined;
}

/** Setlisten i en fil, eller undefined når filen ikke er en gyldig setlistefil. */
function readFile(text: string): SetlistFile | undefined {
  try {
    const value = JSON.parse(text) as Partial<SetlistFile>;
    if (value?.version !== 1 || !isText(value.id) || !isText(value.name) || !Array.isArray(value.items))
      return undefined;
    const items = value.items.map(readItem);
    if (items.some(item => !item)) return undefined;
    return {
      version: 1,
      id: value.id,
      name: value.name,
      createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
      items: items as Setlist['items'],
    };
  } catch {
    return undefined;
  }
}

/** Setlister som skal lastes opp, og slettede setlister som har en fil i Dropbox. */
export function setlistsChanged(s: SyncSession) {
  const local = new Set(s.snapshot.setlists.map(setlist => setlist.id)),
    records = setlistRecords(s.state);
  return (
    Object.keys(records).some(id => !local.has(id)) ||
    s.snapshot.setlists.some(
      setlist =>
        !s.state.manifest.books[setlist.songbookId]?.deleted &&
        !s.state.manifest.deletedSetlists?.[setlist.id] &&
        (!records[setlist.id]?.fileId || !same(records[setlist.id].base, setlistContent(setlist))),
    )
  );
}

/**
 * Skriver filen og svarer med resultatet, eller null når Dropbox avviser skrivingen fordi filen
 * finnes eller er endret. Andre feil stopper kjøringen.
 */
async function attempt(s: SyncSession, path: string, text: string, rev: string | null) {
  await s.check();
  let value: FileValue;
  try {
    value = await s.files.write(path, text, rev);
  } catch (error) {
    if (error instanceof SyncFailure && error.info.code === failureCodes.changed) return null;
    throw error;
  }
  await s.check();
  return value;
}

/** Mappen nye setlistefiler i sangboken legges i, slik den heter i Dropbox nå. */
function privateFolder(s: SyncSession, merged: Manifest, bookId: string) {
  const book = merged.books[bookId];
  if (!book || book.deleted || !book.folderId) return undefined;
  const folder = s.index.find(book.folderId);
  return folder?.folder ? `${folder.path}/Private` : undefined;
}

const parent = (path: string) => path.slice(0, path.lastIndexOf('/'));

/**
 * Fjerner setlistens konflikt fra sangenes konfliktliste, og et lagret valg for den (#134), som for
 * sanger. Sangkonfliktene står.
 */
function dropConflict(s: SyncSession, id: string) {
  const changed = dropPost(s, id) || Boolean(s.state.decisions[setlistDecision(id)]);
  delete s.state.decisions[setlistDecision(id)];
  return changed;
}
/** Fjerner bare konfliktposten; planen beholder valget til det er utført. */
function dropPost(s: SyncSession, id: string) {
  const kept = s.state.conflicts.filter(conflict => conflict.kind !== 'setlist' || conflict.setlistId !== id);
  const changed = kept.length !== s.state.conflicts.length;
  s.state.conflicts = kept;
  return changed;
}

/**
 * Finner eller lager filen til en setliste som ikke har en ennå. Stien journalføres før skrivingen,
 * så et tapt svar gir samme sti neste gang. En fil som finnes og har samme setliste-ID, er vår og
 * tas i bruk; ellers prøves neste nummererte navn. Svarer med posten, eller undefined når
 * setlisten må vente.
 */
async function createFile(s: SyncSession, setlist: Setlist, folder: string): Promise<SetlistRecord | undefined> {
  const records = setlistRecords(s.state);
  const record = records[setlist.id];
  // A record without a file ID reserves its path.
  let reserved: string | undefined = record?.path;
  // A reservation in another folder is dropped while no file exists there.
  if (reserved && pathKey(parent(reserved)) !== pathKey(folder)) {
    if (s.index.find(reserved)) return undefined;
    reserved = undefined;
  }
  const taken = new Set(
    Object.entries(records)
      .filter(([id]) => id !== setlist.id)
      .map(([, record]) => pathKey(record.path)),
  );
  const first = `${folder}/${setlistFilename(setlist.name)}`,
    candidates = [...(reserved ? [reserved] : []), ...Array.from({length: 999}, (_, i) => numberedPath(first, i + 1))];
  const tried = new Set<string>();
  for (const path of candidates) {
    if (tried.has(pathKey(path)) || taken.has(pathKey(path))) continue;
    tried.add(pathKey(path));
    if (!s.index.find(path)) {
      putRecord(s.state, setlist.id, {path});
      await s.save();
      const value = await attempt(s, path, fileText(setlist), null);
      if (value) return {path: value.path, fileId: value.id, rev: value.rev, base: setlistContent(setlist)};
    }
    // The index may not know a file another device has just written.
    const existing = await s.step(() => (s.files.inspectFile ?? s.files.read)(path));
    if (!existing) continue;
    const file = readFile(existing.text);
    if (file?.id !== setlist.id) continue;
    // Our own earlier write, whose answer was lost. Its content is the base for the update.
    return {
      path: existing.path,
      fileId: existing.id,
      rev: existing.rev,
      base: setlistContent({...setlist, ...file, songbookId: setlist.songbookId}),
    };
  }
  return undefined;
}

/** Den aktive sangboken filen ligger i etter plasseringsregelen, når den ligger der. */
const activeIn = (place: ReturnType<typeof placement>) => (place.kind === 'active' ? place.book.id : undefined);

/**
 * Plasseringen av setlistefilen etter plasseringsregelen (#163), med sangbøkenes mapper slik de heter
 * i Dropbox nå. Mappen avgjør, ikke filnavnet.
 */
function placement(s: SyncSession, library: Manifest, path: string) {
  return filePlacement(`${parent(path)}/${setlistFilename('')}`, currentBooks(s, library));
}

/** Sangbøkene med mappene slik de heter i Dropbox nå. */
const currentBooks = (s: SyncSession, library: Manifest) =>
  Object.values(library.books).flatMap(book =>
    book.folderId ? [{...book, path: s.index.find(book.folderId)?.path ?? book.path}] : [],
  );

/**
 * Sangboken filen til et slettemerke ligger i, når appen skal flytte den til bokens Deleted: en
 * setlistefil direkte i Private i en sangbok, aktiv eller slettet, og en sangfil direkte i Private
 * eller Shared i en slettet sangbok, slettet med svaret på spørsmålet om innholdet (#170). En kopi i
 * Import flyttes aldri.
 */
function trashSource(s: SyncSession, library: Manifest, entry: RemoteEntry, song: boolean) {
  if (!song) {
    const place = placement(s, library, entry.path);
    return place.kind === 'active' || place.kind === 'deleted' ? place.book : undefined;
  }
  const place = filePlacement(entry.path, currentBooks(s, library));
  return place.kind === 'deleted' && songLocation(entry.path)?.area !== 'Import' ? place.book : undefined;
}

/** Filen ligger direkte i Private i en sangbok, aktiv eller slettet. */
const inPrivate = (s: SyncSession, library: Manifest, path: string) =>
  ['active', 'deleted'].includes(placement(s, library, path).kind);

/**
 * Setlister slettet på enheten (#167): setlisten får slettemerke i biblioteket før det skrives, med
 * filen og sangboken den var koblet til, og koblingen går ut. Filen flyttes til sangbokens Deleted
 * etter skrivingen (trashFiles). En setliste som aldri ble lastet opp, etterlater ingenting: en
 * reservert sti er setlistens fil bare når svaret på første opplasting gikk tapt. En fil biblioteket
 * har koblet til en annen setliste, er ikke denne setlistens og får ikke merket.
 */
export async function markDeletedSetlists(s: SyncSession, remote: Manifest) {
  if (!s.state.remote) return;
  const records = setlistRecords(s.state),
    local = new Set(s.snapshot.setlists.map(setlist => setlist.id));
  let changed = false;
  for (const [id, record] of Object.entries(records)) {
    if (local.has(id) || remote.deletedSetlists?.[id]) continue;
    if (!record.fileId) {
      const existing = await s.step(() => (s.files.inspectFile ?? s.files.read)(record.path));
      if (existing && readFile(existing.text)?.id === id && inPrivate(s, remote, existing.path)) {
        record.fileId = existing.id;
        record.rev = existing.rev;
        putRecord(s.state, id, record);
      } else {
        dropRecord(s.state, id);
        dropConflict(s, id);
        changed = true;
        continue;
      }
    }
    const fileId = record.fileId;
    if (Object.values(remote.setlists ?? {}).some(link => link.fileId === fileId && link.id !== id)) {
      dropRecord(s.state, id);
      dropConflict(s, id);
      changed = true;
      continue;
    }
    const place = placement(s, remote, record.path),
      link = remote.setlists?.[id] ?? s.state.manifest.setlists?.[id],
      songbookId =
        link?.songbookId ??
        (place.kind === 'active' || place.kind === 'deleted' ? place.book.id : record.base?.songbookId);
    (remote.deletedSetlists ??= {})[id] = {id, fileId, ...(songbookId ? {songbookId} : {})};
    if (remote.setlists) delete remote.setlists[id];
    changed = true;
  }
  if (changed) await s.save();
}

/** Filen ligger direkte i en sangboks Deleted-mappe. */
const trashed = (path: string) => /^\/Songbooks\/[^/]+\/Deleted\/[^/]+$/i.test(path);

/**
 * Kvitterer på slettemerket når filen er funnet i en sangboks Deleted (#167). Etter kvitteringen
 * flyttes filen aldri igjen: en fil brukeren legger tilbake for hånd, kommer tilbake som setliste.
 * Svarer om biblioteket er endret.
 */
export function confirmTrashed(s: SyncSession, library: Manifest) {
  let changed = false;
  for (const mark of fileKinds.flatMap(kind => Object.values(library[kind.deletedField] ?? {}))) {
    const entry = mark.fileId && !mark.trashed ? s.index.find(mark.fileId) : undefined;
    if (entry && !entry.folder && trashed(entry.path)) {
      mark.trashed = true;
      changed = true;
    }
  }
  return changed;
}

/**
 * Flytter filene med slettemerke til Deleted i sangboken filen ligger i (#167), gjennom køen med
 * Dropbox-ID og mål relativt til mappens ID; slettemerket godkjenner flyttingen. Gjelder filene
 * trashSource velger, også i en slettet sangbok før arkiveringen (#170), på hvilken som helst enhet, så en avbrutt sletting
 * fullføres av neste synk. Innholdet kontrolleres ikke (TV-4): slettingen vinner, og det som lå i
 * Dropbox, ligger i Deleted. Et navn som er tatt, gir ` (2)`, ` (3)` osv. Posten til en setliste
 * slettet her går når filen ikke lenger ligger i en sangboks Private. Svarer om biblioteket har fått
 * kvittering for en flytting.
 */
export async function trashFiles(s: SyncSession, merged: Manifest) {
  const moves: MoveEntry[] = [],
    planned = new Set<string>();
  const marks = [
    ...Object.values(merged.deletedSetlists ?? {}).map(mark => ({mark, song: false})),
    ...Object.values(merged.deletedSongs ?? {}).map(mark => ({mark, song: true})),
  ];
  // En fil biblioteket har koblet til en levende sang eller setliste, er ikke merkets (#170 8): et
  // gammelt merke beholder fil-ID-en når filen legges tilbake for hånd.
  const linked = new Set(
    [...Object.values(merged.songs), ...Object.values(merged.setlists ?? {})].map(link => link.fileId),
  );
  for (const {mark, song} of marks) {
    if (!mark.fileId || mark.trashed || linked.has(mark.fileId)) continue;
    const entry = s.index.find(mark.fileId),
      book = entry && !entry.folder ? trashSource(s, merged, entry, song) : undefined;
    if (!entry || !book?.path) continue;
    const folder = `${book.path}/Deleted`,
      folderId = s.index.find(folder)?.id ?? (await s.folder(folder)).id,
      first = `${folder}/${entry.path.split('/').at(-1)}`;
    let path: string | undefined;
    for (let n = 1; n <= 999 && !path; n++) {
      const candidate = numberedPath(first, n);
      if (!s.index.find(candidate) && !planned.has(pathKey(candidate))) path = candidate;
    }
    if (!path) continue;
    planned.add(pathKey(path));
    moves.push({
      key: 'trash:' + mark.fileId,
      from: mark.fileId,
      fileId: mark.fileId,
      to: path,
      toReference: `${folderId}/${path.split('/').at(-1)}`,
      trash: true,
    });
  }
  if (moves.length) await s.namespace.move(moves);
  let changed = false;
  for (const [id, record] of Object.entries(setlistRecords(s.state))) {
    if (!merged.deletedSetlists?.[id] || s.snapshot.setlists.some(setlist => setlist.id === id)) continue;
    const entry = record.fileId ? s.index.find(record.fileId) : undefined;
    if (entry && !entry.folder && inPrivate(s, merged, entry.path)) continue;
    dropRecord(s.state, id);
    dropConflict(s, id);
    changed = true;
  }
  if (changed) await s.save();
  return confirmTrashed(s, merged);
}

/**
 * Midlertidig til #177: første opplasting av setlister skrives direkte, fordi filen bærer setlistens
 * ID. En setliste med slettemerke eller med en kobling enheten ikke har tatt inn, får ingen ny fil
 * (#172). Svarer false når en setliste holdes tilbake: sangboken finnes ikke i Dropbox ennå, eller
 * filen er ikke tatt inn.
 */
export async function createSetlistFiles(s: SyncSession, merged: Manifest, manual: boolean) {
  let complete = true;
  for (const setlist of s.snapshot.setlists) {
    // A setlist with a deletion mark is never uploaded again (#172); Synkroniser removes it.
    if (merged.deletedSetlists?.[setlist.id] || setlistRecords(s.state)[setlist.id]?.fileId) continue;
    // A setlist in a songbook deleted elsewhere gets its file in the current target, as a song (#169).
    const target = storedTarget(merged, setlist.songbookId),
      folder = privateFolder(s, merged, target ?? setlist.songbookId);
    // A setlist with a link gets no new file: a linked file is taken in at Synkroniser (#166), and a
    // file that is gone gives a deletion mark (#172).
    if (!folder || merged.setlists?.[setlist.id]) {
      complete = false;
      continue;
    }
    const created = await createFile(s, setlist, folder);
    if (!created) {
      complete = false;
      continue;
    }
    putRecord(s.state, setlist.id, created);
    // Synkroniser: the setlist follows its new file to the target at once, as a song does (#170 2).
    if (manual && target) {
      const moved: Setlist = {...setlist, songbookId: target};
      s.snapshot.setlists = s.snapshot.setlists.map(other => (other.id === moved.id ? moved : other));
      putRecord(s.state, setlist.id, {...created, base: setlistContent(moved)});
      await s.save({setlists: [moved]});
    } else await s.save();
  }
  return complete;
}

/**
 * Midlertidig til #177 og #178: setlistens opplasting skrives direkte med filens rev, og en fil som
 * ikke ligger i sangboken koblingen peker på, venter på flyttingen. En fil som er endret i Dropbox
 * siden den ble lest (409), venter som en sang.
 */
export async function sendSetlists(
  s: SyncSession,
  batch: {complete: boolean; failed: Set<string>; fail(id: string, error: unknown): void},
  plans: FilePlan[],
  books: Manifest['books'],
) {
  const results = new Map<string, UploadResult>();
  for (const plan of plans) {
    const {link, contentIntent: intent} = plan,
      folder = setlistPlan.destination(s, link, books);
    if (pathKey(parent(plan.content?.path ?? link.path)) !== pathKey(folder)) {
      batch.failed.add(link.id);
      batch.complete = false;
      continue;
    }
    if (!intent) continue;
    const value = await attempt(s, intent.path, intent.text, intent.rev);
    if (value) {
      results.set(intent.key, {value});
      plan.content = value;
    } else
      batch.fail(
        link.id,
        new SyncFailure({code: failureCodes.changed, stage: 'sync.setlist'}, 'Setlistefilen er endret i Dropbox.'),
      );
  }
  return results;
}

/**
 * Setlistens del i planen og lagringen (#176): formatet i filen, og innholdet som sammenlignes, uten
 * tittel og toneart. Sangboken er koblingens, som for sanger, og sammenlignes ikke som innhold.
 */
export const setlistPlan: PlanHooks = {
  async read(_, link, content) {
    const file = readFile(content.text);
    if (!file) return undefined;
    const {version: _version, ...rest} = file;
    return {remote: {...rest, id: link.id, songbookId: link.songbookId}};
  },
  layers(_, {link, local, read, basis}) {
    const songbookId = local?.songbookId ?? link.songbookId,
      base = (basis as {content?: SetlistContent} | undefined)?.content;
    return [
      {
        name: 'setlist',
        local: local && setlistContent(local as unknown as Setlist),
        remote: read ? setlistContent({...(read.remote as Setlist), songbookId}) : undefined,
        base: base && {...base, songbookId},
      },
    ];
  },
  shows(conflict, {content, layers}) {
    const shown = conflict as SetlistConflict;
    return shown.rev === content?.rev && same(shown.local, layers[0].local);
  },
  post(s, _, {link, local, content, layers}) {
    if (!local || !content || !layers[0].remote) return undefined;
    return {
      kind: 'setlist',
      setlistId: link.id,
      name: (local as unknown as Setlist).name,
      local: layers[0].local as SetlistContent,
      remote: layers[0].remote as SetlistContent,
      rev: content.rev,
      generation: s.generation,
    };
  },
  choose: async (_, {chosen}) => ({chosen}),
  text: item => fileText(item as Setlist),
  reserve: ({id, path, fileId}) => ({id, path, ...(fileId ? {fileId} : {})}) as never,
  store(s, plan, _, item) {
    // Changed only in Dropbox: the base stays until the setlist is fetched.
    if (plan.choices[0] !== 'remote')
      (s.state.setlistBases ??= {})[plan.link.id] = {
        rev: plan.content!.rev,
        content: setlistContent(item as Setlist),
      };
    return true;
  },
  unchanged: (_, item, __, base: {content?: SetlistContent}) => same(base.content, setlistContent(item as Setlist)),
  rev: (base: {rev?: string}) => base.rev ?? '',
  // The base has no remembered titles; the plan compares without them.
  baseText: (base: {content?: SetlistContent}, id) =>
    base.content && JSON.stringify({version: 1, id, ...base.content, songbookId: undefined}),
  destination: (s, link, books) => `${bookFolder(s, link, books)}/Private`,
};

/** Sangbøkene som har Private-mappen filen ligger direkte i. */
function owners(s: SyncSession, books: Manifest['books'], path: string) {
  const folder = parent(path);
  if (!/\/Private$/i.test(folder)) return [];
  const bookPath = pathKey(parent(folder));
  return Object.values(books).filter(
    book => book.folderId && pathKey(s.index.find(book.folderId)?.path ?? book.path ?? '') === bookPath,
  );
}

/**
 * Koblingene postene gir, slik bibliotekskrivingen etter hentingen (#176, #178) og den tidlige
 * avslutningen (#176) leser dem: setlisten, sangboken filen ligger i, og filen. En post uten fil-ID,
 * eller med en fil utenfor sangbøkenes Private-mapper, gir ingen kobling. En fil i en slettet sangbok
 * som ennå ikke er flyttet, kobles til sangboken setlisten står i på enheten (#168). Står setlisten
 * ikke i en aktiv sangbok her, kobles filen til den slettede boken.
 */
export function recordLinks(s: SyncSession, books: Manifest['books']) {
  const links: Record<string, SetlistLink> = {};
  for (const [id, record] of Object.entries(setlistRecords(s.state))) {
    const found = owners(s, books, record.path),
      here = s.snapshot.setlists.find(setlist => setlist.id === id)?.songbookId,
      book =
        found.find(book => !book.deleted) ??
        (found[0] && here && books[here] && !books[here].deleted ? books[here] : found[0]);
    if (record.fileId && book && /\.setlist$/i.test(record.path))
      links[id] = {id, songbookId: book.id, fileId: record.fileId, path: record.path};
  }
  return links;
}

/** En kobling som ikke er bekreftet skrevet til biblioteket, for eksempel etter et avbrudd (#164). */
export const recordLinksPending = (s: SyncSession) =>
  Object.values(recordLinks(s, s.state.manifest.books)).some(link => !same(link, s.state.manifest.setlists?.[link.id]));

/**
 * Setlistefilene direkte i en aktiv sangboks Private som enheten ikke har en post for, og som
 * Synkroniser skal lese: en fil uten kobling i biblioteket, og en fil koblet til en setliste enheten
 * ikke har fil for. En fil som er lest og ikke tatt inn, leses ikke igjen før den endres. Svarer med
 * filen og ID-en koblingen gir den.
 */
export function newFiles(s: SyncSession, library: Manifest) {
  const records = setlistRecords(s.state),
    known = new Set(Object.values(records).flatMap(record => (record.fileId ? [record.fileId] : []))),
    ignored = s.state.ignoredFiles ?? {},
    linked = new Map(Object.values(library.setlists ?? {}).map(link => [link.fileId, link.id])),
    // A file with a deletion mark is on its way to Deleted, and never a new setlist. After the receipt,
    // a file put back by hand is (#167).
    marked = new Set(
      Object.values(library.deletedSetlists ?? {}).flatMap(mark => (mark.fileId && !mark.trashed ? [mark.fileId] : [])),
    ),
    local = new Set(s.snapshot.setlists.map(setlist => setlist.id));
  return Object.values(s.state.remote?.entries ?? {}).flatMap((entry): {entry: RemoteEntry; id?: string}[] => {
    if (
      entry.folder ||
      !entry.id ||
      !entry.rev ||
      !/\.setlist$/i.test(entry.path) ||
      known.has(entry.id) ||
      marked.has(entry.id) ||
      ignored[entry.id] === entry.rev ||
      !activeIn(placement(s, library, entry.path))
    )
      return [];
    const id = linked.get(entry.id);
    if (id === undefined) return [{entry, id}];
    // A linked setlist with a record here is deleted here, or has its own file, unless it waits for one.
    const record = records[id];
    return !record || (local.has(id) && !record.fileId) ? [{entry, id}] : [];
  });
}

/**
 * Tar setlisten i filen inn under ID-en: har enheten setlisten uten fil (første tilkobling), blir filen
 * dens fil, og planen sammenligner innholdet som for sanger; ulikt innhold uten grunnlag er en
 * konflikt. Ellers hentes setlisten. Svarer med setlisten som er hentet.
 */
function takeIn(s: SyncSession, id: string, value: FileValue, file: SetlistFile, songbookId: string) {
  const content = setlistContent({...file, songbookId}),
    record = setlistRecords(s.state)[id],
    here = s.snapshot.setlists.find(setlist => setlist.id === id);
  if (here) {
    // The file at the path reserved for the first upload is our own write whose answer was lost.
    // Otherwise the same content is the base.
    const ownWrite = Boolean(record && pathKey(record.path) === pathKey(value.path));
    const base = ownWrite || same(setlistContent(here), content) ? content : undefined;
    putRecord(s.state, id, {path: value.path, fileId: value.id, rev: value.rev, ...(base ? {base} : {})});
    return undefined;
  }
  const {version: _, ...rest} = file,
    setlist = {...rest, id, songbookId};
  putRecord(s.state, id, {path: value.path, fileId: value.id, rev: value.rev, base: content});
  s.snapshot.setlists.push(setlist);
  return setlist;
}

/**
 * Formatet ved oppdagingen av en ny setlistefil (#166): filen leses, og en fil som ikke er en setliste,
 * huskes som avvist til den endres. Filen får ID-en i filen når den er ledig (ingen kobling,
 * slettemerke eller post har den, og den har en gyldig form), ellers en ny; en kopi av en fil blir
 * altså en egen setliste. Filen skrives ikke om for å bytte ID-en i den. Svarer med koblingen.
 */
export async function adoptSetlistFile(
  s: SyncSession,
  entry: {id: string; path: string},
  book: {id: string},
  library: Manifest,
): Promise<SetlistLink | undefined> {
  const value = await s.step(() => s.files.read(entry.id)),
    file = value && readFile(value.text);
  if (!value || !file) {
    if (value) (s.state.ignoredFiles ??= {})[value.id] = value.rev;
    await s.save();
    return undefined;
  }
  const records = setlistRecords(s.state),
    taken = (id: string) =>
      !validId(id) || Boolean(library.setlists?.[id] || library.deletedSetlists?.[id] || records[id]?.fileId),
    id = taken(file.id) ? crypto.randomUUID() : file.id;
  const fetched = takeIn(s, id, value, file, book.id);
  await s.save(fetched ? {setlists: [fetched]} : {});
  return {id, songbookId: book.id, fileId: value.id, path: value.path};
}

/**
 * Synkroniser: henter setlistene biblioteket har koblet til en fil enheten ikke har en post for (#166).
 * Midlertidig etter bibliotekskrivingen (#176). En fil som ikke er en setliste, leses én gang per
 * versjon.
 */
export async function discoverSetlists(s: SyncSession, merged: Manifest) {
  const files = newFiles(s, merged).filter(({id}) => id !== undefined);
  const read = new Map<string, FileValue | null>();
  await s.parallel(files, async ({entry}) => {
    read.set(entry.id!, await s.step(() => s.files.read(entry.id!)));
  });
  const fetched: Setlist[] = [];
  for (const {entry, id} of files) {
    const value = read.get(entry.id!),
      file = value && readFile(value.text);
    if (value && !file) (s.state.ignoredFiles ??= {})[value.id] = value.rev;
    const songbookId = value && activeIn(placement(s, merged, value.path));
    if (!value || !file || !songbookId) continue;
    const setlist = takeIn(s, id!, value, file, songbookId);
    if (setlist) fetched.push(setlist);
  }
  await s.save(fetched.length ? {setlists: fetched} : {});
}

/**
 * Setlistefilene sangenes flytter skal flytte (#168): en `.setlist`-fil direkte i Private i en slettet
 * sangbok, med kobling til en aktiv sangbok, til Private i den boken slik mappen heter nå. En post som
 * ikke er i takt med filen, mister versjonsmerket før flyttingen, så kvitteringen ikke gir den filens
 * nye versjonsmerke, og filen leses og sammenlignes etterpå.
 */
export async function setlistMoves(s: SyncSession, merged: Manifest) {
  const moves: {key: string; link: SetlistLink; file: {id: string; path: string}; parent: string}[] = [];
  let changed = false;
  for (const link of Object.values(merged.setlists ?? {})) {
    const entry = s.index.find(link.fileId),
      parent = privateFolder(s, merged, link.songbookId);
    if (
      !entry?.id ||
      entry.folder ||
      !parent ||
      !/\.setlist$/i.test(entry.path) ||
      placement(s, merged, entry.path).kind !== 'deleted'
    )
      continue;
    const record = setlistRecords(s.state)[link.id];
    if (record?.fileId === entry.id && record.rev && record.rev !== entry.rev) {
      delete record.rev;
      putRecord(s.state, link.id, record);
      changed = true;
    }
    moves.push({key: 'setlist:' + link.id, link, file: {id: entry.id, path: entry.path}, parent});
  }
  if (changed) await s.save();
  return moves;
}

/** Koblingene får stien til filen når den ligger direkte i Private i sangboken koblingen peker på. */
export function followMovedFiles(s: SyncSession, merged: Manifest) {
  for (const link of Object.values(merged.setlists ?? {})) {
    const entry = s.index.find(link.fileId),
      place = entry && !entry.folder ? placement(s, merged, entry.path) : undefined;
    if (place?.kind === 'active' && place.book.id === link.songbookId && /\.setlist$/i.test(entry!.path))
      link.path = entry!.path;
  }
}

/**
 * Synkroniser: en setliste med slettemerke fjernes, også når den er endret her (#172). Svarer med
 * endringene som lagres sammen med sangbøkene.
 */
export function removeDeletedSetlists(s: SyncSession, merged: Manifest) {
  const deleteSetlists: string[] = [];
  for (const id of Object.keys(merged.deletedSetlists ?? {})) {
    dropRecord(s.state, id);
    dropConflict(s, id);
  }
  s.snapshot.setlists = s.snapshot.setlists.filter(local => {
    if (!merged.deletedSetlists?.[local.id]) return true;
    deleteSetlists.push(local.id);
    return false;
  });
  return deleteSetlists.length ? {deleteSetlists} : {};
}
