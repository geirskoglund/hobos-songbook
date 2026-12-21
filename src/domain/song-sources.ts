/** De godkjente samlingene på GitHub, felles for registeret og appen. Rekkefølgen avgjør hvilken utgave som vinner når samme sang finnes i flere. */
export const collections: {source: string; repo: string; label?: string; namedByFile?: boolean}[] = [
  {source: 'chordprotools', repo: 'scottwdavidson/chordprotools'},
  {source: 'HarmonyHelper', repo: 'emorrison1962/HarmonyHelper'},
  {source: 'TUG', repo: 'TuesdayUkes/TUG'},
  {source: 'chordmaster', repo: 'perivar/chordmaster'},
  {source: 'setlists', repo: 'chordpro-setlists/setlists'},
  {
    source: 'california-bloodlines-archiver',
    repo: 'segiddins/california-bloodlines-archiver',
    label: 'c-b-a',
  },
  // Tittel og artist leses fra filnavnet: «tittel - artist».
  {source: 'sidechannelio', repo: 'sidechannelio/songs', namedByFile: true},
];
const server = 'https://raw.githubusercontent.com/';

/** Navnet på samlingen slik brukeren ser det. */
export const sourceLabel = (source: string) => collections.find(known => known.source === source)?.label ?? source;
/** Adressen filene i samlingen `repo` begynner med. */
export const collectionAddress = (repo: string) => `${server}${repo}/`;
/** Sangfiler i samlingene. Dokumenter tas ikke med: de ville blitt pakket ut. */
export const songFile = (name: string) => /\.(cho|chopro|chordpro|crd|pro)$/i.test(name);
/** Kontrolltegn, usynlige formateringstegn, linje- og avsnittsskiller og halve tegn. */
export const unsafeCharacters = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

/** Adressen er en sangfil i den godkjente samlingen `source`. */
export function approvedAddress(source: string, url: string): boolean {
  const collection = collections.find(known => known.source === source);
  if (!collection || !url.startsWith(collectionAddress(collection.repo))) return false;
  if (/[?#\\]|%2f|%5c/i.test(url)) return false;
  try {
    // En adresse som endres når den tolkes, kan peke et annet sted enn den ser ut til, for eksempel med «..».
    return new URL(url).href === url && !unsafeCharacters.test(decodeURIComponent(url)) && songFile(url);
  } catch {
    return false;
  }
}
/** Filnavnet i en godkjent adresse. */
export const addressFilename = (url: string) => decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
