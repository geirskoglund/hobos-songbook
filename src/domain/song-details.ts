import {parseChordPro} from './chordpro.ts';
import {gripKey} from './personal.ts';
import {maxTempo} from './tempo.ts';
import type {Song, SongPersonal} from '../core/song.ts';

/** Tempo slik det vises på sangraden og i pillen. */
export function tempoText(tempo: number): string {
  return `${tempo} BPM`;
}

/** Tempoet som vises: det personlige når det er satt (1–1200), ellers sangens. */
export function shownTempo(song: number | null, personal: Pick<SongPersonal, 'tempo'> | undefined): number | null {
  const own = personal?.tempo;
  return typeof own === 'number' && Number.isInteger(own) && own > 0 && own <= maxTempo ? own : song;
}

/**
 * Sangradens undertekst, i samme rekkefølge som pillene: faktisk toneart, personlig capo med
 * grepstoneart, alternativ stemming, takt og tempo, personlig foran sangens. Capo 0, standard stemming og manglende tempo vises ikke.
 */
export function songDetails(
  song: Pick<Song, 'original' | 'title'>,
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
  const tempo = shownTempo(parsed.tempo, personal);
  if (tempo) details.push(tempoText(tempo));
  return details;
}
