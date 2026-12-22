import {appUpdates} from './app-update-flow.ts';
import type {Messages} from './ui/messages.ts';

export function startAppUpdates(beforeReload: (focusId: string | null) => void | Promise<void>, messages: Messages) {
  const env = __APP_ENV__;
  const button = document.querySelector<HTMLButtonElement>('#update')!;
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) {
    button.hidden = true;
    return;
  }
  const {check, updateNow} = appUpdates({
    env,
    workers: navigator.serviceWorker,
    workerURL: new URL(`${env.base}sw.js`, location.origin).href,
    page: document.documentElement,
    button,
    messages,
    beforeReload,
    reload: () => location.reload(),
    online: () => navigator.onLine,
    focusId: () => document.activeElement?.id || null,
  });
  const checkWhenVisible = () => {
    if (document.visibilityState === 'visible') void check();
  };
  window.addEventListener('online', checkWhenVisible);
  window.addEventListener('focus', checkWhenVisible);
  document.addEventListener('visibilitychange', checkWhenVisible);
  setInterval(checkWhenVisible, 60_000);
  void check();
  return {updateNow};
}
