import type {AppEnvironment} from './environment.ts';
import {localSettings} from './storage/local-settings.ts';

type Version = Pick<AppEnvironment, 'sha' | 'pr'>;
export const versionOf = ({sha, pr}: Version) => `${sha} ${pr}`;

/**
 * Om «Appen er oppdatert.» skal vises (#319): alltid når brukeren har trykket Oppdater, ellers én gang for hver
 * versjon enheten ikke har hatt før. `used`: appen var i bruk her fra før, også om den ikke har husket noen
 * versjon. `askedFrom`: versjonen brukeren trykket Oppdater i.
 */
export function takeNewVersion(
  settings: Pick<ReturnType<typeof localSettings>, 'get' | 'set'>,
  env: Version,
  used: boolean,
  askedFrom: string | null,
): boolean {
  const version = versionOf(env),
    asked = askedFrom !== null && askedFrom !== version;
  try {
    const had: string[] = JSON.parse(settings.get('app-versions') ?? '[]');
    if (had.includes(version)) return asked;
    settings.set('app-versions', JSON.stringify([...had, version].slice(-100)));
    return asked || had.length > 0 || used;
  } catch {
    return asked; // Uten lagring ville meldingen ellers kommet hver gang.
  }
}

/** Gjelder bare fanen der brukeren trykket, fram til den er lastet på nytt. */
const askedKey = 'update-asked-from';
export function updateAsked(env: AppEnvironment) {
  try {
    localSettings(env.namespace, sessionStorage).set(askedKey, versionOf(env));
  } catch {
    /* Uten lagring skal oppdateringen likevel gå. */
  }
}
function takeAsked(env: AppEnvironment) {
  try {
    const tab = localSettings(env.namespace, sessionStorage),
      asked = tab.get(askedKey);
    tab.remove(askedKey);
    return asked;
  } catch {
    return null;
  }
}

/**
 * Leses før appen registrerer workeren sin: finnes den alt, er appen brukt på enheten før. Uten worker får
 * enheten heller ingen oppdatering å melde.
 */
export async function appUpdated(env: AppEnvironment): Promise<boolean> {
  const registration = await navigator.serviceWorker?.getRegistration(env.base).catch(() => undefined);
  return takeNewVersion(localSettings(env.namespace, localStorage), env, Boolean(registration), takeAsked(env));
}
