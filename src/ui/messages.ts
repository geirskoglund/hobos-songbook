import {actionButton, icon} from './controls.ts';
import {element} from './dom.ts';

// M01: den felles meldingsboksen. Reglene for når meldinger vises og forsvinner, står i REQUIREMENTS §1.
const statusDelay = 500;
const shortestStay = 2000;
/** Så mange linjer kan teksten brytes over ved siden av knappen før knappen flyttes under. */
const linesBesideButton = 4;

type Kind = 'status' | 'info' | 'error';
interface MessageButton {
  label: string;
  run: () => void;
}
/** Ett forsøk på en sak. Når et nytt forsøk på samme sak har begynt, gjør det gamle ingenting mer. */
interface Attempt {
  /** Viser hva som pågår. Kalles igjen når teksten endrer seg. */
  status(text: string): void;
  info(text: string, button?: MessageButton): void;
  error(text: string, button?: MessageButton): void;
  /** Arbeidet er ferdig uten melding, eller meldingen gjelder ikke lenger. */
  end(): void;
  /** Forsøket er avbrutt. Resultatet av et tidligere forsøk står, hvis dette ikke rakk å erstatte det. */
  cancel(): void;
  /** Meldingen fjernes med en gang, som med krysset: den gjelder en side brukeren har gått ut av. */
  close(): void;
  /** Saken har en melding på skjermen som brukeren ikke har lukket. */
  open(): boolean;
}
export type Messages = ReturnType<typeof createMessages>;

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Boksen på skjermen. `gone` kalles når den er helt borte. */
function messageBox(stack: HTMLElement, close: () => void, gone: () => void) {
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

interface AttemptState {
  /** Brukeren har lukket statusen, og den kommer ikke tilbake i dette forsøket. */
  statusClosed: boolean;
}
interface Topic {
  attempt?: AttemptState;
  shown?: {box: ReturnType<typeof messageBox>; kind: Kind; since: number; attempt: AttemptState};
  /** Venter på det første halve sekundet av arbeidet. */
  delay?: ReturnType<typeof setTimeout>;
  /** Venter på at meldingen som vises, har stått lenge nok. */
  stay?: ReturnType<typeof setTimeout>;
  /** Resultatet som venter på statusen. */
  result?: () => void;
}

function clearTimers(topic: Topic) {
  clearTimeout(topic.delay);
  clearTimeout(topic.stay);
  topic.delay = topic.stay = topic.result = undefined;
}
/** Kjører `next` når meldingen som vises, har stått i minst to sekunder. */
function afterStay(topic: Topic, next: () => void) {
  const left = topic.shown ? topic.shown.since + shortestStay - performance.now() : 0;
  if (left > 0) topic.stay = setTimeout(next, left);
  else next();
}
const leave = (topic: Topic) => topic.shown?.box.leave();

/** Krysset. En ny melding i samme sak får egen boks; denne er brukeren ferdig med. */
function close(topic: Topic) {
  const {shown, result} = topic;
  if (!shown || shown.box.leaving) return;
  if (shown.kind === 'status') shown.attempt.statusClosed = true;
  clearTimeout(topic.stay);
  topic.shown = topic.result = undefined;
  shown.box.leave();
  result?.();
}

/** Lager meldingsboksens plass på skjermen. Den finnes før meldingene, så skjermlesere hører dem komme. */
export function createMessages() {
  const stack = element('div', undefined, 'messages');
  stack.setAttribute('role', 'region');
  stack.setAttribute('aria-label', 'Meldinger');
  stack.setAttribute('aria-live', 'polite');
  document.body.append(stack);
  const topics = new Map<string, Topic>();

  function newBox(topic: Topic) {
    const box = messageBox(
      stack,
      () => close(topic),
      () => {
        if (topic.shown?.box === box) topic.shown = undefined;
      },
    );
    return box;
  }

  function begin(name: string): Attempt {
    const topic = topics.get(name) ?? {},
      attempt: AttemptState = {statusClosed: false},
      began = performance.now();
    topics.set(name, topic);
    let statusText = '',
      settled = false;
    clearTimers(topic);
    topic.attempt = attempt;
    // En feil fjernes når brukeren prøver på nytt. Informasjon står til det nye forsøket har noe å vise.
    if (topic.shown?.kind === 'error') leave(topic);
    else if (topic.shown?.kind === 'status') afterStay(topic, () => leave(topic));

    const current = () => topic.attempt === attempt;
    function show(kind: Kind, message: string, button?: MessageButton) {
      clearTimers(topic);
      const box = topic.shown?.box ?? newBox(topic);
      topic.shown = {box, kind, since: performance.now(), attempt};
      box.show(kind, message, button);
    }
    function end() {
      if (!current()) return;
      settled = true;
      clearTimers(topic);
      afterStay(topic, () => leave(topic));
    }
    return {
      status(message) {
        if (!current() || settled || attempt.statusClosed) return;
        statusText = message;
        if (topic.shown?.attempt === attempt) topic.shown.box.setText(message);
        else if (topic.delay === undefined) {
          const left = began + statusDelay - performance.now();
          if (left > 0) topic.delay = setTimeout(() => show('status', statusText), left);
          else show('status', statusText);
        }
      },
      info(message, button) {
        if (!current()) return;
        settled = true;
        clearTimers(topic);
        const result = () => show('info', message, button);
        if (topic.shown?.kind === 'status' && !topic.shown.box.leaving) {
          topic.result = result;
          afterStay(topic, result);
        } else result();
      },
      error(message, button) {
        if (!current()) return;
        settled = true;
        show('error', message, button);
      },
      end,
      cancel() {
        if (!current()) return;
        if (topic.shown?.kind !== 'info' || topic.shown.attempt === attempt) end();
        else {
          settled = true;
          clearTimers(topic);
        }
      },
      close() {
        if (current()) close(topic);
      },
      open: () => Boolean(topic.shown && !topic.shown.box.leaving),
    };
  }
  return {begin};
}
