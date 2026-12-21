import type {AppEnvironment} from './environment.ts';
import {localSettings} from './storage/local-settings.ts';

/**
 * Om enheten har fått en ny versjon av appen siden sist (#319). Versjonen huskes med det samme, så hver versjon
 * meldes én gang. `used`: appen var i bruk her fra før, også om den ikke har husket noen versjon.
 */
export function takeNewVersion(
  settings: Pick<ReturnType<typeof localSettings>, 'get' | 'set'>,
  {sha, pr}: Pick<AppEnvironment, 'sha' | 'pr'>,
  used: boolean,
): boolean {
  const version = `${sha} ${pr}`;
  try {
    const seen = settings.get('app-version');
    if (seen === version) return false;
    settings.set('app-version', version);
    return seen !== null || used;
  } catch {
    return false; // Uten lagring ville meldingen kommet hver gang.
  }
}

/**
 * Leses før appen registrerer workeren sin: finnes den alt, er appen brukt på enheten før. Uten worker får
 * enheten heller ingen oppdatering å melde.
 */
export async function appUpdated(env: AppEnvironment): Promise<boolean> {
  const registration = await navigator.serviceWorker?.getRegistration(env.base).catch(() => undefined);
  return takeNewVersion(localSettings(env.namespace, localStorage), env, Boolean(registration));
}
