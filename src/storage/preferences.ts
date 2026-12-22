import {allShown, type RowChoices, type LibraryChoices} from '../domain/song-details.ts';
import {localSettings} from './local-settings.ts';
export interface Preferences {
  theme: 'dark';
  fontSize: number;
  showDynamics: boolean;
  showGrids: boolean;
  keepAwake: boolean;
  /** Hva sangradene viser i Sanger og i setlister (#333). */
  rows: {library: LibraryChoices; setlist: RowChoices};
}
export const defaultPreferences: Preferences = {
  theme: 'dark',
  fontSize: 22,
  showDynamics: true,
  showGrids: true,
  keepAwake: true,
  rows: {library: {book: true, ...allShown}, setlist: allShown},
};
/** Et valg som ikke er lagret, er på. */
function savedChoices<Choices extends object>(shown: Choices, saved: Partial<Choices> | undefined): Choices {
  const names = Object.keys(shown) as (keyof Choices)[];
  return Object.fromEntries(names.map(name => [name, saved?.[name] !== false])) as Choices;
}
export function readPreferences(namespace: string): Preferences {
  const raw = localSettings(namespace, localStorage).get('display');
  if (!raw) return {...defaultPreferences};
  const value = JSON.parse(raw);
  return {
    theme: 'dark',
    showDynamics: value.showDynamics !== false,
    showGrids: value.showGrids !== false,
    keepAwake: value.keepAwake !== false,
    rows: {
      library: savedChoices(defaultPreferences.rows.library, value.rows?.library),
      setlist: savedChoices(defaultPreferences.rows.setlist, value.rows?.setlist),
    },
    fontSize: Number.isInteger(value.fontSize) && value.fontSize >= 16 && value.fontSize <= 36 ? value.fontSize : 22,
  };
}
export function savePreferences(namespace: string, value: Preferences) {
  localSettings(namespace, localStorage).set('display', JSON.stringify(value));
}
