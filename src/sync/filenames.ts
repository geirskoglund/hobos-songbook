import type {Song} from '../core/song.ts';
import {safeFilename} from '../domain/import.ts';

export {songFilename, setlistFilename} from '../domain/import.ts';
export const originalFilename = (song: Song) =>
  song.origin.filename && /\.(txt|chordpro|chopro|crd|pro|chord)$/i.test(song.origin.filename)
    ? safeFilename(song.origin.filename)
    : null;
export function numberedPath(path: string, number: number) {
  if (number === 1) return path;
  const dot = path.lastIndexOf('.'),
    slash = path.lastIndexOf('/');
  return dot > slash ? `${path.slice(0, dot)} (${number})${path.slice(dot)}` : `${path} (${number})`;
}
