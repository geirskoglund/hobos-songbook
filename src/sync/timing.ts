import type {AppEnvironment} from '../environment.ts';
import type {ApiEvent} from '../core/sync-model.ts';

/**
 * Timing log: where a sync run spends its time, what started it and why it was deferred.
 * It holds operation names, the kind of file, statuses, milliseconds and the app's own fixed
 * wording only, never song names, paths or content, and it is never uploaded, so measuring adds
 * no Dropbox calls.
 */
interface Step {
  at: number;
  ms: number;
  name: string;
  status?: number;
  kind?: string;
}
/** The kind of file a call concerns, in the words the log shows. */
const kinds: Record<NonNullable<ApiEvent['resource']>, string> = {
  content: 'sang',
  personal: 'personlig',
  control: 'styring',
  staging: 'mellomlager',
  folder: 'mappe',
  mixed: 'blandet',
  other: 'annet',
};
interface TimingRun {
  started: string;
  manual: boolean;
  outcome: 'ok' | 'failed' | 'deferred';
  /** What started the run, such as Synkroniser or a local change. Missing in runs saved before #260. */
  trigger?: string;
  /** Why a deferred run stopped. */
  reason?: string;
  totalMs: number;
  steps: Step[];
}
const runLimit = 10,
  stepLimit = 300;

export function syncTiming(env: AppEnvironment, now: () => number = () => performance.now()) {
  const key = `${env.namespace}:sync-timing-v1`;
  let runs: TimingRun[] = [],
    current: {start: number; run: TimingRun; marks: Map<string, number>} | null = null;
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(saved)) runs = saved.slice(-runLimit);
  } catch {
    /* A missing timing log is not an error. */
  }
  const save = () => {
    try {
      localStorage.setItem(key, JSON.stringify(runs));
    } catch {
      /* Timing never affects sync. */
    }
  };
  const push = (step: Step) => {
    if (current && current.run.steps.length < stepLimit) current.run.steps.push(step);
  };
  return {
    begin(manual: boolean, trigger: string) {
      current = {
        start: now(),
        marks: new Map(),
        run: {started: new Date().toISOString(), manual, trigger, outcome: 'ok', totalMs: 0, steps: []},
      };
    },
    /**
     * A Dropbox call; the adapter reports it when the reply has arrived. `ended`: when that was, for a call
     * the sync worker made and the screen hears of later (#282).
     */
    request(event: ApiEvent, ended = now()) {
      if (!current) return;
      const ms = Math.round(event.durationMs);
      push({
        at: Math.max(0, Math.round(Math.min(ended, now()) - current.start - ms)),
        ms,
        name: event.operation,
        status: event.status,
        ...(event.resource ? {kind: kinds[event.resource]} : {}),
      });
    },
    /** Start or end a named part of the run, such as waiting for the lock. */
    phase(name: string) {
      if (!current) return;
      const at = now() - current.start,
        begun = current.marks.get(name);
      if (begun === undefined) current.marks.set(name, at);
      else {
        current.marks.delete(name);
        push({at: Math.round(begun), ms: Math.round(at - begun), name: `[${name}]`});
      }
    },
    end(outcome: TimingRun['outcome'], reason?: string) {
      if (!current) return;
      const run = current.run;
      run.outcome = outcome;
      if (reason) run.reason = reason;
      run.totalMs = Math.round(now() - current.start);
      run.steps.sort((a, b) => a.at - b.at);
      current = null;
      runs = [...runs, run].slice(-runLimit);
      save();
    },
    has: () => runs.length > 0,
    text(): string {
      return [
        `Synklogg ${env.name} ${env.sha.slice(0, 7)}${env.pr ? ` PR ${env.pr}` : ''}`,
        ...runs.map(timingText),
      ].join('\n\n');
    },
  };
}

/** Time with at least one call underway; calls that run at the same time count once. */
function waitingMs(calls: readonly Step[]) {
  let waited = 0,
    reached = 0;
  for (const call of [...calls].sort((a, b) => a.at - b.at)) {
    const end = call.at + call.ms;
    if (end > reached) waited += end - Math.max(call.at, reached);
    reached = Math.max(reached, end);
  }
  return waited;
}

function timingText(run: TimingRun) {
  const calls = run.steps.filter(step => !step.name.startsWith('[')),
    callMs = waitingMs(calls),
    totals = new Map<string, {count: number; ms: number}>();
  for (const call of calls) {
    const name = call.kind ? `${call.name} (${call.kind})` : call.name,
      total = totals.get(name) ?? {count: 0, ms: 0};
    total.count++;
    total.ms += call.ms;
    totals.set(name, total);
  }
  return [
    `${run.started} ${run.manual ? 'manuell' : 'automatisk'} ${run.outcome}: ${run.totalMs} ms, ` +
      `${calls.length} kall, venter på Dropbox ${callMs} ms, utenom kall ${Math.max(0, run.totalMs - callMs)} ms`,
    ...(run.trigger ? [`  Startet av: ${run.trigger}`] : []),
    ...(run.reason ? [`  Utsatt: ${run.reason}`] : []),
    ...[...totals].map(([name, total]) => `  ${name}: ${total.count} kall, ${total.ms} ms`),
    '  Tidslinje (start ms, varighet ms):',
    ...run.steps.map(
      step =>
        `  ${step.at} +${step.ms} ${step.name}${step.kind ? ` (${step.kind})` : ''}${step.status === undefined ? '' : ` ${step.status}`}`,
    ),
  ].join('\n');
}
