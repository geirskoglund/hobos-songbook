import './fonts.css';
import './style.css';
import {startLayout} from './ui/layout.ts';
startLayout();
import {startAppInteractions} from './ui/app-interactions.ts';
startAppInteractions();
import {startSongbook} from './ui/songbook.ts';
import {startAppUpdates} from './app-updates.ts';
import {appUpdated, updateAsked} from './app-version.ts';
import {createMessages} from './ui/messages.ts';
import {openSavedConnection} from './adapters/dropbox-saved.ts';

document.documentElement.dataset.channel = __APP_ENV__.channel;
// The saved Dropbox connection is read before the screen asks whether the device is connected (#281).
const saved = await openSavedConnection(__APP_ENV__.namespace),
  updated = await appUpdated(__APP_ENV__),
  messages = createMessages();
const app = startSongbook(saved, messages, updated, () => updates?.updateNow());
const updates = startAppUpdates(async focusId => {
  await app.beforeUpdateReload(focusId);
  updateAsked(__APP_ENV__);
}, messages);
const connection = document.querySelector<HTMLElement>('#connection')!;
const showConnection = () => {
  connection.textContent = navigator.onLine ? 'Nettverk tilgjengelig' : 'Uten nett';
};
showConnection();
window.addEventListener('online', showConnection);
window.addEventListener('offline', showConnection);
