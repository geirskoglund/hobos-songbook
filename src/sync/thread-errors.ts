import {
  DeferredSync,
  ForeignLock,
  JobPending,
  PublicationInProgress,
  RetrySync,
  SyncFailure,
  type FailureInfo,
} from '../core/failure.ts';

/** An error as plain data: an error sent between threads loses its class and its own fields (#282). */
export interface SentError {
  kind: 'deferred' | 'pending' | 'publication' | 'foreign' | 'retry' | 'failure' | 'error' | 'other';
  name: string;
  message: string;
  stack?: string;
  reason?: DeferredSync['reason'];
  after?: number;
  info?: FailureInfo;
  cause?: string;
}
/** Only the kinds the screen tells apart; every other deferral is a plain one, every failure a SyncFailure. */
export function sentError(error: unknown): SentError {
  if (!(error instanceof Error)) return {kind: 'other', name: 'Error', message: ''};
  const sent = {
    name: error.name,
    message: error.message,
    stack: error.stack,
    ...(error.cause instanceof Error ? {cause: error.cause.name} : {}),
  };
  if (error instanceof ForeignLock) return {...sent, kind: 'foreign', after: error.after};
  if (error instanceof PublicationInProgress) return {...sent, kind: 'publication'};
  if (error instanceof RetrySync) return {...sent, kind: 'retry'};
  if (error instanceof JobPending) return {...sent, kind: 'pending', reason: error.reason};
  if (error instanceof DeferredSync) return {...sent, kind: 'deferred', reason: error.reason};
  if (error instanceof SyncFailure) return {...sent, kind: 'failure', info: error.info};
  return {...sent, kind: 'error'};
}
function revived(sent: SentError): Error {
  switch (sent.kind) {
    case 'foreign':
      return new ForeignLock(sent.after!);
    case 'publication':
      return new PublicationInProgress();
    case 'retry':
      return new RetrySync();
    case 'pending':
      return new JobPending(sent.reason!, sent.message);
    case 'deferred':
      return new DeferredSync(sent.reason!, sent.message);
    case 'failure':
      return new SyncFailure(sent.info!, sent.message);
    default:
      return new Error(sent.message);
  }
}
export function receivedError(sent: SentError): unknown {
  if (sent.kind === 'other') return {};
  const error = revived(sent);
  error.name = sent.name;
  error.stack = sent.stack;
  if (sent.cause) {
    const cause = new Error();
    cause.name = sent.cause;
    error.cause = cause;
  }
  return error;
}
