import type {Song, SongPersonal} from '../core/song.ts';
import {songFilename} from './import.ts';
import {parseChordPro} from './chordpro.ts';
import {documentFile, readDocument} from './document.ts';
import {pdfFile, readPdf} from './pdf.ts';
const acceptedExtensions = '.cho,.chordpro,.chopro,.crd,.pro,.chord,.txt,.docx,.odt,.rtf,.pdf';
export function decodeSong(bytes: Uint8Array): string {
  let original: string;
  try {
    original = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
  } catch {
    throw new Error('Filen kan ikke leses som UTF-8. Lagre den som UTF-8 og prøv igjen.');
  }
  if (!original.replace(/^\uFEFF/, '').trim()) throw new Error('Filen er tom. Velg en fil med sangtekst.');
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(original))
    throw new Error('Filen ser ut til å være binær. Velg en tekstfil i ChordPro- eller TXT-format.');
  return original;
}
/** Endelsene importen tar imot. */
export const importable = (filename: string) =>
  acceptedExtensions.split(',').some(extension => filename.toLowerCase().endsWith(extension));
const titleTag = /^\{(?:title|t)(?:(?:\s*:\s*|\s+).*?)?\s*\}$/i;
/**
 * Teksten med `{title: <filnavn uten endelse>}` først, etter en eventuell BOM, når den ikke har en title-
 * eller t-tagg (#190). Linjeskiftet er filens eget; resten av teksten er uendret.
 */
export function withTitle(text: string, filename: string) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  if (lines.some(line => titleTag.test(line.trim()))) return text;
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '',
    eol = /\r\n|\n|\r/.exec(text)?.[0] ?? '\n';
  return `${bom}{title: ${filename.replace(/\.[^.]+$/, '') || filename}}${eol}${text.slice(bom.length)}`;
}
export function createSong(filename: string, bytes: Uint8Array, songbookId: string): Song {
  if (!importable(filename))
    throw new Error(
      'Velg en ChordPro-fil (.cho, .chordpro, .chopro, .crd, .pro, .chord), .txt, .docx, .odt, .rtf eller .pdf.',
    );
  if (pdfFile(filename)) throw new Error('En PDF leses av importSong.');
  // Et Word-, LibreOffice- eller RTF-dokument blir ren tekst; bare tekstfiler har en kilde som kopieres til Originals.
  const source = documentFile(filename) ? undefined : decodeSong(bytes);
  return songFrom(filename, withTitle(source ?? readDocument(filename, bytes), filename), songbookId, source);
}
/** Som createSong, men leser også PDF (#193). En PDF blir ren tekst, uten kopi i Originals. */
export async function importSong(filename: string, bytes: Uint8Array, songbookId: string): Promise<Song> {
  if (!pdfFile(filename)) return createSong(filename, bytes, songbookId);
  return songFrom(filename, withTitle(await readPdf(bytes), filename), songbookId);
}
function songFrom(filename: string, original: string, songbookId: string, source?: string): Song {
  const parsed = parseChordPro(original, filename.replace(/\.[^.]+$/, '') || filename);
  return {
    id: crypto.randomUUID(),
    songbookId,
    original,
    title: parsed.title,
    key: parsed.key,
    origin: {kind: 'local', filename, importedAt: new Date().toISOString()},
    ...(source === undefined || source === original ? {} : {source}),
  };
}
/** A song fetched from an import's shared folder. Its file content is read-only (#101 F16). */
export const importedSong = (song: Pick<Song, 'origin'>) => song.origin.kind === 'external';
/** Det personlige laget til sangen `id`, kopiert fra en annen sang, med markeringene forankret i `id`. */
export function copyPersonal(personal: SongPersonal, id: string): SongPersonal {
  const copied = structuredClone(personal);
  copied.songId = id;
  for (const annotation of Object.values(copied.annotations ?? {})) annotation.anchor.songId = id;
  return copied;
}
/**
 * #202: Kopier til sangbok. Kopien er en ny, egen sang `id` i sangboken `songbookId`, med samme innhold og
 * et identisk personlig lag. Den har filnavnet til sangfilen og ingen kildefil, så den får ingen kopi i
 * Originals; en kopi av en importert sang er en vanlig egen sang.
 */
export function copySong(song: Song, personal: SongPersonal | undefined, id: string, songbookId: string) {
  const copy: Song = {
    id,
    songbookId,
    original: song.original,
    title: song.title,
    key: song.key,
    origin: {kind: 'local', filename: song.origin.filename && songFilename(song), importedAt: song.origin.importedAt},
  };
  return {song: copy, personal: personal && copyPersonal(personal, id)};
}
