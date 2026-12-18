import {actionButton, icon} from './controls.ts';
import {element} from './dom.ts';
import {messageRules, type Box, type Kind, type MessageButton} from './message-rules.ts';

// M01: den felles meldingsboksen på skjermen. Reglene for når meldinger vises og forsvinner, står i
// message-rules.ts.
/** Så mange linjer kan teksten brytes over ved siden av knappen før knappen flyttes under. */
const linesBesideButton = 4;
export type {Messages} from './message-rules.ts';

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Boksen på skjermen. `gone` kalles når den er helt borte. */
function messageBox(stack: HTMLElement, close: () => void, gone: () => void): Box {
  const slot = element('div', undefined, 'message-slot'),
    box = element('div', undefined, 'message'),
    text = element('span', undefined, 'message-text'),
    cross = actionButton('', close, 'kryss');
  cross.className = 'message-close';
  cross.setAttribute('aria-label', 'Lukk');
  box.append(text, cross);
  slot.append(box);
  let leaving: Animation | undefined;

  function place() {
    const button = box.querySelector('.message-action');
    delete box.dataset.below;
    if (!button) return;
    const {lineHeight, paddingTop, paddingBottom} = getComputedStyle(text),
      height = text.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
    if (Math.round(height / parseFloat(lineHeight)) > linesBesideButton) box.dataset.below = '';
  }
  // Bredden endrer seg når skjermen snus.
  const width = new ResizeObserver(place);

  return {
    get leaving() {
      return Boolean(leaving);
    },
    show(kind: Kind, message: string, button?: MessageButton) {
      leaving?.cancel();
      leaving = undefined;
      slot.inert = false;
      box.dataset.kind = kind === 'error' ? 'error' : 'info';
      box.querySelector(':scope > .icon')?.remove();
      box.prepend(icon(kind === 'error' ? 'varsel' : 'info'));
      text.textContent = message;
      box.querySelector('.message-action')?.remove();
      // Status forsvinner av seg selv og har ikke kryss.
      if (kind === 'status') cross.remove();
      else box.append(cross);
      if (button) {
        const node = actionButton(button.label, button.run);
        node.className = 'message-action';
        cross.before(node);
      }
      if (slot.isConnected) {
        place();
        return;
      }
      stack.append(slot);
      place();
      width.observe(stack);
      // Stabelen ruller fra bunnen, så de nyeste meldingene er helt i den negative enden.
      stack.scrollTop = -stack.scrollHeight;
      if (!still())
        box.animate(
          [
            {opacity: 0, transform: 'translateY(24px)'},
            {opacity: 1, transform: 'none'},
          ],
          {
            duration: 220,
            easing: 'ease',
          },
        );
    },
    setText(message: string) {
      if (text.textContent !== message) text.textContent = message;
    },
    leave() {
      if (leaving) return;
      const finish = () => {
        width.disconnect();
        slot.remove();
        gone();
      };
      if (still()) {
        finish();
        return;
      }
      slot.inert = true;
      // Boksen toner ut før plassen lukkes, så de over den glir ned.
      const height = `${slot.getBoundingClientRect().height}px`;
      leaving = slot.animate(
        [
          {opacity: 1, height},
          {opacity: 0, height, offset: 0.5},
          {opacity: 0, height: 0},
        ],
        {duration: 360, easing: 'ease'},
      );
      leaving.onfinish = finish;
    },
  };
}

/** Lager meldingsboksens plass på skjermen. Den finnes før meldingene, så skjermlesere hører dem komme. */
export function createMessages() {
  const stack = element('div', undefined, 'messages');
  stack.setAttribute('role', 'region');
  stack.setAttribute('aria-label', 'Meldinger');
  stack.setAttribute('aria-live', 'polite');
  document.body.append(stack);
  return messageRules((close, gone) => messageBox(stack, close, gone));
}
