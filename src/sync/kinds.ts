import type {SyncSnapshot} from './store.ts';
import type {Conflict, Manifest, SetlistDecision, SongDecision, SyncState} from './state.ts';
import type {FileValue, SongLink, UploadIntent, UploadJob, UploadResult} from '../core/sync-model.ts';
import type {SyncSession} from './session.ts';
import {fileLocation, ownSong, songLocation, type Choice} from './model.ts';
import {setlistFilename, songFilename} from './filenames.ts';
import type {Song} from '../core/song.ts';
import {setlistFileId, setlistPlan, setlistReferences, type ReferencedSetlist} from './setlists.ts';
import {songPlan} from './song-plan.ts';
import type {ListedSong} from './setlist-links.ts';

/** En kobling slik den felles koden leser den: sangens eller setlistens. */
export type FileLink = {id: string; songbookId: string; fileId?: string; path: string};
/** Et element på enheten: en sang eller en setliste. */
type FileItem = {id: string; songbookId: string};
/** Brukerens valg i konfliktdialogen for en fil. */
export type FileDecision = SongDecision | SetlistDecision;
/** Ett lag i filen som sammenlignes for seg (F1 a): sangens innhold og persondata, setlistens innhold. */
interface Layer {
  name: string;
  local: unknown;
  remote: unknown;
  base: unknown;
}
/** Det en lest fil gir planen: elementet i filen (F1 b), og for sanger personfilen (F1 c). */
interface FileRead {
  remote: FileItem;
  person?: unknown;
}
/** Det som er felles for alle filtypene, slik planen ser det (#176). */
export interface PlanContext {
  link: FileLink;
  local: (FileItem & Record<string, unknown>) | undefined;
  content: FileValue | null;
  read: FileRead | null;
  basis: unknown;
  layers: Layer[];
}
/** Planen for én fil: valget for hvert lag, det valgte elementet og opplastingen av innholdet. */
export interface FilePlan {
  link: FileLink;
  local: PlanContext['local'];
  basis: unknown;
  content: FileValue | null;
  read: FileRead | null;
  choices: Choice[];
  chosen: FileItem;
  waitingRemote: boolean;
  apply: boolean;
  contentIntent?: UploadIntent;
  intents?: UploadIntent[];
  [extra: string]: unknown;
}
/**
 * Det filtypen bidrar med i planen og lagringen (trinn 15 og 18): formatet, lagene som sammenlignes,
 * konfliktpostens form, hvor posten og grunnlaget ligger, og det bare sanger har.
 */
export interface PlanHooks {
  /** Elementet i filen, eller undefined når filen ikke kan leses som filtypen. */
  read(s: SyncSession, link: FileLink, content: FileValue, fresh: boolean): Promise<FileRead | undefined>;
  layers(s: SyncSession, context: PlanContext): Layer[];
  /** Versjonene konfliktposten viste, er de samme nå (#134). */
  shows(conflict: FileDecision['conflict'], context: PlanContext): boolean;
  /** Konfliktposten for laget, i formen posten har. */
  post(s: SyncSession, layer: string, context: PlanContext): Conflict | undefined;
  /** Det valgte elementet, og det sanger legger til: persondata, originalen og valget «kopi». */
  choose(
    s: SyncSession,
    context: PlanContext & {choices: Choice[]; decisions: (FileDecision | undefined)[]; chosen: FileItem},
  ): Promise<{chosen: FileItem; base?: unknown; [extra: string]: unknown}>;
  /** Teksten i filen for elementet: for setlister med sangenes filer (#131). */
  text(s: SyncSession, item: FileItem): string;
  /**
   * Elementet på enheten har koblingene Synkroniser gir det nå (#131): sangene i en mottatt setliste.
   * Ellers føres filen til enheten på nytt, med koblingene oversettelsen av sangreferansene gir.
   */
  linked?(s: SyncSession, item: FileItem): boolean;
  /** Reservasjonen for filen, i formen filtypen har. */
  reserve(link: FileLink): never;
  /** Det sanger laster opp når innholdet er på plass: persondata og originalen. */
  finish?(s: SyncSession, plan: FilePlan): Promise<{intents: UploadIntent[]; [extra: string]: unknown}>;
  /** Lagrer grunnlaget for elementet slik det lagres på enheten. Svarer false når filen venter. */
  store(state: SyncState, plan: FilePlan, results: Map<string, UploadResult>, item: FileItem): boolean;
  /**
   * Grunnlaget etter en bekreftet opplasting av innholdet (trinn 16), også en opplasting køen
   * gjenoppretter etter et tapt svar: filens rev og det opplastede innholdet.
   */
  uploaded(state: SyncState, job: UploadJob, value: FileValue): void;
  /** Det sanger lagrer sammen med elementet: persondata. */
  saved?(plan: FilePlan): Parameters<SyncSession['save']>[0];
  /** Elementet er som grunnlaget sier, og det bare sanger har, er på plass. */
  unchanged(s: SyncSession, item: FileItem, link: FileLink, base: never): boolean;
  /** Filens rev i grunnlaget. */
  rev(base: never): string;
  /** Grunnlaget har det bare sanger lagrer: personfilens rev. */
  stored?(base: never): boolean;
  /** Teksten i filen ved grunnlagets rev, så den ikke lastes ned på nytt. */
  baseText(base: never, id: string): string | undefined;
  /** Det bare sanger har i Dropbox, er som grunnlaget sier. */
  settled?(s: SyncSession, link: FileLink, base: never): boolean;
  /**
   * Filtypen har et personlig lag (F1 c), og personfilen viser til filens rev. En flyttet fil beholder
   * da rev-en fra før flyttingen (#158); uten personlig lag tar den rev-en Dropbox ga flyttingen (#178).
   */
  personal: boolean;
}

/**
 * Beskrivelsen av en filtype i synken. Sanger og setlister synkes likt (#152); den felles koden spør
 * beskrivelsen om det som skiller dem: hvor filtypens poster ligger i bokføringen og i biblioteket,
 * formatet (filendelse, mappene filtypen kan ligge i, og ID-en i setlistefilen), og det bare sanger har.
 */
export interface FileKind {
  /** Filtypens felt i biblioteket, i ID-koblingene og på enheten. */
  field: 'songs' | 'setlists';
  /** Feltet for slettemerkene i biblioteket. */
  deletedField: 'deletedSongs' | 'deletedSetlists';
  /** Feltet i endringene til enheten som fjerner elementer. */
  removeField: 'deleteSongs' | 'deleteSetlists';
  /** Feltet i synktilstanden for kvitteringene på flyttede filer biblioteket ennå ikke bekrefter (#178). */
  movedField: 'movedSongs' | 'movedSetlists';
  /** Navnet på filtypen i nøkkelen til en flytting i køen. */
  moveKey: 'song' | 'setlist';
  /** Elementene på enheten. */
  items(snapshot: Pick<SyncSnapshot, 'songs' | 'setlists'>): {id: string; songbookId: string}[];
  /** Koblingene i et bibliotek, etter sky-ID. */
  links(manifest: Manifest): Record<string, FileLink>;
  /** Filene enheten har reservert eller skrevet, etter sky-ID. */
  reservations(state: SyncState): Record<string, {id: string; fileId?: string; path: string}>;
  /**
   * Koblingene til filene enheten har skrevet eller tatt inn, etter sky-ID, med sangboken filen hørte
   * til da: del av flettegrunnlaget (#176).
   */
  reserved(state: SyncState): Record<string, FileLink>;
  /** Grunnlagene, etter sky-ID. */
  bases(state: SyncState): Record<string, unknown>;
  /** Nøklene elementets valg i konfliktdialogen lagres under i `decisions`. */
  decisions(id: string): string[];
  /** Elementet konfliktposten gjelder, når posten gjelder filtypen. */
  conflict(conflict: Conflict): string | undefined;
  /** En fil av filtypen, i en mappe filtypen kan ligge i: filendelsen og stedet i sangboken. */
  isFile(path: string): boolean;
  /** Sangboken og området en fil av filtypen ligger i, når stien er et sted filtypen kan ligge. */
  locate(path: string): {bookPath: string; area: 'Private' | 'Shared' | 'Import'; name: string} | undefined;
  /** Koblingen en reservasjon gir for en fil funnet i sangboken `bookId`. */
  linkOf(reservation: {id: string; fileId?: string; path: string}, bookId: string): FileLink;
  /** Filnavnet en ny fil for elementet får, før et tatt navn gir ` (2)` (#177). */
  filename(item: object): string;
  /**
   * Koblingen i et krav i opplastingsindeksen har formen filtypen krever, og filtypen har filer med
   * rollen (#177): originalen har bare sanger.
   */
  claimable(link: object, role: 'content' | 'original'): boolean;
  /**
   * Et krav i opplastingsindeksen eller en lagret opplastingsjobb uten filtype er av denne filtypen:
   * eldre kode skrev begge uten filtype, og bare for sanger (avgjørelse 7 i #152).
   */
  unnamed: boolean;
  /**
   * Nøkkelen til filtypens opplastingsjobb for filen med rollen `role` (#177): en sang og en setliste kan
   * ha samme sky-ID. Sangene beholder nøklene eldre kode lagret.
   */
  jobKey(role: UploadIntent['kind'], id: string): string;
  /**
   * Nøkkelen filtypens element med ID-en `id` føres under når filen holdes tilbake (`held`) eller hoppes
   * over (`skipped`) (#177): en sang og en setliste kan ha samme sky-ID. Sangene beholder nøklene eldre
   * kode lagret, så en lagret nøkkel uten filtype leses som en sangs (avgjørelse 7 i #152).
   */
  itemKey(id: string): string;
  /**
   * Postene der enheten fører sangboken til filtypens filer (#174): sangenes reservasjoner og
   * setlistenes grunnlag. Når en sangboks ID byttes, rettes sangbok-ID-en i dem.
   */
  bookRecords(state: SyncState): {songbookId: string}[];
  /**
   * Navnet et element eller en kobling kjennes igjen på ved første tilkobling (trinn 5), før filen har
   * en kobling: sangens importerte filnavn. Setlister har ikke navnet: ID-en i filen gjør jobben (F1 b).
   */
  joinName(item: object): string | undefined;
  /** Feltet står bare i biblioteket når filtypen har koblinger. */
  optional: boolean;
  /**
   * Elementet på enheten synkes som egen fil; en importert sang og en mottatt setliste hører til importen
   * og lastes aldri opp herfra.
   */
  own(item: object): boolean;
  /** Feltene koblingen har ved siden av ID, sangbok og fil: opprinnelsen, når elementet har en. */
  extra(item: object): object;
  /** Feltene koblingen har ved siden av ID, sangbok og fil, er gyldige i biblioteket: opprinnelsen og originalkopien. */
  validLink(link: object): boolean;
  /**
   * Filtypen kan importeres (F1 c, #128 F07): importen henter filer med filendelsen fra kildemappen. Et nytt
   * importert element regnes ikke som publisert i kjøringen som henter det.
   */
  imported: boolean;
  /** Filendelsen til filtypens filer. */
  extension: 'cho' | 'setlist';
  /**
   * Et importert element blir liggende når filen er borte fra kilden (#101 F12). Ellers fjernes det ved
   * neste Synkroniser, med kopien i importmappen (#128 F10).
   */
  keptWhenGone: boolean;
  /**
   * ID-en i en ny fil av filtypen, lest fra innholdet (F1 b), eller undefined når filen ikke er av
   * filtypen. `taken` sier om en ID alt er i bruk. Uten denne får en ny fil en ny ID uten å leses.
   */
  identify?(text: string, taken: (id: string) => boolean): string | undefined;
  /**
   * Det filtypen fører når en ny fil i sangboken tas inn (#166): for sanger opprinnelsen (F1 c).
   * Svarer med koblingen. Elementet i filen hentes i planen, som for alle koblede filer (#176).
   */
  adopt(s: SyncSession, link: FileLink): Promise<FileLink>;
  /** Glemmer det bare sanger har: originalen og opplastingsjobbene. */
  forgetOwn?(state: SyncState, id: string): void;
  /** Glemmer det bare sanger har når elementet er slettet (#179): originalen og kopien fra valget «kopi». */
  forgetDeleted?(state: SyncState, id: string): void;
  /**
   * Elementet med ID-ene i innholdet oversatt med `id` (F1 b): sangreferansene i en setliste. Elementets
   * egen ID og sangbok oversetter den felles koden. Mot enheten gir `link` sangene radene i en mottatt
   * setliste kobles til (#131); mot Dropbox har setlisten sangene i filen.
   */
  references(item: object, translate: References): object;
  /** Planen og lagringen (#176). */
  plan: PlanHooks;
}

/** Oversettelsen av referansene i innholdet mellom enheten og Dropbox (F1 b, #131). */
export interface References {
  id(field: 'songs', id: string): string;
  /** Bare mot enheten: sangen hver rad i en mottatt setliste kobles til, som sky-ID, eller undefined. */
  link?(rows: ListedSong[]): (string | undefined)[];
}

/** Opprinnelsen elementet eller koblingen har: en importert sang eller en mottatt setliste har importen. */
const originOf = (item: object) => (item as {origin?: Song['origin']}).origin;
/** Regelen for alle filtyper: et element uten opprinnelse er eget, ellers avgjør opprinnelsen. */
const ownItem = (item: object) => {
  const origin = originOf(item);
  return !origin || ownSong({origin});
};
const originField = (item: object) => {
  const origin = originOf(item);
  return origin ? {origin} : {};
};

export const songKind: FileKind = {
  field: 'songs',
  deletedField: 'deletedSongs',
  removeField: 'deleteSongs',
  movedField: 'movedSongs',
  moveKey: 'song',
  items: snapshot => snapshot.songs,
  links: manifest => manifest.songs,
  reservations: state => state.reservations,
  reserved: state =>
    Object.fromEntries(
      Object.entries(state.reservations).filter(([key, link]) => !key.startsWith('copy:') && link.fileId),
    ),
  bases: state => state.bases,
  decisions: id => [`${id}:content`, `${id}:personal`],
  conflict: conflict => ('songId' in conflict ? conflict.songId : undefined),
  extension: 'cho',
  isFile: path => Boolean(songLocation(path)),
  locate: path => songLocation(path),
  // A song reservation is a link with its own book.
  linkOf: reservation => ({...(reservation as SongLink)}),
  filename: item => songFilename(item as Song),
  claimable: link => typeof (link as Partial<SongLink>).origin?.filename === 'string',
  unnamed: true,
  jobKey: (role, id) => `${role}:${id}`,
  itemKey: id => id,
  bookRecords: state => Object.values(state.reservations),
  joinName: item => (item as Partial<SongLink>).origin?.filename?.normalize('NFC') || undefined,
  optional: false,
  own: ownItem,
  extra: originField,
  validLink(link) {
    const {origin, originalFile} = link as Partial<SongLink>;
    // A receipt for the generated source copy survives a later external move.
    return (
      Boolean(origin) &&
      (!originalFile ||
        (typeof originalFile.fileId === 'string' &&
          Boolean(originalFile.fileId) &&
          typeof originalFile.path === 'string' &&
          /^\/[^\u0000]+$/.test(originalFile.path)))
    );
  },
  imported: true,
  keptWhenGone: true,
  async adopt(s, file) {
    const link: SongLink = {
      ...file,
      origin: {kind: 'local', filename: file.path.split('/').at(-1)!, importedAt: new Date().toISOString()},
    };
    s.state.reservations[link.id] = link;
    await s.save();
    return link;
  },
  forgetOwn(state, id) {
    delete state.originals?.[id];
    for (const [key, job] of Object.entries(state.uploads ?? {}))
      if (job.field === 'songs' && job.songId === id) delete state.uploads![key];
  },
  forgetDeleted(state, id) {
    delete state.originals?.[id];
    delete state.reservations[`copy:${id}`];
  },
  references: item => item,
  // Read when used: the plan and the kinds import each other.
  get plan() {
    return songPlan;
  },
};

/** Nøkkelen setlistens valg i konfliktdialogen lagres under i `decisions` (#134). */
const setlistDecision = (id: string) => `${id}:setlist`;

const setlistKind: FileKind = {
  field: 'setlists',
  deletedField: 'deletedSetlists',
  removeField: 'deleteSetlists',
  movedField: 'movedSetlists',
  moveKey: 'setlist',
  items: snapshot => snapshot.setlists ?? [],
  links: manifest => manifest.setlists ?? {},
  reservations: state => (state.setlistReservations ??= {}),
  // The songbook is the one in the base: a setlist reservation names no book.
  reserved: state =>
    Object.fromEntries(
      Object.entries(state.setlistReservations ?? {}).flatMap(([id, {path, fileId}]) => {
        const songbookId = state.setlistBases?.[id]?.content?.songbookId;
        return fileId && songbookId ? [[id, {id, songbookId, fileId, path}]] : [];
      }),
    ),
  bases: state => state.setlistBases ?? {},
  decisions: id => [setlistDecision(id)],
  conflict: conflict => (conflict.kind === 'setlist' ? conflict.setlistId : undefined),
  extension: 'setlist',
  isFile: path => Boolean(fileLocation(path, 'setlist')),
  locate: path => fileLocation(path, 'setlist'),
  // A setlist reservation names no book: the book is the one its file was found in.
  linkOf: (reservation, bookId) => ({...reservation, songbookId: bookId}),
  filename: item => setlistFilename((item as {name: string}).name),
  claimable: (_, role) => role === 'content',
  unnamed: false,
  jobKey: (role, id) => `setlist:${role}:${id}`,
  itemKey: id => `setlist:${id}`,
  bookRecords: state => Object.values(state.setlistBases ?? {}).flatMap(base => (base.content ? [base.content] : [])),
  joinName: () => undefined,
  optional: true,
  own: ownItem,
  extra: originField,
  // A received setlist's origin is as an imported song's; an own setlist has none.
  validLink: link => !('origin' in link) || Boolean(originOf(link)),
  imported: true,
  // #128 F10: a setlist gone from the source is removed, also when it was unpublished or its book deleted.
  keptWhenGone: false,
  identify: setlistFileId,
  adopt: async (_, link) => link,
  references: (item, translate) => setlistReferences(item as ReferencedSetlist, translate),
  get plan() {
    return setlistPlan;
  },
};

export const fileKinds = [songKind, setlistKind];

/** ID-ene som er publisert i biblioteket, for hver filtype. */
export type Published = Record<FileKind['field'], Set<string>>;

/** Filtypen en fil ved stien er av, når stien er et sted en filtype kan ligge. */
export const kindAt = (path: string) => fileKinds.find(kind => kind.locate(path));

/**
 * Filtypen en post er ført under med nøkkelen `key` for elementet `id` (`itemKey`), eller undefined.
 * En nøkkel eldre kode lagret uten filtype, leses som en sangs.
 */
export const keyedKind = (key: string, id: string) => fileKinds.find(kind => kind.itemKey(id) === key);

/** Beskrivelsen av filtypen med feltet `field`, slik opplastingsjobben navngir den (#177). */
export const fileKind = (field: FileKind['field']) => fileKinds.find(kind => kind.field === field)!;

/**
 * Filtypen et krav i opplastingsindeksen eller en lagret opplastingsjobb navngir, eller undefined når
 * navnet er ukjent. Uten navn er det filtypen beskrivelsene navngir for eldre kode (avgjørelse 7 i #152).
 */
export const namedKind = (field: unknown) =>
  fileKinds.find(kind => (field === undefined ? kind.unnamed : kind.field === field));
