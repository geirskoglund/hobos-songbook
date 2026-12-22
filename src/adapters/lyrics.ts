import {fetchLimited, type Get} from './song-files.ts';
import {LyricsWait, lyricsAddress, readLyrics} from '../domain/lyrics.ts';

/**
 * Søker etter sangtekster hos LRCLIB (#317), til `left` sier at brukeren har søkt på noe annet. `client` er navnet
 * appen oppgir. Kaster ved feil, og med `LyricsWait` når LRCLIB ber appen vente og sier hvor lenge. Uten
 * ventetid venter appen ikke, men spør igjen neste gang brukeren trykker Søk.
 */
export async function fetchLyrics(
  query: string,
  left: AbortSignal,
  client: string,
  get?: Get,
): Promise<ReturnType<typeof readLyrics>> {
  const bytes = await fetchLimited(lyricsAddress(query), left, get, {
    headers: {'Lrclib-Client': client},
    refused(response) {
      const after = response.headers.get('Retry-After') ?? '';
      if (/^\d+$/.test(after.trim())) return new LyricsWait(Number(after));
      return new Error(`LRCLIB svarte ${response.status}.`);
    },
  });
  return readLyrics(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
}
