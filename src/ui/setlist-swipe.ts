/**
 * #119 F26: sveip til siden går til neste eller forrige element i setlisten. Sveip mot venstre gir
 * neste, mot høyre forrige. Piltastene til høyre og venstre gjør det samme med tastatur (#124).
 * Vertikal blaing, åpne dialoger og menyer og tekstfelt berøres ikke.
 */
export function setlistSwipe(options: {active: () => boolean; step: (direction: 1 | -1) => void}) {
  /** Korteste vannrette sveip, og hvor mye mer vannrett enn loddrett det må være. */
  const distance = 60,
    slope = 2;
  let start: {x: number; y: number; id: number} | undefined;
  const blocked = () =>
    !options.active() ||
    Boolean(document.querySelector('dialog[open]')) ||
    !document.getElementById('main-menu')!.hidden;

  document.addEventListener(
    'touchstart',
    event => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined;
      start = touch && !blocked() ? {x: touch.clientX, y: touch.clientY, id: touch.identifier} : undefined;
    },
    {passive: true},
  );
  document.addEventListener('touchcancel', () => (start = undefined), {passive: true});
  document.addEventListener(
    'touchend',
    event => {
      const from = start;
      start = undefined;
      const touch = from && [...event.changedTouches].find(known => known.identifier === from.id);
      if (!from || !touch || blocked()) return;
      const dx = touch.clientX - from.x,
        dy = touch.clientY - from.y;
      if (Math.abs(dx) >= distance && Math.abs(dx) > Math.abs(dy) * slope) options.step(dx < 0 ? 1 : -1);
    },
    {passive: true},
  );
  document.addEventListener('keydown', event => {
    if (
      !['ArrowLeft', 'ArrowRight'].includes(event.key) ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      (event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable]') ||
      blocked()
    )
      return;
    event.preventDefault();
    options.step(event.key === 'ArrowRight' ? 1 : -1);
  });
}

/** Overgangen som pågår, så bare den siste rydder etter seg. */
let sliding: ViewTransition | undefined;
/**
 * #145: neste element glir inn fra høyre mens det gamle glir ut mot venstre, forrige motsatt vei.
 * Overgangen starter etter at sveipet er sluttført og tar et kvart sekund. Et nytt steg avbryter en
 * overgang som pågår. Uten støtte i nettleseren, eller med redusert bevegelse, byttes elementet direkte.
 */
export async function slideSetlist(direction: 1 | -1, update: () => Promise<void>) {
  if (!('startViewTransition' in document) || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    await update();
    return;
  }
  const root = document.documentElement;
  root.dataset.setlistStep = direction === 1 ? 'next' : 'previous';
  const transition = document.startViewTransition(update);
  sliding = transition;
  const done = () => {
    if (sliding === transition) delete root.dataset.setlistStep;
  };
  // Et avbrutt eller mislykket bytte rapporteres av den som venter på steget.
  transition.ready.catch(() => undefined);
  transition.finished.then(done, done);
  await transition.updateCallbackDone;
}
