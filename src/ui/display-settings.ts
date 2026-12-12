import {rangeControl, switchControl} from './controls.ts';
import {byId} from './dom.ts';
import {currentPage} from './layout.ts';
import {applyPreferences} from './preferences.ts';
import {defaultPreferences, readPreferences, savePreferences} from '../storage/preferences.ts';
import {keepAwakeSwitch, savedKeepAwake, screenWake} from '../core/screen-wake.ts';

/** Visningsvalgene på Innstillinger: skriftstørrelse, akkordskjema, dynamikkprofil og skjermvåkenhet. */
export function startDisplaySettings() {
  const status = byId('settings-status'),
    controls = byId('display-controls');
  let preferences = {...defaultPreferences};
  try {
    preferences = readPreferences(__APP_ENV__.namespace);
  } catch {
    status.textContent = 'Visningsvalg kunne ikke hentes. Endringer gjelder nå, men kan ikke loves husket.';
  }
  applyPreferences(preferences);
  const sizeControl = rangeControl({
    id: 'font-size',
    outputId: 'font-value',
    label: 'Skriftstørrelse',
    unit: 'px',
    min: 16,
    max: 36,
    step: 1,
    value: preferences.fontSize,
    change: () => update(),
  });
  const gridsControl = switchControl('show-grids', 'Vis akkordskjema', () => update());
  const dynamicsControl = switchControl('show-dynamics', 'Vis dynamikkprofil', () => update());
  const wake = screenWake('wakeLock' in navigator ? navigator.wakeLock : undefined);
  const awakeControl = switchControl('keep-awake', 'Hold skjermen våken', () => update());
  const awakeSwitch = keepAwakeSwitch(wake.supported, preferences.keepAwake);
  gridsControl.input.checked = preferences.showGrids;
  dynamicsControl.input.checked = preferences.showDynamics;
  awakeControl.input.checked = awakeSwitch.checked;
  awakeControl.input.disabled = awakeSwitch.disabled;
  controls.insertBefore(sizeControl.element, status);
  controls.insertBefore(gridsControl.element, status);
  controls.insertBefore(dynamicsControl.element, status);
  controls.insertBefore(awakeControl.element, status);
  if (awakeSwitch.unsupported) {
    const note = document.createElement('p');
    note.id = 'keep-awake-note';
    note.className = 'hint error-text';
    note.textContent = 'Støttes ikke av enheten.';
    awakeControl.input.setAttribute('aria-describedby', note.id);
    controls.insertBefore(note, status);
  }
  const wakeState = () => ({
    enabled: preferences.keepAwake,
    page: currentPage(),
    visible: document.visibilityState === 'visible',
  });
  wake.update(wakeState());
  new MutationObserver(() => wake.update(wakeState())).observe(document.documentElement, {
    attributeFilter: ['data-page'],
  });
  document.addEventListener('visibilitychange', () => wake.update(wakeState()));
  function update() {
    preferences = {
      theme: 'dark',
      fontSize: Number(sizeControl.input.value),
      showDynamics: dynamicsControl.input.checked,
      showGrids: gridsControl.input.checked,
      keepAwake: savedKeepAwake(wake.supported, awakeControl.input.checked, preferences.keepAwake),
    };
    wake.update(wakeState());
    applyPreferences(preferences);
    try {
      savePreferences(__APP_ENV__.namespace, preferences);
      status.textContent = '';
    } catch {
      status.textContent = 'Visningen er endret, men valget kunne ikke lagres til neste oppstart.';
    }
  }
}
