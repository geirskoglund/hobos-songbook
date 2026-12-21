import {appUpdates} from './app-update-flow.ts';
import type {Messages} from './ui/messages.ts';

export function startAppUpdates(beforeReload: (focusId: string | null) => void | Promise<void>, messages: Messages) {
  const env = __APP_ENV__;
  const offline = document.querySelector<HTMLElement>('#offline-status')!;
  const status = document.querySelector<HTMLElement>('#update-status')!;
  const button = document.querySelector<HTMLButtonElement>('#update')!;
  if (import.meta.env.DEV) {
    offline.textContent = 'Offline-oppsettet prøves i produksjonsbygget.';
    button.hidden = true;
    return;
  }
  if (!('serviceWorker' in navigator)) {
    offline.textContent = 'Denne nettleseren støtter ikke offline-oppsettet.';
    button.hidden = true;
    return;
  }
  const {check, updateNow} = appUpdates({
    env,
    workers: navigator.serviceWorker,
    workerURL: new URL(`${env.base}sw.js`, location.origin).href,
    offline,
    status,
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
