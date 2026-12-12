import {dialogFooter, dialogFrame} from './controls.ts';
import {openDialog} from './dialog.ts';

/**
 * Slettebekreftelsen for en sang eller setliste fra oversikten (#200): overskriften, teksten og E03 med
 * Avbryt og Slett. Avbryt har startfokus; Avbryt, Escape og trykk utenfor endrer ingenting. Slett kjører
 * `remove`, lukker bekreftelsen og kjører `removed`. Feiler slettingen, står feilen i bekreftelsen og
 * knappene kan brukes igjen. `writing` får slettingen mens den pågår, og undefined når den er ferdig.
 */
export function deleteDialog(options: {
  title: string;
  text: string[];
  opener: HTMLElement;
  failure: string;
  remove: () => Promise<void>;
  removed: () => void;
  writing?: (work: Promise<void> | undefined) => void;
}) {
  const box = dialogFrame(options.title, 'name-dialog');
  const heading = document.createElement('h2');
  heading.textContent = options.title;
  const text = options.text.map(line => {
    const paragraph = document.createElement('p');
    paragraph.textContent = line;
    return paragraph;
  });
  const error = document.createElement('p');
  error.setAttribute('role', 'alert');
  let writing: Promise<void> | undefined;
  const cancel = () => {
    if (!writing) lifecycle.close();
  };
  const actions = dialogFooter([
    {id: 'cancel', label: 'Avbryt', icon: 'avbryt', run: cancel},
    {
      id: 'delete',
      label: 'Slett',
      icon: 'slett',
      primary: true,
      run: () => {
        void confirm();
      },
    },
  ]);
  box.append(heading, ...text, error, actions);
  const lifecycle = openDialog(box, {opener: options.opener, focus: actions.querySelector('button')!, cancel});
  async function confirm() {
    if (writing) return;
    actions.querySelectorAll('button').forEach(button => {
      button.disabled = true;
    });
    writing = (async () => {
      try {
        await options.remove();
        lifecycle.close();
        options.removed();
      } catch (cause) {
        error.textContent = cause instanceof Error ? cause.message : options.failure;
        actions.querySelectorAll('button').forEach(button => {
          button.disabled = false;
        });
      }
    })();
    options.writing?.(writing);
    try {
      await writing;
    } finally {
      writing = undefined;
      options.writing?.(undefined);
    }
  }
}
