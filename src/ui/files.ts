import {actionButton} from './controls.ts';
import type {songStorage} from '../storage/songs.ts';
import {allSongsDownload} from '../domain/download.ts';
import {downloadFile} from './download.ts';

/**
 * #208: Filer-siden med Last ned alle sanger. Den gir alle sangbøkene slik de ligger på enheten nå, som én
 * ZIP med én mappe per sangbok, uten setlister og personlige lag. Dropbox-stien fra synken på enheten gir
 * fast rekkefølge når to sanger får samme filnavn. Virker uten nett og uten Dropbox, og endrer ingenting.
 */
export function filesPage(storage: ReturnType<typeof songStorage>, account: () => string | undefined) {
  const panel = document.createElement('section');
  panel.className = 'display-settings';
  const all = actionButton('Last ned alle sanger', () => void download(), 'eksporter');
  all.id = 'download-all';
  panel.append(all);
  document.getElementById('files')!.append(panel);
  async function download() {
    const library = await storage.library();
    const paths = await storage
      .songPaths(
        library.songs.map(song => song.id),
        account(),
      )
      .catch(() => ({}));
    const file = allSongsDownload(library, paths, new Date());
    downloadFile(file.filename, file.data);
  }
}
