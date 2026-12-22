import {parseChordPro, type ParsedSong} from './chordpro.ts';
import {gripKey} from './personal.ts';
import {maxTempo} from './tempo.ts';
import type {Song, SongPersonal} from '../core/song.ts';
import {importedSong} from './song.ts';

type SongText = Pick<Song, 'id' | 'original' | 'title'>;
type SongHead = Pick<ParsedSong, 'title' | 'key' | 'time' | 'tempo'>;
const heads = new Map<string, {original: string; title: string; head: SongHead}>();
/**
 * Det listene viser fra sangteksten. Teksten tolkes bare når sangen er ny eller endret: en hel sangsamling
 * tolket på nytt etter hver synk stanser skjermen på en treg telefon (#282).
 */
export function songHead({id, original, title}: SongText): SongHead {
  const known = heads.get(id);
  if (known?.original === original && known.title === title) return known.head;
  const parsed = parseChordPro(original, title),
    head = {title: parsed.title, key: parsed.key, time: parsed.time, tempo: parsed.tempo};
  heads.set(id, {original, title, head});
  return head;
}

/** Tempo slik det vises på raden i Søk og i pillen. */
export function tempoText(tempo: number): string {
  return `${tempo} BPM`;
}

/**
 * Tempoet som vises: sangens når det er over 0. Bare en importert sang uten tempo bruker det personlige
 * tempoet (1–1200); det fyller et hull, men overstyrer aldri sangens.
 */
export function shownTempo(
  song: number | null,
  personal: Pick<SongPersonal, 'tempo'> | undefined,
  imported: boolean,
): number | null {
  if (song || !imported) return song;
  const own = personal?.tempo;
  return typeof own === 'number' && Number.isInteger(own) && own > 0 && own <= maxTempo ? own : song;
}

/** Tempoet sangen spilles av i fra raden, det samme som i sangvisningen; 0 uten tempo (#332). */
export function songTempo(
  song: Pick<Song, 'id' | 'original' | 'title' | 'origin'>,
  personal: Pick<SongPersonal, 'tempo'> | undefined,
): number {
  return shownTempo(songHead(song).tempo, personal, importedSong(song)) ?? 0;
}

/** Eget tempo kan bare settes i en importert sang uten tempo (#223). */
export function personalTempoAllowed(song: number | null, imported: boolean): boolean {
  return imported && !song;
}

/**
 * Sangradens undertekst, i samme rekkefølge som pillene: faktisk toneart, personlig capo med
 * grepstoneart, alternativ stemming og takt. Capo 0 og standard stemming vises ikke.
 */
export function songDetails(
  song: Pick<Song, 'id' | 'original' | 'title' | 'origin'>,
  personal: Pick<SongPersonal, 'capo' | 'tuning'> | undefined,
): string[] {
  const parsed = songHead(song);
  const details = parsed.key ? [parsed.key] : [];
  if (personal?.capo) {
    const key = gripKey(parsed.key, personal.capo);
    details.push(`Capo ${personal.capo}${key ? `: ${key}` : ''}`);
  }
  if (personal?.tuning) details.push(`Stemming: ${personal.tuning}`);
  details.push(parsed.time);
  return details;
}

/** Underteksten på raden i Søk: som i Sanger, med tempoet sist når det er satt. */
export function searchDetails(
  song: Pick<Song, 'id' | 'original' | 'title' | 'origin'>,
  personal: Pick<SongPersonal, 'capo' | 'tuning' | 'tempo'> | undefined,
): string[] {
  const tempo = songTempo(song, personal);
  return [...songDetails(song, personal), ...(tempo ? [tempoText(tempo)] : [])];
}

/**
 * #326: Underteksten på sangraden i Sanger. Med Alle valgt (`selectedBook` er null) står sangboknavnet
 * først, uten ledetekst; med en sangbok valgt vises det ikke.
 */
export function songRowDetails(details: string[], selectedBook: string | null, book: string | undefined): string[] {
  return selectedBook === null && book ? [book, ...details] : details;
}

/**
 * #196: statusikonet på raden i Sanger og Setlister. Importert innhold er alltid merket. Eget innhold
 * er merket publisert når det ligger i Shared; `published` er bare sann med Dropbox-tilkobling.
 */
export function rowStatuses(
  item: {origin?: {kind: string}},
  published: boolean,
): ('status-importert' | 'status-delt')[] {
  if (item.origin?.kind === 'external') return ['status-importert'];
  return published ? ['status-delt'] : [];
}
