import type {Setlist} from '../domain/setlist.ts';
import type {PublicationView} from '../sync/model.ts';
import type {Messages} from './messages.ts';

/**
 * #185, #296: feilene fra Publiser og Avpubliser i setlistenes radmeny, én per setliste. Feilen forsvinner når
 * valget er fullført, også når Synkroniser fullfører det, eller setlisten er slettet.
 */
export function publicationErrors(
  messages: Messages,
  options: {
    /** Publiseringsstatusen enheten har lagret. */
    publication: () => Promise<PublicationView>;
    /** Setlistene slik de sist ble lest; ingen når lesingen mislyktes. */
    setlists: () => readonly Setlist[] | undefined;
  },
) {
  /** Valgene som mislyktes, etter setlistens ID, med feilmeldingen. */
  const unfinished = new Map<string, {published: boolean; message: ReturnType<Messages['begin']>}>();
  /** Setlisten har publiseringsstatusen valget gjaldt, eller finnes ikke lenger. */
  async function fulfilled(id: string, published: boolean) {
    const view = await options.publication().catch(() => undefined),
      all = options.setlists();
    return (
      Boolean(all && !all.some(item => item.id === id)) ||
      view?.setlists.find(setlist => setlist.id === id)?.published === published
    );
  }
  return {
    /**
     * Publiser eller Avpubliser for setlisten `id`: en tidligere feil for den gjelder ikke lenger. `run`
     * utfører valget og gir feilen, om noen. Feilen vises bare når valget ikke er fullført likevel.
     */
    async publish(id: string, published: boolean, run: () => Promise<string | undefined>) {
      unfinished.delete(id);
      const message = messages.begin(`publish:${id}`);
      const failure = await run();
      if (failure && !(await fulfilled(id, published))) {
        message.error(failure);
        unfinished.set(id, {published, message});
      }
    },
    /** Fjerner feilene om valg som er fullført. */
    async settle() {
      for (const [id, waiting] of [...unfinished]) {
        if (!(await fulfilled(id, waiting.published)) || unfinished.get(id) !== waiting) continue;
        unfinished.delete(id);
        waiting.message.end();
      }
    },
  };
}
