import {parseChordPro} from './chordpro.ts';
import {gripKey} from './personal.ts';
import type {Song, SongPersonal} from '../core/song.ts';

/** Tempo slik det vises på sangraden og i pillen. */
export function tempoText(tempo: number): string {
  return `${tempo} BPM`;
}

/**
 * Sangradens undertekst, i samme rekkefølge som pillene: faktisk toneart, personlig capo med
 * grepstoneart, alternativ stemming, takt og tempo. Capo 0, standard stemming og manglende tempo vises ikke.
 */
export function songDetails(
  song: Pick<Song, 'original' | 'title'>,
  personal: Pick<SongPersonal, 'capo' | 'tuning'> | undefined,
): string[] {
  const parsed = parseChordPro(song.original, song.title);
  const details = parsed.key ? [parsed.key] : [];
  if (personal?.capo) {
    const key = gripKey(parsed.key, personal.capo);
    details.push(`Capo ${personal.capo}${key ? `: ${key}` : ''}`);
  }
  if (personal?.tuning) details.push(`Stemming: ${personal.tuning}`);
  details.push(parsed.time);
  if (parsed.tempo) details.push(tempoText(parsed.tempo));
  return details;
}
