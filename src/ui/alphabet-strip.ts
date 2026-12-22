import {element} from './dom.ts';
import {
  currentLetter,
  firstByLetter,
  highlighted,
  pointedLetter,
  shownLetters,
  targetLetter,
} from './alphabet-rules.ts';

/** Så langt fingeren må flyttes før et trykk regnes som draging. */
const dragDistance = 5;
/** Antall bilderuter listen holdes på bokstaven etter et hopp, om rullingen ennå er i gang (#318 14). */
const holdFrames = 6;

/**
 * Alfabetstripen L07 langs høyre kant av sanglisten i Sanger (#318). Den er skjult for skjermleser og nås ikke
 * med tastatur; listen virker som før uten den. `row` gir raden til en sang som er tegnet. Reglene står i
 * alphabet-rules.ts.
 */
export function alphabetStrip(host: HTMLElement, row: (songId: string) => HTMLElement | null) {
  const strip = element('div', undefined, 'alphabet-strip'),
    bubble = element('div', undefined, 'alphabet-bubble');
  strip.setAttribute('aria-hidden', 'true');
  bubble.setAttribute('aria-hidden', 'true');
  strip.hidden = bubble.hidden = true;
  host.append(strip, bubble);
  /** Den første sangen på hver bokstav med sanger, i listens rekkefølge. */
  let first = new Map<string, string>();
  /** Tegnene som vises nå. */
  let shown: string[] = [];
  /** Bokstaven stripen sist gikk til; den gjelder til brukeren ruller listen selv. */
  let jumped: string | undefined;
  /** Bokstaven fingeren sist pekte på. */
  let pointed: string | undefined;
  let start = 0,
    dragging = false,
    frame = 0;
  /** Linjen øverst i listen, under toppfeltet. */
  const line = () => document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0;

  /** Sangene i listen er endret, også av sangbokfilteret. */
  function update(songs: readonly {id: string; title: string}[]) {
    first = new Map([...firstByLetter(songs, song => song.title)].map(([letter, song]) => [letter, song.id]));
    if (jumped && !first.has(jumped)) jumped = undefined;
    strip.hidden = !first.size;
    host.toggleAttribute('data-strip', !strip.hidden);
    render();
  }
  /** Tegner tegnene som får plass, med de dempede og den uthevede. */
  function render() {
    if (strip.hidden || !strip.clientHeight) return;
    shown = shownLetters(strip.clientHeight);
    strip.replaceChildren(
      ...shown.map(letter => {
        const span = element('span', letter);
        span.classList.toggle('dimmed', !first.has(letter));
        return span;
      }),
    );
    mark();
  }
  /** Uthever bokstaven brukeren er på i listen. */
  function mark() {
    if (strip.hidden || !strip.clientHeight || !shown.length) return;
    const tops = [...first].map(
      ([letter, id]) => [letter, row(id)?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY] as const,
    );
    const current = jumped ?? currentLetter(tops, line()),
      lit = current && highlighted(current, shown);
    for (const span of strip.children) span.classList.toggle('current', span.textContent === lit);
  }
  /** Viser den første sangen på bokstaven øverst i listen, eller så høyt opp som listen rekker. */
  function show(letter: string) {
    const target = row(first.get(letter)!);
    if (!target) return;
    const top = Math.max(
      0,
      Math.min(
        scrollY + target.getBoundingClientRect().top - line(),
        document.documentElement.scrollHeight - innerHeight,
      ),
    );
    scrollTo({top, behavior: 'instant'});
    // En rulling som fortsatt er i gang, kan ta listen med seg etter hoppet; da hopper den igjen.
    let frames = holdFrames;
    cancelAnimationFrame(frame);
    const hold = () => {
      if (Math.abs(scrollY - top) > 1) scrollTo({top, behavior: 'instant'});
      frame = --frames ? requestAnimationFrame(hold) : 0;
    };
    frame = requestAnimationFrame(hold);
  }
  function point(event: PointerEvent) {
    const spans = strip.children;
    if (!spans.length) return;
    const top = spans[0].getBoundingClientRect().top,
      bottom = spans[spans.length - 1].getBoundingClientRect().bottom;
    if (Math.abs(event.clientY - start) > dragDistance) dragging = true;
    const letter = pointedLetter((event.clientY - top) / (bottom - top), shown, dragging);
    bubble.textContent = letter;
    bubble.hidden = false;
    const headerBottom = line(),
      half = bubble.offsetHeight / 2;
    bubble.style.top = `${Math.max(headerBottom + half, Math.min(innerHeight - half, event.clientY))}px`;
    bubble.style.left = `${strip.getBoundingClientRect().left - bubble.offsetWidth - 16}px`;
    if (letter === pointed) return;
    pointed = letter;
    const target = targetLetter(letter, new Set(first.keys()));
    if (!target) return;
    jumped = target;
    show(target);
    mark();
  }
  strip.addEventListener('pointerdown', event => {
    if (event.button) return;
    event.preventDefault();
    strip.setPointerCapture(event.pointerId);
    strip.classList.add('dragging');
    start = event.clientY;
    dragging = false;
    pointed = undefined;
    point(event);
  });
  strip.addEventListener('pointermove', event => {
    if (strip.hasPointerCapture(event.pointerId)) point(event);
  });
  strip.addEventListener('lostpointercapture', () => {
    strip.classList.remove('dragging');
    bubble.hidden = true;
  });
  // Ruller brukeren listen selv, gjelder ikke lenger bokstaven stripen gikk til. Musehjulet ruller listen også
  // over stripen; berøring og trykk på stripen gjør det ikke.
  for (const type of ['wheel', 'keydown', 'touchmove', 'pointerdown'])
    addEventListener(
      type,
      event => {
        if (type === 'wheel' || type === 'keydown' || !strip.contains(event.target as Node)) jumped = undefined;
      },
      {passive: true, capture: true},
    );
  addEventListener('scroll', mark, {passive: true});
  // Skjermhøyden er endret, eller Sanger vises igjen.
  new ResizeObserver(render).observe(strip);
  return {update};
}
