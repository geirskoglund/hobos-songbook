import {parseChordPro} from './chordpro.ts';
import {gripKey} from './personal.ts';
import {maxTempo} from './tempo.ts';
import type {Song, SongPersonal} from '../core/song.ts';
import {importedSong} from './song.ts';

/** Tempo slik det vises på sangraden og i pillen. */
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

/** Eget tempo kan bare settes i en importert sang uten tempo (#223). */
export function personalTempoAllowed(song: number | null, imported: boolean): boolean {
  return imported && !song;
}

/**
 * Sangradens undertekst, i samme rekkefølge som pillene: faktisk toneart, personlig capo med
 * grepstoneart, alternativ stemming, takt og tempo. Capo 0, standard stemming og manglende tempo vises ikke.
 */
export function songDetails(
  song: Pick<Song, 'original' | 'title' | 'origin'>,
  personal: Pick<SongPersonal, 'capo' | 'tuning' | 'tempo'> | undefined,
): string[] {
  const parsed = parseChordPro(song.original, song.title);
  const details = parsed.key ? [parsed.key] : [];
  if (personal?.capo) {
    const key = gripKey(parsed.key, personal.capo);
    details.push(`Capo ${personal.capo}${key ? `: ${key}` : ''}`);
  }
  if (personal?.tuning) details.push(`Stemming: ${personal.tuning}`);
  details.push(parsed.time);
  const tempo = shownTempo(parsed.tempo, personal, importedSong(song));
  if (tempo) details.push(tempoText(tempo));
  return details;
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
