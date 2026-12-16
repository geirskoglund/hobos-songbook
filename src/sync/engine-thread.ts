import type {SavedName} from '../adapters/dropbox-saved.ts';
import type {ApiEvent} from '../core/sync-model.ts';
import type {PublicationChoice, PublicationResult, PublicationView} from './model.ts';
import type {Resolution, SyncState} from './state.ts';
import {receivedError, type SentError} from './thread-errors.ts';

/**
 * Synkmotoren kjører i en egen arbeidstråd, så den ikke kan stoppe skjermen: vanlig synk (#282),
 * publisering og deling (#283).
 * Skjermen eier køen mellom fanene, statusen, feilmeldingene, konfliktvalgene og tidsloggen;
 * arbeidstråden (engine-worker.ts) eier kjøringen av motoren, med sin egen forbindelse til Dropbox og
 * til den lokale lagringen.
 */
export type EngineWork =
  | {operation: 'sync'; manual: boolean; resolution?: Resolution}
  /** Visningen av hva som kan publiseres. */
  | {operation: 'publication'}
  /** `canRetry`: et nytt forsøk følger hvis Dropbox-versjonen er endret. */
  | {operation: 'publish'; choices: PublicationChoice[]; canRetry: boolean}
  /** Delingslenken til sangboken. */
  | {operation: 'share'; bookId: string};
export interface EngineResults {
  sync: SyncState;
  publication: PublicationView;
  publish: PublicationResult;
  share: string;
}
export type EngineRequest = EngineWork & {
  accountId: string;
  /** Første forsøk; de neste deler ventetiden mot Dropbox med det. */
  first: boolean;
};
export type ToEngine =
  | ({type: 'run'; run: number; stopped: boolean; busy: boolean} & EngineRequest)
  /** Kjøringen skal ikke fortsette: en sang er åpnet, eller tilkoblingen er endret. */
  | {type: 'stop'}
  /** Forespørsler som venter på Dropbox, avbrytes. */
  | {type: 'cancel'}
  /**
   * En import pågår; synken venter da. Et sidebytte uten åpen fil meldes ikke: det varer et øyeblikk, og
   * skal ikke avbryte kjøringen. Åpnes en fil, stoppes den med `stop`.
   */
  | {type: 'busy'; busy: boolean};
/** Feilen har et nummer, så en feil meldt underveis kjennes igjen når den også avslutter kjøringen. */
export type NumberedError = SentError & {id: number};
export type FromEngine =
  /** `ended`: da svaret kom, i millisekunder siden 1970. */
  | {type: 'request'; event: ApiEvent; ended: number}
  /** Arbeidstråden har lagret en verdi for Dropbox-forbindelsen. */
  | {type: 'saved'; name: SavedName}
  | {type: 'changed'; run: number}
  | {type: 'failed'; run: number; error: NumberedError}
  | {
      type: 'ended';
      run: number;
      /** Kjøringen har tatt inn noe fra Dropbox. */
      received: boolean;
      /** Det var ingen lokale endringer å sende. */
      idle: boolean;
      result?: EngineResults[keyof EngineResults];
      error?: NumberedError;
      /** Dropbox har avvist den lagrede tilgangen underveis. */
      lost?: NumberedError;
    };
type EngineWorker = Pick<Worker, 'postMessage' | 'terminate'> & {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
};
interface RunHooks {
  valid(): boolean;
  changed?(): void;
  failed?(error: unknown): void;
  idle?(): void;
  received?(): void;
  lost?(failure: unknown): void;
}

export function engineThread(
  hooks: {
    request(event: ApiEvent, ended: number): void;
    saved(name: SavedName): Promise<void>;
    busy(): boolean;
  },
  open: () => EngineWorker = () =>
    new Worker(new URL('./engine-worker.ts', import.meta.url), {type: 'module'}) as EngineWorker,
) {
  let worker: EngineWorker | undefined,
    runs = 0,
    current: {run: number; hear(message: FromEngine): void; lost(error: unknown): void} | undefined;
  const send = (message: ToEngine) => worker?.postMessage(message);
  function start() {
    if (worker) return;
    const started = open();
    worker = started;
    started.onmessage = event => {
      const message = event.data as FromEngine;
      if (message.type === 'request') hooks.request(message.event, message.ended);
      else if (message.type === 'saved') void hooks.saved(message.name);
      else if (message.run === current?.run) current.hear(message);
    };
    // En arbeidstråd som har stoppet, svarer aldri mer: kjøringen feiler, og den neste får en ny.
    started.onerror = started.onmessageerror = () => {
      started.terminate();
      if (worker !== started) return;
      worker = undefined;
      current?.lost(new Error('Arbeidstråden for synk stoppet.'));
    };
  }
  async function run<Request extends EngineRequest>(
    request: Request,
    callbacks: RunHooks,
  ): Promise<EngineResults[Request['operation']]> {
    start();
    const run = ++runs,
      errors = new Map<number, unknown>();
    const received = (sent: NumberedError) => {
      if (!errors.has(sent.id)) errors.set(sent.id, receivedError(sent));
      return errors.get(sent.id);
    };
    try {
      return await new Promise<EngineResults[Request['operation']]>((resolve, reject) => {
        current = {
          run,
          lost: reject,
          hear(message) {
            if (message.type === 'changed') callbacks.changed?.();
            else if (message.type === 'failed') callbacks.failed?.(received(message.error));
            else if (message.type === 'ended') {
              if (message.received) callbacks.received?.();
              if (message.idle) callbacks.idle?.();
              if (message.lost) callbacks.lost?.(received(message.lost));
              if (message.error) reject(received(message.error));
              else resolve(message.result as EngineResults[Request['operation']]);
            }
          },
        };
        send({type: 'run', run, ...request, stopped: !callbacks.valid(), busy: hooks.busy()});
      });
    } finally {
      current = undefined;
    }
  }
  return {
    /** Starter arbeidstråden sammen med appen, så den alltid er av samme utgave. */
    start,
    run,
    stop: () => send({type: 'stop'}),
    cancel: () => send({type: 'cancel'}),
    busyChanged: () => send({type: 'busy', busy: hooks.busy()}),
  };
}
