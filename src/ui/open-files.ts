import type {syncController} from '../sync/controller.ts';
import type {OpenView, UpdateView} from './update-view.ts';

/**
 * Siden som viser en filtype, sett fra den felles økten. Bare skjermbildet selv (#180 e) ligger hos
 * siden: hva som er ulagret der, hvordan visningen beskrives, og hvordan den vises igjen.
 */
export interface FilePage {
  /** Filen siden hadde åpen i en lagret visning. */
  file(view: UpdateView): string | null | undefined;
  /** Siden har noe som ikke er lagret. */
  dirty(): boolean;
  /** Fullfører lagringen før appen lastes på nytt; kaster hvis noe fortsatt er ulagret. */
  settle(): Promise<void>;
  /** Siden og filen den har åpen, slik visningen lagres. */
  view(): OpenView;
  /**
   * Åpner filen igjen etter en oppdatering. `shown` sier at filen er den som vises, og siden
   * gjenoppretter da også rullposisjonen. Gir false hvis filen ikke finnes lenger.
   */
  reopen(id: string, view: UpdateView, shown: boolean): Promise<boolean>;
  /** Filen finnes ikke lenger: visningen beholder ikke noe om den. */
  forget(view: UpdateView): void;
}

/**
 * Den åpne filen, sang eller setliste, og redigeringsøkten den gir synken (#180). Synken venter mens
 * en fil er åpen, og endringene lastes opp når brukeren går ut av den. En sang som vises fra en åpen
 * setliste, åpnes over setlisten: økten varer til brukeren går ut av setlisten.
 *
 * Hver side åpner filen under sitt eget navn (`holder`); filen som sist ble åpnet, er den som vises.
 */
export function openFiles(cloud: Pick<ReturnType<typeof syncController>, 'begin' | 'end' | 'resume'>) {
  const open = new Map<string, string>();
  /** Antall pågående utganger fra en side; synken venter til de er ferdige. */
  let leaving = 0;
  /** En åpen fil er endret siden økten startet. */
  let edited = false;
  const shown = () => [...open.values()].at(-1);
  /** Sidene i rekkefølgen filene deres åpnes: en fil kan åpnes over filen til en side før den. */
  const pages: FilePage[] = [];
  return {
    /** Siden for en filtype. */
    page(page: FilePage) {
      pages.push(page);
    },
    /** Ulagret-vernet: noe på en side er ikke lagret. */
    dirty: () => pages.some(page => page.dirty()),
    /** Visningen av sidene og filene de har åpne. */
    view: () => Object.assign({}, ...pages.map(page => page.view())) as OpenView,
    /** Fullfører lagringen på hver side før appen lastes på nytt, og gir visningen som skal lagres. */
    async beforeUpdate(): Promise<OpenView> {
      for (const page of pages) await page.settle();
      return this.view();
    },
    /**
     * Åpner filene i visningen igjen etter en oppdatering, i rekkefølgen de ble åpnet. Finnes ikke
     * filen som ble vist, åpnes ingen av dem; finnes ikke en fil bak den, åpnes den viste uten.
     * Gir filen som vises igjen, om noen.
     */
    async restore(view: UpdateView): Promise<string | null> {
      const named = pages.flatMap(page => {
        const id = page.file(view);
        return id ? [{page, id}] : [];
      });
      const top = named.at(-1);
      if (!top) return null;
      for (const {page, id} of named) {
        const isTop = page === top.page;
        if (await page.reopen(id, view, isTop)) continue;
        // Visningen Tilbake fra Innstillinger går til, beholder heller ikke filen.
        for (const other of isTop ? named : [{page, id}])
          for (const shown of [view, view.settingsReturn]) if (shown) other.page.forget(shown);
        if (isTop) return null;
      }
      return top.id;
    },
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
    /**
     * Går ut av siden: synken venter mens `work` lukker filen og viser neste side, og fortsetter
     * når utgangen er ferdig.
     */
    async leave<T>(work: () => Promise<T>): Promise<T> {
      leaving++;
      try {
        return await work();
      } finally {
        leaving--;
        cloud.resume();
      }
    },
    /** En fil er åpen, eller brukeren går ut av en side; synken venter da. */
    busy: () => open.size > 0 || leaving > 0,
    /** Filen som vises, sang eller setliste. */
    activeId: () => shown() ?? null,
  };
}
export type OpenFiles = ReturnType<typeof openFiles>;
