import type {syncController} from '../sync/controller.ts';

/**
 * Den åpne filen, sang eller setliste, og redigeringsøkten den gir synken (#180). Synken venter mens
 * en fil er åpen, og endringene lastes opp når brukeren går ut av den. En sang som vises fra en åpen
 * setliste, åpnes over setlisten: økten varer til brukeren går ut av setlisten.
 *
 * Hver side åpner filen under sitt eget navn (`holder`); filen som sist ble åpnet, er den som vises.
 */
export function openFiles(cloud: Pick<ReturnType<typeof syncController>, 'begin' | 'end'>) {
  const open = new Map<string, string>();
  /** En åpen fil er endret siden økten startet. */
  let edited = false;
  const shown = () => [...open.values()].at(-1);
  return {
    /** Åpner filen. `editing` gjør en avbrutt økt til en påbegynt redigering, som Rediger for en sang. */
    open(holder: string, id: string, editing = false) {
      open.delete(holder);
      open.set(holder, id);
      return cloud.begin(id, edited || editing);
    },
    /** Den åpne filen er endret; endringen lastes opp når brukeren går ut av den. */
    changed(holder: string) {
      const id = open.get(holder);
      if (id === undefined) return Promise.resolve();
      edited = true;
      return cloud.begin(shown()!, true);
    },
    /** Går ut av filen. Står en annen fil åpen bak den, fortsetter økten med den. */
    async close(holder: string) {
      if (!open.delete(holder)) return;
      const behind = shown();
      if (behind !== undefined) return cloud.begin(behind, edited);
      const wasEdited = edited;
      edited = false;
      await cloud.end(wasEdited);
    },
    /** En fil er åpen; synken venter da. */
    busy: () => open.size > 0,
    /** Filen som vises, sang eller setliste. */
    activeId: () => shown() ?? null,
  };
}
export type OpenFiles = ReturnType<typeof openFiles>;
