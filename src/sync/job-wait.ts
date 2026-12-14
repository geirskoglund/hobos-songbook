/**
 * The waits before each question about a job already ordered from Dropbox, as for placing new files,
 * moving, deleting and making folders: growing intervals, about two minutes in all in the same run (#263).
 */
export const jobDelays = [0, 250, 750, 1500, 3000, 5000, 10_000, 15_000, 20_000, 30_000, 35_000];
/**
 * Waits `delay` ms before the next question about the job. The run is checked every 100 ms meanwhile, so
 * the lock is renewed when due and a stop is noticed at once (#171 4), by what the run knows in memory: the
 * local storage is not read (#269).
 */
export async function awaitJob(delay: number, check: () => Promise<void>) {
  for (let left = delay; left > 0; left -= 100) {
    await check();
    await new Promise(resolve => setTimeout(resolve, Math.min(left, 100)));
  }
  await check();
}
