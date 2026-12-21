import type {AppEnvironment} from './environment';
declare global {
  const __APP_ENV__: AppEnvironment;
  /** Loggen «Hva er nytt» for denne versjonen, laget av scripts/whats-new.mjs når appen bygges. */
  const __APP_LOG__: {date: string; points: string[]; technical: boolean}[];
}
