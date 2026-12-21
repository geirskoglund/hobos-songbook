import {byId, element} from './dom.ts';

/** Loggen «Hva er nytt» (#319), med det som er med i denne versjonen av appen. */
export function drawWhatsNew() {
  for (const {date, points, technical} of __APP_LOG__) {
    const list = element('ul');
    list.append(...points.map(point => element('li', point)));
    if (technical) list.append(element('li', 'Tekniske forbedringer', 'technical'));
    byId('whats-new').append(element('h2', date), list);
  }
}
