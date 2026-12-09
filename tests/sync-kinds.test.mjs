import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {RetrySync, SyncFailure, failureCodes} from '../src/core/failure.ts';
import {mergeManifest} from '../src/sync/model.ts';
import {emptyManifest, newSyncState} from '../src/sync/state.ts';
import {syncIdentities} from '../src/sync/identities.ts';
import {emptyJournal} from '../src/core/sync-model.ts';
import {fileKinds} from '../src/sync/kinds.ts';
import {creationQueue} from '../src/sync/creations.ts';
import {trashFiles} from '../src/sync/removals.ts';

const syncOn = (device, cloud, manual = true) =>
  syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(manual);
async function settle(device, cloud = device, manual = true) {
  for (let i = 0; ; i++)
    try {
      return await syncOn(device, cloud, manual);
    } catch (error) {
      if (!(error instanceof RetrySync) || i === 4) throw error;
    }
}
const library = async f => JSON.parse((await f.files.read('/.app/library.json')).text);

// Sangenes motstykke til #174 1: bibliotekets ID for filen vinner, og sangen beholder ID-en på enheten.
test('F1 trinn 4: a song another device linked first, while this device was interrupted, keeps its ID here and uses the linked file', async () => {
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
    if (path === '/.app/library.json')
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost');
    return write(path, ...rest);
  };
  await assert.rejects(syncOn(b, a, false));
  a.files.write = write;
  const path = '/Songbooks/Standard/Private/min.cho',
    file = await a.files.read(path);
  // Another device links the file first, with an ID of its own, and writes its personal file.
  const before = await a.files.read('/.app/library.json'),
    value = JSON.parse(before.text);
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
  await a.files.write('/.app/library.json', JSON.stringify(value), before.rev);
  const state = await settle(b, a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(b.data.songs.map(x => x.id).sort(), ['b-one', 'mine']);
  assert.deepEqual(
    Object.values((await library(a)).songs)
      .filter(link => link.fileId === file.id)
      .map(link => link.id),
    ['theirs'],
  );
  // A change made here afterwards goes to the same file.
  b.change(d => (d.songs.find(x => x.id === 'mine').original += '\nNy linje'));
  const after = await settle(b, a);
  assert.equal(after.failure, undefined);
  assert.match((await a.files.read(path)).text, /Ny linje$/);
  assert.equal([...a.entries.values()].filter(entry => entry.path.endsWith('.cho')).length, 2);
  assert.deepEqual(b.data.songs.map(x => x.id).sort(), ['b-one', 'mine']);
});

// #175 3: setlistefilene oppdages sammen med sangfilene, i samme listing og før planen. Listingen er
// indeksen og mappelistingene; ut over den leses bare den nye setlistefilen, én gang, før sangen hentes.
test('#175 3: a Synkroniser that finds a new song file and a new setlist file lists the folders as often as one that finds only the song file', async () => {
  const run = async withSetlist => {
    const f = fixture();
    await settle(f);
    await f.files.write('/Songbooks/Standard/Private/Ny.cho', '{t: Ny}\n[C]Hei', null);
    const setlist =
      withSetlist &&
      (await f.files.write(
        '/Songbooks/Standard/Private/Ny.setlist',
        JSON.stringify({version: 1, id: 'ny', name: 'Ny', createdAt: 5, items: []}),
        null,
      ));
    f.calls.length = 0;
    const state = await settle(f);
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    assert.equal(f.data.songs.length, 2);
    assert.deepEqual(
      f.data.setlists.map(x => x.id),
      withSetlist ? ['ny'] : [],
    );
    const calls = f.calls.map(([name, path]) =>
      name === 'write' && path.startsWith('/.app/songs/') ? [name] : [name, path],
    );
    return {calls, setlist};
  };
  const song = await run(false),
    both = await run(true);
  const listings = calls => calls.filter(([name]) => ['list', 'changes'].includes(name)).length;
  assert.equal(listings(both.calls), listings(song.calls));
  // The setlist file is read once, before the song file, and nothing else is added.
  const reads = both.calls.filter(([name, path]) => name === 'read' && path === both.setlist.id);
  assert.equal(reads.length, 1);
  assert.ok(
    both.calls.indexOf(reads[0]) < both.calls.findIndex(([name, path]) => name === 'read' && path !== both.setlist.id),
  );
  assert.deepEqual(
    both.calls.filter(call => call !== reads[0]),
    song.calls,
  );
});

// Setlistenes motstykke til «#169 7: a local song link in a deleted songbook keeps the book Dropbox gives
// it, also when that is not the target»: flettingen viker for Dropbox-koblingen, likt for begge filtyper.
test('F1 trinn 10: a local setlist link in a deleted songbook keeps the book Dropbox gives it, also when that is not the target', () => {
  const library = () => {
    const value = emptyManifest();
    value.books.standard = {id: 'standard', name: 'Standard', path: '/Songbooks/Standard'};
    value.books.band = {id: 'band', name: 'Band', path: '/Songbooks/Band'};
    return value;
  };
  const sides = {base: library(), local: library(), remote: library()};
  sides.remote.books.band = {...sides.remote.books.band, deleted: true, target: 'standard'};
  sides.remote.books.gamma = {id: 'gamma', name: 'Gamma', path: '/Songbooks/Gamma'};
  const link = {id: 'sl', songbookId: 'band', fileId: 'id:sl', path: '/Songbooks/Band/Private/Øving.setlist'};
  for (const side of ['base', 'local']) sides[side].setlists = {sl: structuredClone(link)};
  sides.remote.setlists = {sl: {...link, songbookId: 'gamma', path: '/Songbooks/Gamma/Private/Øving.setlist'}};
  assert.equal(mergeManifest(sides.base, sides.local, sides.remote).setlists.sl.songbookId, 'gamma');
});

// Sangenes motstykke til «#134 funn 3» og «#134 funn 4»: svaret går bare til sangen konflikten gjelder
// (trinn 0 i `run`), også når den andre sangens fil ikke kan leses i kjøringen.
test('F1 trinn 0: the answer for one song goes only to that song, also when the other song in conflict cannot be read', async () => {
  const f = fixture();
  f.change(d => {
    d.songs.push(song('two'));
    d.personal.push({songId: 'two', version: 3, chorus: {}, capo: 2});
  });
  await f.run(true);
  for (const id of ['one', 'two']) {
    const link = f.data.state.manifest.songs[id],
      content = await f.files.read(link.path);
    await f.files.write(link.path, `{t: Sky ${id}}\nSky`, content.rev);
  }
  f.change(d => d.songs.forEach(x => (x.original = `{t: Lokal ${x.id}}\nLokal`)));
  let state = await f.run(true);
  assert.deepEqual(state.conflicts.map(c => c.songId).sort(), ['one', 'two']);
  const conflict = structuredClone(state.conflicts.find(c => c.songId === 'one')),
    other = structuredClone(state.conflicts.find(c => c.songId === 'two')),
    two = f.data.state.manifest.songs.two,
    otherFile = await f.files.read(two.path);
  // The answer for one; the other song's file is first unreadable in the run, then readable again.
  const read = f.files.read;
  f.files.read = async path => {
    if (path === two.fileId || path === two.path) throw Error('ulesbar');
    return read(path);
  };
  state = await f.run(true, {conflict, choice: 'local'});
  assert.deepEqual(state.decisions, {});
  f.files.read = read;
  state = await f.run(true);
  assert.equal(f.data.songs.find(x => x.id === 'one').original, '{t: Lokal one}\nLokal');
  assert.equal(f.data.songs.find(x => x.id === 'two').original, '{t: Lokal two}\nLokal');
  assert.equal((await f.files.read(f.data.state.manifest.songs.one.path)).text, '{t: Lokal one}\nLokal');
  assert.equal((await f.files.read(two.path)).rev, otherFile.rev);
  assert.deepEqual(
    state.conflicts.map(c => ({...c, generation: 0})),
    [{...other, generation: 0}],
  );
  assert.deepEqual(state.decisions, {});
});

// Sangenes motstykke til «#177 5»: et tapt svar på en oppdatering tas fra opplastingsjournalen.
test('F1 trinn 16: a lost answer to an update of a song is taken from the upload journal: the next run reads the song file once and writes nothing to it', async () => {
  const f = fixture();
  f.change(d => {
    d.songs = [song('one')];
    d.personal = [{songId: 'one', version: 3, chorus: {}}];
  });
  await settle(f);
  const {fileId, path} = (await library(f)).songs.one;
  f.change(d => (d.songs[0].original += '\nNy linje'));
  f.fail(path);
  let state = await syncOn(f, f, false);
  assert.equal(state.pending, true);
  f.calls.length = 0;
  state = await syncOn(f, f, false);
  assert.equal(f.calls.filter(([name, target]) => name === 'write' && target === path).length, 0);
  assert.equal(f.calls.filter(([name, target]) => name === 'read' && [fileId, path].includes(target)).length, 1);
  assert.equal((await f.files.read(path)).text, f.data.songs[0].original);
  assert.equal(state.pending, false);
});

/** A's first upload is placed, and the run stops before the library with its link is written. */
async function unfinishedOn(a, change) {
  a.change(change);
  const write = a.files.write;
  a.files.write = async (path, ...rest) => {
    if (path === '/.app/library.json')
      throw new SyncFailure({code: failureCodes.network, stage: 'dropbox.request'}, 'lost');
    return write(path, ...rest);
  };
  await assert.rejects(syncOn(a, a, false));
  a.files.write = write;
}
const nameless = id => ({...song(id), origin: {kind: 'local', filename: '', importedAt: '2026-01-01'}});
const plainSetlist = id => ({id, name: 'Øving', createdAt: 1, songbookId: 'standard', items: []});

// Trinn 5: ved første tilkobling venter et element som har samme navn som en annen enhets uferdige
// første opplasting. Et element uten navn venter ikke: en sang uten filnavn, og en setliste, som
// kjennes igjen på ID-en i filen (F1 b).
for (const [kind, ext, add] of [
  [
    'song without a file name',
    '.cho',
    (d, id) => {
      d.songs = [nameless(id)];
      d.personal = [{songId: id, version: 3, chorus: {}}];
    },
  ],
  ['setlist', '.setlist', (d, id) => d.setlists.push(plainSetlist(id))],
])
  test(`F1 trinn 5: at first connection a ${kind} is not held for another device's unfinished first upload of the same kind in the songbook: it gets its own file`, async () => {
    const a = fixture();
    await settle(a);
    await unfinishedOn(a, d => add(d, 'theirs'));
    const files = () =>
      [...a.entries.values()].filter(entry => entry.path.includes('/Private/') && entry.path.endsWith(ext)).length;
    const before = files();
    const b = fixture();
    b.change(d => add(d, 'mine'));
    const state = await settle(b, a);
    assert.equal(state.failure, undefined);
    assert.deepEqual(state.held ?? {}, {});
    assert.equal(files(), before + 1);
  });

// Trinn 14: en ny fil får aldri stien til en fil enheten har, av noen filtype, også når listingen fra
// Dropbox ikke viser den ennå.
for (const [field, ext] of [
  ['songs', 'cho'],
  ['setlists', 'setlist'],
])
  test(`F1 trinn 14: a new file of the ${field} never gets the path of a file of that kind this device has, also when Dropbox's listing does not show it yet`, async () => {
    const f = fixture();
    const path = `/Songbooks/Standard/Private/Øving.${ext}`,
      state = {
        reservations: {},
        setlistReservations: {},
        uploads: {},
        folders: {},
        manifest: emptyManifest(),
        remote: {entries: {}},
      },
      reserved = {id: 'other', songbookId: 'standard', fileId: 'id:other', path};
    if (field === 'songs') state.reservations.other = reserved;
    else state.setlistReservations.other = reserved;
    const queue = creationQueue(f.files, state, {
      check: async () => {},
      save: async () => {},
      record() {},
      beforePlace: async () => {},
    });
    const job = {key: 'content:new', field, songId: 'new', kind: 'content', path, text: 'x', rev: null};
    await queue.prepare(job);
    assert.equal(job.path, `/Songbooks/Standard/Private/Øving (2).${ext}`);
  });

// Avgjørelse 7 i #152: en enhet skal kunne begynne på nytt fra Dropbox. Eldre kode skrev krav uten
// filtype i opplastingsindeksen, og det eneste den skrev, var sangkrav.
test('#177 8: a claim without a file kind in the upload index, as older code wrote it, gives no failure, and the unfinished song upload is handled as before', async () => {
  const a = fixture();
  await settle(a);
  await unfinishedOn(a, d => {
    d.songs.push({...song('mine'), origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'}});
    d.personal.push({songId: 'mine', version: 3, chorus: {}});
  });
  const index = await a.files.read('/.app/upload-index.json'),
    value = JSON.parse(index.text);
  assert.ok(Object.values(value.entries).some(claim => claim.field === 'songs' && claim.role === 'content'));
  for (const claim of Object.values(value.entries)) delete claim.field;
  await a.files.write('/.app/upload-index.json', JSON.stringify(value), index.rev);
  // A new device does not take in the unfinished song file.
  const c = fixture();
  c.change(d => {
    d.songs = [];
    d.personal = [];
  });
  let state = await settle(c, a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(
    c.data.songs.map(x => x.id),
    ['one'],
  );
  // The device that wrote the claim finishes its upload: one file, the link in the library, no claim left.
  state = await settle(a);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  assert.equal((await library(a)).songs.mine.path, '/Songbooks/Standard/Private/min.cho');
  assert.deepEqual(JSON.parse((await a.files.read('/.app/upload-index.json')).text).entries, {});
  assert.equal([...a.entries.values()].filter(entry => entry.path.endsWith('min.cho')).length, 1);
  state = await settle(c, a);
  assert.equal(state.failure, undefined);
  assert.deepEqual(c.data.songs.map(x => x.id).sort(), ['mine', 'one']);
  assert.equal(state.pending, false);
});

// Avgjørelse 7 i #152: eldre kode lagret opplastingsjobber uten filtype, med koblingen i grunnlaget, og
// det eneste den lastet opp gjennom køen, var sanger.
/** The files in Dropbox outside the app folder, with ID and rev. */
const userFiles = f =>
  Object.fromEntries(
    [...f.entries.values()]
      .filter(entry => !entry.folder && !entry.path.startsWith('/.app/'))
      .map(e => [e.path, [e.id, e.rev]]),
  );
test('#177 10: an upload job stored without a file kind, as older code stored it, gives no failure: the interrupted first upload of a song is finished, and no file in Dropbox is deleted, moved or overwritten', async () => {
  const f = fixture();
  await settle(f);
  f.change(d => {
    d.songs.push({...song('mine'), origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'}});
    d.personal.push({songId: 'mine', version: 3, chorus: {}});
  });
  // The run stops after the write to the staging folder, before the placement is planned.
  f.fail('/.app/upload-index.json');
  await syncOn(f, f).catch(() => {});
  const jobs = Object.values(f.data.state.uploads ?? {});
  assert.ok(jobs.some(job => job.songId === 'mine' && job.kind === 'content' && job.creation));
  f.change(d => {
    for (const job of Object.values(d.state.uploads)) {
      if (job.link) job.base = {...job.base, link: job.link};
      delete job.link;
      delete job.field;
    }
  });
  const before = userFiles(f);
  const state = await settle(f);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  const value = await library(f);
  assert.equal(value.songs.mine.path, '/Songbooks/Standard/Private/min.cho');
  assert.equal([...f.entries.values()].filter(entry => entry.path.endsWith('min.cho')).length, 1);
  assert.deepEqual(state.uploads ?? {}, {});
  const after = userFiles(f);
  for (const [path, file] of Object.entries(before)) assert.deepEqual(after[path], file, path);
});

// Sangenes motstykke til setlistetestene som leser reservasjonen etter en hentet eller flyttet fil
// («#164 4», «#172 4»): reservasjonen følger filen når den er ferdig, så stien den hadde, er ledig.
test('F1 trinn 18: a song file renamed by hand frees its old path: a new song with that name gets it, without a number', async () => {
  const f = fixture();
  f.change(d => (d.personal = [{songId: 'one', version: 3, chorus: {}}]));
  await settle(f);
  const old = (await library(f)).songs.one.path,
    renamed = old.replace(/[^/]+$/, 'Omdøpt.cho');
  await f.files.move(old, renamed);
  let state = await settle(f);
  assert.equal(state.failure, undefined);
  assert.equal((await library(f)).songs.one.path, renamed);
  f.change(d => {
    d.songs.push(song('two'));
    d.personal.push({songId: 'two', version: 3, chorus: {}});
  });
  state = await settle(f);
  assert.equal(state.failure, undefined);
  assert.equal((await library(f)).songs.two.path, old);
  assert.equal(state.pending, false);
});

// Sangenes motstykke til «#170 8: a setlist file the library links to a living setlist …».
test('F1 trinn 23: a song file the library links to a living song is not moved to Deleted by an old deletion mark', async () => {
  const path = '/Songbooks/Standard/Private/en.cho',
    entries = [
      {id: 'id:std', path: '/Songbooks/Standard', folder: true},
      {id: 'id:one', path, rev: '1'},
    ];
  const session = () => {
    const moves = [];
    return {
      moves,
      s: {
        state: {reservations: {}, bases: {}},
        snapshot: {songs: [], setlists: []},
        index: {find: key => entries.find(entry => entry.id === key || entry.path === key)},
        folder: async path => ({id: 'id:deleted', path}),
        namespace: {move: async batch => moves.push(...batch)},
        save: async () => {},
      },
    };
  };
  const merged = emptyManifest();
  merged.books.standard = {id: 'standard', name: 'Standard', path: '/Songbooks/Standard', folderId: 'id:std'};
  merged.deletedSongs = {one: {id: 'one', fileId: 'id:one', songbookId: 'standard'}};
  merged.songs = {
    back: {
      id: 'back',
      songbookId: 'standard',
      fileId: 'id:one',
      path,
      origin: {kind: 'local', filename: 'en.txt', importedAt: '2026-01-01'},
    },
  };
  const linked = session();
  await trashFiles(linked.s, merged);
  assert.deepEqual(linked.moves, []);
  // Without the link, the mark moves the file.
  merged.songs = {};
  const free = session();
  await trashFiles(free.s, merged);
  assert.deepEqual(
    free.moves.map(move => [move.fileId, move.to]),
    [['id:one', '/Songbooks/Standard/Deleted/en.cho']],
  );
});

// #174 6: når en annen enhet har publisert sangbokmappen med en egen ID, byttes sangbokens ID på enheten,
// og sangboken filene hører til, rettes likt for begge filtyper: sangenes reservasjoner og setlistenes
// grunnlag.
for (const field of ['songs', 'setlists'])
  test(`#174 6: a songbook another device published first with its own ID gives this device's ${field === 'songs' ? 'song' : 'setlist'} file that ID`, () => {
    const state = newSyncState('account'),
      folder = {name: 'Band', path: '/Songbooks/Band', folderId: 'id:band'};
    state.folders.band = {id: 'band', ...folder};
    if (field === 'songs')
      state.reservations.mine = {
        id: 'mine',
        songbookId: 'band',
        origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'},
        path: '/Songbooks/Band/Private/min.cho',
        fileId: 'id:mine',
      };
    else {
      state.setlistReservations = {
        mine: {id: 'mine', path: '/Songbooks/Band/Private/Øving.setlist', fileId: 'id:mine'},
      };
      state.setlistBases = {mine: {rev: '1', content: {name: 'Øving', createdAt: 1, songbookId: 'band', items: []}}};
    }
    const source = {
      songs: [],
      songbooks: [{id: 'band', name: 'Band'}],
      personal: [],
      setlists: [],
      journal: emptyJournal(),
      state,
    };
    const remote = emptyManifest();
    remote.books.theirs = {id: 'theirs', ...folder};
    assert.equal(syncIdentities(source).reconcile(remote), true);
    assert.equal(syncIdentities(source).wireId('books', 'band'), 'theirs');
    const kind = fileKinds.find(kind => kind.field === field);
    assert.equal(kind.reserved(state).mine.songbookId, 'theirs');
  });

// #180 6: synken ser filene på enheten med sky-ID-ene gjennom den samme koden for begge filtyper: en fil
// med en annen ID her får bibliotekets ID og sangbok, og det koblingen i biblioteket fører for filtypen.
// For sanger er det opprinnelsen (F1 c); setlister har ingen opprinnelse, og sangreferansene oversettes (F1 b).
for (const field of ['songs', 'setlists'])
  test(`#180 6: a ${field === 'songs' ? 'song' : 'setlist'} with another ID here is seen by the sync with the ID, songbook and link fields the library has for it`, () => {
    const state = newSyncState('account');
    state.bindings = {
      books: {band: 'cloud-band'},
      songs: {mine: 'theirs', ref: 'cloud-ref'},
      setlists: {mine: 'theirs'},
    };
    const origin = {kind: 'local', filename: 'deres.txt', importedAt: '2025-06-01'};
    const local =
      field === 'songs'
        ? {...song('mine', 'band'), origin: {kind: 'local', filename: 'min.txt', importedAt: '2026-01-01'}}
        : {id: 'mine', name: 'Øving', createdAt: 1, songbookId: 'band', items: [{type: 'song', songId: 'ref'}]};
    if (field === 'songs')
      state.manifest.songs.theirs = {
        id: 'theirs',
        songbookId: 'cloud-band',
        origin,
        path: '/Songbooks/Band/Private/deres.cho',
        fileId: 'id:theirs',
      };
    else
      state.manifest.setlists = {
        theirs: {id: 'theirs', songbookId: 'cloud-band', path: '/Songbooks/Band/Private/Øving.setlist', fileId: 'id:t'},
      };
    const source = {
      songs: field === 'songs' ? [local] : [],
      songbooks: [{id: 'band', name: 'Band'}],
      personal: [],
      setlists: field === 'setlists' ? [local] : [],
      journal: emptyJournal(),
      state,
    };
    const [projected] = syncIdentities(source).project()[field];
    assert.deepEqual(
      projected,
      field === 'songs'
        ? {...local, id: 'theirs', songbookId: 'cloud-band', origin}
        : {...local, id: 'theirs', songbookId: 'cloud-band', items: [{type: 'song', songId: 'cloud-ref'}]},
    );
    // The library's origin is a copy: the sync never changes the link through the song.
    if (field === 'songs') assert.notEqual(projected.origin, origin);
  });

// #180: to koblinger til den samme filen etter flettingen avvises med samme melding for begge filtyper.
for (const [field, path] of [
  ['songs', '/Songbooks/Standard/Private/a.cho'],
  ['setlists', '/Songbooks/Standard/Private/Øving.setlist'],
])
  test(`#180: two ${field === 'songs' ? 'song' : 'setlist'} links to the same file after the merge are refused with the message for every file kind`, () => {
    const library = () => {
      const value = emptyManifest();
      value.books.standard = {id: 'standard', name: 'Standard', path: '/Songbooks/Standard'};
      return value;
    };
    const link = id => ({
      id,
      songbookId: 'standard',
      fileId: 'id:same',
      path,
      ...(field === 'songs' ? {origin: {kind: 'local', filename: 'a.txt', importedAt: '2026-01-01'}} : {}),
    });
    const sides = {base: library(), local: library(), remote: library()};
    sides.local[field] = {mine: link('mine')};
    sides.remote[field] = {theirs: link('theirs')};
    assert.throws(
      () => mergeManifest(sides.base, sides.local, sides.remote),
      error => error instanceof SyncFailure && error.message === 'Dropbox-filen har flere identiteter.',
    );
  });

// #180: koblingen med slettemerke fjernes, og en kobling uten fil er ingen endring av koblingen
// biblioteket har. Begge deler gjelder sanger og setlister likt.
const kindLink = (field, id, values = {}) => ({
  id,
  songbookId: 'standard',
  path: `/Songbooks/Standard/Private/${id}.${field === 'songs' ? 'cho' : 'setlist'}`,
  ...(field === 'songs' ? {origin: {kind: 'local', filename: `${id}.txt`, importedAt: '2026-01-01'}} : {}),
  ...values,
});
const kindLibrary = () => {
  const value = emptyManifest();
  value.books.standard = {id: 'standard', name: 'Standard', path: '/Songbooks/Standard'};
  value.books.band = {id: 'band', name: 'Band', path: '/Songbooks/Band'};
  return value;
};
for (const field of ['songs', 'setlists']) {
  const name = field === 'songs' ? 'song' : 'setlist',
    deletedField = field === 'songs' ? 'deletedSongs' : 'deletedSetlists';
  test(`#180: a deletion mark removes the ${name} link with the same ID, also when Dropbox has the link`, () => {
    const sides = {base: kindLibrary(), local: kindLibrary(), remote: kindLibrary()};
    sides.local[deletedField] = {gone: {id: 'gone', fileId: 'id:gone'}};
    sides.remote[field] = {
      gone: kindLink(field, 'gone', {fileId: 'id:gone'}),
      kept: kindLink(field, 'kept', {fileId: 'id:kept'}),
    };
    const merged = mergeManifest(sides.base, sides.local, sides.remote);
    assert.equal(merged[field]?.gone, undefined);
    assert.deepEqual(merged[field]?.kept, sides.remote[field].kept);
    assert.deepEqual(merged[deletedField], sides.local[deletedField]);
  });

  test(`#180: a ${name} link without a file here is no change to the library's link: the ${name} follows the file to its songbook`, () => {
    const sides = {base: kindLibrary(), local: kindLibrary(), remote: kindLibrary()};
    sides.local[field] = {mine: kindLink(field, 'mine')};
    const linked = kindLink(field, 'mine', {
      songbookId: 'band',
      path: sides.local[field].mine.path.replace('Standard', 'Band'),
      fileId: 'id:mine',
    });
    sides.remote[field] = {mine: linked};
    assert.deepEqual(mergeManifest(sides.base, sides.local, sides.remote)[field], {mine: linked});
  });
}
