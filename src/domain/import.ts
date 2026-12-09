import type {Song} from '../core/song.ts';
interface ImportCandidate {
  filename: string;
}
export const sameImportFilename = (a: string, b: string) => Boolean(a) && a === b;
/** Et filnavn uten tegn Dropbox ikke tillater. */
export const safeFilename = (name: string) => name.replace(/[\\/<>:"|?*\u0000-\u001f]/g, '_');
/** Filnavnet en ny sangfil får. */
export const songFilename = (song: Song) =>
  `${safeFilename(song.origin.filename ? song.origin.filename.replace(/\.[^.]+$/, '') : song.title) || 'Sang'}.cho`;
/** Filnavnet en ny setliste får. Navnet inne i filen gjelder; filnavnet endres ikke senere. */
export const setlistFilename = (name: string) => `${safeFilename(name).trim() || 'Setliste'}.setlist`;
/** Keep import identity policy independent of UI/storage; source identity can extend this input later. */
export function classifyImport(candidate: ImportCandidate, existing: Song[]): 'new' | 'possible-copy' {
  return existing.some(song => sameImportFilename(song.origin.filename, candidate.filename)) ? 'possible-copy' : 'new';
}
