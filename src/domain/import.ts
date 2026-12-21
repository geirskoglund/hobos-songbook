import type {Song} from '../core/song.ts';
import {importable, importSong} from './song.ts';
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
function classifyImport(candidate: ImportCandidate, existing: Song[]): 'new' | 'possible-copy' {
  return existing.some(song => sameImportFilename(song.origin.filename, candidate.filename)) ? 'possible-copy' : 'new';
}
/** Feilen når importen stopper: sin egen tekst når årsaken er kjent. */
export const importFailure = (error: unknown) =>
  error instanceof Error ? error.message : 'Filen kunne ikke leses eller lagres. Prøv igjen.';
/** Den største filen importen leser (#190). */
export const maxImportBytes = 10_000_000;
/** En fil fra filvalget. Innholdet leses først når størrelsen er kontrollert. */
interface ImportFile {
  name: string;
  size: number;
  read(): Promise<Uint8Array>;
}
/** Det brukeren ser og svarer på under importen. Grensesnittet velger dialogene etter antall filer. */
interface ImportSteps {
  /** Hele biblioteket, for kopikontrollen. */
  existing(): Promise<Song[]>;
  progress(text: string): void;
  /** Filen er importert før: importer en kopi, hopp over den, eller stopp importen. */
  copy(filename: string): Promise<'import' | 'skip' | 'stop'>;
  /** Flere filer: filen blir ikke sang. Fortsett med neste, eller stopp importen. */
  problem(text: string): Promise<'continue' | 'stop'>;
  /** Lagrer sangen og svarer sangboken den ble lagret i, eller null når brukeren avbrøt bokvalget. */
  save(song: Song): Promise<string | null>;
}
/** Sanger lagret i runden, og med én fil teksten om hvorfor den ikke ble sang. */
interface ImportResult {
  saved: number;
  error?: string;
}
/** Leser filen til en sang, eller svarer teksten om hvorfor den ikke blir sang. */
async function readSong(file: ImportFile, songbookId: string): Promise<Song | string> {
  if (file.size > maxImportBytes) return `${file.name} er større enn 10 MB`;
  const unreadable = `Innholdet i ${file.name} kunne ikke leses`;
  if (!importable(file.name)) return unreadable;
  try {
    return await importSong(file.name, await file.read(), songbookId);
  } catch {
    return unreadable;
  }
}
/**
 * Importerer filene én og én, i rekkefølgen fra filvalget, til sangboken (#190). En feil ved lagringen
 * stopper importen og kastes videre; sangene som alt er lagret, blir liggende.
 */
export async function importFiles(files: ImportFile[], songbookId: string, steps: ImportSteps): Promise<ImportResult> {
  const several = files.length > 1;
  let saved = 0;
  for (const [index, file] of files.entries()) {
    steps.progress(several ? `Importerer ${index + 1} av ${files.length}…` : 'Leser og lagrer sangen…');
    const song = await readSong(file, songbookId);
    if (typeof song === 'string') {
      if (!several) return {saved, error: song};
      if ((await steps.problem(song)) === 'stop') break;
      continue;
    }
    if (classifyImport({filename: file.name}, await steps.existing()) === 'possible-copy') {
      const answer = await steps.copy(file.name);
      if (answer === 'stop') break;
      if (answer === 'skip') continue;
    }
    const book = await steps.save(song);
    if (!book) break;
    songbookId = book;
    saved++;
  }
  return {saved};
}
