import {maxPauseMinutes, pauseMinutes, reminderText, type SetlistNote} from '../domain/setlist.ts';
import {controlHeading, dialogFooter, dialogFrame, textInput} from './controls.ts';
import {openDialog} from './dialog.ts';
import {numericValue} from './value-controls.ts';

/**
 * #119 F18–F20: pause og påminnelse legges til og endres i samme dialog. Pausen har valgfri
 * varighet med Capos tallkontroll; påminnelsen har et énlinjet tekstfelt som må fylles ut. Endre
 * viser gjeldende verdier og har Lagre i stedet for Legg til.
 */
export function noteDialog(options: {
  type: SetlistNote['type'];
  initial?: SetlistNote;
  opener: HTMLElement;
  save: (note: SetlistNote) => Promise<void>;
  /** Etter vellykket lagring, når dialogen er lukket. */
  saved?: () => void;
}) {
  const pause = options.type === 'pause',
    name = pause ? 'Pause' : 'Påminnelse',
    box = dialogFrame(name, 'name-dialog note-dialog');
  box.dataset.note = options.type;
  const form = document.createElement('form');
  form.noValidate = true;
  const error = document.createElement('p');
  error.id = 'note-error';
  error.setAttribute('role', 'alert');
  error.className = 'hint error-text';
  let read: () => SetlistNote, focus: HTMLElement, field: HTMLInputElement | undefined;
  if (pause) {
    const start = options.initial?.type === 'pause' ? (options.initial.minutes ?? 0) : 0;
    const row = document.createElement('div');
    row.className = 'note-duration';
    const label = document.createElement('span');
    label.setAttribute('aria-hidden', 'true');
    label.textContent = 'Varighet i minutter';
    const number = numericValue({
      name: 'Varighet i minutter',
      min: 0,
      max: maxPauseMinutes,
      value: start,
      change: () => undefined,
      spoken: value => (value ? `${value} minutter` : 'Ingen varighet'),
    });
    number.focus.id = 'pause-minutes';
    number.focus.setAttribute('aria-describedby', 'note-error');
    row.append(label, number.element);
    form.append(row);
    read = () => ({type: 'pause', minutes: pauseMinutes(number.value())});
    focus = number.focus;
    number.focus.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      void save();
    });
  } else {
    const label = document.createElement('label');
    label.htmlFor = 'reminder-text';
    label.textContent = 'Tekst';
    field = textInput('reminder-text', options.initial?.type === 'reminder' ? options.initial.text : '');
    field.setAttribute('aria-describedby', 'note-error');
    form.append(label, field);
    read = () => ({type: 'reminder', text: reminderText(field!.value)});
    focus = field;
  }
  form.append(error);
  const valid = () => {
    try {
      read();
      return true;
    } catch {
      return false;
    }
  };
  let writing = false;
  const cancel = () => {
    if (!writing) lifecycle.close();
  };
  const actions = dialogFooter([
    {id: 'cancel', label: 'Avbryt', icon: 'avbryt', run: cancel},
    options.initial
      ? {id: 'save', label: 'Lagre', icon: 'lagre', primary: true, run: () => void save()}
      : {id: 'save', label: 'Legg til', icon: 'legg-til', primary: true, run: () => void save()},
  ]);
  const saveButton = actions.querySelector<HTMLButtonElement>('[data-action=save]')!;
  saveButton.disabled = !valid();
  field?.addEventListener('input', () => {
    saveButton.disabled = !valid();
    error.textContent = '';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    void save();
  });
  box.append(controlHeading(name, pause ? 'pause' : 'paaminnelse'), form, actions);
  const lifecycle = openDialog(box, {opener: options.opener, focus, cancel});

  async function save() {
    if (writing || !valid()) return;
    writing = true;
    if (field) field.readOnly = true;
    actions.querySelectorAll('button').forEach(button => {
      button.disabled = true;
    });
    error.textContent = '';
    try {
      await options.save(read());
      lifecycle.close();
      options.saved?.();
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : 'Kunne ikke lagre. Prøv igjen.';
      if (field) field.readOnly = false;
      actions.querySelectorAll('button').forEach(button => {
        button.disabled = false;
      });
      saveButton.disabled = !valid();
      focus.focus({preventScroll: true});
    } finally {
      writing = false;
    }
  }
}
