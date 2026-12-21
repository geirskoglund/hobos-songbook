/** Venter til det som er tegnet, er vist. En skjult side tegner ikke, og venter bare et øyeblikk. */
export const shownFrame = () =>
  new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 100);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      setTimeout(resolve);
    });
  });
/**
 * Deler et langt arbeid i korte økter, så skjermen svarer imellom også på en treg telefon (#282):
 * `over` når økten har vart lenge nok, og `next` når den neste kan begynne.
 */
export function shortTurns() {
  let begun = performance.now();
  return {
    over: () => performance.now() - begun >= 16,
    async next() {
      await shownFrame();
      // Trykk som kom mens bildet ble tegnet, slipper til før neste økt.
      await new Promise(resolve => setTimeout(resolve, 40));
      begun = performance.now();
    },
  };
}
