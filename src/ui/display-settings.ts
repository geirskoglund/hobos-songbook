import {rangeControl, switchControl, switchInput} from './controls.ts';
import {byId, element} from './dom.ts';
import {displayChoices} from './display-rules.ts';
import {currentPage} from './layout.ts';
import type {Messages} from './messages.ts';
import {applyPreferences} from './preferences.ts';
import {readPreferences, savePreferences} from '../storage/preferences.ts';
import {keepAwakeSwitch, savedKeepAwake, screenWake} from '../core/screen-wake.ts';
import type {LibraryChoices, RowChoices} from '../domain/song-details.ts';

/** Radene i Listevisning (#333). Sangboken står bare i Sanger, så den har ingen bryter for setlister. */
const rowNames: [keyof LibraryChoices, string][] = [
  ['book', 'Vis sangbok i «Alle»'],
  ['key', 'Vis toneart'],
  ['capo', 'Vis capo'],
  ['tuning', 'Vis stemming'],
  ['time', 'Vis taktart'],
  ['tempo', 'Vis tempo-avspiller'],
];

/** Valgene på Innstillinger. `rowsChanged`: hva sangradene viser, er endret. */
export function startDisplaySettings(messages: Messages, rowsChanged: () => void) {
  const namespace = __APP_ENV__.namespace,
    choices = displayChoices(
      {read: () => readPreferences(namespace), save: value => savePreferences(namespace, value)},
      messages,
    ),
    preferences = choices.current();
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
  byId('app-controls').append(awakeControl.element);
  byId('display-controls').append(sizeControl.element, gridsControl.element, dynamicsControl.element);
  drawRowChoices();

  /** Listevisning: ett navn per rad, og en bryter for hver liste. */
  function drawRowChoices() {
    const head = element('div', undefined, 'list-choices list-choices-head');
    head.append(element('span'), element('span', 'Sangliste'), element('span', 'Setliste'));
    head.setAttribute('aria-hidden', 'true');
    byId('list-controls').append(
      head,
      ...rowNames.map(([name, label]) => {
        const row = element('div', undefined, 'check-option list-choices'),
          {library, setlist} = preferences.rows;
        row.append(
          element('span', label),
          rowSwitch(`library-${name}`, `${label}, Sangliste`, library[name], on => setRows({library: {[name]: on}})),
        );
        if (name !== 'book')
          row.append(
            rowSwitch(`setlist-${name}`, `${label}, Setliste`, setlist[name], on => setRows({setlist: {[name]: on}})),
          );
        return row;
      }),
    );
  }
  function rowSwitch(id: string, name: string, on: boolean, change: (on: boolean) => void) {
    const field = element('label'),
      input = switchInput(id, change);
    field.htmlFor = id;
    input.checked = on;
    input.setAttribute('aria-label', name);
    field.append(input);
    return field;
  }
  function setRows(change: {library?: Partial<LibraryChoices>; setlist?: Partial<RowChoices>}) {
    const current = choices.current(),
      {library, setlist} = current.rows;
    choices.set({
      ...current,
      rows: {library: {...library, ...change.library}, setlist: {...setlist, ...change.setlist}},
    });
    rowsChanged();
  }

  const wakeState = () => ({
    enabled: choices.current().keepAwake,
    visible: document.visibilityState === 'visible',
  });
  wake.update(wakeState());
  document.addEventListener('visibilitychange', () => wake.update(wakeState()));
  document.addEventListener('app-layout', () => {
    if (currentPage() === 'settings') choices.opened();
  });
  function update() {
    const current = choices.current();
    choices.set({
      ...current,
      fontSize: Number(sizeControl.input.value),
      showDynamics: dynamicsControl.input.checked,
      showGrids: gridsControl.input.checked,
      keepAwake: savedKeepAwake(wake.supported, awakeControl.input.checked, current.keepAwake),
    });
    wake.update(wakeState());
    applyPreferences(choices.current());
  }
  return {
    /** Hva sangradene viser i Sanger og i setlister. */
    rows: () => choices.current().rows,
  };
}
