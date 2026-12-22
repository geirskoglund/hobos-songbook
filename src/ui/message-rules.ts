// M01: reglene for når meldingene i den felles meldingsboksen vises og forsvinner (REQUIREMENTS §1). Boksen på
// skjermen står i messages.ts.
const statusDelay = 500;
const shortestStay = 2000;

export type Kind = 'status' | 'info' | 'error';
export interface MessageButton {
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
export type Messages = ReturnType<typeof messageRules>;

/** Boksen slik reglene ser den. */
export interface Box {
  readonly leaving: boolean;
  show(kind: Kind, message: string, button?: MessageButton): void;
  setText(message: string): void;
  leave(): void;
}
/** Ett forsøk. Bare identiteten brukes. */
type AttemptState = object;
interface Topic {
  attempt?: AttemptState;
  shown?: {box: Box; kind: Kind; since: number; attempt: AttemptState};
  /** Venter på det første halve sekundet av arbeidet. */
  delay?: ReturnType<typeof setTimeout>;
  /** Venter på at meldingen som vises, har stått lenge nok. */
  stay?: ReturnType<typeof setTimeout>;
  /** Resultatet som venter på statusen. */
  result?: () => void;
}

/**
 * Reglene for når meldinger vises og forsvinner, uten skjermen: `newBox` lager en boks, som kaller `close`
 * når brukeren trykker på krysset og `gone` når den er helt borte. `now` er klokken i millisekunder.
 */
export function messageRules(
  newBox: (close: () => void, gone: () => void) => Box,
  now: () => number = () => performance.now(),
) {
  const topics = new Map<string, Topic>();

  function clearTimers(topic: Topic) {
    clearTimeout(topic.delay);
    clearTimeout(topic.stay);
    topic.delay = topic.stay = topic.result = undefined;
  }
  /** Kjører `next` når meldingen som vises, har stått i minst to sekunder. */
  function afterStay(topic: Topic, next: () => void) {
    const left = topic.shown ? topic.shown.since + shortestStay - now() : 0;
    if (left > 0) topic.stay = setTimeout(next, left);
    else next();
  }
  const leave = (topic: Topic) => topic.shown?.box.leave();

  /** Krysset. En ny melding i samme sak får egen boks; denne er brukeren ferdig med. */
  function close(topic: Topic) {
    const {shown, result} = topic;
    if (!shown || shown.box.leaving) return;
    clearTimeout(topic.stay);
    topic.shown = topic.result = undefined;
    shown.box.leave();
    result?.();
  }

  function boxFor(topic: Topic) {
    const box = newBox(
      () => close(topic),
      () => {
        if (topic.shown?.box === box) topic.shown = undefined;
      },
    );
    return box;
  }

  function begin(name: string): Attempt {
    const topic = topics.get(name) ?? {},
      attempt: AttemptState = {},
      began = now();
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
      const box = topic.shown?.box ?? boxFor(topic);
      topic.shown = {box, kind, since: now(), attempt};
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
        if (!current() || settled) return;
        statusText = message;
        if (topic.shown?.attempt === attempt) topic.shown.box.setText(message);
        else if (topic.delay === undefined) {
          const left = began + statusDelay - now();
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
  /** Fjerner meldingen i saken `name` med en gang, som med krysset, uten å begynne et nytt forsøk. */
  function closeCase(name: string) {
    const topic = topics.get(name);
    if (topic) close(topic);
  }
  /** Saken `name` har en melding på skjermen som brukeren ikke har lukket. */
  const openCase = (name: string) => {
    const shown = topics.get(name)?.shown;
    return Boolean(shown && !shown.box.leaving);
  };
  return {begin, close: closeCase, open: openCase};
}
