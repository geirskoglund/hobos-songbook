// Reglene for alfabetstripen i Sanger (#318), uten side og nettleser. Stripen selv er alphabet-strip.ts.

/** Tegnene på stripen, ovenfra: «#», A–Z, Æ, Ø og Å, uansett sangbok. */
export const stripLetters: readonly string[] = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'Æ', 'Ø', 'Å'];

/** Minste høyde et tegn på stripen får, i CSS-piksler. */
const letterHeight = 18;

/** Det siste elementet som oppfyller `test`. */
function lastWhere<T>(items: readonly T[], test: (item: T) => boolean) {
  for (let index = items.length - 1; index >= 0; index--) if (test(items[index])) return items[index];
  return undefined;
}

const letters = stripLetters.slice(1),
  alphabet = new Intl.Collator('nb', {sensitivity: 'base'});

/**
 * Bokstaven sangen hører til, etter listens norske sortering: den siste bokstaven som ikke sorteres etter
 * tittelen. «Aa» hører derfor til Å. Titler som starter med tall eller tegn, hører til «#».
 */
export const letterOf = (title: string) => lastWhere(letters, letter => alphabet.compare(letter, title) <= 0) ?? '#';

/** Den første sangen på hver bokstav som har sanger, i listens rekkefølge. */
export function firstByLetter<T>(items: readonly T[], title: (item: T) => string) {
  const first = new Map<string, T>();
  for (const item of items) {
    const letter = letterOf(title(item));
    if (!first.has(letter)) first.set(letter, item);
  }
  return first;
}

/**
 * Tegnene som får plass i høyden `room`. Er det ikke plass til alle, hoppes noen over, jevnt fordelt; «#» og Å
 * vises alltid.
 */
export function shownLetters(room: number): string[] {
  const total = stripLetters.length,
    count = Math.min(total, Math.max(2, Math.floor(room / letterHeight)));
  return Array.from({length: count}, (_, index) => stripLetters[Math.round((index * (total - 1)) / (count - 1))]);
}

const order = (letter: string) => stripLetters.indexOf(letter);

/** Den uthevede bokstaven: den brukeren er på, eller den nærmeste foran som vises. */
export const highlighted = (current: string, shown: readonly string[]) =>
  lastWhere(shown, letter => order(letter) <= order(current)) ?? shown[0];

/**
 * Bokstaven et trykk går til: bokstaven selv når den har sanger, ellers den neste med sanger, og finnes det
 * ingen etter, den siste med sanger.
 */
export function targetLetter(letter: string, present: ReadonlySet<string>) {
  const withSongs = stripLetters.filter(known => present.has(known));
  return withSongs.find(known => order(known) >= order(letter)) ?? withSongs.at(-1);
}

/**
 * Bokstaven fingeren peker på, der `position` er 0 ved toppen av det første tegnet og 1 ved bunnen av det siste.
 * Et trykk treffer tegnet som vises; når fingeren dras, fordeles også bokstavene som er hoppet over, mellom dem.
 */
export function pointedLetter(position: number, shown: readonly string[], dragging: boolean) {
  const last = shown.length - 1,
    place = Math.max(0, Math.min(last, position * shown.length - 0.5));
  if (!dragging) return shown[Math.round(place)];
  const below = Math.floor(place),
    above = Math.min(last, below + 1),
    from = order(shown[below]),
    to = order(shown[above]);
  return stripLetters[Math.round(from + (to - from) * (place - below))];
}

/**
 * Bokstaven brukeren er på: den siste hvis første sang har nådd linjen øverst i listen, ellers den første.
 * `tops` er toppen av den første sangen på hver bokstav, i listens rekkefølge.
 */
export function currentLetter(tops: readonly (readonly [string, number])[], line: number) {
  return lastWhere(tops, ([, top]) => top <= line + 1)?.[0] ?? tops[0]?.[0];
}
