/** Det appen trenger av nettleserens skjermvåken-funksjon (Screen Wake Lock). */
interface ScreenLock {
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}
export interface ScreenWakeApi {
  request(type: 'screen'): Promise<ScreenLock>;
}
export interface ScreenWakeState {
  enabled: boolean;
  visible: boolean;
  page: string;
}

/** Sangflaten, setlistens detaljside og sidene som åpnes fra den. Setlisteoversikten er ikke med. */
const awakePages = ['reader', 'setlist', 'setlist-entry'];

/**
 * Holder skjermen våken mens en sang eller setliste er åpen og valget er på. Appen ber bare når
 * behovet oppstår (åpning, retur, appen synlig igjen, valget slått på), aldri mer enn én gang om
 * gangen. Avslag og manglende støtte er stille.
 */
export function screenWake(api: ScreenWakeApi | undefined) {
  const state: ScreenWakeState = {enabled: true, visible: true, page: ''};
  let held: ScreenLock | undefined,
    pending = false,
    wanted = false;
  const want = () => Boolean(api) && state.enabled && state.visible && awakePages.includes(state.page);
  const quietly = (lock: ScreenLock) => void lock.release().catch(() => {});
  function request() {
    let call: Promise<ScreenLock>;
    try {
      call = api!.request('screen');
    } catch {
      return;
    }
    pending = true;
    call.then(
      lock => {
        pending = false;
        if (!want()) return quietly(lock);
        held = lock;
        lock.addEventListener('release', () => {
          if (held === lock) held = undefined;
        });
      },
      () => {
        pending = false;
      },
    );
  }
  function update(change: Partial<ScreenWakeState>) {
    Object.assign(state, change);
    const now = want();
    if (now && !wanted && !held && !pending) request();
    if (!now && held) {
      const lock = held;
      held = undefined;
      quietly(lock);
    }
    wanted = now;
  }
  return {supported: Boolean(api), update};
}

/** Bryteren «Hold skjermen våken»: deaktivert og av når enheten mangler støtte. */
export function keepAwakeSwitch(supported: boolean, stored: boolean) {
  return {checked: supported && stored, disabled: !supported, unsupported: !supported};
}

/** Uten støtte beholdes det lagrede valget, så det gjelder som før på andre enheter. */
export function savedKeepAwake(supported: boolean, checked: boolean, stored: boolean) {
  return supported ? checked : stored;
}
