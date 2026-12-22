import {maxImportBytes} from '../domain/import.ts';
import type {RegisterEntry} from '../domain/song-register.ts';
import {approvedAddress} from '../domain/song-sources.ts';

/** Så lenge venter appen på hele filen. */
const patience = 10_000;

/** Nettet slik appen bruker det; byttes ut i tester. */
export type Get = (url: string, options: RequestInit) => Promise<Response>;
const browserGet: Get = (...request) => fetch(...request);

/**
 * Henter sangfilen fra GitHub (#315), til `left` sier at brukeren har gått videre. Kaster når den ikke kan hentes.
 * Adressen kontrolleres her, rett før hentingen, uansett hvor den kommer fra.
 */
export async function fetchSongFile(
  {source, url}: Pick<RegisterEntry, 'source' | 'url'>,
  left: AbortSignal,
  get: Get = browserGet,
): Promise<Uint8Array> {
  if (!approvedAddress(source, url)) throw new Error('Adressen er ikke godkjent.');
  return fetchLimited(url, left, get);
}

/**
 * Henter `url` fra en fremmed tjeneste, med de samme grensene for tid og størrelse (#315, #317). `refused` gir feilen
 * når tjeneren ikke svarer med innholdet.
 */
export async function fetchLimited(
  url: string,
  left: AbortSignal,
  get: Get = browserGet,
  {headers, refused}: {headers?: Record<string, string>; refused?: (response: Response) => Error} = {},
): Promise<Uint8Array> {
  left.throwIfAborted();
  const stopping = new AbortController(),
    stop = () => stopping.abort(),
    timer = setTimeout(stop, patience);
  left.addEventListener('abort', stop, {once: true});
  try {
    const response = await get(url, {
      signal: stopping.signal,
      ...(headers ? {headers} : {}),
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      // Nettleseren skal heller ikke legge igjen en kopi på enheten.
      cache: 'no-store',
    });
    if (!response.ok || !response.body) throw refused?.(response) ?? new Error(`Tjeneren svarte ${response.status}.`);
    return await limited(response.body);
  } finally {
    clearTimeout(timer);
    left.removeEventListener('abort', stop);
  }
}

/** Innholdet, til det blir større enn importen tar imot. Størrelsen tjeneren oppgir, brukes ikke. */
async function limited(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxImportBytes) {
      void reader.cancel().catch(() => {});
      throw new Error('Filen er for stor.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}
