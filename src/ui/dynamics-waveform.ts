import type {DynamicLevel} from '../domain/chordpro.ts';

/** Full width in px of the strokes at each level. The song has a fixed 30 px margin. */
const fullWidth: Record<DynamicLevel, number> = {1: 3.5, 2: 8.5, 3: 14, 4: 19.5, 5: 25};
const attack = 3;
/** Share of the variation in a recording that is kept, so that the levels are easy to tell apart. */
const variation = 0.7;
const spacing = 2;
export const strokeHeight = 1.3;
/** Widest possible stroke: the attack at level 5. */
export const waveformWidth = fullWidth[5] + attack;

export interface LevelStart {
  y: number;
  level: DynamicLevel;
}
export interface Stroke extends LevelStart {
  width: number;
}

/**
 * Half a waveform from the top of the song and down. The variation is decoration and shows no sound.
 * The fixed seed gives the same strokes for the same layout.
 */
export function dynamicsWaveform(starts: LevelStart[], height: number): Stroke[] {
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const strokes: Stroke[] = [];
  let index = 0,
    rising = false,
    envelope = 0.8;
  for (let y = 0; y + strokeHeight <= height; y += spacing) {
    while (starts[index + 1] && y >= starts[index + 1].y) {
      rising = starts[index + 1].level > starts[index].level;
      index++;
    }
    const {level, y: start} = starts[index];
    envelope += (0.45 + 0.55 * random() - envelope) * 0.35;
    const swell = 0.85 + 0.15 * Math.sin(y / 23) * Math.sin(y / 61);
    const recorded = Math.min(1, (random() < 0.13 ? 1 : envelope * (0.55 + 0.5 * random())) * swell + 0.05);
    const width =
      rising && y - start < 2 * spacing
        ? fullWidth[level] + attack
        : fullWidth[level] * (1 - variation * (1 - recorded));
    strokes.push({y, level, width: Math.max(1, width)});
  }
  return strokes;
}
