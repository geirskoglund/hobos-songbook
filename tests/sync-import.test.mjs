import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DropboxError} from '../src/adapters/dropbox.ts';
import {RetrySync} from '../src/core/failure.ts';
import {syncEngine} from '../src/sync/engine.ts';
import {fixture} from './sync-fixture.mjs';
import {createEditSession} from '../src/domain/edit-session.ts';
import {removeImport} from '../src/sync/imports.ts';

const url = 'https://www.dropbox.com/scl/fo/kilde/Bandet?rlkey=a';
const base = '/Songbooks/Standard/Import/Bandet';

/** Another account's shared folder: link-relative paths, stable file IDs and per-folder cursors. */
function sharedFolder(f) {
  const tree = new Map(),
    cursors = new Map(),
    calls = [];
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
    calls,
    unavailable: false,
    put(path, text, id) {
      const old = tree.get(key(path));
      tree.set(key(path), {path, text, id: id ?? old?.id ?? `src:${++sequence}`});
    },
    remove(path) {
      for (const k of [...tree.keys()]) if (k === key(path) || k.startsWith(key(path) + '/')) tree.delete(k);
    },
    move(from, to) {
      const file = tree.get(key(from));
      tree.delete(key(from));
      tree.set(key(to), {...file, path: to});
    },
    id: path => tree.get(key(path)).id,
  };
  f.files.listShared = async (link, path, cursor) => {
    calls.push(['list', path, cursor ? 'continue' : 'full']);
    if (link !== url || source.unavailable) throw new DropboxError(409, 'shared_link_not_found/');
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
  // The saved import list, as the app keeps it between runs.
  let saved;
  f.storage.imports = async () => saved && structuredClone(saved);
  f.storage.saveImports = async (_account, list) => {
    saved = {version: 1, ...structuredClone(list)};
  };
  f.files.readShared = async (link, path) => {
    calls.push(['read', path]);
    const file = tree.get(key(path));
    if (link !== url || !file) throw new DropboxError(409, 'shared_link_not_found/');
    return file.text;
  };
  return source;
}
async function register(f, imports) {
  const current = await f.files.read('/.app/imports.json');
  await f.files.write('/.app/imports.json', JSON.stringify({version: 1, imports}), current?.rev ?? null);
}
const imported = f => f.data.songs.filter(song => song.origin.kind === 'external');
const byTitle = (f, title) => imported(f).find(song => song.title === title);
const read = async (f, path) => (await f.files.read(path))?.text;

test('#106: Synkroniser fetches every .cho file with the source structure and keeps it up to date', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  source.put('/Viser/Beta.cho', '{t: Beta}\nB');
  source.put('/Viser/Dypt/Gamma.cho', '{t: Gamma}\nG');
  source.put('/Notat.txt', 'ikke en sang');
  source.put('/Stor.cho', 'x'.repeat(10_000_001));
  await register(f, {bandet: {name: 'Bandet', folder: url, songbookId: 'standard'}});
  await f.run();

  // F10: .cho files only, below the size limit, in the source's folders.
  assert.equal(await read(f, `${base}/Alpha.cho`), '{t: Alpha}\nA');
  assert.equal(await read(f, `${base}/Viser/Beta.cho`), '{t: Beta}\nB');
  assert.equal(await read(f, `${base}/Viser/Dypt/Gamma.cho`), '{t: Gamma}\nG');
  assert.equal(await read(f, `${base}/Notat.txt`), undefined);
  assert.equal(await read(f, `${base}/Stor.cho`), undefined);
  assert.deepEqual(
    imported(f)
      .map(song => song.title)
      .sort(),
    ['Alpha', 'Beta', 'Gamma'],
  );
  assert.ok(imported(f).every(song => song.songbookId === 'standard' && song.origin.sourceId === 'bandet'));
  assert.deepEqual(f.data.state.sharedImports.status.bandet.failed, undefined);
  assert.ok(f.data.state.sharedImports.status.bandet.synced);

  // F11: an unchanged source costs one continued listing per folder and no downloads or copies.
  source.calls.length = 0;
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(source.calls.map(call => call[0] + call[2]).sort(), [
    'listcontinue',
    'listcontinue',
    'listcontinue',
  ]);
  // The library itself is unchanged, so the sync takes no shared lock and writes nothing.
  assert.deepEqual(
    f.calls.filter(([kind]) => ['write', 'read'].includes(kind)),
    [],
  );

  // Only the changed file is downloaded, and the song gets the new text.
  source.put('/Viser/Beta.cho', '{t: Beta}\nB2');
  source.calls.length = 0;
  await f.run();
  assert.deepEqual(
    source.calls.filter(call => call[0] === 'read'),
    [['read', '/Viser/Beta.cho']],
  );
  assert.equal(byTitle(f, 'Beta').original, '{t: Beta}\nB2');
});

test('#106: identity follows renames, moves and re-uploads; removed files stay; personal layer is kept', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  source.put('/Beta.cho', '{t: Beta}\nB');
  source.put('/Viser/Gamma.cho', '{t: Gamma}\nG');
  await register(f, {bandet: {name: 'Bandet', folder: url, songbookId: 'standard'}});
  await f.run();
  const ids = Object.fromEntries(imported(f).map(song => [song.title, song.id]));
  // Personal adaptations are allowed and sync like any other song.
  f.change(d => {
    d.personal = d.personal.filter(p => p.songId !== ids.Alpha);
    d.personal.push({songId: ids.Alpha, version: 3, chorus: {}, capo: 3});
  });
  await f.run();
  const personal = async id => JSON.parse(await read(f, `/.app/songs/${id}.json`)).data.capo;
  assert.equal(await personal(ids.Alpha), 3);

  // F13: rename and move keep the song, its copy follows the source.
  source.move('/Alpha.cho', '/Viser/Alfa.cho');
  await f.run();
  assert.equal(await read(f, `${base}/Alpha.cho`), undefined);
  assert.equal(await read(f, `${base}/Viser/Alfa.cho`), '{t: Alpha}\nA');
  assert.equal(byTitle(f, 'Alpha').id, ids.Alpha);
  assert.equal(f.data.personal.find(p => p.songId === ids.Alpha).capo, 3);

  // F12: a file removed from the source stays in the import folder and the library.
  source.remove('/Beta.cho');
  await f.run();
  assert.equal(await read(f, `${base}/Beta.cho`), '{t: Beta}\nB');
  assert.equal(byTitle(f, 'Beta').id, ids.Beta);
  // F13: uploaded again under the same name in the same folder, it is the same song.
  source.put('/Beta.cho', '{t: Beta}\nB igjen', 'src:ny-id');
  await f.run();
  assert.equal(byTitle(f, 'Beta').id, ids.Beta);
  assert.equal(byTitle(f, 'Beta').original, '{t: Beta}\nB igjen');

  // A removed subfolder is noticed by the next Synkroniser; its songs stay.
  source.remove('/Viser');
  await f.run();
  assert.equal(byTitle(f, 'Gamma').id, ids.Gamma);
  assert.equal(byTitle(f, 'Alpha').id, ids.Alpha);
  source.put('/Viser/Gamma.cho', '{t: Gamma}\nG', 'src:gamma-tilbake');
  await f.run();
  assert.equal(byTitle(f, 'Gamma').id, ids.Gamma);
  assert.equal(imported(f).length, 3);
});

test('#106: hand edits in the import folder are overwritten; hand deletions come back or leave', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  source.put('/Beta.cho', '{t: Beta}\nB');
  await register(f, {bandet: {name: 'Bandet', folder: url, songbookId: 'standard'}});
  await f.run();
  const alpha = byTitle(f, 'Alpha').id;

  // F14: a manual change is overwritten by the source at the next Synkroniser.
  const copy = await f.files.read(`${base}/Alpha.cho`);
  await f.files.write(`${base}/Alpha.cho`, '{t: Alpha}\nEndret for hånd', copy.rev);
  await f.run();
  assert.equal(await read(f, `${base}/Alpha.cho`), '{t: Alpha}\nA');
  assert.equal(byTitle(f, 'Alpha').original, '{t: Alpha}\nA');

  // F14: a deleted copy whose file is still in the source is fetched again.
  await f.files.deleteFile(`${base}/Alpha.cho`, (await f.files.read(`${base}/Alpha.cho`)).rev);
  await f.run();
  assert.equal(await read(f, `${base}/Alpha.cho`), '{t: Alpha}\nA');
  assert.ok(byTitle(f, 'Alpha'));
  assert.equal(imported(f).length, 2);

  // F14: a deleted copy whose file is gone from the source leaves the library.
  source.remove('/Beta.cho');
  await f.run();
  await f.files.deleteFile(`${base}/Beta.cho`, (await f.files.read(`${base}/Beta.cho`)).rev);
  await f.run();
  assert.equal(byTitle(f, 'Beta'), undefined);
  assert.equal(imported(f).length, 1);
  assert.ok(alpha);
});

test('#106: an unavailable source fails only its own import and is tried again', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  await register(f, {
    bandet: {name: 'Bandet', folder: url, songbookId: 'standard'},
    borte: {name: 'Borte', folder: 'https://www.dropbox.com/scl/fo/borte/B?rlkey=b', songbookId: 'standard'},
  });
  const state = await f.run();
  // F15: no failure in the Synkroniser status, the other import and the sync complete.
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  assert.equal(f.data.state.sharedImports.status.borte.failed, true);
  assert.equal(f.data.state.sharedImports.status.borte.synced, undefined);
  assert.ok(f.data.state.sharedImports.status.bandet.synced);
  assert.ok(byTitle(f, 'Alpha'));

  // A failure after a success keeps the date; the next success clears the failure.
  source.unavailable = true;
  await f.run();
  const failed = f.data.state.sharedImports.status.bandet;
  assert.equal(failed.failed, true);
  assert.ok(failed.synced);
  assert.ok(byTitle(f, 'Alpha'));
  source.unavailable = false;
  await f.run();
  assert.equal(f.data.state.sharedImports.status.bandet.failed, undefined);
});

test('#106: the library links each copy to its import, and its file content cannot be changed', async () => {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  await register(f, {bandet: {name: 'Bandet', folder: url, songbookId: 'standard'}});
  await f.run();
  const manifest = JSON.parse(await read(f, '/.app/library.json'));
  const link = Object.values(manifest.songs).find(song => song.origin.kind === 'external');
  assert.equal(link.path, `${base}/Alpha.cho`);
  assert.equal(link.origin.sourceId, 'bandet');
  // F16: an edit session refuses to change the original of an imported song.
  const session = createEditSession(byTitle(f, 'Alpha'), {songId: link.id, version: 3, chorus: {}});
  assert.throws(() => session.replaceOriginal({...session.song, original: 'endret'}), /kan ikke redigeres/);
});

for (const lost of ['/.app/import-state.json', '/.app/library.json'])
  test(`#106: Synkroniser interrupted before ${lost} gives no duplicate songs when run again`, async () => {
    const f = fixture();
    await f.run();
    const source = sharedFolder(f);
    source.put('/Alpha.cho', '{t: Alpha}\nA');
    source.put('/Viser/Beta.cho', '{t: Beta}\nB');
    await register(f, {bandet: {name: 'Bandet', folder: url, songbookId: 'standard'}});
    // The copies and the import state are written, then the library write is lost.
    const write = f.files.write;
    f.files.write = async (path, ...rest) => {
      if (path === lost) throw new Error('nettet forsvant');
      return write(path, ...rest);
    };
    await assert.rejects(f.run());
    f.files.write = write;
    await f.run();
    await f.run();
    assert.deepEqual(
      imported(f)
        .map(song => song.title)
        .sort(),
      ['Alpha', 'Beta'],
    );
    const manifest = JSON.parse(await read(f, '/.app/library.json'));
    assert.equal(Object.values(manifest.songs).filter(song => song.origin.kind === 'external').length, 2);
  });

/** Imports in Standard, fetched, with a personal adaptation on Alpha. Borte always fails. */
async function twoImports({failing = true} = {}) {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  source.put('/Viser/Beta.cho', '{t: Beta}\nB');
  await register(f, {bandet: {...bandet}, ...(failing ? {borte: {...borte}} : {})});
  await f.run();
  // Dropbox lists the folders that hold the copies; this fixture makes only the import folder.
  await f.files.folder(base);
  const alpha = byTitle(f, 'Alpha').id;
  f.change(d => {
    d.personal = d.personal.filter(p => p.songId !== alpha);
    d.personal.push({songId: alpha, version: 3, chorus: {}, capo: 3});
  });
  await f.run();
  assert.ok(await read(f, `/.app/songs/${alpha}.json`));
  return {f, source, alpha};
}
const bandet = {name: 'Bandet', folder: url, songbookId: 'standard'},
  borte = {name: 'Borte', folder: 'https://www.dropbox.com/scl/fo/borte/B?rlkey=b', songbookId: 'standard'};
const item = (id = 'bandet') => ({id, ...bandet});
const importList = async f => JSON.parse(await read(f, '/.app/imports.json'));
const titles = f =>
  imported(f)
    .map(song => song.title)
    .sort();
const libraryWrites = f =>
  f.calls.filter(([kind, path]) => kind === 'deleteBatch' || (kind === 'write' && /library|imports\.json/.test(path)));

test('#107: Slett import stops fetching; the songs stay and are still read-only', async () => {
  const {f, source, alpha} = await twoImports();
  await removeImport(f.files, item(), false);
  assert.deepEqual(await importList(f), {version: 1, imports: {borte}});
  source.put('/Gamma.cho', '{t: Gamma}\nG');
  await f.run();
  assert.deepEqual(titles(f), ['Alpha', 'Beta']);
  assert.equal(await read(f, `${base}/Alpha.cho`), '{t: Alpha}\nA');
  assert.equal(f.data.personal.find(p => p.songId === alpha).capo, 3);
  // The import's status and mapping leave this device and Dropbox.
  assert.equal(f.data.state.sharedImports.status.bandet, undefined);
  assert.equal(JSON.parse(await read(f, '/.app/import-state.json')).imports.bandet, undefined);
  const session = createEditSession(byTitle(f, 'Alpha'), {songId: alpha, version: 3, chorus: {}});
  assert.throws(() => session.replaceOriginal({...session.song, original: 'endret'}), /kan ikke redigeres/);
});

test('#107: Slett import og innhold removes the folder, the songs and their personal data', async () => {
  const {f, alpha} = await twoImports();
  const beta = byTitle(f, 'Beta').id,
    own = f.data.songs.filter(song => song.origin.kind !== 'external').map(song => song.id);
  await removeImport(f.files, item(), true);
  // Until a Synkroniser has removed the content, the removal stays in the list.
  assert.deepEqual((await importList(f)).removals, {bandet: {name: 'Bandet', songbookId: 'standard'}});
  await f.run();
  assert.equal(await read(f, `${base}/Alpha.cho`), undefined);
  assert.equal(await read(f, `${base}/Viser/Beta.cho`), undefined);
  assert.equal(f.entries.get(base.toLowerCase()), undefined);
  assert.deepEqual(imported(f), []);
  assert.deepEqual(
    f.data.songs.map(song => song.id),
    own,
  );
  assert.equal(
    f.data.personal.find(p => p.songId === alpha),
    undefined,
  );
  assert.equal(await read(f, `/.app/songs/${alpha}.json`), undefined);
  const manifest = JSON.parse(await read(f, '/.app/library.json'));
  assert.ok(manifest.deletedSongs[alpha] && manifest.deletedSongs[beta]);
  assert.equal(manifest.songs[alpha], undefined);
  assert.equal((await importList(f)).removals, undefined);
  assert.equal(f.data.state.sharedImports.removing, undefined);
  // The next Synkroniser has nothing left to remove. (Borte fails on purpose, so it still runs.)
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(libraryWrites(f), []);
});

for (const lost of ['/.app/library.json', '/.app/imports.json'])
  test(`#107: Slett import og innhold interrupted before ${lost} is completed by the next Synkroniser`, async () => {
    const {f, alpha} = await twoImports();
    await removeImport(f.files, item(), true);
    const write = f.files.write;
    let failed = false;
    f.files.write = async (path, ...rest) => {
      if (path === lost && !failed && (lost !== '/.app/imports.json' || JSON.parse(rest[0]).removals === undefined)) {
        failed = true;
        throw new Error('nettet forsvant');
      }
      return write(path, ...rest);
    };
    await assert.rejects(f.run());
    f.files.write = write;
    await f.run();
    assert.ok(failed);
    assert.deepEqual(imported(f), []);
    assert.equal(f.entries.get(base.toLowerCase()), undefined);
    assert.equal(await read(f, `${base}/Alpha.cho`), undefined);
    assert.equal(await read(f, `/.app/songs/${alpha}.json`), undefined);
    assert.equal((await importList(f)).removals, undefined);
  });

test('#107: a removal marked on another device whose copies are already gone is completed here', async () => {
  const {f} = await twoImports();
  await removeImport(f.files, item(), true);
  for (const path of [`${base}/Alpha.cho`, `${base}/Viser/Beta.cho`])
    await f.files.deleteFile(path, (await f.files.read(path)).rev);
  await f.run();
  assert.deepEqual(imported(f), []);
  assert.equal((await importList(f)).removals, undefined);
});

test('#107: a removal completed and cleared by another device removes the songs here too', async () => {
  const {f, alpha} = await twoImports();
  // This device's local data before the other device synchronizes.
  const here = structuredClone(f.data);
  await removeImport(f.files, item(), true);
  await f.run();
  assert.equal((await importList(f)).removals, undefined);
  f.data = here;
  assert.deepEqual(titles(f), ['Alpha', 'Beta']);
  await f.run();
  assert.deepEqual(imported(f), []);
  assert.equal(
    f.data.personal.find(p => p.songId === alpha),
    undefined,
  );
});

test('#107: a pending removal is not skipped when nothing else has changed since an automatic sync', async () => {
  // Without a failing import, a manual sync with no changes ends after the change check (#117).
  const {f} = await twoImports({failing: false});
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(libraryWrites(f), []);
  await removeImport(f.files, item(), true);
  // An automatic run sees the changed list in the index before any manual sync.
  f.change(d => {
    d.personal[0].capo = 5;
  });
  await f.run(false);
  assert.deepEqual(titles(f), ['Alpha', 'Beta']);
  await f.run();
  assert.deepEqual(imported(f), []);
});

test('#107: a new import with the name of a deleted one takes over its songs, then goes with them', async () => {
  const {f, source, alpha} = await twoImports();
  const beta = byTitle(f, 'Beta').id;
  await removeImport(f.files, item(), false);
  await f.run();
  // Beta has left the source; the same folder is registered again under the same name.
  source.remove('/Viser/Beta.cho');
  source.put('/Gamma.cho', '{t: Gamma}\nG');
  await register(f, {borte: {...borte}, igjen: {...bandet}});
  const state = await f.run();
  assert.equal(state.failure, undefined);
  assert.equal(f.data.state.sharedImports.status.igjen.failed, undefined);
  assert.deepEqual(titles(f), ['Alpha', 'Beta', 'Gamma']);
  // Same path, same song: identity and personal adaptations are kept, and nothing is doubled.
  assert.equal(byTitle(f, 'Alpha').id, alpha);
  assert.equal(byTitle(f, 'Beta').id, beta);
  assert.equal(f.data.personal.find(p => p.songId === alpha).capo, 3);
  const manifest = JSON.parse(await read(f, '/.app/library.json'));
  assert.deepEqual(
    Object.values(manifest.songs)
      .filter(song => song.origin.kind === 'external')
      .map(song => song.origin.sourceId),
    ['igjen', 'igjen', 'igjen'],
  );
  assert.ok(imported(f).every(song => song.origin.sourceId === 'igjen'));
  // Taking the songs over is done once.
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(libraryWrites(f), []);
  // Slett import og innhold now removes the folder with every song in it.
  await removeImport(f.files, item('igjen'), true);
  await f.run();
  assert.deepEqual(imported(f), []);
  assert.equal(await read(f, `/.app/songs/${alpha}.json`), undefined);
});

test('#107: Slett import og innhold on an import already deleted elsewhere still removes its content', async () => {
  const {f} = await twoImports();
  // Another device deleted the import and kept the songs; this device still shows it.
  await removeImport(f.files, item(), false);
  await removeImport(f.files, item(), true);
  assert.deepEqual((await importList(f)).removals, {bandet: {name: 'Bandet', songbookId: 'standard'}});
  await f.run();
  assert.deepEqual(imported(f), []);
  // A newer import with the same name owns the folder: a stale removal does not touch it.
  const g = (await twoImports()).f;
  await removeImport(g.files, item(), false);
  await register(g, {borte: {...borte}, igjen: {...bandet}});
  await g.run();
  await removeImport(g.files, item(), true);
  assert.equal((await importList(g)).removals, undefined);
  await g.run();
  assert.deepEqual(titles(g), ['Alpha', 'Beta']);
});

// #108: importer følger med til målboken når sangboken deres slettes.
const bandBase = '/Songbooks/Band/Import/Bandet';
/** One Synkroniser as the app runs it: a run that must begin again is retried, at most three attempts. */
async function synkroniser(f) {
  for (let attempt = 0; ; attempt++)
    try {
      return await f.run();
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
}
/** The import Bandet fetched into the songbook Band, with a personal adaptation on Alpha. */
async function importInBand() {
  const f = fixture();
  f.change(d => d.songbooks.push({id: 'band', name: 'Band'}));
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alpha.cho', '{t: Alpha}\nA');
  source.put('/Viser/Beta.cho', '{t: Beta}\nB');
  await register(f, {bandet: {...bandet, songbookId: 'band'}});
  await f.run();
  assert.equal(await read(f, `${bandBase}/Viser/Beta.cho`), '{t: Beta}\nB');
  const alpha = byTitle(f, 'Alpha').id;
  f.change(d => {
    d.personal = d.personal.filter(p => p.songId !== alpha);
    d.personal.push({songId: alpha, version: 3, chorus: {}, capo: 3});
  });
  await f.run();
  return {f, source, alpha, beta: byTitle(f, 'Beta').id};
}
/** Slett sangbok as the dialog does: the files go to the target, and the deletion is journaled with it. */
const deleteBand = (f, target = 'standard') =>
  f.change(d => {
    d.songbooks = d.songbooks.filter(book => book.id !== 'band');
    for (const item of [...d.songs, ...(d.setlists ?? [])]) if (item.songbookId === 'band') item.songbookId = target;
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true, ...(target ? {target} : {})};
  });
const libraryOf = async f => JSON.parse(await read(f, '/.app/library.json'));

test('#108: the import follows its deleted songbook to the target, without downloading unchanged files', async () => {
  const {f, source, alpha, beta} = await importInBand();
  deleteBand(f);
  source.calls.length = 0;
  // At most two Synkroniser finish the sync without error.
  let state = await synkroniser(f);
  if (state.pending || state.failure) state = await synkroniser(f);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  // The copies stand in the target's Import folder with the source structure, and nowhere in Band.
  assert.equal(await read(f, `${base}/Alpha.cho`), '{t: Alpha}\nA');
  assert.equal(await read(f, `${base}/Viser/Beta.cho`), '{t: Beta}\nB');
  assert.equal(f.entries.get(bandBase.toLowerCase()), undefined);
  assert.equal(f.entries.get('/songbooks/band'), undefined);
  const library = await libraryOf(f);
  assert.equal(library.books.band.archive?.done, true);
  // The import has the target as its songbook, and it is fetched without failing.
  assert.equal((await importList(f)).imports.bandet.songbookId, 'standard');
  assert.equal(f.data.state.sharedImports.status.bandet.failed, undefined);
  assert.deepEqual(
    source.calls.filter(call => call[0] === 'read'),
    [],
  );
  // The songs keep identity and personal adaptations, linked to the moved copies.
  assert.equal(byTitle(f, 'Alpha').id, alpha);
  assert.equal(byTitle(f, 'Beta').id, beta);
  assert.equal(library.songs[alpha].songbookId, 'standard');
  assert.equal(library.songs[alpha].path, `${base}/Alpha.cho`);
  assert.equal(library.songs[beta].path, `${base}/Viser/Beta.cho`);
  assert.equal(f.data.personal.find(p => p.songId === alpha).capo, 3);
  assert.equal(JSON.parse(await read(f, `/.app/songs/${alpha}.json`)).data.capo, 3);
  assert.equal(imported(f).length, 2);
  // A source change afterwards is fetched to the new place.
  source.put('/Viser/Beta.cho', '{t: Beta}\nB2');
  await synkroniser(f);
  assert.equal(await read(f, `${base}/Viser/Beta.cho`), '{t: Beta}\nB2');
  assert.equal(byTitle(f, 'Beta').id, beta);
});

test('#108: the automatic sync after Slett sangbok gives no error; the next Synkroniser moves the import', async () => {
  const {f, alpha} = await importInBand();
  deleteBand(f);
  for (let attempt = 0; ; attempt++)
    try {
      const automatic = await f.run(false);
      assert.equal(automatic.failure, undefined);
      break;
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
  assert.equal(await read(f, `${bandBase}/Alpha.cho`), '{t: Alpha}\nA');
  const state = await synkroniser(f);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  assert.equal(await read(f, `${base}/Alpha.cho`), '{t: Alpha}\nA');
  assert.equal((await libraryOf(f)).books.band.archive?.done, true);
  assert.equal(byTitle(f, 'Alpha').id, alpha);
});

/** One Synkroniser on another device connected to the same Dropbox as `cloud`. */
async function synkroniserOn(device, cloud) {
  for (let attempt = 0; ; attempt++)
    try {
      return await syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(true);
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
}

test('#108: another device gets the import and its songs in the target after Synkroniser', async () => {
  const {f, alpha, beta} = await importInBand();
  const other = fixture();
  await synkroniserOn(other, f);
  const bookOn = (device, name) => device.data.songbooks.find(book => book.name === name)?.id;
  assert.equal(other.data.songs.find(song => song.id === alpha)?.songbookId, bookOn(other, 'Band'));
  deleteBand(f);
  await synkroniser(f);
  const state = await synkroniserOn(other, f);
  assert.equal(state.failure, undefined);
  assert.equal(bookOn(other, 'Band'), undefined);
  for (const id of [alpha, beta])
    assert.equal(other.data.songs.find(song => song.id === id)?.songbookId, bookOn(other, 'Standard'));
  assert.equal(other.data.personal.find(p => p.songId === alpha).capo, 3);
  assert.equal(other.data.songs.filter(song => song.origin.kind === 'external').length, 2);
  assert.equal(other.data.state.sharedImports.status.bandet.failed, undefined);
  assert.equal((await importList(f)).imports.bandet.songbookId, 'standard');
});

/** The import's copies stand once, in the target, with the songs' identity; Band is archived. */
async function movedOnce(f, alpha, beta) {
  assert.equal(await read(f, `${base}/Alpha.cho`), '{t: Alpha}\nA');
  assert.equal(await read(f, `${base}/Viser/Beta.cho`), '{t: Beta}\nB');
  const copies = [...f.entries.values()].filter(entry => !entry.folder && /\/Import\//.test(entry.path));
  assert.deepEqual(copies.map(entry => entry.path).sort(), [`${base}/Alpha.cho`, `${base}/Viser/Beta.cho`]);
  const library = await libraryOf(f);
  assert.equal(library.books.band.archive?.done, true);
  assert.equal(Object.values(library.songs).filter(song => song.origin.kind === 'external').length, 2);
  assert.equal(byTitle(f, 'Alpha').id, alpha);
  assert.equal(byTitle(f, 'Beta').id, beta);
  assert.equal(f.data.personal.find(p => p.songId === alpha).capo, 3);
  assert.equal((await importList(f)).imports.bandet.songbookId, 'standard');
}
const interruptions = {
  'the import list is written': f => f.fail('/.app/imports.json'),
  'the first copy is moved': f => {
    const moveBatch = f.files.moveBatch;
    f.files.moveBatch = async entries => {
      if (!entries.some(entry => entry.key?.startsWith('import:'))) return moveBatch(entries);
      f.files.moveBatch = moveBatch;
      await moveBatch(entries.slice(0, 1));
      throw new Error('nettet forsvant');
    };
  },
  'the import state is written': f => f.fail('/.app/import-state.json'),
  'the library is written': f => f.fail('/.app/library.json'),
};
for (const [moment, interrupt] of Object.entries(interruptions))
  test(`#108: an interruption after ${moment} is completed by the next Synkroniser, without loss or doubles`, async () => {
    const {f, source, alpha, beta} = await importInBand();
    deleteBand(f);
    interrupt(f);
    await assert.rejects(f.run());
    source.calls.length = 0;
    const state = await synkroniser(f);
    assert.equal(state.failure, undefined);
    await movedOnce(f, alpha, beta);
    // A copy moved without its new rev saved is fetched once more, as after a move in the source (F13).
    if (moment !== 'the first copy is moved')
      assert.deepEqual(
        source.calls.filter(call => call[0] === 'read'),
        [],
      );
  });

test('#108: an import in a songbook deleted without a target waits there, and follows the target once chosen', async () => {
  const {f, source, alpha, beta} = await importInBand();
  // Another device's deletion without a target, as before #161.
  f.change(d => {
    d.songbooks = d.songbooks.filter(book => book.id !== 'band');
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true};
  });
  for (let i = 0; i < 2; i++) {
    const state = await synkroniser(f);
    assert.equal(state.failure, undefined);
    assert.deepEqual(
      state.conflicts.filter(conflict => conflict.kind === 'deleted-book').map(post => post.songs.sort()),
      [[alpha, beta].sort()],
    );
    assert.equal(await read(f, `${bandBase}/Alpha.cho`), '{t: Alpha}\nA');
    assert.equal(await read(f, `${bandBase}/Viser/Beta.cho`), '{t: Beta}\nB');
    assert.equal(await read(f, `${base}/Alpha.cho`), undefined);
    const library = await libraryOf(f);
    assert.equal(library.deletedSongs?.[alpha], undefined);
    assert.equal(library.songs[alpha].songbookId, 'band');
    assert.equal((await importList(f)).imports.bandet.songbookId, 'band');
  }
  // A target stored in the library, as the answer to the post stores it (#170).
  const file = await f.files.read('/.app/library.json'),
    library = JSON.parse(file.text);
  library.books.band.target = 'standard';
  await f.files.write('/.app/library.json', JSON.stringify(library), file.rev);
  source.calls.length = 0;
  const state = await synkroniser(f);
  assert.equal(state.failure, undefined);
  assert.deepEqual(state.conflicts, []);
  await movedOnce(f, alpha, beta);
  assert.deepEqual(
    source.calls.filter(call => call[0] === 'read'),
    [],
  );
});

test('#108: renaming the songbook needs no change to the import; it is fetched to the renamed folder', async () => {
  const {f, source, alpha} = await importInBand();
  const list = await importList(f);
  f.change(d => (d.songbooks.find(book => book.id === 'band').name = 'Gruppa'));
  let state = await synkroniser(f);
  if (state.pending) state = await synkroniser(f);
  assert.equal(state.failure, undefined);
  assert.deepEqual(await importList(f), list);
  assert.equal(await read(f, '/Songbooks/Gruppa/Import/Bandet/Alpha.cho'), '{t: Alpha}\nA');
  assert.equal(byTitle(f, 'Alpha').id, alpha);
  source.put('/Gamma.cho', '{t: Gamma}\nG');
  await synkroniser(f);
  assert.equal(await read(f, '/Songbooks/Gruppa/Import/Bandet/Gamma.cho'), '{t: Gamma}\nG');
  assert.equal(f.data.state.sharedImports.status.bandet.failed, undefined);
});

test('#108: a song kept after its file left the source follows the import to the target too', async () => {
  const {f, source, beta} = await importInBand();
  // F12: Beta is gone from the source; its copy and song stay.
  source.remove('/Viser/Beta.cho');
  await synkroniser(f);
  assert.equal(await read(f, `${bandBase}/Viser/Beta.cho`), '{t: Beta}\nB');
  deleteBand(f);
  const state = await synkroniser(f);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  assert.equal(await read(f, `${base}/Viser/Beta.cho`), '{t: Beta}\nB');
  assert.equal(await read(f, `${bandBase}/Viser/Beta.cho`), undefined);
  assert.equal((await libraryOf(f)).books.band.archive?.done, true);
  assert.equal(byTitle(f, 'Beta').id, beta);
  assert.equal((await libraryOf(f)).songs[beta].path, `${base}/Viser/Beta.cho`);
  // Back in the source, it is still the same song, at the new place.
  source.put('/Viser/Beta.cho', '{t: Beta}\nB igjen', 'src:tilbake');
  await synkroniser(f);
  assert.equal(byTitle(f, 'Beta').id, beta);
  assert.equal(await read(f, `${base}/Viser/Beta.cho`), '{t: Beta}\nB igjen');
  assert.equal(imported(f).length, 2);
});

// #183: sanger og setlister som har mistet kilden, ligger i importmappen uten at noen har ansvaret.
const setlistFile = JSON.stringify({version: 1, id: 'avsenderens', name: 'Øving', createdAt: 1, items: []});
const receivedIn = f => f.data.setlists.filter(setlist => setlist.origin?.kind === 'external');
/** Bandet in Band with a received setlist, then Slett import: the songs and the setlist stay in Band. */
async function deletedImportInBand() {
  const {f, source, alpha, beta} = await importInBand();
  source.put('/Konserter/Øving.setlist', setlistFile);
  await synkroniser(f);
  const setlist = receivedIn(f)[0].id;
  await removeImport(f.files, {id: 'bandet', ...bandet, songbookId: 'band'}, false);
  await synkroniser(f);
  assert.equal(await read(f, `${bandBase}/Alpha.cho`), '{t: Alpha}\nA');
  assert.equal(await read(f, `${bandBase}/Konserter/Øving.setlist`), setlistFile);
  return {f, source, alpha, beta, setlist};
}
/** The songs and the setlist stand in the target's Import folder with the same path, identity and adaptations. */
async function inTarget(f, {alpha, beta, setlist}) {
  assert.equal(await read(f, `${base}/Alpha.cho`), '{t: Alpha}\nA');
  assert.equal(await read(f, `${base}/Viser/Beta.cho`), '{t: Beta}\nB');
  assert.equal(await read(f, `${base}/Konserter/Øving.setlist`), setlistFile);
  assert.equal(f.entries.get('/songbooks/band'), undefined);
  const library = await libraryOf(f);
  assert.equal(library.books.band.archive?.done, true);
  assert.equal(library.songs[alpha].path, `${base}/Alpha.cho`);
  assert.equal(library.songs[beta].path, `${base}/Viser/Beta.cho`);
  assert.equal(library.setlists[setlist].path, `${base}/Konserter/Øving.setlist`);
  assert.equal(byTitle(f, 'Alpha').id, alpha);
  assert.equal(byTitle(f, 'Alpha').songbookId, 'standard');
  assert.equal(byTitle(f, 'Beta').id, beta);
  assert.deepEqual(
    receivedIn(f).map(item => [item.id, item.songbookId]),
    [[setlist, 'standard']],
  );
  assert.equal(f.data.personal.find(p => p.songId === alpha).capo, 3);
  assert.equal(JSON.parse(await read(f, `/.app/songs/${alpha}.json`)).data.capo, 3);
  assert.equal(imported(f).length, 2);
}

test('#183: after Slett import, Slett sangbok with a target finishes Synkroniser and archives the book', async () => {
  const ids = await deletedImportInBand(),
    {f} = ids;
  deleteBand(f);
  let state = await synkroniser(f);
  if (state.pending) state = await synkroniser(f);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  await inTarget(f, ids);
  // A new import with the same name in the target takes them over (#107).
  await register(f, {igjen: {...bandet}});
  ids.source.put('/Gamma.cho', '{t: Gamma}\nG');
  await synkroniser(f);
  assert.equal(byTitle(f, 'Alpha').id, ids.alpha);
  assert.equal(byTitle(f, 'Alpha').origin.sourceId, 'igjen');
  assert.equal(receivedIn(f)[0].origin.sourceId, 'igjen');
  assert.equal(f.data.state.sharedImports.status.igjen.failed, undefined);
});

test('#183: an automatic sync moves the files of a deleted import; they do not hold the archiving back', async () => {
  const ids = await deletedImportInBand(),
    {f} = ids;
  deleteBand(f);
  for (let attempt = 0; attempt < 3; attempt++)
    try {
      const automatic = await f.run(false);
      assert.equal(automatic.failure, undefined);
      if (!automatic.pending) break;
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
  await inTarget(f, ids);
});

/** Alfa and Beta fetched into Standard; Alfa is then gone from the source and kept (F12). */
async function keptAlfa() {
  const f = fixture();
  await f.run();
  const source = sharedFolder(f);
  source.put('/Alfa.cho', '{t: Alfa}\nA');
  source.put('/Beta.cho', '{t: Beta}\nB');
  await register(f, {bandet: {...bandet}});
  await f.run();
  const alfa = byTitle(f, 'Alfa').id,
    beta = byTitle(f, 'Beta').id;
  source.remove('/Alfa.cho');
  await synkroniser(f);
  assert.equal(await read(f, `${base}/Alfa.cho`), '{t: Alfa}\nA');
  assert.equal(byTitle(f, 'Alfa').id, alfa);
  return {f, source, alfa, beta};
}
/** The source's file has the name: Beta's copy is there, and the kept Alfa is gone. */
async function sourceWins(f, {alfa, beta}) {
  for (let i = 0; i < 2; i++) {
    const state = await synkroniser(f);
    assert.equal(state.failure, undefined);
    assert.equal(f.data.state.sharedImports.status.bandet.failed, undefined);
    assert.equal(await read(f, `${base}/Alfa.cho`), '{t: Beta}\nB');
    assert.equal(await read(f, `${base}/Beta.cho`), undefined);
    assert.equal(byTitle(f, 'Beta').id, beta);
    assert.equal(byTitle(f, 'Alfa'), undefined);
    assert.deepEqual(
      imported(f).map(song => song.id),
      [beta],
    );
    const library = await libraryOf(f);
    assert.equal(library.songs[alfa], undefined);
    assert.ok(library.deletedSongs[alfa]);
    assert.equal(library.songs[beta].path, `${base}/Alfa.cho`);
    // No song is left with Alfa's name, in the library, on the device or as a file outside Deleted.
    assert.deepEqual(
      f.data.songs.filter(song => song.title === 'Alfa'),
      [],
    );
    const left = [...f.entries.values()].filter(
      entry => !entry.folder && /\.cho$/.test(entry.path) && !entry.path.includes('/Deleted/'),
    );
    assert.deepEqual(
      left.filter(entry => entry.path.includes('Alfa')).map(entry => entry.path),
      [`${base}/Alfa.cho`],
    );
  }
}

test('#183: when the source gives a file the name of a kept song, the source file gets the name', async () => {
  const ids = await keptAlfa();
  ids.source.move('/Beta.cho', '/Alfa.cho');
  await sourceWins(ids.f, ids);
});

test('#183: the same when the kept song was moved by hand and the import moves it back', async () => {
  const ids = await keptAlfa(),
    {f} = ids;
  await f.files.move(`${base}/Alfa.cho`, '/Songbooks/Standard/Private/Alfa.cho');
  ids.source.move('/Beta.cho', '/Alfa.cho');
  await sourceWins(f, ids);
  // The copy outside the import folder goes to the songbook's Deleted folder, as any deleted file.
  assert.equal(await read(f, '/Songbooks/Standard/Deleted/Alfa.cho'), '{t: Alfa}\nA');
});
