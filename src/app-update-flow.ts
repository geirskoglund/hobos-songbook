import {workerBuild} from './worker-build.ts';
import type {AppEnvironment} from './environment.ts';
import type {Messages} from './ui/messages.ts';
import {updateCase, updatedCase} from './ui/app-update-messages.ts';

/** Det oppdateringen trenger fra nettleseren og siden. Gis inn, så reglene kan prøves uten nettleser. */
export interface UpdateParts {
  env: AppEnvironment;
  workers: Pick<ServiceWorkerContainer, 'controller' | 'getRegistration' | 'register' | 'addEventListener'>;
  workerURL: string;
  offline: Pick<HTMLElement, 'textContent' | 'dataset'>;
  status: Pick<HTMLElement, 'textContent'>;
  button: Pick<HTMLButtonElement, 'textContent' | 'disabled' | 'addEventListener'>;
  messages: Messages;
  beforeReload: (focusId: string | null) => void | Promise<void>;
  /** Laster siden på nytt med den nye versjonen. */
  reload: () => void;
  online: () => boolean;
  /** Elementet som har fokus, så det får fokus igjen etter oppdateringen. */
  focusId: () => string | null;
  build?: (worker: ServiceWorker, env: AppEnvironment) => Promise<AppEnvironment | null>;
}

/**
 * Ser etter, melder og tar i bruk en ny versjon av appen (#294). Gir `check`, som appen kaller når brukeren
 * kommer tilbake til den, og `updateNow`, for en knapp i en annen melding (#313).
 */
export function appUpdates({
  env,
  workers,
  workerURL,
  offline,
  status,
  button,
  messages,
  beforeReload,
  reload: reloadPage,
  online,
  focusId,
  build: buildOf = workerBuild,
}: UpdateParts) {
  const ready = () => {
    offline.textContent = 'Klart for bruk uten nett';
    offline.dataset.ready = 'true';
  };
  /** Workeren som fulgte siden fra start. Den er aldri en ny versjon, også når siden er nyere enn den. */
  let initialController = workers.controller;
  let registration: ServiceWorkerRegistration | undefined;
  let checking = false,
    applying = false,
    reloadAvailable = false,
    manualRequested = false;
  let announced: ServiceWorker | null = null,
    activationTarget: ServiceWorker | null = null;
  let inspection = 0;
  let activationTimer: ReturnType<typeof setTimeout> | undefined;
  let reloadFocusId: string | null = null;
  const watched = new WeakSet<ServiceWorker>();
  const builds = new WeakMap<ServiceWorker, Promise<AppEnvironment | null>>();
  let reloading = false;
  let message: ReturnType<Messages['begin']> | undefined;
  /** Versjonen brukeren har fått melding om. Lukkes meldingen, kommer den ikke tilbake for samme versjon. */
  let told: string | undefined;
  /** Brukeren har trykket Oppdater, og versjonen vurderes på nytt. Da meldes den ikke, den tas i bruk. */
  let choosing = false;
  /**
   * Brukeren har trykket Oppdater nå i en annen melding (#313): en ny versjon tas i bruk så snart den er klar.
   * Meldingen med knappen står, så verken fremdrift eller feil får en egen.
   */
  let quiet = false;
  const updateButton = {label: 'Oppdater', run: () => void applyUpdate(true)};
  const beginMessage = () => (message = messages.begin(updateCase));
  function failed(text: string) {
    applying = false;
    button.disabled = false;
    status.textContent = text;
    if (!quiet) message?.error(text, updateButton);
    quiet = false;
  }
  const reload = async () => {
    if (reloading) return;
    reloading = true;
    try {
      await beforeReload(reloadFocusId);
      reloadPage();
    } catch (error) {
      reloading = false;
      failed(error instanceof Error ? error.message : 'Kunne ikke lagre endringene før oppdatering. Prøv igjen.');
    }
  };
  const matches = (worker: ServiceWorker | null) => worker?.scriptURL === workerURL;
  function clearNotice() {
    if (announced) {
      status.textContent = '';
      // Brukeren lukket den ikke selv, så samme versjon kan meldes igjen.
      if (message?.open()) told = undefined;
      message?.end();
    }
    announced = null;
    reloadAvailable = false;
    button.textContent = 'Se etter oppdatering';
  }
  /** Fantes det ingen ny versjon, og ingen lastes ned, gjelder ikke Oppdater nå en som kommer senere. */
  function noneFound() {
    if (!checking && !registration?.installing) quiet = false;
  }
  async function inspect() {
    if (registration?.active?.state === 'activated') ready();
    const installing = registration?.installing;
    if (installing && !watched.has(installing)) {
      watched.add(installing);
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' || installing.state === 'activated') void inspect();
        else if (installing.state === 'redundant' && !registration?.waiting) {
          quiet = false;
          status.textContent = 'Oppdateringen kunne ikke lastes ned. Prøv igjen når nettet er tilgjengelig.';
        }
      });
    }
    const candidate =
      registration?.waiting ??
      (workers.controller !== initialController && matches(workers.controller) ? workers.controller : null);
    if (applying) return 'none';
    if (!candidate) {
      clearNotice();
      return 'none';
    }
    const epoch = ++inspection;
    let build = builds.get(candidate);
    if (!build) {
      build = buildOf(candidate, env);
      builds.set(candidate, build);
    }
    const info = await build;
    if (!info) builds.delete(candidate); // A timeout is not proof of any version; retry later.
    if (epoch !== inspection || applying || candidate !== (registration?.waiting ?? workers.controller)) return 'stale';
    if (!info) {
      noneFound();
      clearNotice();
      return 'unknown';
    }
    if (info.sha === env.sha && info.pr === env.pr) {
      noneFound();
      clearNotice();
      return 'same';
    }
    announced = candidate;
    reloadAvailable = registration?.waiting !== candidate;
    status.textContent = 'En ny versjon er klar.';
    const version = `${info.sha} ${info.pr}`;
    if (version !== told && !quiet) {
      told = version;
      if (!choosing) {
        // Den nyeste meldingen gjelder: «Appen er oppdatert.» forsvinner (#325).
        messages.close(updatedCase);
        beginMessage().info('En ny versjon av appen er tilgjengelig.', updateButton);
      }
    }
    button.textContent = 'Oppdater appen';
    if (quiet) void takeUpdate();
    return 'different';
  }
  workers.addEventListener('controllerchange', () => {
    if (!matches(workers.controller)) return;
    if (applying && workers.controller === activationTarget) {
      clearTimeout(activationTimer);
      void reload(); // reload() viser selv feilen, og lytteren har ingen som venter.
    } else void inspect();
  });
  async function check(manual = false) {
    if (applying) return;
    if (checking) {
      if (manual) {
        manualRequested = true;
        button.disabled = true;
        status.textContent = 'Ser etter oppdatering…';
      }
      return;
    }
    checking = true;
    let result: Awaited<ReturnType<typeof inspect>> = 'none';
    if (manual) {
      button.disabled = true;
      status.textContent = 'Ser etter oppdatering…';
    }
    try {
      if (!registration) {
        const existing = await workers.getRegistration(env.base);
        if (existing && new URL(existing.scope).pathname === env.base) {
          registration = existing;
          // Åpnes siden utenom workeren, som ved tvungen omlasting, må workeren ta den over (#314). Ellers har den
          // ingen sider, og nettleseren tar i bruk en ny versjon uten at brukeren har trykket Oppdater.
          const {active} = registration;
          if (active && !workers.controller) {
            // En worker som er i ferd med å tas i bruk, overtar siden selv, og kan være en ny versjon.
            if (active.state === 'activated') initialController = active;
            active.postMessage({type: 'CLAIM'});
          }
          registration.addEventListener('updatefound', () => {
            void inspect();
          });
          void inspect();
        }
      }
      if (online()) {
        if (!registration) {
          registration = await workers.register(workerURL, {scope: env.base, updateViaCache: 'none'});
          if (new URL(registration.scope).pathname !== env.base) throw new Error('Feil worker-scope.');
          registration.addEventListener('updatefound', () => {
            void inspect();
          });
        } else await registration.update();
      } else if (!registration) offline.textContent = 'Åpne appen på nett for å gjøre den klar for bruk uten nett.';
      result = await inspect();
      if ((manual || manualRequested) && !announced && result !== 'stale') {
        status.textContent =
          result === 'unknown'
            ? 'Kunne ikke bekrefte versjonen. Prøv igjen.'
            : !online()
              ? 'Koble til nett for å se etter oppdateringer.'
              : registration?.installing
                ? 'Laster ned oppdateringen…'
                : 'Du har siste tilgjengelige versjon.';
      }
    } catch {
      if (!registration) offline.textContent = 'Offline-oppsettet kunne ikke fullføres. Prøv igjen mens du er på nett.';
      if (manual || manualRequested)
        status.textContent = 'Kunne ikke hente oppdateringen. Prøv igjen når nettet er tilgjengelig.';
    } finally {
      checking = false;
      manualRequested = false;
      // `stale`: en nyere vurdering pågår, og svarer selv.
      if (!announced && result !== 'stale') noneFound();
      // Trykket kom mens appen alt så etter, og versjonen var vurdert.
      else if (quiet && announced && !applying && !reloading) void inspect();
      if (!applying) button.disabled = false;
    }
  }
  /** `chosen`: brukeren har trykket Oppdater på en melding, også om versjonen ikke lenger er bekreftet. */
  async function applyUpdate(chosen = Boolean(announced)) {
    if (applying || reloading) return;
    quiet = false;
    if (!chosen) {
      await check(true);
      return;
    }
    beginMessage();
    choosing = true;
    const result = await inspect(); // Recheck a notice that may have been superseded in another tab.
    choosing = false;
    if (applying || reloading) return;
    if (!announced) {
      if (result === 'unknown') message?.error('Kunne ikke bekrefte versjonen. Prøv igjen.', updateButton);
      else message?.end();
      return;
    }
    await takeUpdate();
  }
  /** Tar i bruk versjonen som er meldt. */
  async function takeUpdate() {
    if (!announced) return;
    reloadFocusId = focusId();
    if (reloadAvailable && workers.controller === announced) {
      if (!quiet) message?.status('Tar i bruk den nye versjonen…');
      await reload();
      return;
    }
    if (registration?.waiting !== announced) {
      told = undefined; // Versjonen ble byttet ut mens den ble vurdert. Den nye meldes på nytt.
      await check(true);
      return;
    }
    activationTarget = announced;
    applying = true;
    button.disabled = true;
    status.textContent = 'Tar i bruk den nye versjonen…';
    if (!quiet) message?.status(status.textContent);
    try {
      activationTarget.postMessage({type: 'SKIP_WAITING'});
      activationTimer = setTimeout(() => {
        if (workers.controller === activationTarget) {
          void reload(); // reload() viser selv feilen, og tidtakeren har ingen som venter.
          return;
        }
        failed('Oppdateringen er ikke tatt i bruk ennå. Prøv igjen.');
      }, 15000);
    } catch {
      failed('Kunne ikke ta i bruk oppdateringen. Prøv igjen.');
    }
  }
  button.addEventListener('click', () => {
    void applyUpdate();
  });
  function updateNow() {
    if (applying || reloading) return;
    quiet = true;
    void check();
  }
  return {check, updateNow};
}
