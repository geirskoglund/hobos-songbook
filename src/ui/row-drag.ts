import {actionButton} from './controls.ts';

/** Avstanden fra kanten der listen begynner å rulle, og største fart i piksler per bilde. */
const scrollZone = 72,
  scrollSpeed = 18;

/**
 * Flyttehåndtak ytterst til venstre på en rad (#119 F21–F22). Dra med berøring, penn eller mus
 * starter med en gang: raden løftes og følger pekeren, de andre radene glir unna for å vise plassen
 * den havner på, og siden ruller når raden dras mot toppen eller bunnen. Håndtaket tar selv imot
 * berøringen, så blaing utenfor det virker som vanlig. Pil opp og ned flytter raden én plass fra
 * fokusert håndtak.
 *
 * `move` får plassen i den nye rekkefølgen og kalles bare når plassen faktisk endres. `done` kalles
 * når en dra-operasjon er over, med svar på om raden ble flyttet.
 */
export function rowHandle(
  row: HTMLLIElement,
  label: string,
  move: (to: number) => void,
  done?: (moved: boolean) => void,
) {
  const handle = actionButton('', undefined, 'flytt');
  handle.className = 'row-handle';
  handle.setAttribute('aria-label', label);
  handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');

  handle.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const rows = siblings(row),
      from = rows.indexOf(row),
      to = from + (event.key === 'ArrowUp' ? -1 : 1);
    if (to >= 0 && to < rows.length) move(to);
  });

  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !row.parentElement) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    drag(event);
  });

  function drag(start: PointerEvent) {
    const list = row.parentElement!,
      rows = siblings(row),
      from = rows.indexOf(row),
      scroller = document.scrollingElement ?? document.documentElement,
      startScroll = scroller.scrollTop;
    const middles = rows.map(other => {
      const box = other.getBoundingClientRect();
      return box.top + box.height / 2 + startScroll;
    });
    const own = row.getBoundingClientRect(),
      height = own.height;
    // Raden holdes innenfor listens rader, så siden ikke blir lengre mens den ruller. Midten må
    // likevel nå forbi første og siste rad, også når de er lavere enn raden som dras.
    const last = middles.length - 1,
      lowest = Math.min(rows[0].getBoundingClientRect().top - own.top, middles[0] - middles[from]),
      highest = Math.max(rows[last].getBoundingClientRect().bottom - own.bottom, middles[last] - middles[from]);
    let pointerY = start.clientY,
      to = from,
      frame = 0;
    list.classList.add('list-dragging');
    row.classList.add('row-dragging');

    function update() {
      const shift = Math.max(lowest, Math.min(highest, pointerY - start.clientY + scroller.scrollTop - startScroll));
      row.style.transform = `translateY(${shift}px)`;
      const middle = middles[from] + shift;
      // Raden passerer en annen når midtpunktene møtes, også ved listens nederste rad.
      to = middles.filter((other, index) => (index > from ? other <= middle : index < from && other < middle)).length;
      rows.forEach((other, index) => {
        if (other === row) return;
        const offset =
          from < to && index > from && index <= to ? -height : to < from && index >= to && index < from ? height : 0;
        other.style.transform = offset ? `translateY(${offset}px)` : '';
      });
    }
    /** Ruller mens pekeren står nær toppen (under toppfeltet) eller bunnen av vinduet. */
    function scroll() {
      const top = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0,
        bottom = window.innerHeight;
      const speed =
        pointerY < top + scrollZone
          ? -Math.min(1, (top + scrollZone - pointerY) / scrollZone)
          : pointerY > bottom - scrollZone
            ? Math.min(1, (pointerY - bottom + scrollZone) / scrollZone)
            : 0;
      if (speed) {
        const before = scroller.scrollTop;
        scroller.scrollTop += Math.round(speed * scrollSpeed) || Math.sign(speed);
        if (scroller.scrollTop !== before) update();
      }
      frame = requestAnimationFrame(scroll);
    }
    const moved = (event: PointerEvent) => {
      if (event.pointerId !== start.pointerId) return;
      pointerY = event.clientY;
      update();
    };
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== start.pointerId) return;
      handle.removeEventListener('pointermove', moved);
      handle.removeEventListener('pointerup', finish);
      handle.removeEventListener('pointercancel', finish);
      handle.removeEventListener('lostpointercapture', finish);
      cancelAnimationFrame(frame);
      list.classList.remove('list-dragging');
      row.classList.remove('row-dragging');
      rows.forEach(other => {
        other.style.transform = '';
      });
      const moving = event.type === 'pointerup' && to !== from;
      if (moving) {
        // Raden står på sin nye plass til listen tegnes på nytt etter lagring.
        list.insertBefore(row, rows.filter(other => other !== row)[to] ?? null);
        move(to);
      }
      done?.(moving);
    };
    handle.addEventListener('pointermove', moved);
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('lostpointercapture', finish);
    frame = requestAnimationFrame(scroll);
  }
  return handle;
}

const siblings = (row: HTMLLIElement) =>
  [...(row.parentElement?.children ?? [])].filter((node): node is HTMLLIElement => node instanceof HTMLLIElement);
