import type {Song, SongPersonal} from '../core/song.ts';
import {personalChanges} from './personal.ts';
import {reconcilePersonal} from './annotations.ts';
import {copyPersonal, importedSong} from './song.ts';
interface DraftSnapshot {
  song: Song;
  personal: SongPersonal;
}
export const readOnlyImport = 'Importerte sanger kan ikke redigeres.';
/** Song lifetime, independently of mode, render and storage completion. */
export function createEditSession(initial: Song, personal: SongPersonal, saved: Song | null = initial) {
  let song = initial,
    state = structuredClone(personal),
    baselineSong = saved,
    baselinePersonal = structuredClone(personal);
  const undo: {
      before: DraftSnapshot;
      after: DraftSnapshot;
    }[] = [],
    redo: typeof undo = [];
  let group: DraftSnapshot | undefined,
    groupEntry: (typeof undo)[number] | undefined,
    groupRedo: typeof redo = [];
  const snapshot = (): DraftSnapshot => ({
    song: structuredClone(song),
    personal: structuredClone(state),
  });
  const equal = (a: DraftSnapshot, b: DraftSnapshot) =>
    a.song.original === b.song.original &&
    !personalChanges(
      {
        ...a.personal,
        chorus: b.personal.chorus,
      },
      b.personal,
    ) &&
    !personalChanges(
      {
        ...b.personal,
        chorus: a.personal.chorus,
      },
      a.personal,
    );
  function record(before: DraftSnapshot) {
    const after = snapshot();
    if (equal(before, after)) return;
    redo.length = 0;
    if (group) {
      if (!groupEntry) {
        groupEntry = {
          before: group,
          after,
        };
        undo.push(groupEntry);
      } else groupEntry.after = after;
    } else
      undo.push({
        before,
        after,
      });
  }
  function restore(target: DraftSnapshot) {
    const chorus = reconcilePersonal(song, target.song, {
      ...state,
      annotations: undefined,
    }).chorus;
    song = structuredClone(target.song);
    state = {
      ...structuredClone(target.personal),
      chorus,
    };
  }
  const pendingChange = () =>
    personalChanges(baselineSong ? reconcilePersonal(baselineSong, song, baselinePersonal) : baselinePersonal, state);
  return {
    get song() {
      return song;
    },
    get personal() {
      return state;
    },
    get baselineSong() {
      return baselineSong;
    },
    assignNewSongbook(id: string) {
      if (baselineSong) throw new Error('Bare et nytt sangutkast kan få sangbok her.');
      song = {...song, songbookId: id};
    },
    originalDirty: () => !baselineSong || baselineSong.original !== song.original,
    dirty: () => !baselineSong || baselineSong.original !== song.original || Boolean(pendingChange()),
    update(change: (current: SongPersonal) => SongPersonal) {
      const before = snapshot();
      state = change(state);
      record(before);
    },
    updateView(chorus: SongPersonal['chorus']) {
      state = {
        ...state,
        chorus,
      };
      baselinePersonal = {
        ...baselinePersonal,
        chorus: baselineSong
          ? reconcilePersonal(song, baselineSong, {
              ...state,
              annotations: undefined,
            }).chorus
          : chorus,
      };
    },
    replaceOriginal(next: Song, change?: (current: SongPersonal) => SongPersonal) {
      if (importedSong(song)) throw new Error(readOnlyImport);
      const before = snapshot();
      state = reconcilePersonal(song, next, state);
      if (change) state = change(state);
      song = next;
      record(before);
    },
    beginGroup() {
      if (!group) {
        group = snapshot();
        groupEntry = undefined;
        groupRedo = [...redo];
      }
    },
    cancelGroup() {
      if (group) {
        restore(group);
        if (groupEntry) undo.splice(undo.indexOf(groupEntry), 1);
        redo.splice(0, redo.length, ...groupRedo);
        group = undefined;
        groupEntry = undefined;
      }
    },
    endGroup() {
      if (groupEntry && equal(groupEntry.before, groupEntry.after)) undo.splice(undo.indexOf(groupEntry), 1);
      group = undefined;
      groupEntry = undefined;
    },
    canUndo: () => undo.length > 0,
    canRedo: () => redo.length > 0,
    undo() {
      if (group) return false;
      const entry = undo.pop();
      if (!entry) return false;
      restore(entry.before);
      redo.push(entry);
      return true;
    },
    redo() {
      if (group) return false;
      const entry = redo.pop();
      if (!entry) return false;
      restore(entry.after);
      undo.push(entry);
      return true;
    },
    snapshot,
    pendingChange,
    markSaved(snapshot: DraftSnapshot) {
      baselineSong = snapshot.song;
      baselinePersonal = snapshot.personal;
    },
    /**
     * Utkastet er lagret som den nye sangen `file` (#303): økten fortsetter i den, med historikken. Sangen og
     * det personlige laget i økten og i historikken får den nye sangens ID, sangbok og opphav.
     */
    moveTo(file: Song) {
      const move = (target: DraftSnapshot) => {
        target.song = {...target.song, id: file.id, songbookId: file.songbookId, origin: file.origin};
        target.personal = copyPersonal(target.personal, file.id);
      };
      const current = {song, personal: state};
      move(current);
      ({song, personal: state} = current);
      for (const entry of [...undo, ...redo, ...groupRedo]) {
        move(entry.before);
        move(entry.after);
      }
      if (group) move(group);
    },
    /** Utkastet forkastes, og økten fortsetter fra den lagrede sangen og det personlige laget (#303). */
    reload(stored: Song, personal: SongPersonal) {
      song = baselineSong = stored;
      state = structuredClone(personal);
      baselinePersonal = structuredClone(personal);
      undo.length = redo.length = groupRedo.length = 0;
      group = groupEntry = undefined;
    },
  };
}
export type EditSession = ReturnType<typeof createEditSession>;
