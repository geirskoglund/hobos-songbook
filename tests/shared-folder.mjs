import {createHash} from 'node:crypto';
import {DropboxError} from '../src/adapters/dropbox.ts';

/** En import fra en annen kontos delte mappe, registrert i Standard (#130, #131). */
export const url = 'https://www.dropbox.com/scl/fo/kilde/Bandet?rlkey=a';
export const base = '/Songbooks/Standard/Import/Bandet';

/** Another account's shared folder: link-relative paths, stable file IDs and per-folder cursors. */
export function sharedFolder(f) {
  const tree = new Map(),
    cursors = new Map();
  let sequence = 0;
  const key = path => path.toLowerCase();
  const hash = text => createHash('sha256').update(text).digest('hex');
  const children = path => {
    const result = new Map();
    for (const file of tree.values()) {
      if (!key(file.path).startsWith(key(path) + '/')) continue;
      const [name, ...rest] = file.path.slice(path.length + 1).split('/');
      result.set(
        key(name),
        rest.length
          ? {kind: 'folder', id: 'dir:' + key(`${path}/${name}`), name}
          : {kind: 'file', id: file.id, name, hash: hash(file.text), size: Buffer.byteLength(file.text)},
      );
    }
    return result;
  };
  const source = {
    put(path, text, id) {
      const old = tree.get(key(path));
      tree.set(key(path), {path, text, id: id ?? old?.id ?? `src:${++sequence}`});
    },
    remove(path) {
      for (const k of [...tree.keys()]) if (k === key(path) || k.startsWith(key(path) + '/')) tree.delete(k);
    },
  };
  f.files.listShared = async (link, path, cursor) => {
    if (link !== url) throw new DropboxError(409, 'shared_link_not_found/');
    const current = children(path),
      prior = cursor && cursors.get(cursor);
    if (cursor && !prior) throw new DropboxError(409, 'reset/');
    if (path && !current.size && ![...tree.keys()].some(k => k.startsWith(key(path) + '/')))
      throw new DropboxError(409, 'path/not_found/');
    const entries = [];
    if (prior) {
      for (const [name, entry] of prior) if (!current.has(name)) entries.push({kind: 'deleted', name: entry.name});
      for (const [name, entry] of current)
        if (JSON.stringify(prior.get(name)) !== JSON.stringify(entry)) entries.push(entry);
    } else entries.push(...current.values());
    const next = `cursor-${++sequence}`;
    cursors.set(next, current);
    return {entries, cursor: next, reset: false};
  };
  let saved;
  f.storage.imports = async () => saved && structuredClone(saved);
  f.storage.saveImports = async (_account, list) => {
    saved = {version: 1, ...structuredClone(list)};
  };
  f.files.readShared = async (link, path) => {
    const file = tree.get(key(path));
    if (link !== url || !file) throw new DropboxError(409, 'shared_link_not_found/');
    return file.text;
  };
  return source;
}
/** The import Bandet in Standard. */
export const bandet = {name: 'Bandet', folder: url, songbookId: 'standard'};
/** Writes the import list; by default with Bandet alone. */
export async function register(f, list = {imports: {bandet}}) {
  const current = await f.files.read('/.app/imports.json');
  await f.files.write('/.app/imports.json', JSON.stringify({version: 1, ...list}), current?.rev ?? null);
}
