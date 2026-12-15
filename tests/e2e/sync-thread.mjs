/** Runs `script` first in the worker the sync engine runs in, before the worker's own code. */
export function inSyncWorker(context, script) {
  return context.route(/\/assets\/engine-worker-[^/]+\.js$/, async route => {
    const response = await route.fetch();
    await route.fulfill({response, body: `(${script})();\n${await response.text()}`});
  });
}
/** The worker the sync engine runs in. */
export const syncWorker = page => page.workers().find(worker => /\/engine-worker-[^/]+\.js$/.test(worker.url()));

/**
 * The clock of the sync worker follows `moveClock`, as the page's does: Playwright's own clock reaches only
 * the page. Call it before the page opens, together with `page.clock.install()`.
 */
export const workerClock = context =>
  inSyncWorker(context, () => {
    const RealDate = Date,
      now = Date.now.bind(Date),
      start = setTimeout.bind(self),
      stop = clearTimeout.bind(self),
      timers = new Map();
    let moved = 0;
    self.Date = class extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [now() + moved]));
      }
      static now = () => now() + moved;
    };
    self.setTimeout = (run, delay = 0, ...args) => {
      const fire = () => {
          timers.delete(id);
          run(...args);
        },
        id = start(fire, delay);
      timers.set(id, {due: now() + moved + delay, fire});
      return id;
    };
    self.clearTimeout = id => {
      timers.delete(id);
      stop(id);
    };
    self.moveClock = ms => {
      moved += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].due - b[1].due))
        if (timer.due <= now() + moved && timers.has(id)) {
          stop(id);
          timer.fire();
        }
    };
  });
/** Moves the clock on, in the page and in the sync worker. `how`: runFor or fastForward. */
export async function moveClock(page, ms, how = 'runFor') {
  await syncWorker(page)?.evaluate(ms => self.moveClock?.(ms), ms);
  await page.clock[how](ms);
}
