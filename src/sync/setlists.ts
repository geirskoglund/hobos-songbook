import type {Setlist} from '../domain/setlist.ts';
import {same, validId} from './model.ts';
import type {SetlistConflict, SetlistContent} from './state.ts';
import type {PlanHooks} from './kinds.ts';
import type {SetlistLink} from '../core/sync-model.ts';

/**
 * Setlister i sangbokens Private-mappe, eller i Shared når de er publisert, ført som sanger. Hver
 * setliste er én fil, `<navn>.setlist`, med sin egen ID og sangene referert med sky-ID. Filnavnet
 * settes når filen lages; navnet inne i filen gjelder. Koblingen (setliste, sangbok, fil) og
 * slettemerket står i biblioteket, filen i setlistens reservasjon og grunnlaget i setlistens grunnlag
 * på enheten, etter sky-ID som for sanger.
 *
 * Opplasting (#165, #177): gjennom sangenes kø, med filens versjonsmerke, så en fil som er endret i
 * Dropbox, aldri overskrives. En ny fil skrives først til mellomlageret og plasseres derfra, som for sanger.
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

/** Opprinnelsen en mottatt setliste har i biblioteket (#128 F07); en egen setliste har ingen. */
const received = (link: object) => {
  const {origin} = link as Pick<SetlistLink, 'origin'>;
  return origin?.kind === 'external' ? {origin} : {};
};

/**
 * Setlistens del i planen og lagringen (#176): formatet i filen, og innholdet som sammenlignes, uten
 * tittel og toneart. Sangboken er koblingens, som for sanger, og sammenlignes ikke som innhold.
 */
export const setlistPlan: PlanHooks = {
  async read(_, link, content) {
    const file = readFile(content.text);
    if (!file) return undefined;
    const {version: _version, ...rest} = file;
    return {remote: {...rest, id: link.id, songbookId: link.songbookId, ...received(link)}};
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
  // A received setlist's origin comes from the library, as an imported song's (#107).
  choose: async (_, {chosen, link}) => ({chosen: {...chosen, ...received(link)}}),
  text: item => fileText(item as Setlist),
  reserve: ({id, path, fileId}) => ({id, path, ...(fileId ? {fileId} : {})}) as never,
  store(state, plan, _, item) {
    // Changed only in Dropbox: the base stays until the setlist is fetched.
    if (plan.choices[0] !== 'remote')
      (state.setlistBases ??= {})[plan.link.id] = {
        rev: plan.content!.rev,
        content: setlistContent(item as Setlist),
      };
    return true;
  },
  // The base is the uploaded file, in the songbook the base, the confirmed link or the upload's link names.
  uploaded(state, job, value) {
    const file = readFile(job.text),
      songbookId =
        state.setlistBases?.[job.songId]?.content?.songbookId ??
        state.manifest.setlists?.[job.songId]?.songbookId ??
        job.link?.songbookId;
    (state.setlistBases ??= {})[job.songId] = {
      rev: value.rev,
      ...(file && songbookId ? {content: setlistContent({...file, songbookId})} : {}),
    };
  },
  unchanged: (_, item, __, base: {content?: SetlistContent}) => same(base.content, setlistContent(item as Setlist)),
  rev: (base: {rev?: string}) => base.rev ?? '',
  // The base has no remembered titles; the plan compares without them.
  baseText: (base: {content?: SetlistContent}, id) =>
    base.content && JSON.stringify({version: 1, id, ...base.content, songbookId: undefined}),
  personal: false,
};

/**
 * ID-en i en ny setlistefil ved oppdagingen (#166), eller undefined når filen ikke er en setlistefil.
 * Filen får ID-en i filen når den er ledig (`taken` sier nei, og den har en gyldig form), ellers en ny;
 * en kopi av en fil blir altså en egen setliste. Filen skrives ikke om for å bytte ID-en i den.
 */
export function setlistFileId(text: string, taken: (id: string) => boolean) {
  const file = readFile(text);
  if (!file) return undefined;
  return !validId(file.id) || taken(file.id) ? crypto.randomUUID() : file.id;
}
