import {messageRules} from '../src/ui/message-rules.ts';

/** Meldingsboksen uten skjermen: boksene som vises nå, med tekst, type og knapp. Bruker `Date`, så klokken kan styres. */
export function messageBoxes() {
  const boxes = [];
  const messages = messageRules(
    (close, gone) => {
      const box = {
        leaving: false,
        close,
        show: (kind, text, button) => {
          Object.assign(box, {leaving: false, kind, text, button});
          if (!boxes.includes(box)) boxes.push(box);
        },
        setText: text => (box.text = text),
        leave() {
          boxes.splice(boxes.indexOf(box), 1);
          gone();
        },
      };
      return box;
    },
    () => Date.now(),
  );
  return {boxes, messages, texts: () => boxes.map(({text}) => text)};
}
