import {fetchLimited, type Get} from './song-files.ts';
import {LyricsWait, lyricsAddress, readLyrics} from '../domain/lyrics.ts';

/** Så lenge venter appen når LRCLIB ber den vente uten å si hvor lenge. */
const usualWait = 60;

/**
 * Søker etter sangtekster hos LRCLIB (#317), til `left` sier at brukeren har søkt på noe annet. `client` er navnet
 * appen oppgir. Kaster ved feil, og med `LyricsWait` når LRCLIB ber appen vente.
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
      return response.status === 429 ? new LyricsWait(usualWait) : new Error(`LRCLIB svarte ${response.status}.`);
    },
  });
  return readLyrics(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
}
