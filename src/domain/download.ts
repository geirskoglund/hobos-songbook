import type {Song} from '../core/song.ts';
import {songFilename} from './import.ts';

/**
 * #206: Last ned gir sangfilens gjeldende innhold, tegn for tegn, slik Råtekst viser det, under sangens
 * filnavn med endelsen `.cho`. Det personlige laget er aldri med.
 */
export function songDownload(song: Song): {filename: string; text: string} {
  return {filename: songFilename(song), text: song.original};
}
