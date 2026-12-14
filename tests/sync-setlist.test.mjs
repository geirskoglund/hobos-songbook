import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {RetrySync, SyncFailure, failureCodes} from '../src/core/failure.ts';
import {SkippedFile} from '../src/core/limits.ts';
import {mergeManifest, parseManifest} from '../src/sync/model.ts';
import {emptyManifest, offeredConflict} from '../src/sync/state.ts';

// #125: setlister lastes opp som én fil i sangbokens Private-mappe.
const setlist = (id = 'sl', name = 'Øving') => ({
  id,
  name,
  createdAt: 1,
  songbookId: 'standard',
  items: [
    {id: 'i1', type: 'song', songId: 'one', title: 'En sang', key: 'C'},
    {id: 'i2', type: 'pause', minutes: 15},
    {id: 'i3', type: 'reminder', text: 'Stem gitaren'},
  ],
});
/** The setlist's file and base on this device as one record (#174): its reservation and its base. */
const records = state =>
  Object.fromEntries(
    Object.entries(state.setlistReservations ?? {}).map(([id, {path, fileId}]) => {
      const {rev, content} = state.setlistBases?.[id] ?? {};
      return [id, {path, ...(fileId ? {fileId} : {}), ...(rev ? {rev} : {}), ...(content ? {base: content} : {})}];
    }),
  );
/** Stores the records in the reservations and bases of this device (#174). */
function storeRecords(state, value) {
  state.setlistReservations = {};
  state.setlistBases = {};
  for (const [id, {path, fileId, rev, base}] of Object.entries(value)) {
    state.setlistReservations[id] = {id, path, ...(fileId ? {fileId} : {})};
    if (rev || base) state.setlistBases[id] = {...(rev ? {rev} : {}), ...(base ? {content: base} : {})};
  }
}
const setlistFiles = f => [...f.entries.values()].filter(entry => entry.path.endsWith('.setlist'));
/** The setlist files the app reads: those in a Private folder, not those in Deleted (#167). */
const privateFiles = f => setlistFiles(f).filter(entry => entry.path.includes('/Private/'));
async function connected() {
  const f = fixture();
  await f.run();
  return f;
}
/**
 * The answer to the first upload is lost (#177): the new file is placed from the staging folder, as a
 * song's, and the run stops before the answer arrives.
 */
function loseFirstUpload(f) {
  const moveBatch = f.files.moveBatch;
  f.files.moveBatch = async (...args) => {
    f.files.moveBatch = moveBatch;
    await moveBatch(...args);
    throw lost();
  };
}

test('#125: a new setlist is uploaded on an automatic run, with song references and remembered titles', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  const state = await f.run(false);
  const file = await f.files.read('/Songbooks/Standard/Private/Øving.setlist');
  // The book is the folder the file is in.
  const {songbookId, ...stored} = setlist();
  assert.equal(songbookId, 'standard');
  // The song has its file's ID and filename (#131).
  const song = JSON.parse((await f.files.read('/.app/library.json')).text).songs.one;
  assert.deepEqual(JSON.parse(file.text), {
    version: 1,
    ...stored,
    items: [{...stored.items[0], fileId: song.fileId, filename: song.path.split('/').at(-1)}, ...stored.items.slice(1)],
  });
  assert.equal(state.pending, false);
  assert.equal(records(state).sl.fileId, file.id);
  assert.equal(records(state).sl.rev, file.rev);
  // The song reference is the song's cloud identity, as the library names it.
  const library = JSON.parse((await f.files.read('/.app/library.json')).text);
  assert.ok(library.songs.one);
  // Nothing more to do: the next automatic run does not touch Dropbox.
  f.calls.length = 0;
  await f.run(false);
  assert.equal(f.calls.filter(([name]) => name === 'write').length, 0);
});

test('#177 1: a new setlist is written to the upload staging folder first and placed from there, as a song; no new file is written directly to a songbook folder, and the setlist has its link in the library', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  f.calls.length = 0;
  const state = await f.run(false);
  const writes = f.calls.filter(([name]) => name === 'write').map(([, path]) => path);
  // Nothing is written directly to a songbook folder: the file is written to the staging folder once.
  assert.deepEqual(
    writes.filter(path => path.startsWith('/Songbooks/')),
    [],
  );
  const staged = writes.filter(path => path.startsWith('/.app/uploads/'));
  assert.equal(staged.length, 1);
  // It is placed from there in one move, and nothing is left in the staging folder.
  assert.equal(f.calls.filter(([name]) => name === 'moveBatch').length, 1);
  assert.deepEqual(
    [...f.entries.values()].filter(entry => entry.path.startsWith('/.app/uploads/')),
    [],
  );
  const file = await f.files.read('/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(JSON.parse(file.text).id, 'sl');
  assert.equal(setlistFiles(f).length, 1);
  const library = JSON.parse((await f.files.read('/.app/library.json')).text);
  assert.deepEqual(library.setlists.sl, {id: 'sl', songbookId: 'standard', fileId: file.id, path: file.path});
  assert.equal(records(state).sl.fileId, file.id);
  assert.equal(records(state).sl.rev, file.rev);
  assert.equal(state.pending, false);
});

/** The files in the upload staging folder (#177). */
const staged = f => [...f.entries.values()].filter(entry => entry.path.startsWith('/.app/uploads/'));
/**
 * The run stops after the write to the staging folder, before the placement is planned (#177): the
 * answer to the claim in the upload index is lost.
 */
const stopBeforePlacing = f => f.fail('/.app/upload-index.json');
/** The placement is sent, and the run stops before Dropbox performs it (#177). */
function stopPlacing(f) {
  const moveBatch = f.files.moveBatch;
  f.files.moveBatch = async () => {
    f.files.moveBatch = moveBatch;
    throw lost();
  };
}
/** The answer to the write to the staging folder is lost (#177). */
function loseStagingAnswer(f) {
  const commitBatch = f.files.commitBatch;
  f.files.commitBatch = async (...args) => {
    f.files.commitBatch = commitBatch;
    await commitBatch(...args);
    throw lost();
  };
}

for (const [when, interrupt] of [
  ['after the write to the staging folder, before the placement is planned', stopBeforePlacing],
  ['when the placement is sent and not performed', stopPlacing],
  ['where the answer to the write to the staging folder is lost', loseStagingAnswer],
])
  test(`#177 2: a first upload interrupted ${when} is finished by the next run, with one file in place and nothing left in the staging folder`, async () => {
    const f = await connected();
    f.change(d => d.setlists.push(setlist()));
    interrupt(f);
    // The run stops, or ends with the file waiting.
    await f.run(false).catch(() => {});
    assert.equal(staged(f).length, 1);
    assert.equal(setlistFiles(f).length, 0);
    const state = await retried(() => f.run(false));
    const [file] = setlistFiles(f);
    assert.equal(setlistFiles(f).length, 1);
    assert.equal(file.path, '/Songbooks/Standard/Private/Øving.setlist');
    assert.equal(JSON.parse(file.text).id, 'sl');
    assert.deepEqual(staged(f), []);
    assert.deepEqual((await library(f)).setlists.sl, {
      id: 'sl',
      songbookId: 'standard',
      fileId: file.id,
      path: file.path,
    });
    assert.equal(records(state).sl.fileId, file.id);
    assert.equal(state.pending, false);
    // Nothing more to do: the next run writes nothing.
    f.calls.length = 0;
    await f.run(false);
    assert.equal(f.calls.filter(([name]) => ['write', 'commitBatch', 'moveBatch'].includes(name)).length, 0);
  });

test('#177 6: an interrupted first upload of a setlist in a songbook deleted without a target is discarded, as for a song: the staged file goes, and the setlist waits for the answer', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  stopBeforePlacing(f);
  await f.run(false).catch(() => {});
  assert.equal(staged(f).length, 1);
  assert.ok(Object.keys(f.data.state.uploads).length);
  // The songbook folder is removed in Dropbox: the book is deleted without a target.
  for (const [key, entry] of [...f.entries]) if (entry.path.startsWith('/Songbooks/Standard')) f.entries.delete(key);
  const state = await f.run().catch(() => f.data.state);
  assert.deepEqual(state.uploads ?? {}, {});
  assert.deepEqual(staged(f), []);
  assert.deepEqual(setlistFiles(f), []);
  assert.ok(f.data.setlists.some(x => x.id === 'sl'));
  assert.equal(state.pending, true);
});

test('#177 4: a setlist deleted after its file was written to the staging folder and before it was placed leaves no file: the staged file and the upload are discarded', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  stopBeforePlacing(f);
  await f.run(false).catch(() => {});
  assert.equal(staged(f).length, 1);
  deleteSetlist(f);
  const state = await f.run(false);
  assert.equal(setlistFiles(f).length, 0);
  assert.deepEqual(staged(f), []);
  assert.deepEqual(state.uploads ?? {}, {});
  const index = await f.files.read('/.app/upload-index.json');
  assert.deepEqual(index ? JSON.parse(index.text).entries : {}, {});
  assert.equal((await library(f)).deletedSetlists, undefined);
  assert.equal(records(state)?.sl, undefined);
  assert.equal(state.pending, false);
});

test('#177 3: Synkroniser on another device does not take in a setlist file whose first upload is unfinished, as for a song: the setlist comes when the library has its link', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  // A places a new setlist file, and the run stops before the library with its link is written.
  a.change(d => d.setlists.push(setlist('ny', 'Ny')));
  const write = a.files.write;
  a.files.write = async (path, ...rest) => {
    if (path === '/.app/library.json') throw lost();
    return write(path, ...rest);
  };
  await assert.rejects(a.run(false));
  a.files.write = write;
  assert.ok(await a.files.read('/Songbooks/Standard/Private/Ny.setlist'));
  let state = await syncOn(b, a);
  assert.deepEqual(
    b.data.setlists.map(x => x.id),
    ['sl'],
  );
  assert.equal(records(state).ny, undefined);
  // When A has written the library, B gets the setlist with the same file.
  await a.run(false);
  state = await syncOn(b, a);
  assert.deepEqual(b.data.setlists.map(x => x.id).sort(), ['ny', 'sl']);
  assert.equal(setlistFiles(a).length, 2);
  assert.equal(state.pending, false);
});

test('#125: a file with the same name in Dropbox is never overwritten', async () => {
  const f = await connected();
  const other = JSON.stringify({version: 1, id: 'other', name: 'Øving', createdAt: 0, items: []});
  await f.files.write('/Songbooks/Standard/Private/Øving.setlist', other, null);
  f.change(d => d.setlists.push(setlist()));
  const state = await f.run(false);
  assert.equal((await f.files.read('/Songbooks/Standard/Private/Øving.setlist')).text, other);
  assert.equal(JSON.parse((await f.files.read('/Songbooks/Standard/Private/Øving (2).setlist')).text).id, 'sl');
  assert.equal(records(state).sl.path, '/Songbooks/Standard/Private/Øving (2).setlist');
  assert.equal(state.pending, false);
});

test('#125: a changed setlist updates its own file with the known revision; the file name stays', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const before = await f.files.read('/Songbooks/Standard/Private/Øving.setlist');
  f.change(d => {
    d.setlists[0].name = 'Konsert';
    d.setlists[0].items.reverse();
  });
  const state = await f.run(false);
  const after = await f.files.read('/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(after.id, before.id);
  assert.notEqual(after.rev, before.rev);
  assert.equal(JSON.parse(after.text).name, 'Konsert');
  assert.deepEqual(
    JSON.parse(after.text).items.map(item => item.id),
    ['i3', 'i2', 'i1'],
  );
  assert.equal(setlistFiles(f).length, 1);
  assert.equal(state.pending, false);
});

/** The setlist content as the sync compares it: without the remembered title and key, and the songs' files (#131). */
const contentOf = (value, songbookId = 'standard') => ({
  name: value.name,
  createdAt: value.createdAt,
  songbookId,
  items: value.items.map(({title: _, key: __, fileId: ___, filename: ____, ...item}) => item),
});
/**
 * The file in Dropbox and the setlist here are both untouched, the base is unchanged, and the
 * conflict is one post in the songs' conflict list (#165).
 */
async function assertSetlistConflict(f, state, {path, remote, local, base}) {
  const file = await f.files.read(path);
  assert.equal(file.text, remote);
  assert.deepEqual(f.data.setlists, local);
  assert.equal(state.pending, true);
  assert.deepEqual(records(state).sl.base, base);
  assert.deepEqual(state.conflicts, [
    {
      kind: 'setlist',
      setlistId: 'sl',
      name: local[0].name,
      local: contentOf(local[0]),
      remote: contentOf(JSON.parse(remote)),
      rev: file.rev,
      generation: state.conflicts[0].generation,
    },
  ]);
}

test('#125: a file changed in Dropbox since the last upload is kept, and the local change waits', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    uploaded = await f.files.read(path),
    base = structuredClone(records(f.data.state).sl.base);
  const remote = JSON.stringify({...JSON.parse(uploaded.text), name: 'Fra en annen enhet'});
  await f.files.write(path, remote, uploaded.rev);
  f.change(d => (d.setlists[0].name = 'Lokalt'));
  const local = structuredClone(f.data.setlists);
  const state = await f.run(false);
  await assertSetlistConflict(f, state, {path, remote, local, base});
});

test('#125: a lost answer to the first upload gives no second file', async () => {
  const f = await connected();
  loseFirstUpload(f);
  f.change(d => d.setlists.push(setlist()));
  await assert.rejects(f.run(false));
  assert.equal(records(f.data.state).sl.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(records(f.data.state).sl.fileId, undefined);
  const state = await f.run(false);
  assert.equal(setlistFiles(f).length, 1);
  assert.equal(records(state).sl.fileId, setlistFiles(f)[0].id);
  assert.equal(state.pending, false);
  // The adopted file is the base: an unchanged setlist is not uploaded again.
  f.calls.length = 0;
  await f.run(false);
  assert.equal(f.calls.filter(([name]) => name === 'write').length, 0);
});

test('#125: remembered title and key alone are no change to upload', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  f.change(d => {
    d.setlists[0].items[0].title = 'Ny tittel';
    d.setlists[0].items[0].key = 'G';
  });
  f.calls.length = 0;
  const state = await f.run(false);
  assert.equal(f.calls.length, 0);
  assert.equal(state.pending, false);
});

test('#125: setlists present at first connection are all uploaded', async () => {
  const f = fixture();
  f.change(d => d.setlists.push(setlist('a', 'Øving'), setlist('b', 'Øving')));
  const state = await f.run();
  assert.deepEqual(
    setlistFiles(f)
      .map(entry => entry.path)
      .sort(),
    ['/Songbooks/Standard/Private/Øving (2).setlist', '/Songbooks/Standard/Private/Øving.setlist'],
  );
  assert.deepEqual(
    setlistFiles(f)
      .map(entry => JSON.parse(entry.text).id)
      .sort(),
    ['a', 'b'],
  );
  assert.equal(state.pending, false);
});

test('#125: a file changed in Dropbox just before the write is kept (409), and the change waits', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const path = '/Songbooks/Standard/Private/Øving.setlist',
    base = structuredClone(records(f.data.state).sl.base),
    write = f.files.write;
  let remote;
  f.files.write = async (target, text, rev) => {
    if (target === path && !remote) {
      const current = await f.files.read(path);
      remote = JSON.stringify({...JSON.parse(current.text), name: 'Samtidig'});
      await write(path, remote, current.rev);
    }
    return write(target, text, rev);
  };
  f.change(d => (d.setlists[0].name = 'Lokalt'));
  const local = structuredClone(f.data.setlists);
  // #176: Dropbox refuses the write (409), and the next run tries again, as for songs: the file stands,
  // and the change waits. #177: the run starts over at once, as the controller does for songs.
  let state = await retried(() => f.run(false));
  assert.equal((await f.files.read(path)).text, remote);
  assert.deepEqual(f.data.setlists, local);
  assert.equal(state.pending, true);
  assert.deepEqual(records(state).sl.base, base);
  state = await f.run(false);
  await assertSetlistConflict(f, state, {path, remote, local, base});
});

/** Runs again when the run starts over (RetrySync), as the controller does (#177). */
async function retried(run) {
  for (let n = 0; ; n++)
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof RetrySync) || n === 2) throw error;
    }
}

// #165: opplastingen avgjøres av sangenes sammenligning (`direction`).
const uploadedPath = '/Songbooks/Standard/Private/Øving.setlist';
/** A with an uploaded setlist, and the file changed in Dropbox to the given name. */
async function changedInDropbox(name) {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const uploaded = await f.files.read(uploadedPath);
  await f.files.write(uploadedPath, JSON.stringify({...JSON.parse(uploaded.text), name}), uploaded.rev);
  return f;
}

test('#165 1a: the same content locally and in Dropbox writes nothing, and the file is the new base', async () => {
  const f = await changedInDropbox('Ny');
  f.change(d => (d.setlists[0].name = 'Ny'));
  f.calls.length = 0;
  const state = await f.run(false);
  const file = await f.files.read(uploadedPath);
  assert.equal(f.calls.filter(([name, path]) => name === 'write' && String(path).endsWith('.setlist')).length, 0);
  assert.equal(records(state).sl.rev, file.rev);
  assert.equal(records(state).sl.base.name, 'Ny');
  assert.deepEqual(state.conflicts, []);
  assert.equal(state.pending, false);
});

test('#165 1b: a setlist changed only here is uploaded with the revision of the file', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const before = await f.files.read(uploadedPath);
  const write = f.files.write,
    revs = [];
  f.files.write = async (path, text, rev) => {
    if (path === uploadedPath) revs.push(rev);
    return write(path, text, rev);
  };
  f.change(d => (d.setlists[0].name = 'Lokalt'));
  const state = await f.run(false);
  assert.deepEqual(revs, [before.rev]);
  assert.equal(JSON.parse((await f.files.read(uploadedPath)).text).name, 'Lokalt');
  assert.equal(state.pending, false);
});

test('#177 5: a lost answer to an update of a setlist is taken from the upload journal, as for songs: the run goes on, and the next run reads the file once and writes nothing', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const {id} = await f.files.read(uploadedPath);
  f.change(d => (d.setlists[0].name = 'Lokalt'));
  f.fail(uploadedPath);
  let state = await f.run(false);
  assert.equal(state.pending, true);
  f.calls.length = 0;
  state = await f.run(false);
  assert.equal(f.calls.filter(([name, path]) => name === 'write' && String(path).endsWith('.setlist')).length, 0);
  assert.equal(f.calls.filter(([name, path]) => name === 'read' && [id, uploadedPath].includes(path)).length, 1);
  const file = await f.files.read(uploadedPath);
  assert.equal(JSON.parse(file.text).name, 'Lokalt');
  assert.equal(setlistFiles(f).length, 1);
  assert.equal(records(state).sl.rev, file.rev);
  assert.equal(records(state).sl.base.name, 'Lokalt');
  assert.equal(state.pending, false);
});

test('#165 1c: a setlist changed only in Dropbox is left alone by an automatic run, which stays pending', async () => {
  const f = await changedInDropbox('Fra Dropbox');
  const remote = (await f.files.read(uploadedPath)).text,
    local = structuredClone(f.data.setlists);
  // A song change makes the automatic run do work.
  f.change(d => (d.songs[0].original += '\nNy linje'));
  const state = await f.run(false);
  assert.equal((await f.files.read(uploadedPath)).text, remote);
  assert.deepEqual(f.data.setlists, local);
  assert.equal(state.pending, true);
  // #176 3: it waits as a song changed only in Dropbox does.
  assert.equal(state.awaitingDownload, true);
  assert.deepEqual(state.conflicts, []);
});

// #176 3 (avgjørelse 6): en setliste endret bare i Dropbox venter som en sang.
/**
 * A device with song two and the setlist uploaded. The setlist or song two is then changed only in
 * Dropbox, with `rename` also renamed by hand in the same folder, song one is changed here, and an
 * automatic run follows. Answers with what the user meets.
 */
async function changedOnlyInDropbox(which, rename = false) {
  const f = await connected();
  f.change(d => {
    d.songs.push(song('two', 'standard', '{t: To}\n[G]Hei'));
    d.personal.push({songId: 'two', version: 3, chorus: {}});
    d.setlists.push(setlist());
  });
  await f.run(false);
  const library = JSON.parse((await f.files.read('/.app/library.json')).text),
    path = which === 'setlist' ? uploadedPath : library.songs.two.path,
    uploaded = await f.files.read(path),
    text =
      which === 'setlist'
        ? JSON.stringify({...JSON.parse(uploaded.text), name: 'Fra Dropbox'})
        : `${uploaded.text}\nFra Dropbox`;
  await f.files.write(path, text, uploaded.rev);
  if (rename) await f.files.move(path, path.replace(/\/[^/]+(\.[^.]+)$/, '/Omdøpt$1'));
  f.change(d => (d.songs[0].original += '\nNy linje'));
  const item = () => (which === 'setlist' ? f.data.setlists[0] : f.data.songs.find(other => other.id === 'two')),
    before = structuredClone(item());
  const state = await f.run(false);
  const after = {
    pending: state.pending,
    awaitingDownload: state.awaitingDownload,
    conflicts: state.conflicts,
    failure: state.failure,
    fileUntouched: (await f.files.read(uploaded.id)).text === text,
    itemUntouched: JSON.stringify(item()) === JSON.stringify(before),
    // After the run, the controller starts a new one when the user comes back only for local work.
    resumes: Boolean(state.pending && !state.awaitingDownload),
  };
  // A run started when the app opens again does not reach Dropbox, and the state stays.
  f.calls.length = 0;
  const again = await f.run(false);
  after.callsAgain = f.calls.length;
  after.pendingAgain = again.pending;
  after.awaitingAgain = again.awaitingDownload;
  // Synkroniser fetches the content.
  const manual = await f.run();
  after.fetched = which === 'setlist' ? item().name === 'Fra Dropbox' : item().original === text;
  after.pendingAfterSync = manual.pending;
  after.awaitingAfterSync = manual.awaitingDownload;
  return after;
}

test('#176 3: after an automatic run, a setlist changed only in Dropbox waits exactly as a song does, also when the file was renamed by hand, and Synkroniser fetches it', async () => {
  for (const rename of [false, true]) {
    const songState = await changedOnlyInDropbox('song', rename),
      setlistState = await changedOnlyInDropbox('setlist', rename);
    assert.deepEqual(songState, {
      pending: true,
      awaitingDownload: true,
      conflicts: [],
      failure: undefined,
      fileUntouched: true,
      itemUntouched: true,
      resumes: false,
      callsAgain: 0,
      pendingAgain: true,
      awaitingAgain: true,
      fetched: true,
      pendingAfterSync: false,
      awaitingAfterSync: false,
    });
    assert.deepEqual(setlistState, songState, rename ? 'renamed by hand' : 'changed');
  }
});

// #176: en setliste i konflikt leses på nytt hver kjøring, som en sang.
test('#165 4: the conflict is one post, the file is not read again, and the post goes when the content is the same', async () => {
  const f = await changedInDropbox('Fra Dropbox');
  f.change(d => (d.setlists[0].name = 'Lokalt'));
  await f.run(false);
  const file = await f.files.read(uploadedPath);
  for (let i = 0; i < 2; i++) {
    const state = await f.run(false);
    assert.equal(state.conflicts.length, 1);
  }
  f.change(d => (d.setlists[0].name = 'Fra Dropbox'));
  const state = await f.run(false);
  assert.deepEqual(state.conflicts, []);
  assert.equal(records(state).sl.rev, file.rev);
  assert.equal(state.pending, false);
});

/** A song and a setlist, each changed both here and in Dropbox. */
async function songAndSetlistConflict(setlistId = 'sl') {
  const f = await connected();
  f.change(d => d.setlists.push(setlist(setlistId)));
  await f.run(false);
  const songPath = f.data.state.manifest.songs.one.path,
    songFile = f.entries.get(songPath.toLowerCase());
  await f.files.write(songPath, '{t: En sang}\nFra Dropbox', songFile.rev);
  const uploaded = await f.files.read(uploadedPath);
  await f.files.write(uploadedPath, JSON.stringify({...JSON.parse(uploaded.text), name: 'Fra Dropbox'}), uploaded.rev);
  f.change(d => {
    d.songs[0].original += '\nLokalt';
    d.setlists[0].name = 'Lokalt';
  });
  const state = await f.run(false);
  assert.deepEqual(state.conflicts.map(conflict => conflict.kind).sort(), ['content', 'setlist']);
  return {f, songPath};
}
const kinds = state => state.conflicts.map(conflict => conflict.kind).sort();

test('#165 5: a song conflict and a setlist conflict leave each other alone', async () => {
  const {f} = await songAndSetlistConflict();
  // Both are planned again.
  assert.deepEqual(kinds(await f.run(false)), ['content', 'setlist']);
  // The song is decided; the setlist conflict stays.
  const song = structuredClone(f.data.state.conflicts.find(conflict => conflict.kind === 'content'));
  let state = await settleWith(f, {conflict: song, choice: 'dropbox'});
  assert.deepEqual(kinds(state), ['setlist']);
  // The song is in conflict again; the setlist's content becomes the same, and the song conflict stays.
  const songPath = f.data.state.manifest.songs.one.path,
    songFile = f.entries.get(songPath.toLowerCase());
  await f.files.write(songPath, '{t: En sang}\nIgjen fra Dropbox', songFile.rev);
  f.change(d => {
    d.songs[0].original += '\nIgjen lokalt';
    d.setlists[0].name = 'Fra Dropbox';
  });
  state = await f.run(false);
  assert.deepEqual(kinds(state), ['content']);
});

test('#165 5: a deleted song does not remove a setlist conflict, also with the same ID', async () => {
  const {f, songPath} = await songAndSetlistConflict('one');
  f.entries.delete(songPath.toLowerCase());
  const state = await settleWith(f);
  assert.ok(!f.data.songs.some(song => song.id === 'one'));
  assert.deepEqual(kinds(state), ['setlist']);
  assert.equal(state.conflicts[0].setlistId, 'one');
});

test('#134 8: song and setlist conflicts open one at a time, in the order they stand in the list', async () => {
  const {f} = await songAndSetlistConflict();
  const song = f.data.state.conflicts.find(conflict => conflict.kind === 'content'),
    setlist = f.data.state.conflicts.find(conflict => conflict.kind === 'setlist');
  for (const manual of [false, true]) {
    assert.equal(offeredConflict([setlist, song], manual), setlist);
    assert.equal(offeredConflict([song, setlist], manual), song);
    assert.equal(offeredConflict([setlist], manual), setlist);
  }
});

test('#170 8: a post for a deleted songbook opens its dialog after the song conflicts in the list, and alone', async () => {
  const {f} = await songAndSetlistConflict();
  const post = {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: ['two'], setlists: ['sl']};
  assert.equal(offeredConflict([...f.data.state.conflicts, post], true)?.kind, 'content');
  assert.equal(offeredConflict([post], true), post);
  // A setlist conflict opens before the post too (#134).
  const setlist = f.data.state.conflicts.find(conflict => conflict.kind === 'setlist');
  assert.equal(offeredConflict([setlist, post], true), setlist);
  // After an automatic run, the question waits for Synkroniser (#170, F1).
  assert.equal(offeredConflict([post]), undefined);
});

test('#165 1a: a file with a new revision and the same content is no change; an automatic run completes', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  const uploaded = await f.files.read(uploadedPath),
    rewritten = await f.files.write(uploadedPath, uploaded.text, uploaded.rev);
  // A song change makes the automatic run do work.
  f.change(d => (d.songs[0].original += '\nNy linje'));
  // #176: a new revision is a change only in Dropbox, which waits for Synkroniser as for a song.
  let state = await f.run(false);
  assert.equal(state.awaitingDownload, true);
  assert.deepEqual(state.conflicts, []);
  state = await f.run();
  assert.equal(state.pending, false);
  assert.equal(records(state).sl.rev, rewritten.rev);
  assert.deepEqual(state.conflicts, []);
});

test('#165 10: a file renamed by hand in the same Private folder is held back, and the local change waits', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  await f.files.move(uploadedPath, '/Songbooks/Standard/Private/Øving.txt');
  f.change(d => (d.setlists[0].name = 'Lokalt'));
  // #176: a file that is not where a setlist file can lie is held back, as a song file is (#175).
  for (const manual of [false, true]) {
    const state = await f.run(manual);
    assert.equal(JSON.parse((await f.files.read('/Songbooks/Standard/Private/Øving.txt')).text).name, 'Øving');
    assert.equal(f.data.setlists[0].name, 'Lokalt');
    assert.equal(state.pending, true);
  }
});

/** Runs Synkroniser until the sync no longer asks for another attempt, as the controller does. */
async function settleWith(f, resolution) {
  for (let i = 0; ; i++)
    try {
      return await f.run(true, resolution);
    } catch (error) {
      if (!(error instanceof RetrySync) || i === 4) throw error;
    }
}

// #147: Synkroniser henter setlister fra andre enheter.
const syncOn = (device, cloud, manual = true) =>
  syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(manual);
/** Device A with an uploaded setlist, and device B on the same Dropbox with its own copy of song one. */
async function twoDevices() {
  const a = await connected();
  a.change(d => d.setlists.push(setlist()));
  await a.run(false);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  return {a, b};
}

test('#147: Synkroniser fetches a new setlist with name, book and items; song references follow the song', async () => {
  const {a, b} = await twoDevices();
  const state = await syncOn(b, a);
  assert.equal(b.data.songs.length, 1);
  assert.equal(b.data.state.bindings.songs['b-one'], 'one');
  const [fetched] = b.data.setlists;
  assert.deepEqual(fetched, {
    ...setlist(),
    items: [{...setlist().items[0], songId: 'b-one'}, ...setlist().items.slice(1)],
  });
  assert.equal(state.pending, false);
  // Nothing to upload back, and no second file.
  assert.equal(setlistFiles(a).length, 1);
  a.calls.length = 0;
  await syncOn(b, a, false);
  assert.equal(a.calls.filter(([name]) => name === 'write').length, 0);
});

test('#166 2: a linked file is fetched with the ID the link in the library has for it', async () => {
  const {a, b} = await twoDevices();
  // The ID in the file was changed by hand; the library still links the file to sl.
  const file = await a.files.read(uploadedPath);
  await a.files.write(uploadedPath, JSON.stringify({...JSON.parse(file.text), id: 'annet'}), file.rev);
  const state = await syncOn(b, a);
  assert.deepEqual(
    b.data.setlists.map(x => x.id),
    ['sl'],
  );
  assert.equal(records(state).sl.fileId, file.id);
  assert.deepEqual(Object.keys((await library(a)).setlists), ['sl']);
  assert.equal(state.pending, false);
});

// #176 1: setlisten hentes fra koblingen i biblioteket, som en sang: filen leses én gang, med fil-ID-en i
// koblingen, og koblingen får filens sti i den ene skrivingen av biblioteket.
test('#176 1: a linked setlist this device never fetched is fetched at Synkroniser with the file ID in the link, also when the file was renamed by hand', async () => {
  const {a, b} = await twoDevices();
  const before = (await library(a)).setlists.sl,
    renamed = '/Songbooks/Standard/Private/Konsert.setlist';
  await a.files.move(uploadedPath, renamed);
  const file = await a.files.read(renamed);
  a.calls.length = 0;
  const state = await syncOn(b, a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(
    b.data.setlists.map(x => ({id: x.id, name: x.name, songbookId: x.songbookId})),
    [{id: 'sl', name: 'Øving', songbookId: 'standard'}],
  );
  assert.deepEqual(records(state).sl, {
    path: renamed,
    fileId: before.fileId,
    rev: file.rev,
    base: contentOf(setlist()),
  });
  // The file is read once, with the file ID in the link, before the one library write.
  const reads = a.calls.filter(([name, path]) => name === 'read' && [before.fileId, renamed].includes(path)),
    writes = a.calls.filter(([name, path]) => name === 'write' && path === '/.app/library.json');
  assert.deepEqual(reads, [['read', before.fileId]]);
  assert.equal(writes.length, 1);
  assert.ok(a.calls.indexOf(reads[0]) < a.calls.indexOf(writes[0]));
  assert.deepEqual((await library(a)).setlists.sl, {...before, path: renamed});
  assert.equal(state.pending, false);
});

// #176 2: én runde og én skriving: opplastingen, hentingen og sangen står i samme skriving av biblioteket.
test('#176 2: a Synkroniser that uploads a setlist, fetches another and syncs a song writes the library once, with all three links', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  a.change(d => d.setlists.push({...setlist('two', 'Konsert'), items: []}));
  await a.run(false);
  b.change(d => {
    d.setlists.push({...setlist('mine', 'Fra B'), items: []});
    d.songs.push({...song('ny'), origin: {kind: 'local', filename: 'ny.txt', importedAt: '2026-01-01'}});
    d.personal.push({songId: 'ny', version: 3, chorus: {}});
  });
  const writes = [],
    write = a.files.write;
  a.files.write = async (path, text, ...rest) => {
    if (path === '/.app/library.json') writes.push(JSON.parse(text));
    return write(path, text, ...rest);
  };
  const state = await syncOn(b, a);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  assert.deepEqual(b.data.setlists.map(x => x.id).sort(), ['mine', 'sl', 'two']);
  assert.equal(writes.length, 1);
  const [written] = writes;
  assert.deepEqual(written, await library(a));
  const mine = records(state).mine;
  assert.deepEqual(written.setlists.mine, {id: 'mine', songbookId: 'standard', fileId: mine.fileId, path: mine.path});
  assert.deepEqual(written.setlists.two, {
    id: 'two',
    songbookId: 'standard',
    fileId: records(state).two.fileId,
    path: '/Songbooks/Standard/Private/Konsert.setlist',
  });
  assert.equal(written.songs.ny.fileId, state.manifest.songs.ny.fileId);
});

/** A file written by hand in Standard's Private, with the given ID, and Synkroniser. */
async function handWritten(f, id, name = 'For hånd') {
  const text = JSON.stringify({version: 1, id, name, createdAt: 5, items: []}),
    file = await f.files.write(`/Songbooks/Standard/Private/${name}.setlist`, text, null);
  const state = await f.run(true);
  const setlist = f.data.setlists.find(x => x.name === name);
  return {file, state, setlist};
}

test('#166 3a: a file without a link whose ID is free keeps that ID, and the library gets the link', async () => {
  const f = await connected();
  const {file, state, setlist} = await handWritten(f, 'hand');
  assert.equal(setlist?.id, 'hand');
  assert.equal(setlist.songbookId, 'standard');
  assert.deepEqual((await library(f)).setlists, {
    hand: {id: 'hand', songbookId: 'standard', fileId: file.id, path: file.path},
  });
  assert.equal((await f.files.read(file.path)).rev, file.rev);
  assert.equal(state.pending, false);
});

for (const [name, id, prepare] of [
  [
    'taken by a link',
    'sl',
    async f => {
      f.change(d => d.setlists.push(setlist()));
      await f.run(false);
    },
  ],
  [
    'in a deletion mark',
    'gone',
    async f => {
      const current = await f.files.read('/.app/library.json');
      const value = {...JSON.parse(current.text), deletedSetlists: {gone: {id: 'gone'}}};
      await f.files.write('/.app/library.json', JSON.stringify(value), current.rev);
    },
  ],
  ['of an invalid form', 's l', async () => {}],
])
  test(`#166 3b: a file without a link whose ID is ${name} gets a new ID, and the library takes the link`, async () => {
    const f = await connected();
    await prepare(f);
    const {file, state, setlist} = await handWritten(f, id);
    assert.ok(setlist);
    assert.notEqual(setlist.id, id);
    const text = (await f.files.read('/.app/library.json')).text;
    assert.deepEqual(parseManifest(text).setlists[setlist.id], {
      id: setlist.id,
      songbookId: 'standard',
      fileId: file.id,
      path: file.path,
    });
    // The file is not rewritten to change the ID in it.
    assert.equal((await f.files.read(file.path)).rev, file.rev);
    assert.equal(state.pending, false);
  });

for (const [name, add] of [
  [
    'a new setlist file without a link',
    async a =>
      a.files.write(
        '/Songbooks/Standard/Private/For hånd.setlist',
        JSON.stringify({version: 1, id: 'two', name: 'For hånd', createdAt: 5, items: []}),
        null,
      ),
  ],
  [
    'a link to a setlist this device does not have',
    async a => {
      a.change(d => d.setlists.push({...setlist('two', 'For hånd'), items: []}));
      await a.run(false);
    },
  ],
])
  test(`#166 8: ${name} makes Synkroniser do a full run, not the shortcut`, async () => {
    const {a, b} = await twoDevices();
    await syncOn(b, a);
    await add(a);
    // An automatic run with work lists the file, but does not fetch it.
    b.change(d => d.songs.push(song('two')));
    assert.equal((await syncOn(b, a, false)).pending, false);
    assert.ok(!b.data.setlists.some(x => x.name === 'For hånd'));
    await syncOn(b, a);
    assert.ok(b.data.setlists.some(x => x.name === 'For hånd'));
  });

test('#147: a song that is not on this device is a missing song with its remembered title and key', async () => {
  const {a, b} = await twoDevices();
  a.change(d => d.setlists[0].items.push({id: 'i4', type: 'song', songId: 'gone', title: 'Borte', key: 'Dm'}));
  await a.run(false);
  await syncOn(b, a);
  assert.deepEqual(b.data.setlists[0].items.at(-1), {
    id: 'i4',
    type: 'song',
    songId: 'gone',
    title: 'Borte',
    key: 'Dm',
  });
  assert.ok(!b.data.songs.some(s => s.id === 'gone'));
});

test('#147: a setlist changed on another device replaces an unchanged local copy', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  a.change(d => {
    d.setlists[0].name = 'Konsert';
    d.setlists[0].items.reverse();
  });
  await a.run(false);
  const state = await syncOn(b, a);
  assert.equal(b.data.setlists[0].name, 'Konsert');
  assert.deepEqual(
    b.data.setlists[0].items.map(item => item.id),
    ['i3', 'i2', 'i1'],
  );
  assert.equal(state.pending, false);
});

test('#147: an automatic run fetches nothing', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  a.change(d => (d.setlists[0].name = 'Konsert'));
  await a.run(false);
  b.change(d => d.songs.push(song('two')));
  await syncOn(b, a, false);
  assert.equal(b.data.setlists[0].name, 'Øving');
  await syncOn(b, a);
  assert.equal(b.data.setlists[0].name, 'Konsert');
});

/** The one setlist conflict in the list: the setlist here against the file in Dropbox. */
async function assertOneSetlistConflict(state, device, cloud, id = 'sl') {
  const [local] = device.data.setlists.filter(x => x.id === id),
    file = await cloud.files.read(records(state)[id].path),
    songs = device.data.state.bindings?.songs ?? {};
  // The conflict holds the setlist with the songs' cloud IDs.
  const items = local.items.map(item =>
    item.type === 'song' ? {...item, songId: songs[item.songId] ?? item.songId} : item,
  );
  assert.deepEqual(state.conflicts, [
    {
      kind: 'setlist',
      setlistId: id,
      name: local.name,
      local: contentOf({...local, items}, local.songbookId),
      remote: contentOf(JSON.parse(file.text), local.songbookId),
      rev: file.rev,
      generation: state.conflicts[0]?.generation,
    },
  ]);
}

test('#147: a local change not yet uploaded is never overwritten; both versions stand as one conflict', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  a.change(d => (d.setlists[0].name = 'Fra A'));
  await a.run(false);
  const remote = (await a.files.read('/Songbooks/Standard/Private/Øving.setlist')).text;
  b.change(d => (d.setlists[0].name = 'Fra B'));
  for (const manual of [true, false, true]) {
    const state = await syncOn(b, a, manual);
    assert.equal(b.data.setlists[0].name, 'Fra B');
    assert.equal((await a.files.read('/Songbooks/Standard/Private/Øving.setlist')).text, remote);
    assert.equal(state.pending, true);
    await assertOneSetlistConflict(state, b, a);
  }
  assert.equal(setlistFiles(a).length, 1);
});

test('#147: setlists in Dropbox before this device knew about fetching are fetched, even with nothing changed', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  // As before #147: the device knows the library but has never fetched the setlist.
  b.change(d => {
    d.setlists = [];
    delete d.state.setlistReservations;
    delete d.state.setlistBases;
  });
  await syncOn(b, a);
  assert.equal(b.data.setlists[0]?.name, 'Øving');
});

test('#147: at first connection the same setlist locally and in Dropbox gets one file', async () => {
  const {a, b} = await twoDevices();
  // The file was renamed in Dropbox, so the local name does not find it.
  const entry = a.entries.get('/songbooks/standard/private/øving.setlist');
  a.entries.delete('/songbooks/standard/private/øving.setlist');
  a.entries.set('/songbooks/standard/private/gammel.setlist', {
    ...entry,
    path: '/Songbooks/Standard/Private/Gammel.setlist',
  });
  b.change(d =>
    d.setlists.push({...setlist(), items: [{...setlist().items[0], songId: 'b-one'}, ...setlist().items.slice(1)]}),
  );
  const state = await syncOn(b, a);
  assert.equal(setlistFiles(a).length, 1);
  assert.equal(b.data.setlists.length, 1);
  assert.equal(state.pending, false);
  assert.equal(records(state).sl.path, '/Songbooks/Standard/Private/Gammel.setlist');
});

for (const stored of [false, true])
  test(`#147: at first connection a different version of the same setlist is one conflict in the list${stored ? ', also from a stored record without a base' : ''}`, async () => {
    const {a, b} = await twoDevices();
    const file = await a.files.read(uploadedPath);
    b.change(d => {
      d.setlists.push({...setlist(), name: 'Lokal', items: []});
      // The form an earlier version stored at first connection (#162 funn 2).
      if (stored) storeRecords(d.state, {sl: {path: file.path, fileId: file.id}});
    });
    for (const manual of [true, true, false]) {
      const state = await syncOn(b, a, manual);
      assert.equal(state.pending, true);
      await assertOneSetlistConflict(state, b, a);
    }
    assert.equal(setlistFiles(a).length, 1);
    assert.equal((await a.files.read(uploadedPath)).text, file.text);
    assert.equal(b.data.setlists.length, 1);
    assert.equal(b.data.setlists[0].name, 'Lokal');
    assert.deepEqual((await library(a)).setlists, {
      sl: {id: 'sl', songbookId: 'standard', fileId: file.id, path: file.path},
    });
  });

test('#166 4: a copy of a setlist file is a setlist of its own, and changes to the original still reach this device', async () => {
  const {a, b} = await twoDevices();
  const original = await a.files.read(uploadedPath);
  const copy = await a.files.write('/Songbooks/Standard/Private/Kopi.setlist', original.text, null);
  const state = await syncOn(b, a);
  assert.equal(state.pending, false);
  assert.equal(b.data.setlists.length, 2);
  const ids = b.data.setlists.map(x => x.id);
  assert.equal(new Set(ids).size, 2);
  assert.ok(ids.includes('sl'));
  const links = (await library(a)).setlists;
  assert.deepEqual(Object.keys(links).sort(), [...ids].sort());
  assert.equal(links.sl.fileId, original.id);
  assert.equal(links[ids.find(id => id !== 'sl')].fileId, copy.id);
  assert.equal(records(state).sl.fileId, original.id);
  // A later change from A in the original reaches B, and the copy stays as it was.
  a.change(d => (d.setlists[0].name = 'Konsert'));
  await a.run(false);
  await syncOn(b, a);
  assert.equal(b.data.setlists.find(x => x.id === 'sl').name, 'Konsert');
  assert.equal(b.data.setlists.find(x => x.id !== 'sl').name, 'Øving');
  assert.equal((await a.files.read(copy.path)).rev, copy.rev);
});

/**
 * B has taken in a copy of A's setlist file with an ID of its own, and the run stopped before the link
 * was written. A then links the copy first, with another ID (#166 4). With `band`, the setlists are in
 * Band, and Alfa is another songbook.
 */
async function linkedFirstElsewhere({band = false} = {}) {
  const folder = `/Songbooks/${band ? 'Band' : 'Standard'}/Private`,
    songbookId = band ? 'band' : 'standard';
  const a = fixture();
  a.change(d => {
    if (band) d.songbooks.push({id: 'alfa', name: 'Alfa'}, {id: 'band', name: 'Band'});
    d.setlists.push({...setlist(), songbookId});
  });
  await settle(a);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  await settle(b, a);
  const original = await a.files.read(`${folder}/Øving.setlist`);
  const copy = await a.files.write(`${folder}/Kopi.setlist`, original.text, null);
  // B takes in the copy with a new ID, and the run stops before the link is written.
  b.change(d => d.setlists.push({...setlist('mine', 'Min'), songbookId, items: []}));
  const write = a.files.write;
  a.files.write = async (path, ...rest) => {
    if (path === '/.app/library.json')
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost');
    return write(path, ...rest);
  };
  await assert.rejects(syncOn(b, a));
  a.files.write = write;
  const own = b.data.setlists.find(x => !['sl', 'mine'].includes(x.id))?.id;
  assert.ok(own);
  // A links the copy first, with an ID of its own.
  await settle(a);
  const linked = Object.values((await library(a)).setlists).find(link => link.fileId === copy.id).id;
  assert.notEqual(linked, own);
  return {a, b, own, linked, copy};
}

test('#174 1: a setlist another device linked first, while this device was interrupted, keeps its ID here and uses the linked file', async () => {
  const {a, b, own, linked, copy} = await linkedFirstElsewhere();
  const state = await syncOn(b, a);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  assert.deepEqual(b.data.setlists.map(x => x.id).sort(), ['mine', 'sl', own].sort());
  const links = (await library(a)).setlists;
  assert.deepEqual(Object.keys(links).sort(), ['mine', 'sl', linked].sort());
  assert.deepEqual(
    Object.values(links)
      .filter(link => link.fileId === copy.id)
      .map(link => link.id),
    [linked],
  );
  // A change made here afterwards goes to the same file, with the library's ID in it.
  b.change(d => (d.setlists.find(x => x.id === own).name = 'Endret'));
  const after = await syncOn(b, a, false);
  assert.equal(after.failure, undefined);
  assert.equal(after.pending, false);
  const file = await a.files.read(copy.path);
  assert.equal(file.id, copy.id);
  assert.deepEqual([JSON.parse(file.text).id, JSON.parse(file.text).name], [linked, 'Endret']);
  assert.equal(setlistFiles(a).length, 3);
  assert.equal(b.data.setlists.find(x => x.id === own).name, 'Endret');
});

test('#174 2: a setlist with another ID here than in Dropbox follows the first stored target when its songbook is deleted here', async () => {
  const {a, b, own} = await linkedFirstElsewhere({band: true});
  await settle(b, a);
  assert.equal(b.data.setlists.find(x => x.id === own)?.songbookId, bookId(b, 'Band'));
  deleteBook(a, 'Standard');
  deleteBook(b, 'Alfa');
  await settle(a);
  for (const manual of [false, true]) {
    const state = await settle(b, a, manual);
    assert.equal(state.failure, undefined);
    assert.equal(b.data.setlists.find(x => x.id === own).songbookId, bookId(b, 'Standard'));
  }
});

test('#147: a file that is not a setlist is read once, not on every Synkroniser', async () => {
  const {a, b} = await twoDevices();
  await a.files.write('/Songbooks/Standard/Private/Rot.setlist', 'ikke json', null);
  await syncOn(b, a);
  assert.equal(b.data.setlists.length, 1);
  const rot = [...a.entries.values()].find(entry => entry.path.endsWith('Rot.setlist'));
  a.calls.length = 0;
  const state = await syncOn(b, a);
  assert.ok(!a.calls.some(([name, path]) => name === 'read' && [rot.id, rot.path].includes(path)));
  assert.equal(state.pending, false);
});

test('#147: a setlist in a songbook that is new to this device is fetched into that songbook', async () => {
  const a = await connected();
  a.change(d => {
    d.songbooks.push({id: 'band', name: 'Band'});
    d.setlists.push({...setlist(), songbookId: 'band'});
  });
  await a.run();
  await a.run(false);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  await syncOn(b, a);
  const book = b.data.songbooks.find(book => book.name === 'Band');
  assert.ok(book);
  assert.equal(b.data.setlists[0].songbookId, book.id);
  assert.equal(b.data.setlists[0].items[0].songId, 'b-one');
});

// #148: sletting av setlister, og setlister i en sangbok som slettes.
/** Remembers an item deleted here in the journal, as the storage does (#179). */
const rememberDeleted = (journal, field, id) => ((journal.deleted ??= {})[field] ??= []).push(id);
/** Deletes the setlist as the storage does: it goes, and the journal remembers it (#179). */
const deleteSetlist = (device, id = 'sl') =>
  device.change(d => {
    d.setlists = d.setlists.filter(x => x.id !== id);
    rememberDeleted(d.journal, 'setlists', id);
  });

const trashedPath = '/Songbooks/Standard/Deleted/Øving.setlist';
/**
 * #167 5: A deletes the setlist after B has fetched it. An automatic run on A writes the deletion mark
 * and moves the file to the songbook's Deleted with the same Dropbox ID.
 */
async function deletedOnA() {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  assert.equal(b.data.setlists.length, 1);
  const file = named(a, 'Øving');
  deleteSetlist(a);
  const state = await a.run(false);
  return {a, b, file, state};
}
/** The library has the deletion mark and no link, and the file lies in Deleted with the same ID. */
async function assertTrashed(f, file, path = trashedPath) {
  const value = await library(f);
  assert.equal(value.deletedSetlists?.sl?.fileId, file.id);
  assert.equal(value.setlists?.sl, undefined);
  const moved = f.entries.get(path.toLowerCase());
  assert.equal(moved?.id, file.id);
  assert.ok(!setlistFiles(f).some(entry => entry.path.includes('/Private/')));
}

test('#167 5: a deleted setlist gets a deletion mark and its file moves to Deleted; Synkroniser removes it on other devices', async () => {
  const {a, b, file, state} = await deletedOnA();
  await assertTrashed(a, file);
  assert.equal(records(state).sl, undefined);
  assert.equal(state.pending, false);
  // Nothing left to do on A.
  a.calls.length = 0;
  await a.run(false);
  assert.equal(a.calls.length, 0);
  const after = await syncOn(b, a);
  assert.equal(b.data.setlists.length, 0);
  assert.equal(records(after).sl, undefined);
  assert.equal(after.pending, false);
  // An automatic run on B uploads nothing back.
  await syncOn(b, a, false);
  assert.equal(setlistFiles(a).length, 1);
  await assertTrashed(a, file);
});

test('#167 16: the app does not read what it put in Deleted, nor list the folder', async () => {
  const {a, file} = await deletedOnA();
  const folder = '/songbooks/standard/deleted';
  a.calls.length = 0;
  for (let i = 0; i < 2; i++) assert.equal((await a.run(true)).pending, false);
  assert.deepEqual(
    a.calls.filter(
      ([name, path]) =>
        ['read', 'list'].includes(name) &&
        typeof path === 'string' &&
        (path.toLowerCase().startsWith(folder) || path === file.id),
    ),
    [],
  );
  await assertTrashed(a, file);
});

test('#167 6: the Deleted folder is made when the songbook has none', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  assert.ok(a.entries.delete('/songbooks/standard/deleted'));
  const file = named(a, 'Øving');
  deleteSetlist(a);
  const state = await a.run(false);
  await assertTrashed(a, file);
  assert.equal(a.entries.get('/songbooks/standard/deleted')?.folder, true);
  assert.equal(state.pending, false);
});

test('#167 7: a name taken in Deleted gives a numbered name, and the file there is left alone', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  const before = await a.files.write(trashedPath, 'gammel', null);
  const file = named(a, 'Øving');
  deleteSetlist(a);
  const state = await a.run(false);
  await assertTrashed(a, file, '/Songbooks/Standard/Deleted/Øving (2).setlist');
  const after = a.entries.get(trashedPath.toLowerCase());
  assert.deepEqual([after.id, after.rev, after.text], [before.id, before.rev, 'gammel']);
  assert.equal(state.pending, false);
});

for (const reserved of [false, true])
  test(`#167 9: a setlist never uploaded leaves no trace when it is deleted${reserved ? ', also with a reserved path' : ''}`, async () => {
    const f = await connected();
    f.change(d => d.setlists.push(setlist()));
    if (reserved) {
      // The first upload never reached Dropbox: the path is reserved, and no file exists.
      const commitBatch = f.files.commitBatch;
      f.files.commitBatch = async () => {
        throw lost();
      };
      await assert.rejects(f.run(false));
      f.files.commitBatch = commitBatch;
      assert.equal(records(f.data.state).sl.path, '/Songbooks/Standard/Private/Øving.setlist');
    }
    deleteSetlist(f);
    const state = await f.run(false);
    assert.equal(setlistFiles(f).length, 0);
    assert.equal((await library(f)).deletedSetlists, undefined);
    assert.equal(records(state)?.sl, undefined);
    assert.equal(state.pending, false);
  });

/** Deletes the song as the storage does: it goes with its personal layer, and the journal remembers it (#179). */
const deleteSong = (device, id) =>
  device.change(d => {
    d.songs = d.songs.filter(x => x.id !== id);
    d.personal = d.personal.filter(x => x.songId !== id);
    rememberDeleted(d.journal, 'songs', id);
  });
/** The song files in the songbook folders. */
const songFiles = f => [...f.entries.values()].filter(entry => /^\/Songbooks\/.*\.cho$/i.test(entry.path));

for (const [when, interrupt] of [
  [
    'with only its path reserved',
    f => {
      const commitBatch = f.files.commitBatch;
      f.files.commitBatch = async () => {
        f.files.commitBatch = commitBatch;
        throw lost();
      };
    },
  ],
  ['after its file was written to the staging folder, before it was placed', stopBeforePlacing],
])
  test(`#179 1b: a song never uploaded leaves nothing when it is deleted through the storage, ${when}`, async () => {
    const f = await connected();
    const before = songFiles(f).map(entry => entry.path);
    f.change(d => {
      d.songs.push({...song('two'), title: 'To', original: '{t: To}\n[C]To'});
      d.personal.push({songId: 'two', version: 3, chorus: {}, capo: 1});
    });
    interrupt(f);
    await f.run(false).catch(() => {});
    assert.ok(f.data.state.reservations.two);
    deleteSong(f, 'two');
    const state = await retried(() => f.run(false));
    assert.deepEqual(
      songFiles(f).map(entry => entry.path),
      before,
    );
    assert.deepEqual(staged(f), []);
    assert.deepEqual(state.uploads ?? {}, {});
    const index = await f.files.read('/.app/upload-index.json');
    assert.deepEqual(index ? JSON.parse(index.text).entries : {}, {});
    const value = await library(f);
    assert.equal(value.songs.two, undefined);
    assert.equal(value.deletedSongs?.two, undefined);
    assert.equal(await f.files.read('/.app/songs/two.json'), null);
    assert.equal(state.reservations.two, undefined);
    assert.equal(state.pending, false);
    // Nothing more to do.
    f.calls.length = 0;
    await f.run(false);
    assert.equal(f.calls.length, 0);
  });

test('#179: a song deleted here under its local ID gets the deletion mark under the ID the library has for it', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  assert.equal(b.data.state.bindings.songs['b-one'], 'one');
  deleteSong(b, 'b-one');
  await syncOn(b, a, false);
  const value = await library(a);
  assert.ok(value.deletedSongs?.one?.fileId);
  assert.equal(value.deletedSongs['b-one'], undefined);
});

/**
 * #179 3: an item this device has a link and a reserved file for, but no content (not fetched yet). A
 * song gets it as the device takes a new file in: the reservation is written before the content is
 * read, and here the read is interrupted. A setlist gets the same reservation as set up here.
 */
const unfetched = {
  async songs(f) {
    const path = '/Songbooks/Standard/Private/Hånd.cho',
      file = await f.files.write(path, '{t: Hånd}\n[C]x', null);
    const read = f.files.read;
    f.files.read = async (...args) => {
      const value = await read(...args);
      if (value?.id === file.id) {
        f.files.read = read;
        throw new Error('avbrutt');
      }
      return value;
    };
    await f.run(true).catch(() => {});
    f.files.read = read;
    const [id] = Object.keys(f.data.state.reservations).filter(id => f.data.state.reservations[id].fileId === file.id);
    assert.ok(id);
    assert.ok(!f.data.songs.some(x => x.id === id));
    return {id, file};
  },
  async setlists(f) {
    const path = '/Songbooks/Standard/Private/Hånd.setlist',
      file = await f.files.write(
        path,
        JSON.stringify({version: 1, ...setlist('hand', 'Hånd'), songbookId: undefined}),
        null,
      );
    f.change(d => (d.state.setlistReservations.hand = {id: 'hand', path, fileId: file.id}));
    return {id: 'hand', file};
  },
};
for (const field of ['songs', 'setlists'])
  test(`#179 3: a ${field === 'songs' ? 'song' : 'setlist'} with a link here and no content gets no deletion mark, and its file stays; one deleted here gets the mark`, async () => {
    const f = await connected();
    // One item of the kind is uploaded and then deleted here.
    let deleted = 'one';
    if (field === 'setlists') {
      f.change(d => d.setlists.push(setlist()));
      await f.run(false);
      deleted = 'sl';
    }
    const gone = await f.files.read(field === 'songs' ? f.data.state.reservations.one.fileId : uploadedPath);
    const {id, file} = await unfetched[field](f);
    const deletedField = field === 'songs' ? 'deletedSongs' : 'deletedSetlists';
    if (field === 'songs') deleteSong(f, deleted);
    else deleteSetlist(f, deleted);
    for (const manual of [false, true]) {
      await retried(() => f.run(manual));
      const value = await library(f);
      assert.equal(value[deletedField]?.[id], undefined);
      assert.equal(f.entries.get(file.path.toLowerCase())?.id, file.id);
      assert.equal(value[deletedField]?.[deleted]?.fileId, gone.id);
    }
    // Nothing more to do on an automatic run: the item without content is no deletion.
    f.calls.length = 0;
    await f.run(false);
    assert.equal(f.calls.length, 0);
  });

test('#179 1: a song deleted through the storage gets a deletion mark, its file moves to Deleted in its songbook, its personal file goes, and Synkroniser removes it on another device', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  assert.ok(b.data.songs.some(x => x.id === 'b-one'));
  const link = (await library(a)).songs.one,
    file = await a.files.read(link.fileId);
  assert.ok(await a.files.read('/.app/songs/one.json'));
  deleteSong(a, 'one');
  const state = await a.run(true);
  const value = await library(a);
  assert.equal(value.deletedSongs?.one?.fileId, file.id);
  // The receipt is written: the file is never moved again.
  assert.equal(value.deletedSongs.one.trashed, true);
  assert.equal(value.songs.one, undefined);
  const moved = a.entries.get(`/songbooks/standard/deleted/${file.path.split('/').at(-1)}`.toLowerCase());
  assert.equal(moved?.id, file.id);
  assert.ok(!songFiles(a).some(entry => entry.id === file.id && entry.path.includes('/Private/')));
  assert.equal(await a.files.read('/.app/songs/one.json'), null);
  assert.equal(state.pending, false);
  const after = await syncOn(b, a);
  assert.ok(!b.data.songs.some(x => x.id === 'b-one'));
  assert.equal(after.pending, false);
  // An automatic run on B uploads nothing back.
  await syncOn(b, a, false);
  assert.equal((await library(a)).songs.one, undefined);
  assert.ok(!songFiles(a).some(entry => entry.path.includes('/Private/')));
});

/** A songbook rename that the run finishes after the old folder with the name is archived (#179 6). */
async function renamedOverDeleted() {
  const f = await connected();
  f.change(d => {
    d.songbooks.push({id: 'band', name: 'Band'});
    d.setlists.push(setlist());
  });
  await f.run(true);
  assert.ok(f.entries.get('/songbooks/band')?.folder);
  // Band is deleted, and Standard takes its name while Band's folder still stands: the rename waits
  // until the folder is archived, and the same run finishes it.
  f.change(d => {
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true};
    d.songbooks = d.songbooks.filter(book => book.id !== 'band');
    d.songbooks.find(book => book.id === 'standard').name = 'Band';
  });
  await retried(() => f.run(true));
  assert.equal(f.data.state.renames?.standard, undefined);
  const value = await library(f);
  assert.equal(value.books.standard.path, '/Songbooks/Band');
  return {f, value};
}
/** The link has the path its file has in the renamed folder, in the library and as confirmed here. */
function assertRenamed(f, value, field, id) {
  const link = value[field][id];
  assert.ok(link.path.startsWith('/Songbooks/Band/Private/'));
  assert.equal(f.entries.get(link.path.toLowerCase())?.id, link.fileId);
  assert.equal(f.entries.get(link.path.toLowerCase())?.path, link.path);
  assert.equal(f.data.state.manifest[field][id].path, link.path);
}

test('#179 6: after the run that finishes a songbook rename, the song link and the setlist link both have the new path in the library', async () => {
  const {f, value} = await renamedOverDeleted();
  assertRenamed(f, value, 'setlists', 'sl');
  assertRenamed(f, value, 'songs', 'one');
});

test('#179: after the run that finishes a songbook rename, the song link has the new path in the library', async () => {
  const {f, value} = await renamedOverDeleted();
  assertRenamed(f, value, 'songs', 'one');
});

test('#179 1: a song deleted through the storage is moved to Deleted by an automatic run and forgotten on the device, as a setlist', async () => {
  const f = await connected();
  const file = await f.files.read(f.data.state.reservations.one.fileId);
  deleteSong(f, 'one');
  const state = await f.run(false);
  const value = await library(f);
  assert.equal(value.deletedSongs?.one?.fileId, file.id);
  assert.equal(value.deletedSongs.one.trashed, true);
  assert.equal(f.entries.get(`/songbooks/standard/deleted/${file.path.split('/').at(-1)}`.toLowerCase())?.id, file.id);
  // #200 6: the personal file goes on the same run, with no other device.
  assert.equal(await f.files.read('/.app/songs/one.json'), null);
  assert.equal(state.reservations.one, undefined);
  assert.equal(state.bases.one, undefined);
  assert.equal(state.pending, false);
  // Nothing left to do.
  f.calls.length = 0;
  await f.run(false);
  assert.equal(f.calls.length, 0);
});

test('#200 6: a published song deleted in the app moves from Shared to Deleted in its songbook on the next upload, and its personal layer is not archived', async () => {
  const f = await connected();
  const file = await f.files.read(f.data.state.reservations.one.fileId);
  await f.files.move(file.id, '/Songbooks/Standard/Shared/en.cho');
  await f.run(true);
  assert.equal((await library(f)).songs.one.path, '/Songbooks/Standard/Shared/en.cho');
  deleteSong(f, 'one');
  const state = await retried(() => f.run(false));
  assert.equal(f.entries.get('/songbooks/standard/deleted/en.cho')?.id, file.id);
  assert.ok(!songFiles(f).some(entry => entry.path.includes('/Shared/')));
  assert.equal(await f.files.read('/.app/songs/one.json'), null);
  assert.ok(![...f.entries.values()].some(entry => entry.path.includes('/Deleted/') && entry.path.endsWith('.json')));
  assert.equal(state.pending, false);
});

test('#200 8: a song deleted on the device before Dropbox is connected is never uploaded', async () => {
  const f = fixture();
  deleteSong(f, 'one');
  const state = await retried(() => f.run(true));
  assert.deepEqual(songFiles(f), []);
  const value = await library(f);
  assert.equal(value.songs.one, undefined);
  assert.equal(value.deletedSongs?.one, undefined);
  assert.equal(await f.files.read('/.app/songs/one.json'), null);
  assert.equal(state.pending, false);
});

/**
 * #167 11: A deletes the setlist, and the run stops after the library with the deletion mark is
 * written and before the move to Deleted is sent.
 */
async function interruptedOnA() {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  const file = named(a, 'Øving'),
    moves = spy(a, 'moveBatch');
  deleteSetlist(a);
  a.fail('/.app/library.json');
  await assert.rejects(a.run(false));
  assert.equal((await library(a)).deletedSetlists?.sl?.fileId, file.id);
  assert.equal(named(a, 'Øving').path, uploadedPath);
  assert.equal(moves.length, 0);
  return {a, b, file, moves};
}

test('#167 11a: the next automatic run on the device that deleted the setlist moves the file once', async () => {
  const {a, file, moves} = await interruptedOnA();
  const state = await a.run(false);
  await assertTrashed(a, file);
  assert.equal(moves.length, 1);
  assert.equal(records(state).sl, undefined);
  assert.equal(state.pending, false);
  await a.run(false);
  assert.equal(moves.length, 1);
});

for (const fresh of [false, true])
  test(`#167 11b, 12a: Synkroniser on ${fresh ? 'a new device' : 'another device'} finishes the deletion, and does not fetch the file as a setlist`, async () => {
    const {a, b, file, moves} = await interruptedOnA();
    const device = fresh ? fixture() : b;
    const state = await syncOn(device, a);
    await assertTrashed(a, file);
    assert.equal(moves.length, 1);
    assert.deepEqual(device.data.setlists, []);
    assert.equal(records(state)?.sl, undefined);
    assert.equal(state.pending, false);
  });

for (const other of [false, true])
  test(`#167 12b: a file put back by hand from Deleted after the receipt comes back as a setlist with a new ID${other ? ', on the other device' : ''}`, async () => {
    const {a, b, file} = await deletedOnA();
    assert.equal((await library(a)).deletedSetlists.sl.trashed, true);
    await a.files.move(trashedPath, uploadedPath);
    const moves = spy(a, 'moveBatch'),
      device = other ? b : a;
    const state = await syncOn(device, a);
    assert.equal(moves.length, 0);
    assert.equal(named(a, 'Øving').path, uploadedPath);
    const [back] = device.data.setlists;
    assert.ok(back && back.id !== 'sl');
    assert.equal(back.name, 'Øving');
    // On B, the song reference is B's own ID for the song.
    const items = setlist().items.map(item => (other && item.songId ? {...item, songId: 'b-one'} : item));
    assert.deepEqual(contentOf(back), contentOf({...setlist(), items}));
    assert.equal(records(state)[back.id].fileId, file.id);
    const value = await library(a);
    assert.equal(value.deletedSetlists.sl.fileId, file.id);
    assert.equal(value.setlists[back.id].fileId, file.id);
    assert.equal(state.pending, false);
  });

for (const [where, outside] of [
  ["the songbook's Originals", '/Songbooks/Standard/Originals/Øving.setlist'],
  ['outside the songbooks', '/Annet/Øving.setlist'],
])
  test(`#167 funn 1: a setlist taken out by hand to ${where} and put back comes back with a new ID, and is not moved`, async () => {
    const {a, b} = await twoDevices();
    await syncOn(b, a);
    const file = named(a, 'Øving');
    await a.files.folder(outside.slice(0, outside.lastIndexOf('/')));
    await a.files.move(file.path, outside);
    await assertDeleted(b, a, file, await syncOn(b, a));
    await a.files.move(outside, uploadedPath);
    const moves = spy(a, 'moveBatch');
    const state = await syncOn(b, a);
    assert.equal(moves.length, 0);
    assert.equal(named(a, 'Øving').path, uploadedPath);
    const [back] = b.data.setlists;
    assert.ok(back && back.id !== 'sl');
    assert.equal(back.name, 'Øving');
    assert.equal(records(state)[back.id].fileId, file.id);
    assert.equal(state.pending, false);
  });

// #172 2: slettingen vinner over en lokal endring (D06), som for sanger.
test('#148: a setlist changed locally is deleted when another device deleted it, and no file is uploaded', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  const file = named(a, 'Øving');
  deleteSetlist(a);
  await a.run(false);
  b.change(d => (d.setlists[0].name = 'Fra B'));
  await syncOn(b, a, false);
  assert.equal(b.data.setlists[0].name, 'Fra B');
  assert.equal(privateFiles(a).length, 0);
  await assertDeleted(b, a, file, await syncOn(b, a));
  // The setlist does not come back on the device that deleted it.
  await a.run();
  assert.equal(a.data.setlists.length, 0);
  assert.equal(privateFiles(a).length, 0);
});

test('#167 8: a file changed in Dropbox moves to Deleted with the change, and the setlist does not come back', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  b.change(d => (d.setlists[0].name = 'Fra B'));
  await syncOn(b, a, false);
  const file = named(a, 'Øving');
  assert.equal(JSON.parse(file.text).name, 'Fra B');
  deleteSetlist(a);
  const state = await a.run(false);
  await assertTrashed(a, file);
  assert.equal(JSON.parse(named(a, 'Øving').text).name, 'Fra B');
  assert.equal(records(state).sl, undefined);
  assert.equal(state.pending, false);
  await a.run();
  assert.equal(a.data.setlists.length, 0);
  await assertDeleted(b, a, file, await syncOn(b, a));
});

test('#167 10: a deleted setlist whose first upload lost its answer gets a deletion mark, and that file moves to Deleted', async () => {
  const f = await connected();
  loseFirstUpload(f);
  f.change(d => d.setlists.push(setlist()));
  await assert.rejects(f.run(false));
  const [file] = setlistFiles(f);
  assert.equal(records(f.data.state).sl.fileId, undefined);
  deleteSetlist(f);
  const state = await f.run(false);
  await assertTrashed(f, file);
  assert.equal(records(state).sl, undefined);
  assert.equal(state.pending, false);
});

// #172: plasseringen av setlistefilen avgjør, etter sangenes regler.
/** A and B with the setlist, and the file removed by hand in Dropbox. */
async function fileGone(changed = false) {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  const file = named(a, 'Øving');
  a.entries.delete(file.path.toLowerCase());
  if (changed) b.change(d => (d.setlists[0].name = 'Fra B'));
  return {a, b, file};
}
/** The setlist is removed on the device, the library has the deletion mark, and no file was made. */
async function assertDeleted(device, cloud, file, state) {
  const value = await library(cloud),
    {trashed: _, ...mark} = value.deletedSetlists?.sl ?? {};
  assert.deepEqual(mark, {id: 'sl', fileId: file.id, songbookId: 'standard'});
  assert.equal(value.setlists?.sl, undefined);
  assert.ok(!device.data.setlists.some(x => x.id === 'sl'));
  assert.equal(records(state)?.sl, undefined);
  assert.ok(!state.conflicts.some(conflict => conflict.setlistId === 'sl'));
  assert.ok(!setlistFiles(cloud).some(entry => entry.path.includes('/Private/')));
  assert.equal(state.pending, false);
}

for (const changed of [false, true])
  test(`#172 ${changed ? '2: the deletion wins over a local change' : '1: a file gone from Dropbox gives a deletion mark'}, and Synkroniser removes the setlist`, async () => {
    const {a, b, file} = await fileGone(changed);
    await syncOn(b, a, false);
    assert.equal(b.data.setlists.length, 1);
    assert.equal(b.data.setlists[0].name, changed ? 'Fra B' : 'Øving');
    assert.equal(setlistFiles(a).length, 0);
    await assertDeleted(b, a, file, await syncOn(b, a));
    assert.equal(setlistFiles(a).length, 0);
  });

/** Kjører til synken ikke lenger ber om et nytt forsøk, som kontrolleren gjør. */
async function settle(device, cloud = device, manual = true) {
  for (let i = 0; ; i++)
    try {
      return await syncOn(device, cloud, manual);
    } catch (error) {
      if (!(error instanceof RetrySync) || i === 4) throw error;
    }
}
/**
 * Device A with the song and the setlist in Band, uploaded, and device B with them fetched. Alfa is
 * the fallback book (first by name); the target of a deleted Band is Standard.
 */
async function bandDevices({songInBand = true, ownSetlist = true, gamma = false} = {}) {
  const a = fixture();
  a.change(d => {
    d.songbooks.push({id: 'alfa', name: 'Alfa'}, {id: 'band', name: 'Band'});
    if (gamma) d.songbooks.push({id: 'gamma', name: 'Gamma'});
    if (songInBand) d.songs[0].songbookId = 'band';
    if (ownSetlist) d.setlists.push({...setlist(), songbookId: 'band'});
  });
  await settle(a);
  // A setlist from another device that A has not fetched.
  const unknown = JSON.stringify({version: 1, id: 'other', name: 'Annen', createdAt: 2, items: []});
  await a.files.write('/Songbooks/Band/Private/Annen.setlist', unknown, null);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
    // B's own Gamma joins A's at first connection and keeps its local ID (#161).
    if (gamma) d.songbooks.push({id: 'b-gamma', name: 'Gamma'});
  });
  await settle(b, a);
  return {a, b};
}
/**
 * A deletes Band and moves its content to Standard, with Standard as the stored target (#161). With
 * `stored` false, the deletion has no target (the form before #161), and content A does not have
 * waits in a post (#173).
 */
function deleteBand(a, {stored = true} = {}) {
  a.change(d => {
    d.songbooks = d.songbooks.filter(book => book.id !== 'band');
    for (const item of [...d.songs, ...d.setlists]) if (item.songbookId === 'band') item.songbookId = 'standard';
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true, ...(stored ? {target: 'standard'} : {})};
  });
}
const archived = f => [...f.entries.values()].filter(entry => entry.path.startsWith('/Deleted/'));

test('#148: a deleted songbook moves its setlist files to the target book before the folder is archived', async () => {
  const {a} = await bandDevices();
  deleteBand(a);
  const state = await settle(a);
  assert.deepEqual(
    setlistFiles(a)
      .map(entry => entry.path)
      .sort(),
    ['/Songbooks/Standard/Private/Annen.setlist', '/Songbooks/Standard/Private/Øving.setlist'],
  );
  assert.ok(archived(a).length);
  assert.ok(!archived(a).some(entry => entry.path.endsWith('.setlist')));
  assert.equal(records(state).sl.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(records(state).sl.base.songbookId, 'standard');
  assert.equal(state.pending, false);
  // Nothing left to upload.
  a.calls.length = 0;
  await settle(a, a, false);
  assert.equal(a.calls.filter(([name]) => name === 'write').length, 0);
});

// A setlist B never uploaded in a songbook deleted elsewhere is #169 (situation 2).
test('#148: a songbook deleted on another device takes the setlists along to its target book', async () => {
  const {a, b} = await bandDevices();
  const band = b.data.songbooks.find(book => book.name === 'Band').id,
    standard = b.data.songbooks.find(book => book.name === 'Standard').id;
  assert.deepEqual(
    b.data.setlists.map(x => x.songbookId),
    [band, band],
  );
  deleteBand(a);
  await settle(a);
  const files = setlistFiles(a).map(entry => entry.id);
  const state = await settle(b, a);
  assert.ok(!b.data.songbooks.some(book => book.id === band));
  assert.deepEqual(b.data.setlists.map(x => [x.id, x.songbookId]).sort(), [
    ['other', standard],
    ['sl', standard],
  ]);
  assert.equal(state.pending, false);
  assert.deepEqual(
    setlistFiles(a).map(entry => entry.id),
    files,
  );
  assert.ok(setlistFiles(a).every(entry => entry.path.startsWith('/Songbooks/Standard/Private/')));
});

test('#168 6: another device follows the link at Synkroniser: the setlist stands in Standard, Band is gone, no new file', async () => {
  const {a, b} = await bandDevices({songInBand: false});
  deleteBand(a);
  await settle(a);
  const files = structuredClone(setlistFiles(a));
  const state = await settle(b, a);
  const standard = bookId(b, 'Standard');
  assert.equal(b.data.setlists.find(x => x.id === 'sl').songbookId, standard);
  assert.ok(!b.data.songbooks.some(book => book.name === 'Band'));
  assert.deepEqual(setlistFiles(a), files);
  assert.equal(records(state).sl.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(state.pending, false);
});

// #154 punkt 3.
test('#148: a local change to a setlist in a songbook deleted elsewhere is kept and follows it', async () => {
  const {a, b} = await bandDevices();
  b.change(d => (d.setlists.find(x => x.id === 'sl').name = 'Fra B'));
  deleteBand(a);
  await settle(a);
  const state = await settle(b, a);
  const standard = b.data.songbooks.find(book => book.name === 'Standard').id;
  assert.equal(b.data.setlists.find(x => x.id === 'sl').songbookId, standard);
  assert.equal(b.data.setlists.find(x => x.id === 'sl').name, 'Fra B');
  assert.equal(JSON.parse((await a.files.read('/Songbooks/Standard/Private/Øving.setlist')).text).name, 'Fra B');
  assert.equal(state.pending, false);
  assert.ok(!setlistFiles(a).some(entry => entry.path.startsWith('/Songbooks/Alfa/')));
});

// #172 4: bokvalget følger filen.
test("#172 4: a file moved by hand to another songbook's Private takes the setlist to that songbook on both devices", async () => {
  const {a, b} = await bandDevices();
  const path = '/Songbooks/Standard/Private/Øving.setlist';
  await a.files.move('/Songbooks/Band/Private/Øving.setlist', path);
  const file = named(a, 'Øving');
  for (const [device, cloud] of [
    [a, a],
    [b, a],
  ]) {
    const state = await settle(device, cloud);
    const standard = device.data.songbooks.find(book => book.name === 'Standard').id;
    assert.equal(device.data.setlists.find(x => x.id === 'sl').songbookId, standard);
    assert.equal(records(state).sl.path, path);
    assert.equal(state.pending, false);
  }
  assert.deepEqual((await library(a)).setlists.sl, {id: 'sl', songbookId: 'standard', fileId: file.id, path});
  assert.equal(setlistFiles(a).filter(entry => JSON.parse(entry.text).id === 'sl').length, 1);
});

test('#172 4: at first connection a local setlist follows the file with its ID to another songbook', async () => {
  const a = fixture();
  a.change(d => {
    d.songbooks.push({id: 'band', name: 'Band'});
    d.setlists.push({...setlist(), songbookId: 'band'});
  });
  await settle(a);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.setlists.push({...setlist(), items: [{...setlist().items[0], songId: 'b-one'}, ...setlist().items.slice(1)]});
  });
  const state = await settle(b, a);
  const band = b.data.songbooks.find(book => book.name === 'Band').id;
  assert.deepEqual(
    b.data.setlists.map(x => [x.id, x.songbookId]),
    [['sl', band]],
  );
  assert.equal(setlistFiles(a).length, 1);
  assert.deepEqual(state.conflicts, []);
  assert.equal(state.pending, false);
});

// #172 5: en fil et annet sted under Songbooks holdes tilbake (HENG-02, arvet fra sangene).
test('#172 5: a file moved by hand to a subfolder of Private is held back: no new file and no deletion mark', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  await a.files.folder('/Songbooks/Standard/Private/sub');
  await a.files.move(uploadedPath, '/Songbooks/Standard/Private/sub/Øving.setlist');
  b.change(d => (d.setlists[0].name = 'Fra B'));
  for (const device of [b, a]) {
    const state = await syncOn(device, a);
    assert.equal(device.data.setlists.length, 1);
    assert.equal(state.pending, true);
  }
  assert.deepEqual(
    setlistFiles(a).map(entry => entry.path),
    ['/Songbooks/Standard/Private/sub/Øving.setlist'],
  );
  assert.equal(JSON.parse(setlistFiles(a)[0].text).name, 'Øving');
  assert.equal((await library(a)).deletedSetlists, undefined);
});

// #154: en flyttet fil har ny rev, men samme innhold. Opplasting og sletting venter ikke på den.
const named = (f, name) => setlistFiles(f).find(entry => entry.path.endsWith(`/${name}.setlist`));
const setlistReads = (f, file) =>
  f.calls.filter(([name, path]) => name === 'read' && [file.id, file.path].includes(path)).length;
/**
 * A has deleted Band, and the setlist files and the song have moved to Standard in the same run (#158).
 */
async function bandDeleted() {
  const devices = await bandDevices();
  deleteBand(devices.a);
  assert.equal((await settle(devices.a)).pending, false);
  assert.deepEqual(
    setlistFiles(devices.a)
      .map(entry => entry.path)
      .sort(),
    ['/Songbooks/Standard/Private/Annen.setlist', '/Songbooks/Standard/Private/Øving.setlist'],
  );
  return devices;
}

test('#154 punkt 1: a setlist changed after its file moved is uploaded, and the sync completes', async () => {
  const {a} = await bandDeleted();
  a.change(d => (d.setlists.find(x => x.id === 'sl').name = 'Ny'));
  a.calls.length = 0;
  const state = await settle(a, a, false);
  const file = named(a, 'Øving');
  assert.equal(JSON.parse(file.text).name, 'Ny');
  assert.equal(state.pending, false);
  assert.equal(setlistFiles(a).length, 2);
  // The move through the queue gave the record the new rev (#155): the file is not read.
  assert.equal(setlistReads(a, file), 0);
});

test('#154 punkt 2: a setlist deleted after its file moved removes the file, and it does not come back', async () => {
  const {a, b} = await bandDeleted();
  deleteSetlist(a);
  const state = await settle(a, a, false);
  assert.equal(named(a, 'Øving').path, trashedPath);
  assert.equal(records(state).sl, undefined);
  await settle(b, a);
  await settle(a);
  assert.ok(!a.data.setlists.some(x => x.id === 'sl'));
  assert.ok(!b.data.setlists.some(x => x.id === 'sl'));
});

test('#154: a moved file that is changed in Dropbox is neither overwritten nor deleted', async () => {
  const {a} = await bandDeleted();
  const moved = named(a, 'Øving'),
    remote = JSON.stringify({...JSON.parse(moved.text), name: 'Fra Dropbox'});
  await a.files.write(moved.path, remote, moved.rev);
  a.change(d => (d.setlists.find(x => x.id === 'sl').name = 'Lokalt'));
  const state = await settle(a, a, false);
  assert.equal(named(a, 'Øving').text, remote);
  assert.equal(state.pending, true);
  // #176: the file in conflict is read again on every run, as a song: once.
  a.calls.length = 0;
  await settle(a, a, false);
  assert.equal(setlistReads(a, named(a, 'Øving')), 1);
  deleteSetlist(a);
  await settle(a, a, false);
  assert.equal(named(a, 'Øving').text, remote);
});

for (const changed of [false, true])
  test(`#154: an automatic run on B after A deleted the songbook waits without loss${changed ? ', with a local change' : ''}`, async () => {
    const {a, b} = await bandDeleted();
    if (changed) b.change(d => (d.setlists.find(x => x.id === 'sl').name = 'Fra B'));
    const before = structuredClone(b.data.setlists),
      files = structuredClone(setlistFiles(a));
    await settle(b, a, false);
    assert.deepEqual(b.data.setlists, before);
    // #176: as for a song, a change here is uploaded to the file where it now lies.
    if (changed) assert.equal(JSON.parse(named(a, 'Øving').text).name, 'Fra B');
    else assert.deepEqual(setlistFiles(a), files);
    const state = await settle(b, a);
    assert.equal(state.pending, false);
    assert.equal(setlistFiles(a).length, 2);
    assert.ok(setlistFiles(a).every(entry => entry.path.startsWith('/Songbooks/Standard/Private/')));
    assert.equal(JSON.parse(named(a, 'Øving').text).name, changed ? 'Fra B' : 'Øving');
  });

test('#154 punkt 4: a file deleted elsewhere while the setlist waits on a first-connection conflict deletes the setlist', async () => {
  const {a, b} = await twoDevices();
  const file = named(a, 'Øving');
  b.change(d => d.setlists.push({...setlist(), name: 'Lokal', items: []}));
  assert.equal((await syncOn(b, a)).pending, true);
  assert.equal(records(b.data.state).sl.base, undefined);
  deleteSetlist(a);
  await a.run(false);
  assert.equal(privateFiles(a).length, 0);
  // An automatic run makes no new file, and the setlist stays until Synkroniser.
  await syncOn(b, a, false);
  assert.equal(privateFiles(a).length, 0);
  assert.equal(b.data.setlists[0].name, 'Lokal');
  await assertDeleted(b, a, file, await syncOn(b, a));
});

// #172 6: slettemerket gjelder på alle enheter.
test('#172 6: the deletion mark removes the setlist on the other device too, and it is never uploaded again', async () => {
  const {a, b, file} = await fileGone();
  await syncOn(b, a);
  // A still has the setlist, and changes it before it learns of the deletion.
  a.change(d => (d.setlists[0].name = 'Fra A'));
  await a.run(false);
  assert.equal(a.data.setlists[0].name, 'Fra A');
  assert.equal(setlistFiles(a).length, 0);
  await assertDeleted(a, a, file, await a.run(true));
  // B has the setlist back from a backup, and an automatic run with other work uploads nothing.
  b.change(d => {
    d.setlists.push(setlist());
    d.songs.push(song('two'));
  });
  await syncOn(b, a, false);
  assert.equal(setlistFiles(a).length, 0);
  assert.equal((await library(a)).setlists?.sl, undefined);
});

// #172 7: Synkroniser tar ikke snarveien når biblioteket har en setlisteendring enheten ikke har tatt inn.
for (const [name, plant] of [
  [
    'a link with another songbook than the setlist has here',
    value =>
      (value.setlists.sl = {...value.setlists.sl, songbookId: 'alfa', path: '/Songbooks/Alfa/Private/Øving.setlist'}),
  ],
  ['a deletion mark for a setlist this device has', value => (value.deletedSetlists = {sl: {id: 'sl'}})],
])
  test(`#172 7: ${name} makes Synkroniser do a full run, not the shortcut`, async () => {
    const {a, b} = await bandDevices();
    a.calls.length = 0;
    await syncOn(b, a);
    // Settled: Synkroniser only lists the changes.
    assert.deepEqual(
      a.calls.map(([call]) => call),
      ['changes'],
    );
    // The library as this device last read it, without a new generation here.
    plant(b.data.state.library.value);
    a.calls.length = 0;
    await syncOn(b, a);
    assert.ok(a.calls.some(([call]) => call !== 'changes'));
  });

// #172 3: en fil som er tatt ut av appen, gir slettemerke og røres ikke.
for (const [where, path] of [
  ["the songbook's Originals", '/Songbooks/Standard/Originals/Øving.setlist'],
  ["the songbook's Deleted", '/Songbooks/Standard/Deleted/Øving.setlist'],
  ['/Deleted/ in the root', '/Deleted/Øving.setlist'],
])
  for (const changed of [false, true])
    test(`#172 3: a file moved by hand to ${where} gives a deletion mark, and the file is left alone${changed ? ', also with a local change' : ''}`, async () => {
      const {a, b} = await twoDevices();
      await syncOn(b, a);
      const original = named(a, 'Øving');
      await a.files.folder(parentOf(path));
      await a.files.move(original.path, path);
      const moved = [...a.entries.values()].find(entry => entry.path === path);
      if (changed) b.change(d => (d.setlists[0].name = 'Fra B'));
      await assertDeleted(b, a, original, await syncOn(b, a));
      const after = [...a.entries.values()].find(entry => entry.path === path);
      assert.deepEqual([after.id, after.path, after.rev, after.text], [moved.id, path, moved.rev, original.text]);
    });
const parentOf = path => path.slice(0, path.lastIndexOf('/'));

for (const deleted of [false, true])
  test(`#154: a setlist ${deleted ? 'deleted' : 'changed'} together with deleting its songbook is handled in the run that moves the file`, async () => {
    const {a} = await bandDevices({songInBand: false});
    deleteBand(a);
    if (deleted) deleteSetlist(a);
    else a.change(d => (d.setlists.find(x => x.id === 'sl').name = 'Ny'));
    const state = await settle(a);
    // A deleted setlist's file goes to Deleted in the deleted book's folder before the archiving, and
    // follows the folder to the archive there (#170).
    if (deleted) assert.match(named(a, 'Øving').path, /^\/Deleted\/Band [^/]+\/Deleted\/Øving\.setlist$/);
    else assert.equal(named(a, 'Øving').path, '/Songbooks/Standard/Private/Øving.setlist');
    if (!deleted) assert.equal(JSON.parse(named(a, 'Øving').text).name, 'Ny');
    assert.equal(state.pending, false);
  });

for (const manual of [false, true])
  test(`#154 punkt 8: deleting a setlist whose file was moved out of Private leaves that file${manual ? ' (Synkroniser)' : ''}`, async () => {
    const {a} = await twoDevices();
    const original = named(a, 'Øving');
    await a.files.folder('/Songbooks/Standard/Originals');
    await a.files.move(original.path, '/Songbooks/Standard/Originals/Øving.setlist');
    deleteSetlist(a);
    const state = await syncOn(a, a, manual);
    const outside = [...a.entries.values()].find(entry => entry.path === '/Songbooks/Standard/Originals/Øving.setlist');
    assert.equal(outside?.text, original.text);
    assert.equal(records(state).sl, undefined);
    assert.equal(setlistFiles(a).length, 1);
  });

test('#154 punkt 8: a local change on B makes no new file after A found the old one moved out', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  const original = named(a, 'Øving');
  await a.files.folder('/Songbooks/Standard/Originals');
  await a.files.move(original.path, '/Songbooks/Standard/Originals/Øving.setlist');
  b.change(d => (d.setlists[0].name = 'Fra B'));
  await a.run();
  assert.equal(a.data.setlists.length, 0);
  await syncOn(b, a, false);
  assert.ok(!setlistFiles(a).some(entry => entry.path.includes('/Private/')));
  await assertDeleted(b, a, original, await syncOn(b, a));
});

// #155: setlistefilene flyttes og slettes gjennom køen (ARCHITECTURE regel 10–12).
const isSetlistEntry = entry => Boolean(entry.trash || /\.setlist$/i.test(entry.to));
/** Records the setlist entries sent to a batch method, and lets a test change the call. */
function spy(f, method, around = (send, entries) => send(entries)) {
  const send = f.files[method],
    launches = [];
  f.files[method] = async (entries, ...rest) => {
    if (!entries.some(isSetlistEntry)) return send(entries, ...rest);
    launches.push(structuredClone(entries));
    return around(e => send(e, ...rest), entries);
  };
  return launches;
}
const lost = () => new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost reply');

test("#168 4: the songs' mover moves the setlist file of a deleted songbook by ID to the target book, and the link follows", async () => {
  const {a, b} = await bandDevices({songInBand: false});
  const file = named(a, 'Øving'),
    bandFolder = a.entries.get('/songbooks/band').id,
    moves = spy(a, 'moveBatch');
  deleteBand(a);
  const state = await settle(a);
  const moved = named(a, 'Øving'),
    path = '/Songbooks/Standard/Private/Øving.setlist';
  assert.equal(moved.id, file.id);
  assert.equal(moved.path, path);
  assert.deepEqual((await library(a)).setlists.sl, {id: 'sl', songbookId: 'standard', fileId: file.id, path});
  assert.ok(archived(a).length);
  assert.ok(!a.entries.has('/songbooks/band'));
  assert.equal(state.pending, false);
  // One entry with the link, to the folder ID of Standard's Private.
  const privateId = [...a.entries.values()].find(entry => entry.path === '/Songbooks/Standard/Private').id,
    entries = moves.flat().filter(entry => entry.fileId === file.id);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], {
    key: 'setlist:sl',
    from: file.id,
    fileId: file.id,
    to: path,
    toReference: `${privateId}/Øving.setlist`,
    link: {id: 'sl', songbookId: 'standard', fileId: file.id, path},
    sourceBookFolderId: bandFolder,
  });
  // A deleted setlist moves by ID to the Deleted folder ID (#167).
  deleteSetlist(a);
  assert.equal((await settle(a, a, false)).pending, false);
  const deletedId = [...a.entries.values()].find(entry => entry.path === '/Songbooks/Standard/Deleted').id;
  assert.deepEqual(
    moves.at(-1).map(({from, fileId, toReference, trash}) => ({from, fileId, toReference, trash})),
    [{from: file.id, fileId: file.id, toReference: `${deletedId}/Øving.setlist`, trash: true}],
  );
  assert.equal(named(a, 'Øving').path, trashedPath);
  await settle(b, a);
  assert.ok(!b.data.setlists.some(x => x.id === 'sl'));
});

test('#168 3: the receipt gives the setlist record the new path and the rev Dropbox gave the move, without reading the file', async () => {
  const {a} = await bandDevices({songInBand: false});
  deleteBand(a);
  a.calls.length = 0;
  const state = await settle(a);
  const file = named(a, 'Øving');
  assert.equal(file.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(records(state).sl.path, file.path);
  assert.equal(records(state).sl.rev, file.rev);
  assert.equal(setlistReads(a, file), 0);
});

test('#168 3: a record not in step with its file does not take the rev of the move; the change in Dropbox is taken in', async () => {
  const {a, b} = await bandDevices({songInBand: false});
  b.change(d => (d.setlists.find(x => x.id === 'sl').name = 'Fra B'));
  await settle(b, a, false);
  deleteBand(a);
  const state = await settle(a);
  assert.equal(named(a, 'Øving').path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(JSON.parse(named(a, 'Øving').text).name, 'Fra B');
  assert.equal(a.data.setlists.find(x => x.id === 'sl').name, 'Fra B');
  assert.equal(state.pending, false);
});

test("#168 10: a setlist the deleting device does not have gets the target in its link, and its file moves with the songs' mover", async () => {
  const {a} = await bandDevices();
  const file = structuredClone(named(a, 'Annen')),
    moves = spy(a, 'moveBatch');
  assert.ok(!a.data.setlists.some(x => x.id === 'other'));
  deleteBand(a);
  await settle(a);
  const path = '/Songbooks/Standard/Private/Annen.setlist';
  assert.equal(named(a, 'Annen').id, file.id);
  assert.equal(named(a, 'Annen').path, path);
  assert.deepEqual((await library(a)).setlists.other, {id: 'other', songbookId: 'standard', fileId: file.id, path});
  assert.ok(moves.flat().some(entry => entry.fileId === file.id && entry.link?.id === 'other'));
  assert.ok(archived(a).length);
  assert.ok(!a.entries.has('/songbooks/band'));
});

test('#173 10: without a stored target, the setlist the deleting device does not have waits in a post, and its file stays', async () => {
  const {a} = await bandDevices();
  const file = structuredClone(named(a, 'Annen'));
  deleteBand(a, {stored: false});
  const state = await syncOn(a, a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(state.conflicts, [
    {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: [], setlists: ['other']},
  ]);
  const library = await libraryOf(a);
  assert.equal(library.books.band.deleted, true);
  assert.deepEqual(library.setlists.other, {
    id: 'other',
    songbookId: 'band',
    fileId: file.id,
    path: '/Songbooks/Band/Private/Annen.setlist',
  });
  assert.equal(named(a, 'Annen').path, '/Songbooks/Band/Private/Annen.setlist');
  assert.equal(archived(a).length, 0);
});

test('#173: a setlist whose file is moved by hand out of the deleted songbook follows the file and is not in the post', async () => {
  const {a, b} = await bandDevices({songInBand: false});
  await a.files.move('/Songbooks/Band/Private/Øving.setlist', '/Songbooks/Standard/Private/Øving.setlist');
  deleteBand(a, {stored: false});
  await settle(a);
  const state = await settle(b, a);
  assert.deepEqual(state.conflicts, [
    {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: [], setlists: ['other']},
  ]);
  assert.equal(b.data.setlists.find(x => x.id === 'sl').songbookId, bookId(b, 'Standard'));
});

// #162 funn 5: sangboken slettes i en automatisk kjøring; kvitteringen gir posten filens nye rev.
async function bandDeletedAutomatically() {
  const devices = await bandDevices({songInBand: false});
  deleteBand(devices.a);
  devices.a.calls.length = 0;
  // #178: as for a song, the automatic run does not move the setlist A never fetched, and the songbook
  // is held back until Synkroniser.
  assert.equal((await settle(devices.a, devices.a, false)).pending, true);
  assert.equal((await libraryOf(devices.a)).books.band.deleted, undefined);
  assert.equal(named(devices.a, 'Øving').path, '/Songbooks/Standard/Private/Øving.setlist');
  return devices;
}

test('#168 13a: a setlist changed after an automatic run deleted its songbook is uploaded, without reading the file', async () => {
  const {a} = await bandDeletedAutomatically();
  a.change(d => (d.setlists.find(x => x.id === 'sl').name = 'Ny'));
  const state = await settle(a, a, false);
  assert.equal(JSON.parse(named(a, 'Øving').text).name, 'Ny');
  // #178: the songbook is still held back until Synkroniser.
  assert.equal(state.pending, true);
  assert.equal(setlistReads(a, named(a, 'Øving')), 0);
});

test('#168 13b: a setlist deleted after an automatic run deleted its songbook moves to Deleted in the target book', async () => {
  const {a, b} = await bandDeletedAutomatically();
  deleteSetlist(a);
  const state = await settle(a, a, false);
  assert.equal(named(a, 'Øving').path, trashedPath);
  assert.equal(records(state).sl, undefined);
  // #178: the songbook is still held back until Synkroniser.
  assert.equal(state.pending, true);
  assert.equal(setlistReads(a, named(a, 'Øving')), 0);
  await settle(b, a);
  assert.ok(!b.data.setlists.some(x => x.id === 'sl'));
});

test('#168 15: a stored state with the old journal of target books is tolerated', async () => {
  const {a} = await bandDevices({songInBand: false});
  a.change(d => (d.state.setlistTargets = {band: {bookId: 'alfa', fallback: true}}));
  deleteBand(a);
  const state = await settle(a);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  assert.equal(named(a, 'Øving').path, '/Songbooks/Standard/Private/Øving.setlist');
});

test('#168 5: a name taken in the Private folder of the target book gives a numbered name, and no file is overwritten', async () => {
  const {a} = await bandDevices({songInBand: false});
  const taken = await a.files.write('/Songbooks/Standard/Private/Øving.setlist', 'ikke en setliste', null),
    file = named(a, 'Øving');
  deleteBand(a);
  const state = await settle(a);
  assert.equal(a.entries.get(taken.path.toLowerCase()).text, 'ikke en setliste');
  const moved = setlistFiles(a).find(entry => entry.id === file.id);
  assert.equal(moved.path, '/Songbooks/Standard/Private/Øving (2).setlist');
  assert.equal(moved.text, file.text);
  assert.equal(records(state).sl.path, moved.path);
  assert.equal(state.pending, false);
});

test('#155: a setlist move interrupted after it is journaled moves each file once', async () => {
  const {a} = await bandDevices({songInBand: false});
  const moves = spy(a, 'moveBatch');
  const commit = a.storage.commit;
  let interrupted = false;
  a.storage.commit = async (...args) => {
    await commit(...args);
    const job = args[1].namespaceJob;
    if (!interrupted && job?.kind === 'move' && job.submitted && job.entries.some(isSetlistEntry)) {
      interrupted = true;
      a.change(d => (d.songs[0].title = 'Ny tittel'));
    }
  };
  deleteBand(a);
  await assert.rejects(syncOn(a, a));
  assert.ok(interrupted);
  assert.equal(moves.length, 0);
  assert.equal(setlistFiles(a).filter(entry => entry.path.startsWith('/Songbooks/Band/')).length, 2);
  const state = await settle(a);
  assert.equal(moves.length, 1);
  assert.equal(setlistFiles(a).length, 2);
  assert.equal(records(state).sl.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(state.pending, false);
  assert.ok(archived(a).length);
});

test('#155: a lost answer to a setlist move is resolved without a second move, and the record follows', async () => {
  const {a} = await bandDevices({songInBand: false});
  let answered = false;
  const moves = spy(a, 'moveBatch', async (send, entries) => {
    const reply = await send(entries);
    if (answered) return reply;
    answered = true;
    throw lost();
  });
  deleteBand(a);
  await assert.rejects(syncOn(a, a));
  assert.equal(a.data.state.namespaceJob?.kind, 'move');
  a.calls.length = 0;
  const state = await settle(a);
  assert.equal(moves.length, 1);
  assert.equal(setlistFiles(a).length, 2);
  assert.equal(records(state).sl.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(state.pending, false);
  assert.ok(archived(a).length);
  assert.ok(!archived(a).some(entry => entry.path.endsWith('.setlist')));
  // A later change is uploaded to the moved file, and the sync completes. A rev seen only after
  // the move is no proof of the content, so the file is read once on the way.
  a.change(d => (d.setlists.find(x => x.id === 'sl').name = 'Ny'));
  assert.equal((await settle(a, a, false)).pending, false);
  assert.equal(JSON.parse(named(a, 'Øving').text).name, 'Ny');
  assert.equal(setlistReads(a, named(a, 'Øving')), 1);
  assert.equal(setlistFiles(a).length, 2);
});

test('#167 13: a lost answer to a move to Deleted that was carried out is resolved: one file, in Deleted', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  const file = named(a, 'Øving');
  let answered = false;
  const moves = spy(a, 'moveBatch', async (send, entries) => {
    const reply = await send(entries);
    if (answered) return reply;
    answered = true;
    throw lost();
  });
  deleteSetlist(a);
  await assert.rejects(a.run(false));
  assert.equal(a.data.state.namespaceJob?.kind, 'move');
  assert.equal(named(a, 'Øving').path, trashedPath);
  const state = await settle(a, a, false);
  // The move by ID is not sent again.
  assert.equal(moves.length, 1);
  await assertTrashed(a, file);
  assert.equal(setlistFiles(a).length, 1);
  assert.equal(records(state).sl, undefined);
  assert.equal(state.namespaceJob, undefined);
  assert.equal(state.pending, false);
  await settle(b, a);
  await settle(a);
  assert.ok(!a.data.setlists.some(x => x.id === 'sl'));
  assert.ok(!b.data.setlists.some(x => x.id === 'sl'));
  assert.equal(setlistFiles(a).length, 1);
});

test('#167 8: a setlist file changed in Dropbox after it was listed moves to Deleted with the change, and nothing waits', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  const file = named(a, 'Øving'),
    remote = JSON.stringify({...JSON.parse(file.text), name: 'Fra Dropbox'});
  spy(a, 'moveBatch', async (send, entries) => {
    if (named(a, 'Øving').text !== remote) await a.files.write(file.path, remote, named(a, 'Øving').rev);
    return send(entries);
  });
  deleteSetlist(a);
  const state = await settle(a, a, false);
  await assertTrashed(a, file);
  assert.equal(named(a, 'Øving').text, remote);
  assert.equal(state.pending, false);
  await settle(a);
  assert.ok(!a.data.setlists.some(x => x.id === 'sl'));
  await settle(b, a);
  assert.ok(!b.data.setlists.some(x => x.id === 'sl'));
});

// #156 punkt 6: arkivsjekken gjelder bare filene som flyttes.
test('#156 punkt 6: a setlist file in a subfolder of Private does not stop the archiving', async () => {
  const {a} = await bandDevices({songInBand: false});
  const deep = JSON.stringify({version: 1, id: 'deep', name: 'Gammel', createdAt: 3, items: []});
  await a.files.write('/Songbooks/Band/Private/gammelt/Gammel.setlist', deep, null);
  deleteBand(a);
  const state = await settle(a);
  assert.equal(state.pending, false);
  assert.deepEqual(
    setlistFiles(a)
      .filter(entry => entry.path.startsWith('/Songbooks/'))
      .map(entry => entry.path)
      .sort(),
    ['/Songbooks/Standard/Private/Annen.setlist', '/Songbooks/Standard/Private/Øving.setlist'],
  );
  assert.ok(archived(a).some(entry => /^\/Deleted\/[^/]+\/Private\/gammelt\/Gammel\.setlist$/.test(entry.path)));
});

// #161: målboken brukeren velger ved sletting, lagres med slettingen i biblioteket.
const bookId = (f, name) => f.data.songbooks.find(book => book.name === name)?.id;
const libraryOf = async f => JSON.parse((await f.files.read('/.app/library.json')).text);
const libraryBook = (library, name) => Object.values(library.books).find(book => book.name === name);
/**
 * Sletter sangboken på enheten slik dialogen gjør: sanger og setlister går til målboken, som
 * journalføres. Uten `stored` journalføres slettingen som før #161, uten målbok.
 */
function deleteBook(f, target, {name = 'Band', stored = true} = {}) {
  f.change(d => {
    const book = d.songbooks.find(b => b.name === name),
      to = d.songbooks.find(b => b.name === target);
    const inBook = items => items.filter(item => item.songbookId === book.id);
    const moved = {songs: inBook(d.songs).map(x => x.id), setlists: inBook(d.setlists).map(x => x.id)};
    d.songbooks = d.songbooks.filter(b => b.id !== book.id);
    for (const item of [...d.songs, ...d.setlists]) if (item.songbookId === book.id) item.songbookId = to.id;
    d.journal.deletedBooks[book.id] = {id: book.id, name, deleted: true, ...(stored ? {target: to.id, moved} : {})};
  });
}
/**
 * B deletes Band with Gamma as target; Gamma has another local ID on B than in the library. A has
 * uploaded a setlist in Band that B has not fetched, so its link gets the target in the library on B
 * (#168). Alfa is the fallback book.
 */
async function deletedOnB(stored = true, chain = false) {
  const {a, b} = await bandDevices({songInBand: false, ownSetlist: false, gamma: true});
  assert.equal(bookId(b, 'Gamma'), 'b-gamma');
  a.change(d => d.setlists.push({...setlist('offline', 'Uten nett'), songbookId: 'band', items: []}));
  await settle(a, a, false);
  deleteBook(b, 'Gamma', {stored});
  // Then Gamma is deleted too, with Standard as target.
  if (chain) deleteBook(b, 'Standard', {name: 'Gamma'});
  await settle(b, a);
  await settle(b, a);
  return {a, b};
}

test('#161: the target chosen at deletion is stored in the library and used on another device', async () => {
  const {a} = await deletedOnB();
  const library = await libraryOf(a),
    band = libraryBook(library, 'Band');
  assert.ok(band.deleted);
  // Gamma has its own local ID on B; the library names the book's cloud ID.
  assert.equal(band.target, 'gamma');
  assert.equal(library.setlists.offline.songbookId, 'gamma');
  const state = await settle(a);
  assert.equal(a.data.setlists.find(x => x.id === 'offline').songbookId, bookId(a, 'Gamma'));
  assert.ok(setlistFiles(a).some(entry => entry.path === '/Songbooks/Gamma/Private/Uten nett.setlist'));
  assert.equal(state.pending, false);
});

// #173 10: uten lagret målbok gjettes ingen målbok; setlisten venter i en post.
test('#173 10: a songbook deleted without a stored target gets no guessed target; the setlist waits in a post', async () => {
  const {a} = await deletedOnB(false);
  const library = await libraryOf(a),
    band = libraryBook(library, 'Band');
  assert.ok(band.deleted);
  assert.equal(band.target, undefined);
  assert.equal(library.setlists.offline.songbookId, 'band');
  const state = await settle(a);
  assert.equal(a.data.setlists.find(x => x.id === 'offline').songbookId, bookId(a, 'Band'));
  assert.ok(setlistFiles(a).some(entry => entry.path === '/Songbooks/Band/Private/Uten nett.setlist'));
  assert.deepEqual(state.conflicts, [
    {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: [], setlists: ['offline']},
  ]);
  assert.equal(state.pending, true);
});

test('#161 funn 1: two devices delete the same songbook with different targets; the first stored target applies', async () => {
  const {a, b} = await bandDevices();
  deleteBook(a, 'Standard');
  deleteBook(b, 'Alfa');
  await settle(a);
  await settle(a);
  await settle(b, a);
  const state = await settle(b, a);
  assert.equal(state.pending, false);
  assert.equal(state.failure, undefined);
  const library = await libraryOf(a);
  assert.equal(libraryBook(library, 'Band').target, libraryBook(library, 'Standard').id);
  for (const f of [a, b]) {
    const standard = bookId(f, 'Standard');
    assert.deepEqual(f.data.setlists.map(x => [x.id, x.songbookId]).sort(), [
      ['other', standard],
      ['sl', standard],
    ]);
  }
  assert.equal(
    b.data.songs.find(x => x.songbookId !== bookId(b, 'Standard') && x.id !== 'b-one'),
    undefined,
  );
  assert.ok(setlistFiles(a).filter(entry => entry.path.startsWith('/Songbooks/')).length === 2);
  assert.ok(
    setlistFiles(a)
      .filter(entry => entry.path.startsWith('/Songbooks/'))
      .every(entry => entry.path.startsWith('/Songbooks/Standard/Private/')),
  );
  // Nothing more to do on either device.
  assert.equal((await settle(a)).pending, false);
  assert.equal((await settle(b, a)).pending, false);
});

// #173 2: en kjede uten ende, eller et mål som ikke er en bok, gir samme utfall som uten målbok.
for (const [name, journal] of [
  [
    'is itself deleted without a target',
    {
      band: {id: 'band', name: 'Band', deleted: true, target: 'gamma'},
      gamma: {id: 'gamma', name: 'Gamma', deleted: true},
    },
  ],
  ['is not a book in the library', {band: {id: 'band', name: 'Band', deleted: true, target: 'finnes-ikke'}}],
])
  test(`#173 2: content in Band waits in one post when the stored target ${name}`, async () => {
    const {a, b} = await devices({gamma: true});
    addSetlistOn(b);
    b.change(d =>
      d.songs.push({
        ...song('b-two', bookId(b, 'Band'), '{t: To}\n[C]To'),
        origin: {kind: 'local', filename: 'to.txt', importedAt: '2026-01-02'},
      }),
    );
    await settle(b, a, false);
    const before = await libraryOf(a);
    a.change(d => {
      d.songbooks = d.songbooks.filter(x => !journal[x.id]);
      Object.assign(d.journal.deletedBooks, structuredClone(journal));
    });
    for (let i = 0; i < 3; i++) {
      // No RetrySync reaches out of the run.
      const state = await syncOn(a, a);
      assert.equal(state.failure, undefined);
      assert.equal(state.pending, true);
      const library = await libraryOf(a);
      assert.equal(library.books.band.deleted, true);
      assert.deepEqual(library.songs['b-two'], before.songs['b-two']);
      assert.deepEqual(library.setlists['b-list'], before.setlists['b-list']);
      assert.equal(library.deletedSongs?.['b-two'], undefined);
      assert.equal(library.deletedSetlists?.['b-list'], undefined);
      assert.deepEqual(state.conflicts, [
        {kind: 'deleted-book', songbookId: 'band', name: 'Band', songs: ['b-two'], setlists: ['b-list']},
      ]);
      const file = id => [...a.entries.values()].find(entry => entry.id === id)?.path;
      assert.equal(file(before.songs['b-two'].fileId), before.songs['b-two'].path);
      assert.equal(file(before.setlists['b-list'].fileId), '/Songbooks/Band/Private/Fra B.setlist');
      assert.equal(a.entries.get('/songbooks/band')?.folder, true);
    }
  });

test('#161 funn 3: a song that went to another book before the deletion does not decide the target', async () => {
  const {a} = await bandDevices({ownSetlist: false});
  a.change(d => {
    d.songbooks.push({id: 'zeta', name: 'Zeta'});
    d.songs.push({
      ...song('two', 'band', '{t: To}\n[D]Hei'),
      title: 'To',
      origin: {kind: 'local', filename: 'to.txt', importedAt: '2026-01-01'},
    });
  });
  // An automatic run fetches no setlist: Band has two songs and a setlist file A has not fetched.
  await settle(a, a, false);
  // The first song leaves Band for Zeta, then Band is deleted with Standard as target.
  a.change(d => (d.songs.find(x => x.id === 'one').songbookId = 'zeta'));
  deleteBook(a, 'Standard');
  await settle(a);
  const state = await settle(a);
  assert.deepEqual(
    setlistFiles(a)
      .filter(entry => entry.path.startsWith('/Songbooks/'))
      .map(entry => entry.path)
      .sort(),
    ['/Songbooks/Standard/Private/Annen.setlist'],
  );
  assert.equal(state.pending, false);
});

test('#161: a song moved by hand before both devices deleted its songbook is not moved silently', async () => {
  const {a, b} = await bandDevices({gamma: true});
  // On B the song leaves Band for Gamma before B deletes Band with Alfa as target.
  b.change(d => (d.songs.find(x => x.id === 'one').songbookId = 'b-gamma'));
  deleteBook(a, 'Standard');
  deleteBook(b, 'Alfa');
  await settle(a);
  await settle(a);
  await assert.rejects(
    syncOn(b, a),
    error => error instanceof SyncFailure && error.info.code === failureCodes.bookChanges,
  );
  assert.equal(b.data.songs.find(x => x.id === 'one').songbookId, 'b-gamma');
});

test('#161: a chain of deleted target books is followed to the book that remains', async () => {
  const {a} = await deletedOnB(true, true);
  const state = await settle(a);
  assert.equal(a.data.setlists.find(x => x.id === 'offline').songbookId, bookId(a, 'Standard'));
  assert.equal(state.pending, false);
});

test('#161: new songs and setlists the deletion moved follow the first stored target; other content stays', async () => {
  const {a, b} = await bandDevices();
  const band = bookId(b, 'Band'),
    alfa = bookId(b, 'Alfa');
  b.change(d => {
    d.songs.push({...song('b-new', band, '{t: Ny}\n[G]Hei'), title: 'Ny'});
    d.setlists.push({...setlist('b-list', 'Ny liste'), songbookId: band, items: []});
    // Made in Alfa itself, not moved by the deletion.
    d.setlists.push({...setlist('b-alfa', 'Alfaliste'), songbookId: alfa, items: []});
  });
  deleteBook(a, 'Standard');
  deleteBook(b, 'Alfa');
  await settle(a);
  await settle(a);
  await settle(b, a);
  const state = await settle(b, a);
  assert.equal(state.pending, false);
  const standard = bookId(b, 'Standard');
  assert.deepEqual(b.data.setlists.map(x => [x.id, x.songbookId]).sort(), [
    ['b-alfa', alfa],
    ['b-list', standard],
    ['other', standard],
    ['sl', standard],
  ]);
  assert.equal(b.data.songs.find(x => x.id === 'b-new').songbookId, standard);
  assert.ok(setlistFiles(a).some(entry => entry.path === '/Songbooks/Standard/Private/Ny liste.setlist'));
  assert.ok(setlistFiles(a).some(entry => entry.path === '/Songbooks/Alfa/Private/Alfaliste.setlist'));
});

// #175 8: hva enhetens egen sletting flyttet, gjelder filtypen det står under, også med samme ID.
for (const moved of ['songs', 'setlists'])
  test(`#175 8: only the ${moved === 'songs' ? 'song' : 'setlist'} the deletion moved follows the first stored target; the ${moved === 'songs' ? 'setlist' : 'song'} with the same ID stays in the book this device chose`, async () => {
    const {a, b} = await bandDevices();
    const band = bookId(b, 'Band'),
      alfa = bookId(b, 'Alfa');
    const [songBook, setlistBook] = moved === 'songs' ? [band, alfa] : [alfa, band];
    b.change(d => {
      d.songs.push({...song('same', songBook, '{t: Samme}\n[G]Hei'), title: 'Samme'});
      d.setlists.push({...setlist('same', 'Samme liste'), songbookId: setlistBook, items: []});
    });
    deleteBook(a, 'Standard');
    deleteBook(b, 'Alfa');
    await settle(a);
    await settle(a);
    await settle(b, a);
    const state = await settle(b, a);
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    const standard = bookId(b, 'Standard');
    const [songTo, setlistTo] = moved === 'songs' ? [standard, alfa] : [alfa, standard];
    assert.equal(b.data.songs.find(x => x.id === 'same').songbookId, songTo);
    assert.equal(b.data.setlists.find(x => x.id === 'same').songbookId, setlistTo);
  });

test('#161: an automatic run on the second device neither fails nor loses anything', async () => {
  const {a, b} = await bandDevices();
  deleteBook(a, 'Standard');
  deleteBook(b, 'Alfa');
  await settle(a);
  await settle(a);
  const automatic = await settle(b, a, false);
  assert.equal(automatic.failure, undefined);
  assert.deepEqual(b.data.setlists.map(x => x.id).sort(), ['other', 'sl']);
  assert.ok(b.data.songs.some(x => x.id === 'one'));
  await settle(b, a);
  const state = await settle(b, a);
  assert.equal(state.pending, false);
  assert.ok(b.data.setlists.every(x => x.songbookId === bookId(b, 'Standard')));
});

test('#161: deleting the target book later moves its content once, and the sync completes', async () => {
  const {a, b} = await bandDevices({gamma: true});
  deleteBook(a, 'Gamma');
  deleteBook(b, 'Alfa');
  await settle(a);
  await settle(a);
  await settle(b, a);
  await settle(b, a);
  // Later B deletes Gamma, where everything ended up, with Alfa as target.
  deleteBook(b, 'Alfa', {name: 'Gamma'});
  await settle(b, a);
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  const alfa = bookId(b, 'Alfa');
  assert.deepEqual(b.data.setlists.map(x => [x.id, x.songbookId]).sort(), [
    ['other', alfa],
    ['sl', alfa],
  ]);
  assert.equal(b.data.songs.find(x => x.id === 'one').songbookId, alfa);
});

test('#161: a song the user moves after the deletion has settled stays where the user put it', async () => {
  const {a, b} = await bandDevices();
  deleteBook(a, 'Standard');
  deleteBook(b, 'Alfa');
  await settle(a);
  await settle(a);
  await settle(b, a);
  await settle(b, a);
  b.change(d => (d.songs.find(x => x.id === 'one').songbookId = bookId(b, 'Alfa')));
  await settle(b, a);
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  assert.equal(b.data.songs.find(x => x.id === 'one').songbookId, bookId(b, 'Alfa'));
});

test('#161: a target book new to this device is followed at Synkroniser, also after an automatic run', async () => {
  const {a, b} = await bandDevices();
  a.change(d => d.songbooks.push({id: 'mid', name: 'Mid'}));
  await settle(a);
  await settle(b, a);
  a.change(d => d.songbooks.push({id: 'zeta', name: 'Zeta'}));
  deleteBook(a, 'Zeta');
  deleteBook(b, 'Mid');
  await settle(a);
  await settle(a);
  const automatic = await settle(b, a, false);
  assert.equal(automatic.failure, undefined);
  // The app places a setlist whose book it does not have in the first book by name.
  const known = new Set(b.data.songbooks.map(book => book.id));
  assert.ok(b.data.setlists.every(x => known.has(x.songbookId)));
  await settle(b, a);
  const state = await settle(b, a);
  assert.equal(state.pending, false);
  const zeta = bookId(b, 'Zeta');
  assert.deepEqual(b.data.setlists.map(x => [x.id, x.songbookId]).sort(), [
    ['other', zeta],
    ['sl', zeta],
  ]);
});

// #164: setlister føres i biblioteket som sanger, med kobling og slettemerke.
const libraryText = (extra = {}) =>
  JSON.stringify({
    version: 1,
    books: {standard: {id: 'standard', name: 'Standard', path: '/Songbooks/Standard'}},
    songs: {
      one: {
        id: 'one',
        songbookId: 'standard',
        origin: {kind: 'local'},
        path: '/Songbooks/Standard/Private/En.cho',
        fileId: 'id:song',
      },
    },
    ...extra,
  });
const setlistLink = (fields = {}) => ({
  id: 'sl',
  songbookId: 'standard',
  fileId: 'id:setlist',
  path: '/Songbooks/Standard/Private/Øving.setlist',
  ...fields,
});
const rejectsLibrary = text =>
  assert.throws(
    () => parseManifest(text),
    error => error instanceof SyncFailure && error.info.code === failureCodes.manifest,
  );

test('#164 1: an empty library has neither setlist links nor setlist deletion marks', () => {
  assert.deepEqual(Object.keys(emptyManifest()).sort(), ['books', 'songs', 'version']);
});

test('#164 2a: a library without setlist fields is read without them', () => {
  const library = parseManifest(libraryText());
  assert.equal('setlists' in library, false);
  assert.equal('deletedSetlists' in library, false);
});

test('#180: a library without song links, or with song links that are not an object, is rejected', () => {
  for (const songs of [undefined, null, [], 'one']) rejectsLibrary(libraryText({songs}));
});

test('#164 2b: a valid setlist link is accepted', () => {
  assert.deepEqual(parseManifest(libraryText({setlists: {sl: setlistLink()}})).setlists, {sl: setlistLink()});
});

for (const [name, setlists] of [
  ['the field is not an object', []],
  ['the ID has another form than a song ID', {'s l': setlistLink({id: 's l'})}],
  ['the ID is a reserved name', {constructor: setlistLink({id: 'constructor'})}],
  ['the ID differs from the key', {sl: setlistLink({id: 'other'})}],
  ['the songbook is not in the library', {sl: setlistLink({songbookId: 'band'})}],
  ['the file ID is empty', {sl: setlistLink({fileId: ''})}],
  ['the file ID is not text', {sl: setlistLink({fileId: 7})}],
  ['the file is not a setlist file', {sl: setlistLink({path: '/Songbooks/Standard/Private/Øving.cho'})}],
  ['the file is below Private', {sl: setlistLink({path: '/Songbooks/Standard/Private/Gammel/Øving.setlist'})}],
  ['the file is outside the songbooks', {sl: setlistLink({path: '/Øving.setlist'})}],
  ['the path is missing', {sl: setlistLink({path: undefined})}],
  ['the link is not an object', {sl: null}],
])
  test(`#164 2c: a setlist link is rejected when ${name}`, () => rejectsLibrary(libraryText({setlists})));

// #180: sangkoblinger og setlistekoblinger kontrolleres av den samme koden, med samme regel og tekst.
// En kobling uten fil-ID er gyldig: filen finnes ved stien, og planen fører fil-ID-en inn.
const linksOf = {
  song: (fields = {}) => ({
    songs: {
      ...JSON.parse(libraryText()).songs,
      two: {
        id: 'two',
        songbookId: 'standard',
        origin: {kind: 'local'},
        path: '/Songbooks/Standard/Private/To.cho',
        fileId: 'id:two',
        ...fields,
      },
    },
  }),
  setlist: (fields = {}) => ({setlists: {sl: setlistLink(fields)}}),
};
const rejection = text => {
  try {
    parseManifest(text);
  } catch (error) {
    return error.cause?.message;
  }
  return undefined;
};
for (const [kind, links] of Object.entries(linksOf)) {
  test(`#180: a ${kind} link without a file ID is accepted`, () => {
    parseManifest(libraryText(links({fileId: undefined})));
  });
  for (const [name, fields] of [
    ['the file ID is empty', {fileId: ''}],
    ['the file ID is not text', {fileId: 7}],
    ['the songbook is a reserved name', {songbookId: 'constructor'}],
    ['the songbook is not text', {songbookId: 7}],
    ['the path is missing', {path: undefined}],
  ])
    test(`#180: a ${kind} link is rejected when ${name}`, () => rejectsLibrary(libraryText(links(fields))));
}
test('#180: a song link and a setlist link are rejected with the same text', () => {
  for (const fields of [{fileId: ''}, {id: 'other'}]) {
    const song = rejection(libraryText(linksOf.song(fields))),
      setlist = rejection(libraryText(linksOf.setlist(fields)));
    assert.ok(song);
    assert.equal(song, setlist);
  }
  assert.equal(
    rejection(libraryText(linksOf.song({fileId: 'id:song'}))),
    rejection(libraryText(linksOf.setlist({fileId: 'id:song'}))),
  );
});

test('#164 2d: one file has one identity, across setlists and songs', () => {
  rejectsLibrary(
    libraryText({
      setlists: {sl: setlistLink(), other: setlistLink({id: 'other', path: '/Songbooks/Standard/Private/B.setlist'})},
    }),
  );
  rejectsLibrary(libraryText({setlists: {sl: setlistLink({fileId: 'id:song'})}}));
});

test('#164 2e: setlist deletion marks are checked as song deletion marks', () => {
  const marks = {sl: {id: 'sl', fileId: 'id:setlist', songbookId: 'standard'}, bare: {id: 'bare'}};
  assert.deepEqual(parseManifest(libraryText({deletedSetlists: marks})).deletedSetlists, marks);
  for (const deletedSetlists of [
    [],
    null,
    {sl: {id: 'other'}},
    {'s l': {id: 's l'}},
    {sl: {id: 'sl', fileId: 7}},
    {sl: {id: 'sl', songbookId: 7}},
    {sl: null},
  ])
    rejectsLibrary(libraryText({deletedSetlists}));
});

test('#180: song deletion marks are checked by the same code as setlist deletion marks', () => {
  const marks = {gone: {id: 'gone', fileId: 'id:gone', songbookId: 'standard'}, bare: {id: 'bare'}};
  assert.deepEqual(parseManifest(libraryText({deletedSongs: marks})).deletedSongs, marks);
  for (const deletedSongs of [[], null, {gone: {id: 'other'}}, {gone: {id: 'gone', fileId: 7}}, {gone: null}])
    rejectsLibrary(libraryText({deletedSongs}));
});

/** Base, local and Dropbox libraries with Standard and Band. */
function sides() {
  const library = () => {
    const value = emptyManifest();
    value.books.standard = {id: 'standard', name: 'Standard', path: '/Songbooks/Standard'};
    value.books.band = {id: 'band', name: 'Band', path: '/Songbooks/Band'};
    return value;
  };
  return {base: library(), local: library(), remote: library()};
}
const inBand = (fields = {}) =>
  setlistLink({songbookId: 'band', path: '/Songbooks/Band/Private/Øving.setlist', ...fields});

test('#164 3a: a link only here comes along, and a link only in Dropbox is kept', () => {
  const {base, local, remote} = sides();
  local.setlists = {sl: setlistLink()};
  remote.setlists = {other: setlistLink({id: 'other', fileId: 'id:other', path: '/Songbooks/Band/Private/A.setlist'})};
  assert.deepEqual(mergeManifest(base, local, remote).setlists, {...local.setlists, ...remote.setlists});
});

test('#164 3b: a songbook changed on one side gives the changed one; different changes stop as for songs', () => {
  for (const [here, there, expected] of [
    [inBand(), setlistLink(), inBand()],
    [setlistLink(), inBand(), inBand()],
  ]) {
    const {base, local, remote} = sides();
    base.setlists = {sl: setlistLink()};
    local.setlists = {sl: here};
    remote.setlists = {sl: there};
    assert.deepEqual(mergeManifest(base, local, remote).setlists, {sl: expected});
  }
  const {base, local, remote} = sides();
  remote.books.alfa = {id: 'alfa', name: 'Alfa', path: '/Songbooks/Alfa'};
  base.setlists = {sl: setlistLink()};
  local.setlists = {sl: inBand()};
  remote.setlists = {sl: setlistLink({songbookId: 'alfa', path: '/Songbooks/Alfa/Private/Øving.setlist'})};
  assert.throws(
    () => mergeManifest(base, local, remote),
    error => error instanceof SyncFailure && error.info.code === failureCodes.bookChanges,
  );
});

test('#164 3c: deletion marks are joined from all sides, never removed, and remove the link with the same ID', () => {
  const {base, local, remote} = sides();
  base.deletedSetlists = {a: {id: 'a'}};
  local.deletedSetlists = {sl: {id: 'sl', fileId: 'id:setlist'}};
  remote.deletedSetlists = {b: {id: 'b', fileId: 'id:b'}};
  local.setlists = {sl: setlistLink()};
  remote.setlists = {
    sl: setlistLink(),
    b: setlistLink({id: 'b', fileId: 'id:b', path: '/Songbooks/Standard/Private/B.setlist'}),
  };
  const merged = mergeManifest(base, local, remote);
  assert.deepEqual(merged.deletedSetlists, {
    ...base.deletedSetlists,
    ...local.deletedSetlists,
    ...remote.deletedSetlists,
  });
  assert.equal(merged.setlists?.sl, undefined);
  assert.equal(merged.setlists?.b, undefined);
  // A merge without the marks on any side does not lose the merged ones.
  assert.deepEqual(mergeManifest(merged, sides().local, sides().remote).deletedSetlists, merged.deletedSetlists);
});

test('#164 3d: one file has one identity after the merge, across songs and setlists', () => {
  const stops = (local, remote) =>
    assert.throws(
      () => mergeManifest(sides().base, local, remote),
      error => error instanceof SyncFailure && error.info.code === failureCodes.manifest,
    );
  let {local, remote} = sides();
  local.setlists = {sl: setlistLink()};
  remote.setlists = {other: setlistLink({id: 'other'})};
  stops(local, remote);
  ({local, remote} = sides());
  local.setlists = {sl: setlistLink({fileId: 'id:song'})};
  remote.songs.one = {
    id: 'one',
    songbookId: 'standard',
    origin: {kind: 'local'},
    path: '/Songbooks/Standard/Private/En.cho',
    fileId: 'id:song',
  };
  stops(local, remote);
});

test('#164 3e: a setlist link in a deleted songbook does not stop the merge', () => {
  const {base, local, remote} = sides();
  remote.books.band.deleted = true;
  local.setlists = {sl: inBand()};
  remote.setlists = {other: inBand({id: 'other', fileId: 'id:other', path: '/Songbooks/Band/Private/A.setlist'})};
  const merged = mergeManifest(base, local, remote);
  assert.deepEqual(Object.keys(merged.setlists).sort(), ['other', 'sl']);
});

test('#164 3: libraries without setlists merge without the fields', () => {
  const {base, local, remote} = sides();
  const merged = mergeManifest(base, local, remote);
  assert.equal('setlists' in merged, false);
  assert.equal('deletedSetlists' in merged, false);
});

const library = async f => JSON.parse((await f.files.read('/.app/library.json')).text);

test('#164 4: every uploaded setlist has its link in the library when the run is done', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  const state = await f.run(false);
  assert.equal(state.pending, false);
  const file = await f.files.read('/Songbooks/Standard/Private/Øving.setlist');
  assert.deepEqual((await library(f)).setlists, {
    sl: {id: 'sl', songbookId: 'standard', fileId: file.id, path: file.path},
  });
});

// #164 5 i formen enheten skriver nå (#174): en setliste med fil-ID og grunnlag på enheten, i et bibliotek
// uten setlister, får koblingen sin ved en automatisk kjøring, uten ny fil.
test('#164 5: a stored record with a file ID gets its link without a new file on an automatic run', async () => {
  const f = await connected();
  const {songbookId: _, ...stored} = setlist();
  const file = await f.files.write(
    '/Songbooks/Standard/Private/Øving.setlist',
    JSON.stringify({version: 1, ...stored}),
    null,
  );
  f.change(d => {
    d.setlists.push(setlist());
    storeRecords(d.state, {sl: {path: file.path, fileId: file.id, rev: file.rev, base: contentOf(setlist())}});
  });
  assert.equal((await library(f)).setlists, undefined);
  await f.run(false);
  assert.deepEqual((await library(f)).setlists, {
    sl: {id: 'sl', songbookId: 'standard', fileId: file.id, path: file.path},
  });
  assert.equal(setlistFiles(f).length, 1);
  assert.equal((await f.files.read(file.path)).rev, file.rev);
});

test('#164 5: a stored record without a file ID gives no link', async () => {
  const f = await connected();
  const {songbookId: _, ...stored} = setlist();
  await f.files.write('/Songbooks/Standard/Private/Øving.setlist', JSON.stringify({version: 1, ...stored}), null);
  // The setlist's book is not in Dropbox, so the run uploads nothing and links nothing new.
  f.change(d => {
    d.setlists.push({...setlist(), songbookId: 'gone'});
    storeRecords(d.state, {sl: {path: '/Songbooks/Standard/Private/Øving.setlist'}});
  });
  await f.run(false);
  assert.equal((await library(f)).setlists, undefined);
});

test('#164 6: the link follows the file to the target of a deleted songbook', async () => {
  const {a} = await bandDevices();
  deleteBand(a);
  await settle(a);
  await settle(a);
  const record = records(a.data.state).sl,
    link = (await library(a)).setlists.sl;
  assert.match(record.path, /^\/Songbooks\/Standard\/Private\//);
  assert.deepEqual(link, {id: 'sl', songbookId: 'standard', fileId: record.fileId, path: record.path});
});

test('#164 7: a device without setlists writes neither setlist field', async () => {
  const f = fixture();
  await f.run(true);
  const value = await library(f);
  assert.equal('setlists' in value, false);
  assert.equal('deletedSetlists' in value, false);
});

for (const [name, elsewhere] of [['a new path', '/Songbooks/Standard/Private/Ny.setlist']])
  test(`#164 4: a link with ${name} in the same songbook is written after an interrupted library write`, async () => {
    const f = await connected();
    f.change(d => d.setlists.push(setlist()));
    await f.run(false);
    await f.files.move('/Songbooks/Standard/Private/Øving.setlist', elsewhere);
    // The library write fails once, in the run that learns the new file.
    const write = f.files.write;
    let fail = true;
    f.files.write = async (path, ...rest) => {
      if (fail && path === '/.app/library.json') {
        fail = false;
        throw lost();
      }
      return write(path, ...rest);
    };
    await assert.rejects(f.run(true));
    await f.run(true);
    const record = records(f.data.state).sl;
    assert.match(record.path, /^\/Songbooks\/Standard\/Private\//);
    assert.deepEqual((await library(f)).setlists.sl, {
      id: 'sl',
      songbookId: 'standard',
      fileId: record.fileId,
      path: record.path,
    });
    assert.equal(f.data.state.pending, false);
    // Nothing waits: the next automatic run does not touch Dropbox.
    f.calls.length = 0;
    await f.run(false);
    assert.equal(f.calls.length, 0);
  });

test('#164 2c: a setlist link is rejected when the songbook is an inherited object member', () => {
  for (const songbookId of ['constructor', '__proto__', 'toString'])
    rejectsLibrary(libraryText({setlists: {sl: setlistLink({songbookId})}}));
});

// #169: innhold i en slettet sangbok følger gjeldende målbok. Oppskriftene S1 og S2 i #171.
/**
 * A with the songbooks Standard and Band, and B connected to the same Dropbox. Alfa is the fallback
 * book (first by name), so a setlist that ends in Standard got its book from the stored target.
 */
async function devices({gamma = false} = {}) {
  const a = fixture();
  a.change(d => {
    d.songbooks.push({id: 'alfa', name: 'Alfa'}, {id: 'band', name: 'Band'});
    if (gamma) d.songbooks.push({id: 'gamma', name: 'Gamma'});
  });
  await settle(a);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  await settle(b, a);
  return {a, b};
}
/** A deletes Band as the dialog does, with Standard as the stored target (#161). */
const deleteBandOn = a =>
  a.change(d => {
    d.songbooks = d.songbooks.filter(x => x.id !== 'band');
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true, target: 'standard'};
  });
const addSetlistOn = (b, id = 'b-list', name = 'Fra B') =>
  b.change(d => d.setlists.push({...setlist(id, name), songbookId: bookId(b, 'Band'), items: []}));

test('#169 2: a setlist B uploaded in a songbook A deletes follows the stored target, with the same file', async () => {
  const {a, b} = await devices();
  addSetlistOn(b);
  await settle(b, a, false);
  const uploaded = (await libraryOf(a)).setlists['b-list'];
  assert.ok(uploaded?.fileId);
  deleteBandOn(a);
  const state = await settle(a);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  const library = await libraryOf(a);
  assert.equal(library.setlists['b-list'].songbookId, 'standard');
  assert.equal(library.setlists['b-list'].fileId, uploaded.fileId);
  const file = [...a.entries.values()].find(entry => entry.id === uploaded.fileId);
  assert.equal(file.path, '/Songbooks/Standard/Private/Fra B.setlist');
  assert.equal(library.books.band.archive?.done, true);
  await settle(b, a);
  assert.equal(b.data.setlists.find(x => x.id === 'b-list').songbookId, bookId(b, 'Standard'));
});

test('#169 4: a setlist B adds in a songbook A has deleted follows the stored target and is never deleted', async () => {
  const {a, b} = await devices();
  deleteBandOn(a);
  await settle(a);
  addSetlistOn(b);
  await settle(b, a, false);
  assert.ok(b.data.setlists.some(x => x.id === 'b-list'));
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  assert.equal(b.data.setlists.find(x => x.id === 'b-list').songbookId, bookId(b, 'Standard'));
  const library = await libraryOf(a);
  assert.equal(library.setlists['b-list'].songbookId, 'standard');
  const file = [...a.entries.values()].find(entry => entry.id === library.setlists['b-list'].fileId);
  assert.equal(file.path, '/Songbooks/Standard/Private/Fra B.setlist');
  assert.equal(library.deletedSetlists?.['b-list'], undefined);
});

test('#169 5: content B adds in Band ends in Standard when Band went to Gamma and Gamma to Standard', async () => {
  const {a, b} = await devices({gamma: true});
  a.change(d => {
    d.songbooks = d.songbooks.filter(x => x.id !== 'band' && x.id !== 'gamma');
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true, target: 'gamma'};
    d.journal.deletedBooks.gamma = {id: 'gamma', name: 'Gamma', deleted: true, target: 'standard'};
  });
  await settle(a);
  addSetlistOn(b);
  b.change(d =>
    d.songs.push({
      ...song('b-two', bookId(b, 'Band'), '{t: To}\n[C]To'),
      origin: {kind: 'local', filename: 'to.txt', importedAt: '2026-01-02'},
    }),
  );
  await settle(b, a, false);
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  const standard = bookId(b, 'Standard');
  assert.equal(b.data.songs.find(x => x.id === 'b-two').songbookId, standard);
  assert.equal(b.data.setlists.find(x => x.id === 'b-list').songbookId, standard);
  const library = await libraryOf(a);
  assert.equal(library.songs['b-two'].songbookId, 'standard');
  assert.equal(library.setlists['b-list'].songbookId, 'standard');
  const file = id => [...a.entries.values()].find(entry => entry.id === id).path;
  assert.match(file(library.songs['b-two'].fileId), /^\/Songbooks\/Standard\/Private\/[^/]+\.cho$/);
  assert.equal(file(library.setlists['b-list'].fileId), '/Songbooks/Standard/Private/Fra B.setlist');
  assert.equal(library.deletedSongs?.['b-two'], undefined);
  assert.equal(library.deletedSetlists?.['b-list'], undefined);
});

test('#169 6: without a current target, a setlist B adds in a songbook A has deleted gets no file, as before', async () => {
  const {a, b} = await devices();
  a.change(d => {
    d.songbooks = d.songbooks.filter(x => x.id !== 'band');
    d.journal.deletedBooks.band = {id: 'band', name: 'Band', deleted: true};
  });
  await settle(a);
  addSetlistOn(b);
  await settle(b, a, false);
  await settle(b, a);
  assert.ok(b.data.setlists.some(x => x.id === 'b-list'));
  assert.deepEqual(privateFiles(a), []);
  assert.equal((await libraryOf(a)).setlists?.['b-list'], undefined);
});

// #134: brukerens valg i konfliktdialogen for en setliste.
/** Runs B against A's Dropbox, with the user's choice for a conflict when one is given. */
const runOn = (device, cloud, manual = true, resolution) =>
  syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(manual, resolution);
/** B has fetched the setlist, A changes its name and uploads, B changes it to something else: one conflict. */
async function setlistConflict() {
  const {a, b} = await twoDevices();
  await runOn(b, a);
  a.change(d => (d.setlists[0].name = 'Fra A'));
  await a.run(false);
  b.change(d => (d.setlists[0].name = 'Fra B'));
  const state = await runOn(b, a);
  assert.equal(state.conflicts.length, 1);
  assert.equal(state.conflicts[0].kind, 'setlist');
  return {a, b, conflict: structuredClone(state.conflicts[0])};
}
/** The revisions setlist files were written with. */
function writesOf(cloud) {
  const writes = [],
    write = cloud.files.write;
  cloud.files.write = async (path, text, rev) => {
    if (path.endsWith('.setlist')) writes.push({path, rev});
    return write(path, text, rev);
  };
  return writes;
}

test('#134 1: Lokal versjon writes the version here with the revision the dialog showed, and A gets it', async () => {
  const {a, b, conflict} = await setlistConflict();
  const writes = writesOf(a);
  const state = await runOn(b, a, true, {conflict, choice: 'local'});
  assert.deepEqual(writes, [{path: uploadedPath, rev: conflict.rev}]);
  const file = JSON.parse((await a.files.read(uploadedPath)).text);
  assert.equal(file.name, 'Fra B');
  assert.deepEqual(state.conflicts, []);
  assert.deepEqual(records(state).sl.base, conflict.local);
  assert.equal(records(state).sl.base.name, 'Fra B');
  assert.equal(state.pending, false);
  await a.run(true);
  assert.equal(a.data.setlists[0].name, 'Fra B');
});

test('#134 2: Dropbox gives B the version in Dropbox, and the file is left as it is', async () => {
  const {a, b, conflict} = await setlistConflict();
  const before = await a.files.read(uploadedPath),
    writes = writesOf(a);
  const state = await runOn(b, a, true, {conflict, choice: 'dropbox'});
  assert.equal(b.data.setlists[0].name, 'Fra A');
  assert.deepEqual(writes, []);
  assert.equal((await a.files.read(uploadedPath)).rev, before.rev);
  assert.equal(before.rev, conflict.rev);
  assert.deepEqual(state.conflicts, []);
  assert.equal(state.pending, false);
});

for (const changed of ['Dropbox', 'here'])
  for (const choice of ['local', 'dropbox'])
    test(`#134 3: ${choice} applies only to the versions the dialog showed; changed again ${changed}, nothing is overwritten`, async () => {
      const {a, b, conflict} = await setlistConflict();
      if (changed === 'Dropbox') {
        a.change(d => (d.setlists[0].name = 'Igjen fra A'));
        await a.run(false);
      } else b.change(d => (d.setlists[0].name = 'Igjen fra B'));
      const remote = await a.files.read(uploadedPath),
        local = structuredClone(b.data.setlists),
        writes = writesOf(a);
      const state = await runOn(b, a, true, {conflict, choice});
      assert.deepEqual(writes, []);
      assert.equal((await a.files.read(uploadedPath)).rev, remote.rev);
      assert.deepEqual(b.data.setlists, local);
      assert.equal(state.decisions['sl:setlist'], undefined);
      assert.deepEqual(Object.keys(state.decisions), []);
      assert.equal(state.pending, true);
      await assertOneSetlistConflict(state, b, a);
      assert.notDeepEqual(state.conflicts[0], conflict);
    });

for (const choice of ['local', 'dropbox'])
  test(`#134 4: ${choice} is stored before anything is written, and the next run carries it out once`, async () => {
    const {a, b, conflict} = await setlistConflict();
    const writes = writesOf(a);
    // The run stops after the choice is stored: at the write, or at the read of the file to fetch.
    const method = choice === 'local' ? 'write' : 'read',
      original = a.files[method];
    a.files[method] = async (path, ...rest) => {
      if (String(path).endsWith('.setlist') || path === conflict.rev || path === records(b.data.state).sl.fileId) {
        a.files[method] = original;
        // The app stops: a failure that stops the run, as a lost connection does.
        throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'avbrutt');
      }
      return original(path, ...rest);
    };
    await assert.rejects(runOn(b, a, true, {conflict, choice}), /avbrutt/);
    assert.equal(a.files[method], original);
    assert.deepEqual(b.data.state.decisions['sl:setlist'], {conflict, choice});
    assert.deepEqual(writes, []);
    const state = await runOn(b, a, false);
    const expected = choice === 'local' ? 'Fra B' : 'Fra A';
    assert.equal(b.data.setlists[0].name, expected);
    assert.equal(JSON.parse((await a.files.read(uploadedPath)).text).name, expected);
    assert.deepEqual(writes, choice === 'local' ? [{path: uploadedPath, rev: conflict.rev}] : []);
    assert.deepEqual(state.conflicts, []);
    assert.deepEqual(state.decisions, {});
    assert.equal(state.pending, false);
    await runOn(b, a, false);
    assert.deepEqual(writes.length, choice === 'local' ? 1 : 0);
  });

test('#134 5: without an answer both versions stand and the post stays; other setlists and songs are synced', async () => {
  const {a, b, conflict} = await setlistConflict();
  a.change(d => d.setlists.push(setlist('to', 'To'), setlist('tre', 'Tre')));
  await a.run(false);
  await runOn(b, a);
  assert.deepEqual(b.data.setlists.map(x => x.name).sort(), ['Fra B', 'To', 'Tre']);
  const remote = await a.files.read(uploadedPath);
  // In the same run: a setlist and a song changed here, and another setlist changed on A.
  b.change(d => {
    d.setlists.find(x => x.id === 'to').name = 'To fra B';
    d.songs[0].original = '{t: En sang}\n[C]Fra B';
  });
  a.change(d => (d.setlists.find(x => x.id === 'tre').name = 'Tre fra A'));
  await a.run(false);
  for (let i = 0; i < 2; i++) {
    const state = await runOn(b, a);
    assert.equal(b.data.setlists.find(x => x.id === 'sl').name, 'Fra B');
    assert.equal((await a.files.read(uploadedPath)).rev, remote.rev);
    assert.deepEqual(state.conflicts, [conflict]);
    assert.equal(state.pending, true);
  }
  assert.equal(JSON.parse((await a.files.read('/Songbooks/Standard/Private/To.setlist')).text).name, 'To fra B');
  const songPath = a.data.state.manifest.songs.one.path;
  assert.equal((await a.files.read(songPath)).text, '{t: En sang}\n[C]Fra B');
  assert.equal(b.data.setlists.find(x => x.id === 'tre').name, 'Tre fra A');
});

for (const choice of ['local', 'dropbox'])
  test(`#134 6: a conflict from the first connection is settled with ${choice} as any other`, async () => {
    const {a, b} = await twoDevices();
    b.change(d => d.setlists.push({...setlist(), name: 'Lokal', items: []}));
    let state = await runOn(b, a);
    assert.equal(records(state).sl.base, undefined);
    const [conflict] = structuredClone(state.conflicts),
      before = await a.files.read(uploadedPath),
      writes = writesOf(a);
    assert.equal(conflict.kind, 'setlist');
    state = await runOn(b, a, true, {conflict, choice});
    const file = await a.files.read(uploadedPath);
    if (choice === 'local') {
      assert.deepEqual(writes, [{path: uploadedPath, rev: conflict.rev}]);
      assert.equal(JSON.parse(file.text).name, 'Lokal');
      assert.deepEqual(records(state).sl.base, conflict.local);
    } else {
      assert.deepEqual(writes, []);
      assert.equal(file.rev, before.rev);
      assert.equal(b.data.setlists[0].name, 'Øving');
      assert.equal(b.data.setlists[0].items.length, 3);
    }
    assert.deepEqual(state.conflicts, []);
    assert.deepEqual(state.decisions, {});
    assert.equal(state.pending, false);
    await a.run(true);
    assert.equal(a.data.setlists[0].name, choice === 'local' ? 'Lokal' : 'Øving');
  });

/** B answers Lokal versjon, and the run stops at the write: the choice is stored, nothing is written. */
async function interruptedChoice() {
  const {a, b, conflict} = await setlistConflict();
  const write = a.files.write;
  a.files.write = async (path, ...rest) => {
    if (path.endsWith('.setlist')) {
      a.files.write = write;
      // #177: an interruption stops the run, as a lost connection does for songs.
      throw new SyncFailure({code: failureCodes.network, stage: 'test'}, 'avbrutt');
    }
    return write(path, ...rest);
  };
  await assert.rejects(runOn(b, a, true, {conflict, choice: 'local'}), /avbrutt/);
  assert.ok(b.data.state.decisions['sl:setlist']);
  return {a, b, conflict};
}

for (const where of ['B', 'A'])
  test(`#134 funn 1: a stored choice goes when the setlist is deleted on ${where} before it is carried out`, async () => {
    const {a, b} = await interruptedChoice();
    if (where === 'B') deleteSetlist(b);
    else {
      await a.run(true);
      deleteSetlist(a);
      await a.run(false);
    }
    const state = await runOn(b, a);
    assert.deepEqual(b.data.setlists, []);
    assert.deepEqual(state.conflicts, []);
    assert.deepEqual(state.decisions, {});
    // The next automatic run rests: no call to Dropbox.
    a.calls.length = 0;
    await runOn(b, a, false);
    assert.deepEqual(a.calls, []);
  });

for (const choice of ['local', 'dropbox'])
  test(`#134 funn 2: ${choice} survives the app stopping at the write or read, without the failure handling saving`, async () => {
    const {a, b, conflict} = await setlistConflict();
    // The app stops: only what was saved before the call to Dropbox is left.
    let stored;
    const method = choice === 'local' ? 'write' : 'read',
      original = a.files[method];
    a.files[method] = async (path, ...rest) => {
      if (String(path).endsWith('.setlist') || path === records(b.data.state).sl.fileId) {
        a.files[method] = original;
        stored = structuredClone(b.data);
        throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'stoppet');
      }
      return original(path, ...rest);
    };
    await assert.rejects(runOn(b, a, true, {conflict, choice}), /stoppet/);
    b.data = stored;
    assert.deepEqual(b.data.state.decisions['sl:setlist'], {conflict, choice});
    const state = await runOn(b, a, false);
    const expected = choice === 'local' ? 'Fra B' : 'Fra A';
    assert.equal(b.data.setlists[0].name, expected);
    assert.equal(JSON.parse((await a.files.read(uploadedPath)).text).name, expected);
    assert.deepEqual(state.conflicts, []);
    assert.deepEqual(state.decisions, {});
  });

test('#134 funn 3: the answer for one setlist leaves another setlist in conflict alone', async () => {
  const {a, b} = await twoDevices();
  a.change(d => d.setlists.push(setlist('to', 'To')));
  await a.run(false);
  await runOn(b, a);
  a.change(d => d.setlists.forEach(x => (x.name = `${x.name} fra A`)));
  await a.run(false);
  b.change(d => d.setlists.forEach(x => (x.name = `${x.name} fra B`)));
  let state = await runOn(b, a);
  assert.deepEqual(state.conflicts.map(c => c.setlistId).sort(), ['sl', 'to']);
  const conflict = structuredClone(state.conflicts.find(c => c.setlistId === 'sl')),
    other = structuredClone(state.conflicts.find(c => c.setlistId === 'to')),
    otherFile = await a.files.read('/Songbooks/Standard/Private/To.setlist');
  state = await runOn(b, a, true, {conflict, choice: 'dropbox'});
  assert.equal(b.data.setlists.find(x => x.id === 'sl').name, 'Øving fra A');
  assert.equal(b.data.setlists.find(x => x.id === 'to').name, 'To fra B');
  assert.equal((await a.files.read('/Songbooks/Standard/Private/To.setlist')).rev, otherFile.rev);
  assert.deepEqual(state.conflicts, [other]);
  assert.deepEqual(state.decisions, {});
});

test("#134 funn 4: the answer for one setlist is not stored under another setlist whose file can't be read", async () => {
  const {a, b} = await twoDevices();
  a.change(d => d.setlists.push(setlist('to', 'To')));
  await a.run(false);
  await runOn(b, a);
  a.change(d => d.setlists.forEach(x => (x.name = `${x.name} fra A`)));
  await a.run(false);
  b.change(d => d.setlists.forEach(x => (x.name = `${x.name} fra B`)));
  let state = await runOn(b, a);
  assert.deepEqual(state.conflicts.map(c => c.setlistId).sort(), ['sl', 'to']);
  const conflict = structuredClone(state.conflicts.find(c => c.setlistId === 'sl'));
  // The other setlist's file in Dropbox is no longer a setlist.
  const otherPath = '/Songbooks/Standard/Private/To.setlist',
    otherFile = await a.files.read(otherPath);
  await a.files.write(otherPath, 'ikke json', otherFile.rev);
  state = await runOn(b, a, true, {conflict, choice: 'dropbox'});
  assert.equal(b.data.setlists.find(x => x.id === 'sl').name, 'Øving fra A');
  assert.deepEqual(state.decisions, {});
});

// Tester for kode den samlede kontrollen i #152 fant uten test.
/** Writes the library in Dropbox changed by `change`, as another device would. */
async function rewriteLibrary(f, change) {
  const file = await f.files.read('/.app/library.json'),
    value = JSON.parse(file.text);
  change(value);
  await f.files.write('/.app/library.json', JSON.stringify(value), file.rev);
}
/** A device with the setlist uploaded and its link confirmed, and a library that links the file to another ID. */
async function linkedToOther() {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  await f.run(false);
  await rewriteLibrary(f, value => (value.setlists = {other: {...value.setlists.sl, id: 'other'}}));
  return f;
}

test('#167: a deleted setlist whose file the library links to another ID gets no deletion mark, and the file stays', async () => {
  const f = await linkedToOther(),
    file = named(f, 'Øving');
  deleteSetlist(f);
  const state = await f.run(false);
  const value = await library(f);
  assert.equal(value.deletedSetlists, undefined);
  assert.equal(value.setlists.other.fileId, file.id);
  assert.equal(named(f, 'Øving').path, uploadedPath);
  assert.equal(records(state)?.sl, undefined);
});

test('#172 10: a deleted setlist whose reserved path holds a file outside a Private folder gets no deletion mark, and the file stays', async () => {
  const f = await connected();
  const path = '/Songbooks/Standard/Originals/Gammel.setlist',
    file = await f.files.write(path, JSON.stringify({version: 1, ...setlist(), songbookId: undefined}), null);
  f.change(d => {
    storeRecords(d.state, {sl: {path}});
    rememberDeleted(d.journal, 'setlists', 'sl');
  });
  const state = await f.run(false);
  assert.equal((await library(f)).deletedSetlists, undefined);
  assert.equal(f.entries.get(path.toLowerCase())?.id, file.id);
  assert.equal(records(state)?.sl, undefined);
});

test('#172 10: a setlist with a link in the library and no file here gets no new file on an automatic run, also with another name here', async () => {
  const {a, b} = await twoDevices();
  b.change(d => d.setlists.push({...setlist(), name: 'Lokal', items: []}));
  for (let i = 0; i < 2; i++) {
    const state = await syncOn(b, a, false);
    assert.equal(state.pending, true);
    assert.equal(records(state)?.sl?.fileId, undefined);
  }
  assert.deepEqual(
    setlistFiles(a).map(entry => entry.path),
    [uploadedPath],
  );
});

test('#166 4: a setlist whose ID the library has confirmed keeps it when the library links its file to another ID', async () => {
  const f = await linkedToOther();
  await f.run(true);
  assert.deepEqual(
    f.data.setlists.map(x => x.id),
    ['sl'],
  );
  assert.deepEqual(Object.keys(records(f.data.state)), ['sl']);
});

test('#166 4: a copy of a file whose link was never written, in a songbook folder renamed by hand, is a setlist of its own', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  // The run stops before the library with the link is written.
  const write = f.files.write;
  f.files.write = async (path, ...rest) => {
    if (path === '/.app/library.json' && records(f.data.state)?.sl?.fileId) throw lost();
    return write(path, ...rest);
  };
  await assert.rejects(f.run(false));
  f.files.write = write;
  const original = named(f, 'Øving');
  assert.equal(records(f.data.state).sl.fileId, original.id);
  assert.equal((await library(f)).setlists, undefined);
  await f.files.move('/Songbooks/Standard', '/Songbooks/Std2');
  const copy = await f.files.write('/Songbooks/Std2/Private/Kopi.setlist', original.text, null);
  const state = await settle(f);
  assert.equal(records(state).sl.fileId, original.id);
  const other = f.data.setlists.find(x => x.id !== 'sl');
  assert.equal(records(state)[other?.id]?.fileId, copy.id);
});

test('#125: after a lost answer to the first upload, Synkroniser takes the file as the base, and a local change is uploaded without a conflict', async () => {
  const f = await connected();
  loseFirstUpload(f);
  f.change(d => d.setlists.push(setlist()));
  await assert.rejects(f.run(false));
  f.change(d => (d.setlists[0].items = []));
  const state = await f.run(true);
  assert.deepEqual(state.conflicts, []);
  assert.equal(state.pending, false);
  assert.deepEqual(
    setlistFiles(f).map(entry => entry.path),
    [uploadedPath],
  );
  assert.deepEqual(JSON.parse((await f.files.read(uploadedPath)).text).items, []);
});

test('#172 4: Synkroniser does not move a setlist to a deleted songbook its link points to, nor a setlist moved to another songbook here', async () => {
  // #176: the book follows the link in the storage the songs use, so this is shown through a run on B.
  const path = '/Songbooks/Alfa/Private/Øving.setlist';
  for (const [name, deleted] of [
    ['a link to a deleted songbook', true],
    ['a setlist moved to another songbook here', false],
  ]) {
    const {a, b} = await bandDevices({gamma: true});
    if (deleted) {
      // The file is moved by hand to Alfa: the link points to Alfa.
      await a.files.move(uploadedPath.replace('Standard', 'Band'), path);
      await settle(a);
      assert.equal((await library(a)).setlists.sl.songbookId, 'alfa', name);
      // A deletes Alfa without a target: the setlist waits for the answer on A, and the link stays.
      a.change(d => {
        d.songbooks = d.songbooks.filter(book => book.id !== 'alfa');
        d.journal.deletedBooks.alfa = {id: 'alfa', name: 'Alfa', deleted: true};
      });
      await settle(a);
      const value = await library(a);
      assert.ok(value.books.alfa.deleted && value.setlists.sl.songbookId === 'alfa', name);
    } else b.change(d => (d.setlists.find(x => x.id === 'sl').songbookId = 'b-gamma'));
    const before = structuredClone(b.data.setlists.find(x => x.id === 'sl')),
      record = structuredClone(records(b.data.state).sl),
      saved = [],
      commit = b.storage.commit;
    b.storage.commit = async (...args) => {
      saved.push(...(args[2]?.setlists ?? []).filter(x => x.id === 'sl'));
      return commit(...args);
    };
    const state = await settle(b, a);
    b.storage.commit = commit;
    // The file of a link to a deleted songbook stays where it is, and the record with it, and nothing is
    // saved. A setlist moved here gets its file moved and the record follows (#178), and Synkroniser
    // saves it unchanged after the upload, as a song.
    if (deleted) {
      assert.deepEqual(saved, [], name);
      assert.deepEqual(records(state).sl, record, name);
    } else
      assert.deepEqual(
        saved,
        saved.map(() => before),
        name,
      );
    assert.deepEqual(
      b.data.setlists.find(x => x.id === 'sl'),
      before,
      name,
    );
  }
});

// Setlistenes motstykke til «feedback: book deletion with transfer resumes from the confirmed song-link
// basis before first manifest»: filen enheten har skrevet, er del av flettegrunnlaget (trinn 3), som for sanger.
test('F1 trinn 3: a setlist whose link was never written follows a move and a deletion of its songbook from the file it has', async () => {
  const f = await connected();
  f.change(d => d.setlists.push(setlist()));
  const write = f.files.write;
  let block = true;
  f.files.write = async (path, ...rest) => {
    if (block && path === '/.app/library.json') throw lost();
    return write(path, ...rest);
  };
  await assert.rejects(f.run());
  f.change(d => {
    d.songbooks = [{id: 'other', name: 'Other'}];
    d.songs[0].songbookId = 'other';
    d.setlists[0].songbookId = 'other';
    d.journal.deletedBooks.standard = {id: 'standard', name: 'Standard', deleted: true};
  });
  block = false;
  await settleWith(f);
  const state = await f.run();
  assert.equal(state.pending, false);
  assert.equal((await library(f)).setlists.sl.songbookId, 'other');
  assert.equal(setlistFiles(f).length, 1);
});

// Kontrollen av #176 del 2: setlisten står i sangboken den er flyttet til. Etter #178 flyttes filen dit, og koblingen følger.
test('#172 4: a setlist moved to another songbook here stays there over two Synkroniser runs, and its file and link follow in the first', async () => {
  const {a, b} = await bandDevices({gamma: true});
  b.change(d => (d.setlists.find(x => x.id === 'sl').songbookId = 'b-gamma'));
  const before = structuredClone(b.data.setlists.find(x => x.id === 'sl')),
    link = (await library(a)).setlists.sl;
  for (let i = 0; i < 2; i++) {
    const state = await settle(b, a);
    assert.deepEqual(
      b.data.setlists.find(x => x.id === 'sl'),
      before,
    );
    // #178: as for a song, the file is moved and the link follows it in the same run.
    const path = '/Songbooks/Gamma/Private/Øving.setlist';
    assert.deepEqual((await library(a)).setlists.sl, {...link, songbookId: 'gamma', path});
    assert.equal(setlistFiles(a).find(entry => entry.id === link.fileId).path, path);
    assert.equal(state.pending, false);
  }
});

test('#164: an automatic run does not write back a link this device has not changed; the songbook the file was moved to by hand stays', async () => {
  const {a, b} = await bandDevices();
  const path = '/Songbooks/Alfa/Private/Øving.setlist';
  await a.files.move('/Songbooks/Band/Private/Øving.setlist', path);
  // B has other work, so the automatic run is not skipped.
  b.change(d => d.songs.push(song('two')));
  await settle(b, a, false);
  const link = (await library(a)).setlists.sl;
  assert.deepEqual([link.songbookId, link.path], ['alfa', path]);
});

test('#166: a setlist file with another revision than this device last agreed with makes Synkroniser do a full run, not the shortcut', async () => {
  const {a, b} = await twoDevices();
  await syncOn(b, a);
  a.calls.length = 0;
  await syncOn(b, a);
  // Settled: Synkroniser only lists the changes.
  assert.deepEqual(
    a.calls.map(([call]) => call),
    ['changes'],
  );
  // The record as an earlier version left it, without a new generation here.
  b.data.state.setlistBases.sl.rev = 'older';
  a.calls.length = 0;
  await syncOn(b, a);
  assert.ok(a.calls.some(([call]) => call !== 'changes'));
});

test('#161 funn 1: a song with another local ID on this device follows the first stored target, without failure', async () => {
  const a = fixture();
  a.change(d => d.songbooks.push({id: 'alfa', name: 'Alfa'}, {id: 'band', name: 'Band'}));
  await settle(a);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  await settle(b, a);
  assert.equal(b.data.state.bindings.songs['b-one'], 'one');
  a.change(d => (d.songs[0].songbookId = 'band'));
  await settle(a);
  await settle(b, a);
  assert.equal(b.data.songs[0].songbookId, bookId(b, 'Band'));
  deleteBook(a, 'Standard');
  deleteBook(b, 'Alfa');
  await settle(a);
  for (const manual of [false, true]) {
    const state = await settle(b, a, manual);
    assert.equal(state.failure, undefined);
    assert.equal(b.data.songs.find(x => x.id === 'b-one').songbookId, bookId(b, 'Standard'));
  }
});

test('#161: the library stores the target of a deleted songbook, not what the deletion moved on the device', async () => {
  const {a} = await bandDevices();
  deleteBook(a, 'Standard');
  await settle(a);
  const band = (await libraryOf(a)).books.band;
  assert.equal(band.target, 'standard');
  assert.equal(band.moved, undefined);
});

/** The files in Dropbox outside /.app, with ID and revision, by path. */
const dropboxFiles = f =>
  Object.fromEntries(
    [...f.entries.values()]
      .filter(entry => !entry.folder && !entry.path.startsWith('/.app/'))
      .map(entry => [entry.path, [entry.id, entry.rev]]),
  );

test('#174 4: a device with sync state stored by b5743be runs Synkroniser without failure, and no file in Dropbox is deleted, moved or overwritten', async () => {
  const {a, b} = await twoDevices();
  b.change(d => d.setlists.push({...setlist('egen', 'Egen'), items: []}));
  await syncOn(b, a);
  const sl = await a.files.read(uploadedPath),
    egen = await a.files.read('/Songbooks/Standard/Private/Egen.setlist');
  // The setlist records as b5743be stored them, and a change to sl here not yet uploaded.
  b.change(d => {
    delete d.state.setlistReservations;
    delete d.state.setlistBases;
    delete d.state.bindings.setlists;
    d.state.setlists = {
      sl: {path: sl.path, fileId: sl.id, rev: sl.rev, base: contentOf(setlist())},
      egen: {path: egen.path, fileId: egen.id, rev: egen.rev, base: contentOf({...setlist('egen', 'Egen'), items: []})},
    };
    d.setlists.find(x => x.id === 'sl').name = 'Lokal';
  });
  const before = dropboxFiles(a);
  for (const manual of [true, true, false]) {
    const state = await settle(b, a, manual);
    assert.equal(state.failure, undefined);
  }
  assert.deepEqual(dropboxFiles(a), before);
  assert.deepEqual(b.data.setlists.map(x => [x.id, x.name]).sort(), [
    ['egen', 'Egen'],
    ['sl', 'Lokal'],
  ]);
  // The device has begun again from Dropbox: the setlists have their files.
  assert.equal(b.data.state.setlistReservations?.egen?.fileId, egen.id);
  assert.equal(b.data.state.setlistReservations?.sl?.fileId, sl.id);
});

// #176 5: en koblet setlistefil som ikke kan leses som setliste, hoppes over, som en sang som ikke kan leses.
test('#176 5: a linked setlist file that is not a setlist, or too large to read, is skipped; the setlist and the file stand, no deletion mark, and other content is synced', async () => {
  for (const tooLarge of [false, true]) {
    const f = await connected();
    f.change(d => d.setlists.push(setlist(), setlist('annen', 'Annen')));
    await f.run(false);
    const uploaded = await f.files.read(uploadedPath);
    // Changed in Dropbox, so the file must be read.
    await f.files.write(
      uploadedPath,
      tooLarge ? uploaded.text.replace('Øving', 'Stor') : 'ikke en setliste',
      uploaded.rev,
    );
    if (tooLarge) {
      const read = f.files.read;
      f.files.read = async path => {
        const value = await read(path);
        if (value?.path === uploadedPath) throw new SkippedFile();
        return value;
      };
    }
    const file = structuredClone([...f.entries.values()].find(entry => entry.path === uploadedPath));
    f.change(d => {
      d.setlists.find(x => x.id === 'sl').name = 'Lokalt';
      d.setlists.find(x => x.id === 'annen').name = 'Annen ny';
      d.songs[0].original += '\nNy linje';
    });
    const local = structuredClone(f.data.setlists.find(x => x.id === 'sl'));
    const state = await f.run();
    assert.deepEqual(
      f.data.setlists.find(x => x.id === 'sl'),
      local,
    );
    assert.deepEqual(
      [...f.entries.values()].find(entry => entry.path === uploadedPath),
      file,
    );
    const library = JSON.parse((await f.files.read('/.app/library.json')).text);
    assert.equal(library.deletedSetlists?.sl, undefined);
    assert.equal(library.setlists.sl.fileId, file.id);
    assert.equal(JSON.parse((await f.files.read('/Songbooks/Standard/Private/Annen.setlist')).text).name, 'Annen ny');
    assert.match((await f.files.read(library.songs.one.fileId)).text, /Ny linje/);
    assert.equal(state.pending, true);
  }
});

test('#178 1: a deleted songbook with a song and a setlist moves both files in one move job before the library is written, with as many move jobs and library writes as with the song alone', async () => {
  const deleting = async withSetlist => {
    const a = fixture();
    a.change(d => {
      d.songbooks.push({id: 'alfa', name: 'Alfa'}, {id: 'band', name: 'Band'});
      d.songs[0].songbookId = 'band';
      if (withSetlist) d.setlists.push({...setlist(), songbookId: 'band'});
    });
    await settle(a);
    const files = [...a.entries.values()]
      .filter(entry => !entry.folder && entry.path.startsWith('/Songbooks/Band/Private/'))
      .map(entry => entry.id);
    assert.equal(files.length, withSetlist ? 2 : 1);
    deleteBand(a);
    // Each move job of files is marked in the calls, in the order it is sent.
    const moveBatch = a.files.moveBatch;
    a.files.moveBatch = async (entries, ...rest) => {
      const moved = entries.filter(entry => !entry.folder).map(entry => entry.fileId);
      if (moved.length) a.calls.push(['fileMoves', moved]);
      return moveBatch(entries, ...rest);
    };
    a.calls.length = 0;
    await settle(a);
    const steps = a.calls.filter(
      ([name, path]) => name === 'fileMoves' || (name === 'write' && path === '/.app/library.json'),
    );
    const jobs = steps.filter(([name]) => name === 'fileMoves'),
      firstWrite = steps.findIndex(([name]) => name === 'write'),
      together = steps.findIndex(([name, moved]) => name === 'fileMoves' && files.every(id => moved.includes(id)));
    assert.ok(together >= 0, 'every file of the deleted songbook moves in one job');
    assert.ok(firstWrite < 0 || together < firstWrite, 'the files move before the library is written');
    const placed = new Map([...a.entries.values()].map(entry => [entry.id, entry.path]));
    assert.ok(files.every(id => placed.get(id)?.startsWith('/Songbooks/Standard/Private/')));
    return {jobs: jobs.length, writes: steps.length - jobs.length};
  };
  const both = await deleting(true),
    song = await deleting(false);
  assert.deepEqual(both, song);
});

test('#178 25: the receipt of a setlist move is kept until the library confirms the link, and then goes, as for a song', async () => {
  const {a} = await bandDevices({songInBand: false});
  let receipt;
  const commit = a.storage.commit;
  a.storage.commit = async (...args) => {
    receipt ??= structuredClone(args[1].movedSetlists?.sl);
    return commit(...args);
  };
  deleteBand(a);
  const state = await settle(a);
  assert.equal(state.pending, false);
  // The move gave a receipt with the new path, and the library confirming the link removed it.
  assert.equal(receipt?.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(receipt.songbookId, 'standard');
  assert.equal(state.movedSetlists?.sl, undefined);
  assert.equal((await library(a)).setlists.sl.path, receipt.path);
});

/**
 * #178 8: a file of a deleted songbook is moved, and the library write fails. The move is not confirmed
 * by the library, so the device keeps the lock after the failed run, for a setlist as for a song.
 */
for (const field of ['songs', 'setlists'])
  test(`#178 8: the lock is kept after a failed run while the move of a ${field === 'songs' ? 'song' : 'setlist'} file is not confirmed by the library`, async () => {
    const {a} = await bandDevices({songInBand: field === 'songs', ownSetlist: field === 'setlists'});
    const id = field === 'songs' ? 'one' : 'sl',
      moved = field === 'songs' ? 'movedSongs' : 'movedSetlists';
    deleteBand(a);
    const write = a.files.write;
    a.files.write = async (path, ...rest) => {
      if (path === '/.app/library.json') throw lost();
      return write(path, ...rest);
    };
    await assert.rejects(syncOn(a, a));
    a.files.write = write;
    assert.ok(a.data.state[moved]?.[id], 'the move has a receipt the library has not confirmed');
    assert.ok(JSON.parse(a.entries.get('/.app/mutation.json').text).owner);
    // The next run confirms the move and releases the lock.
    const state = await settle(a);
    assert.equal(state[moved]?.[id], undefined);
    assert.equal(JSON.parse(a.entries.get('/.app/mutation.json').text).owner, null);
    assert.equal(state.pending, false);
  });

/**
 * #179 7: a file is moved by hand from Private to a folder in Private, and a new file with the same name
 * is put where it was. The link still has the old path, so the new file lies at a published link's path:
 * discover asks the set of published items of the file's own kind, and the new file is not taken in.
 */
for (const field of ['songs', 'setlists'])
  test(`#179 7: a new ${field === 'songs' ? 'song' : 'setlist'} file at the path of a published link of its kind is not taken in as a new item`, async () => {
    const f = await connected();
    const id = field === 'songs' ? 'one' : 'sl';
    if (field === 'setlists') {
      f.change(d => d.setlists.push(setlist()));
      await f.run(true);
    }
    const old = await f.files.read((await library(f))[field][id].fileId);
    const name = old.path.split('/').at(-1);
    await f.files.move(old.path, old.path.replace(`/Private/${name}`, `/Private/Gammel/${name}`));
    const added = await f.files.write(old.path, old.text, null);
    await f.run(true);
    assert.deepEqual(
      f.data[field].map(item => item.id),
      [id],
    );
    const value = await library(f);
    assert.deepEqual(Object.keys(value[field]), [id]);
    assert.ok(!Object.values(value[field]).some(link => link.fileId === added.id));
  });

// #177: en setlistefil beholder ID-en i filen når den er ledig blant setlistene, så en sang og en
// setliste kan ha samme sky-ID. Opplastingen skiller dem på filtypen.
/** A new song and a new setlist with the same ID. */
function sameIdItems(f, id) {
  f.change(d => {
    if (!d.songs.some(x => x.id === id)) {
      d.songs.push(song(id));
      d.personal.push({songId: id, version: 3, chorus: {}});
    }
    d.setlists.push({...setlist(id), items: [{id: 'i2', type: 'pause', minutes: 15}]});
  });
}
/** The song file and the setlist file the library links for the ID, read by their file IDs. */
async function linkedFiles(f, id) {
  const value = await library(f),
    byId = fileId => [...f.entries.values()].find(entry => entry.id === fileId);
  assert.ok(value.songs[id]?.fileId, 'the library links the song');
  assert.ok(value.setlists?.[id]?.fileId, 'the library links the setlist');
  const songFile = byId(value.songs[id].fileId),
    setlistFile = byId(value.setlists[id].fileId);
  assert.ok(songFile.path.endsWith('.cho'));
  assert.ok(setlistFile.path.endsWith('.setlist'));
  assert.equal(songFile.path, value.songs[id].path);
  assert.equal(setlistFile.path, value.setlists[id].path);
  return {songFile, setlistFile};
}

test('#177 9: a new song and a new setlist with the same ID are both uploaded, linked and finished in one Synkroniser', async () => {
  const f = fixture();
  sameIdItems(f, 'one');
  const state = await retried(() => f.run());
  assert.equal(state.failure, undefined);
  const {songFile, setlistFile} = await linkedFiles(f, 'one');
  assert.match(songFile.text, /Hei/);
  assert.equal(JSON.parse(setlistFile.text).id, 'one');
  assert.equal(setlistFile.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(setlistFiles(f).length, 1);
  assert.deepEqual(staged(f), []);
  assert.deepEqual(state.uploads ?? {}, {});
  assert.equal(state.pending, false);
});

test('#177 9: a song and a setlist with the same ID, both changed, each update their own file in one automatic run', async () => {
  const f = await connected();
  sameIdItems(f, 'one');
  await retried(() => f.run(false));
  const before = await linkedFiles(f, 'one');
  f.change(d => {
    d.songs[0].original += '\nNy linje';
    d.setlists[0].name = 'Nytt navn';
  });
  const state = await retried(() => f.run(false));
  assert.equal(state.failure, undefined);
  const after = await linkedFiles(f, 'one');
  assert.equal(after.songFile.id, before.songFile.id);
  assert.equal(after.setlistFile.id, before.setlistFile.id);
  assert.match(after.songFile.text, /Ny linje/);
  assert.equal(JSON.parse(after.setlistFile.text).name, 'Nytt navn');
  assert.equal(after.setlistFile.path, '/Songbooks/Standard/Private/Øving.setlist');
  assert.equal(setlistFiles(f).length, 1);
  assert.equal(state.pending, false);
});

for (const [when, interrupt] of [
  ['after the write to the staging folder, before the placement is planned', stopBeforePlacing],
  ['when the placement is sent and not performed', stopPlacing],
  ['where the answer to the write to the staging folder is lost', loseStagingAnswer],
])
  test(`#177 9: a first upload of a song and a setlist with the same ID, interrupted ${when}, is finished for both by the next run`, async () => {
    const f = await connected();
    sameIdItems(f, 'two');
    interrupt(f);
    await f.run(false).catch(() => {});
    assert.equal(staged(f).length, 2);
    const state = await retried(() => f.run(false));
    assert.equal(state.failure, undefined);
    const {songFile, setlistFile} = await linkedFiles(f, 'two');
    assert.match(songFile.text, /Hei/);
    assert.equal(JSON.parse(setlistFile.text).id, 'two');
    assert.equal(setlistFiles(f).length, 1);
    assert.deepEqual(staged(f), []);
    assert.deepEqual(state.uploads ?? {}, {});
    assert.equal(state.pending, false);
  });

// Koden på grenen før #177 9 lagret setlistens opplastingsjobb under sangenes nøkkel `content:<id>`.
/** Stores the setlist's upload jobs under the keys the code before #177 9 gave them. */
function storeUnkindedKeys(f) {
  f.change(d => {
    const rename = key => key.replace(/^setlist:/, '');
    d.state.uploads = Object.fromEntries(
      Object.entries(d.state.uploads ?? {}).map(([key, job]) => [rename(key), {...job, key: rename(key)}]),
    );
    for (const entry of d.state.placement?.entries ?? []) entry.key = rename(entry.key);
  });
}
for (const [when, interrupt] of [
  ['after the write to the staging folder, before the placement is planned', stopBeforePlacing],
  ['where the answer to the write to the staging folder is lost', loseStagingAnswer],
])
  test(`#177 9: a first upload of a setlist interrupted ${when}, stored under the key a song has, is finished by the next run, also with a new song with the same ID`, async () => {
    const f = await connected();
    f.change(d => d.setlists.push({...setlist('two'), items: [{id: 'i2', type: 'pause', minutes: 15}]}));
    interrupt(f);
    await f.run(false).catch(() => {});
    assert.equal(staged(f).length, 1);
    storeUnkindedKeys(f);
    assert.ok(f.data.state.uploads['content:two']);
    f.change(d => {
      d.songs.push(song('two'));
      d.personal.push({songId: 'two', version: 3, chorus: {}});
    });
    const state = await retried(() => f.run(false));
    assert.equal(state.failure, undefined);
    const {songFile, setlistFile} = await linkedFiles(f, 'two');
    assert.match(songFile.text, /Hei/);
    assert.equal(setlistFile.path, '/Songbooks/Standard/Private/Øving.setlist');
    assert.equal(setlistFiles(f).length, 1);
    assert.deepEqual(staged(f), []);
    assert.deepEqual(state.uploads ?? {}, {});
    assert.equal(state.pending, false);
  });

test('#177 9: a song that cannot be uploaded does not hold back the setlist with the same ID: the setlist file is updated in the same run', async () => {
  const f = await connected();
  sameIdItems(f, 'one');
  await retried(() => f.run(false));
  const before = await linkedFiles(f, 'one');
  f.change(d => {
    d.songs[0].original = '{t: En sang}\n' + 'x'.repeat(10_000_001);
    d.setlists[0].name = 'Nytt navn';
  });
  const state = await retried(() => f.run(false));
  const after = await linkedFiles(f, 'one');
  assert.equal(JSON.parse(after.setlistFile.text).name, 'Nytt navn');
  assert.equal(after.songFile.rev, before.songFile.rev);
  assert.equal(records(state).one.base.name, 'Nytt navn');
  assert.equal(state.pending, true);
});

test('#177 9: a setlist deleted during its interrupted first upload discards only its own staged file: the song with the same ID is placed from the file it staged', async () => {
  const f = await connected();
  sameIdItems(f, 'two');
  stopBeforePlacing(f);
  await f.run(false).catch(() => {});
  const songStaged = staged(f).find(entry => entry.text.includes('Hei'));
  assert.ok(songStaged);
  assert.equal(staged(f).length, 2);
  deleteSetlist(f, 'two');
  const state = await retried(() => f.run(false));
  assert.equal(state.failure, undefined);
  const value = await library(f);
  assert.equal(value.songs.two.fileId, songStaged.id);
  assert.equal(value.setlists?.two, undefined);
  assert.equal(setlistFiles(f).length, 0);
  assert.deepEqual(staged(f), []);
  assert.deepEqual(state.uploads ?? {}, {});
  assert.equal(state.pending, false);
});

// #177 11: tilbakeholdte og overhoppede filer føres etter filtype, så en sang og en setliste med samme
// ID holder ikke hverandre tilbake.
for (const held of ['songs', 'setlists'])
  test(`#177 11: a ${held === 'songs' ? 'song' : 'setlist'} file held back does not hold back the ${held === 'songs' ? 'setlist' : 'song'} with the same ID: its change is uploaded in the same run`, async () => {
    const f = await connected();
    sameIdItems(f, 'one');
    await retried(() => f.run(false));
    const before = await linkedFiles(f, 'one');
    const moved = held === 'songs' ? before.songFile : before.setlistFile;
    await f.files.folder('/Songbooks/Standard/Private/sub');
    await f.files.move(moved.path, `/Songbooks/Standard/Private/sub/${moved.path.split('/').pop()}`);
    f.change(d => {
      d.songs[0].original += '\nNy linje';
      d.setlists[0].name = 'Nytt navn';
    });
    const state = await retried(() => f.run(false));
    assert.equal(state.failure, undefined);
    const byId = id => [...f.entries.values()].find(entry => entry.id === id);
    const songFile = byId(before.songFile.id),
      setlistFile = byId(before.setlistFile.id);
    if (held === 'songs') {
      assert.equal(JSON.parse(setlistFile.text).name, 'Nytt navn');
      assert.equal(songFile.rev, before.songFile.rev);
    } else {
      assert.match(songFile.text, /Ny linje/);
      assert.equal(setlistFile.rev, before.setlistFile.rev);
    }
    assert.equal(state.pending, true);
  });

test('#177 11: a held-back list stored without a file kind, as older code stored it, gives no failure: the song and the setlist with the same ID are both updated', async () => {
  const f = await connected();
  sameIdItems(f, 'one');
  await retried(() => f.run(false));
  const before = await linkedFiles(f, 'one');
  f.change(d => {
    d.state.held = {one: true};
    d.state.skipped = {one: true};
    d.songs[0].original += '\nNy linje';
    d.setlists[0].name = 'Nytt navn';
  });
  const state = await retried(() => f.run(false));
  assert.equal(state.failure, undefined);
  const after = await linkedFiles(f, 'one');
  assert.equal(after.songFile.id, before.songFile.id);
  assert.equal(after.setlistFile.id, before.setlistFile.id);
  assert.match(after.songFile.text, /Ny linje/);
  assert.equal(JSON.parse(after.setlistFile.text).name, 'Nytt navn');
  assert.equal(state.pending, false);
});

/** The staged file of the unfinished first upload of the song or the setlist, by its content. */
const stagedOf = (f, field) => staged(f).find(entry => entry.text.startsWith('{"version"') === (field === 'setlists'));
/** The setlist is placed from the file it staged, once, and nothing is left in the staging folder. */
async function assertSetlistPlacedFrom(cloud, stagedSetlist, id) {
  const value = await library(cloud);
  assert.equal(value.setlists?.[id]?.fileId, stagedSetlist.id);
  assert.equal(setlistFiles(cloud).length, 1);
  assert.equal(JSON.parse(setlistFiles(cloud)[0].text).id, id);
  assert.deepEqual(staged(cloud), []);
}

test('#177 11: a new song another device linked first, with the setlist with the same ID interrupted in its first upload, keeps only its own upload: the setlist is placed from the file it staged', async () => {
  const a = fixture();
  await settle(a);
  const b = fixture();
  b.change(d => {
    d.songs = [song('b-one')];
    d.personal = [{songId: 'b-one', version: 3, chorus: {}, capo: 2}];
  });
  await settle(b, a);
  // B uploads a new song, and the run stops before the library with its link is written.
  b.change(d => {
    d.songs.push({...song('mine'), origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'}});
    d.personal.push({songId: 'mine', version: 3, chorus: {}});
  });
  const write = a.files.write;
  a.files.write = async (path, ...rest) => {
    if (path === '/.app/library.json') throw lost();
    return write(path, ...rest);
  };
  await assert.rejects(syncOn(b, a, false));
  // B's new setlist with the same ID stops after the write to the staging folder, still without the library.
  b.change(d => d.setlists.push({...setlist('mine'), items: [{id: 'i2', type: 'pause', minutes: 15}]}));
  stopBeforePlacing(a);
  await syncOn(b, a, false).catch(() => {});
  a.files.write = write;
  const stagedSetlist = stagedOf(a, 'setlists');
  assert.ok(stagedSetlist);
  // Another device links the song file first, with an ID of its own.
  const path = '/Songbooks/Standard/Private/min.cho',
    file = await a.files.read(path),
    current = await a.files.read('/.app/library.json'),
    value = JSON.parse(current.text);
  value.songs.theirs = {
    id: 'theirs',
    songbookId: 'standard',
    origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'},
    path,
    fileId: file.id,
  };
  const personal = JSON.parse((await a.files.read('/.app/songs/mine.json')).text);
  await a.files.write(
    '/.app/songs/theirs.json',
    JSON.stringify({...personal, songId: 'theirs', data: {...personal.data, songId: 'theirs'}}),
    null,
  );
  await a.files.write('/.app/library.json', JSON.stringify(value), current.rev);
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  await assertSetlistPlacedFrom(a, stagedSetlist, 'mine');
});

test("#177 11: a first join that links a new song to another device's file keeps the first upload of the setlist with the same ID: the setlist is placed from the file it staged", async () => {
  const a = fixture();
  a.change(d => {
    d.songs = [];
    d.personal = [];
  });
  await settle(a);
  const b = fixture();
  b.change(d => {
    d.songs = [{...song('mine'), origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'}}];
    d.personal = [{songId: 'mine', version: 3, chorus: {}}];
    d.setlists = [{...setlist('mine'), items: [{id: 'i2', type: 'pause', minutes: 15}]}];
  });
  // B's first Synkroniser stops after the write to the staging folder.
  stopBeforePlacing(a);
  await syncOn(b, a).catch(() => {});
  const stagedSetlist = stagedOf(a, 'setlists');
  assert.ok(stagedSetlist);
  assert.ok(stagedOf(a, 'songs'));
  // Another device uploads a song with the same imported file name first.
  a.change(d => {
    d.songs = [{...song('theirs'), origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'}}];
    d.personal = [{songId: 'theirs', version: 3, chorus: {}}];
  });
  await settle(a);
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  assert.equal(b.data.state.bindings?.songs?.mine, 'theirs');
  await assertSetlistPlacedFrom(a, stagedSetlist, 'mine');
  assert.equal(state.pending, false);
});

test('#177 11: a setlist another device has deleted during its interrupted first upload here discards only its own staged file: the song with the same ID is placed from the file it staged', async () => {
  const f = await connected();
  sameIdItems(f, 'two');
  stopBeforePlacing(f);
  await f.run(false).catch(() => {});
  const songStaged = stagedOf(f, 'songs');
  assert.ok(songStaged);
  assert.ok(stagedOf(f, 'setlists'));
  const current = await f.files.read('/.app/library.json');
  const value = {...JSON.parse(current.text), deletedSetlists: {two: {id: 'two'}}};
  await f.files.write('/.app/library.json', JSON.stringify(value), current.rev);
  const state = await retried(() => f.run(false));
  assert.equal(state.failure, undefined);
  assert.equal((await library(f)).songs.two.fileId, songStaged.id);
  assert.equal(setlistFiles(f).length, 0);
  assert.deepEqual(staged(f), []);
  assert.deepEqual(state.uploads ?? {}, {});
});

test('#177 11: a setlist whose update was sent and not confirmed does not hold back the publication of the song with the same ID', async () => {
  const f = await connected();
  sameIdItems(f, 'one');
  f.change(d => {
    d.songs.push({...song('other'), origin: {kind: 'local', filename: 'annen.txt', importedAt: '2026-01-01'}});
    d.personal.push({songId: 'other', version: 3, chorus: {}});
  });
  await retried(() => f.run(false));
  // The setlist and another song are updated together, and the answer is not handled.
  f.change(d => {
    d.setlists[0].name = 'Nytt navn';
    d.songs.find(x => x.id === 'other').original += '\nNy linje';
  });
  const commitBatch = f.files.commitBatch;
  f.files.commitBatch = async (...args) => {
    f.files.commitBatch = commitBatch;
    await commitBatch(...args);
    throw new Error('stopped');
  };
  await f.run(false).catch(() => {});
  assert.ok(
    Object.values(f.data.state.uploads ?? {}).some(
      job => job.field === 'setlists' && job.songId === 'one' && job.status === 'committing',
    ),
  );
  const engine = syncEngine(f.storage, f.files, 'account', {valid: () => true, changed() {}});
  const result = await engine.executePublication([{id: 'one', published: true}]);
  assert.deepEqual(result.completed, ['one'], result.message);
  const value = await library(f);
  assert.match(value.songs.one.path, /^\/Songbooks\/Standard\/Shared\//);
});

test('#177 11: a song waiting for the choice for its deleted songbook keeps the first upload of the setlist with the same ID in another songbook: the setlist is placed from the file it staged', async () => {
  const f = await connected();
  f.change(d => d.songbooks.push({id: 'band', name: 'Band'}));
  await retried(() => f.run());
  f.change(d => {
    d.songs.push(song('two', 'band'));
    d.personal.push({songId: 'two', version: 3, chorus: {}});
    d.setlists.push({...setlist('two'), items: [{id: 'i2', type: 'pause', minutes: 15}]});
  });
  stopBeforePlacing(f);
  await f.run(false).catch(() => {});
  const stagedSetlist = stagedOf(f, 'setlists');
  assert.ok(stagedSetlist);
  assert.ok(stagedOf(f, 'songs'));
  // Another device deletes Band without a target: the song waits for the user's choice.
  const current = await f.files.read('/.app/library.json'),
    value = JSON.parse(current.text);
  value.books.band = {...value.books.band, deleted: true};
  await f.files.write('/.app/library.json', JSON.stringify(value), current.rev);
  const state = await retried(() => f.run());
  assert.equal(state.failure, undefined);
  assert.ok(state.conflicts.some(conflict => conflict.kind === 'deleted-book'));
  await assertSetlistPlacedFrom(f, stagedSetlist, 'two');
});
