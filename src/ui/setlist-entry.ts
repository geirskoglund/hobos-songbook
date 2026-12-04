import {noteTitle, type SetlistItem} from '../domain/setlist.ts';
import {icon} from './controls.ts';
import {byId} from './dom.ts';
import {showPage} from './layout.ts';

/**
 * Elementsiden i en setliste (#119 F23, F25): en pause eller påminnelse med stort ikon og teksten i
 * stor skrift, eller en sang som mangler med tittel og sist kjente toneart.
 */
export function setlistEntryPage() {
  const section = byId('setlist-entry');
  return {
    show(item: SetlistItem) {
      const title = document.createElement('h1');
      title.id = 'setlist-entry-title';
      title.tabIndex = -1;
      const content = document.createElement('div');
      content.className = 'setlist-entry';
      if (item.type === 'song') {
        title.textContent = item.title || 'Sang som mangler';
        content.append(title);
        if (item.key) {
          const key = document.createElement('p');
          key.className = 'setlist-entry-detail';
          key.textContent = item.key;
          content.append(key);
        }
      } else {
        title.textContent = noteTitle(item);
        content.append(icon(item.type === 'pause' ? 'pause' : 'paaminnelse'), title);
      }
      section.dataset.entry = item.type;
      section.replaceChildren(content);
      showPage('setlist-entry');
      title.focus({preventScroll: true});
      window.scrollTo(0, 0);
    },
    clear() {
      section.replaceChildren();
      delete section.dataset.entry;
    },
  };
}
