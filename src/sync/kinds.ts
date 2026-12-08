import type {SyncSnapshot} from './store.ts';
import type {Conflict, Manifest, SyncState} from './state.ts';

/**
 * Beskrivelsen av en filtype i synken. Sanger og setlister synkes likt (#152); den felles koden spør
 * beskrivelsen om det som skiller dem: hvor filtypens poster ligger i bokføringen og i biblioteket, og
 * det bare sanger har.
 */
interface FileKind {
  /** Filtypens felt i biblioteket, i ID-koblingene og på enheten. */
  field: 'songs' | 'setlists';
  /** Elementene på enheten. */
  items(snapshot: Pick<SyncSnapshot, 'songs' | 'setlists'>): {id: string}[];
  /** Koblingene i et bibliotek, etter sky-ID. */
  links(manifest: Manifest): Record<string, {id: string; fileId?: string}>;
  /** Filene enheten har reservert eller skrevet, etter sky-ID. */
  reservations(state: SyncState): Record<string, {id: string; fileId?: string}>;
  /** Grunnlagene, etter sky-ID. */
  bases(state: SyncState): Record<string, unknown>;
  /** Nøklene elementets valg i konfliktdialogen lagres under i `decisions`. */
  decisions(id: string): string[];
  /** Elementet konfliktposten gjelder, når posten gjelder filtypen. */
  conflict(conflict: Conflict): string | undefined;
  /** Glemmer det bare sanger har: originalen og opplastingsjobbene. */
  forgetOwn?(state: SyncState, id: string): void;
}

const songKind: FileKind = {
  field: 'songs',
  items: snapshot => snapshot.songs,
  links: manifest => manifest.songs,
  reservations: state => state.reservations,
  bases: state => state.bases,
  decisions: id => [`${id}:content`, `${id}:personal`],
  conflict: conflict => ('songId' in conflict ? conflict.songId : undefined),
  forgetOwn(state, id) {
    delete state.originals?.[id];
    for (const [key, job] of Object.entries(state.uploads ?? {})) if (job.songId === id) delete state.uploads![key];
  },
};

/** Nøkkelen setlistens valg i konfliktdialogen lagres under i `decisions` (#134). */
export const setlistDecision = (id: string) => `${id}:setlist`;

const setlistKind: FileKind = {
  field: 'setlists',
  items: snapshot => snapshot.setlists ?? [],
  links: manifest => manifest.setlists ?? {},
  reservations: state => (state.setlistReservations ??= {}),
  bases: state => (state.setlistBases ??= {}),
  decisions: id => [setlistDecision(id)],
  conflict: conflict => (conflict.kind === 'setlist' ? conflict.setlistId : undefined),
};

export const fileKinds = [songKind, setlistKind];
