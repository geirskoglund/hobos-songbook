import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, song} from './sync-fixture.mjs';
import {syncEngine} from '../src/sync/engine.ts';
import {RetrySync} from '../src/core/failure.ts';
import {libraryPath} from '../src/core/paths.ts';

// #158: en fil appen flytter, får ny rev av Dropbox. Appen tar den bare når svaret på flyttingen viser at
// innholdet er det appen kjenner; ellers hentes filen som en endring. Likt for sang og setliste.

const kinds = {
  song: {
    ext: '.cho',
    field: 'songs',
    add(d) {
      d.songs = [{...song('one', 'a'), origin: {kind: 'local', filename: 'Sang.cho', importedAt: ''}}];
    },
    item: d => d.songs.find(item => item.id === 'one'),
    /** The file's text with a change made in Dropbox. */
    changed: text => text + '\n[G]Endret i Dropbox',
    /** The change is on the device. */
    fetched: d => d.songs[0].original.endsWith('[G]Endret i Dropbox'),
  },
  setlist: {
    ext: '.setlist',
    field: 'setlists',
    add(d) {
      d.setlists.push({id: 'sl', name: 'Øving', createdAt: 1, songbookId: 'a', items: []});
    },
    item: d => d.setlists.find(item => item.id === 'sl'),
    changed: text => JSON.stringify({...JSON.parse(text), name: 'Endret i Dropbox'}),
    fetched: d => d.setlists[0].name === 'Endret i Dropbox',
  },
};

/** One Synkroniser, as the app runs it: a run that must plan again is run again, at most twice more. */
async function sync(device, cloud = device) {
  for (let attempt = 0; ; attempt++)
    try {
      return await syncEngine(device.storage, cloud.files, 'account', {valid: () => true, changed() {}}).run(true);
    } catch (error) {
      if (!(error instanceof RetrySync) || attempt === 2) throw error;
    }
}
const library = f => JSON.parse(f.entries.get(libraryPath).text);
/** The kind's file, in a Private folder. */
const fileOf = (f, kind) =>
  [...f.entries.values()].find(
    entry => !entry.folder && entry.path.includes('/Private/') && entry.path.endsWith(kind.ext),
  );
const reads = (f, file) => f.calls.filter(([name, path]) => name === 'read' && [file.id, file.path].includes(path));
const rev = (f, kind) =>
  kind.field === 'songs' ? f.data.state.bases.one.contentRev : f.data.state.setlistBases.sl.rev;

async function connected(kind) {
  const f = fixture();
  f.change(d => {
    d.songbooks = [
      {id: 'standard', name: 'Standard'},
      {id: 'a', name: 'A'},
      {id: 'b', name: 'B'},
    ];
    kind.add(d);
  });
  assert.equal((await sync(f)).pending, false);
  return f;
}
/** Every move batch goes through `before` first, and its answer through `answer`. */
function onMove(f, {before = async () => {}, answer = reply => reply} = {}) {
  const move = f.files.moveBatch;
  f.files.moveBatch = async entries => {
    await before(entries);
    return answer(await move(entries));
  };
}

for (const [name, kind] of Object.entries(kinds)) {
  test(`#158: a ${name} moved to another songbook is done in the same Synkroniser, without reading its file again`, async () => {
    const f = await connected(kind);
    f.change(d => (kind.item(d).songbookId = 'b'));
    f.calls.length = 0;
    const state = await sync(f);
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    const file = fileOf(f, kind);
    assert.ok(file.path.startsWith('/Songbooks/B/Private/'), file.path);
    assert.equal(rev(f, kind), file.rev);
    assert.equal(library(f)[kind.field][kind.item(f.data).id].path, file.path);
    assert.deepEqual(reads(f, file), []);
  });

  test(`#158: a ${name} changed in Dropbox while the move is under way keeps the old rev, and the change is fetched`, async () => {
    const f = await connected(kind);
    let changed;
    onMove(f, {
      async before(entries) {
        const file = fileOf(f, kind);
        if (changed === undefined && entries.some(entry => entry.fileId === file.id)) {
          changed = kind.changed(file.text);
          await f.files.write(file.path, changed, file.rev);
        }
      },
    });
    f.change(d => (kind.item(d).songbookId = 'b'));
    const first = await sync(f);
    assert.equal(first.failure, undefined);
    assert.notEqual(rev(f, kind), fileOf(f, kind).rev);
    // Nothing is overwritten: the change stays in Dropbox and comes to the device.
    assert.equal(fileOf(f, kind).text, changed);
    const second = first.pending ? await sync(f) : first;
    assert.equal(second.pending, false);
    assert.ok(kind.fetched(f.data));
    assert.equal(fileOf(f, kind).text, changed);
    assert.equal(rev(f, kind), fileOf(f, kind).rev);
    assert.ok(fileOf(f, kind).path.startsWith('/Songbooks/B/Private/'));
  });

  test(`#158: a ${name} move answered without content_hash keeps the old rev, and the file is fetched as a change`, async () => {
    const f = await connected(kind);
    onMove(f, {
      answer: reply => ({
        ...reply,
        entries: reply.entries.map(result => {
          if (!('value' in result)) return result;
          const value = {...result.value};
          delete value.hash;
          return {value};
        }),
      }),
    });
    f.change(d => (kind.item(d).songbookId = 'b'));
    const first = await sync(f);
    assert.equal(first.failure, undefined);
    assert.equal(first.pending, true);
    assert.notEqual(rev(f, kind), fileOf(f, kind).rev);
    f.calls.length = 0;
    const second = await sync(f);
    assert.equal(second.pending, false);
    assert.equal(rev(f, kind), fileOf(f, kind).rev);
    assert.equal(reads(f, fileOf(f, kind)).length, 1);
  });
}

test('#158: after a song move the personal file names the new rev, and another device keeps its personal data and finishes in one Synkroniser', async () => {
  const a = await connected(kinds.song),
    b = fixture();
  b.data = a.data;
  delete b.data.state.mutationOwner;
  delete b.data.state.mutationPending;
  delete b.data.state.mutationRelease;
  a.change(d => {
    d.songs[0].songbookId = 'b';
    d.personal[0].capo = 5;
  });
  assert.equal((await sync(a)).pending, false);
  const file = fileOf(a, kinds.song),
    personal = JSON.parse(a.entries.get('/.app/songs/one.json').text);
  assert.equal(personal.original.rev, file.rev);
  assert.equal(personal.data.capo, 5);
  assert.equal(a.data.state.bases.one.personal.original.rev, file.rev);

  const state = await sync(b, a);
  assert.equal(state.failure, undefined);
  assert.equal(state.pending, false);
  assert.equal(b.data.songs[0].songbookId, 'b');
  assert.equal(b.data.personal[0].capo, 5);
  assert.equal(b.data.state.bases.one.contentRev, file.rev);
  assert.equal(b.data.state.bases.one.personal.original.rev, file.rev);
  // The personal file is as A left it: B does not write it again.
  assert.equal(JSON.parse(a.entries.get('/.app/songs/one.json').text).original.rev, file.rev);
});

// #266: en ny fil flyttes fra mellomlageret og får ny rev. Viser svaret på flyttingen samme fingeravtrykk
// som opplastingen fikk, lastes filen ikke ned igjen. Mangler det eller avviker det, kontrolleres filen som før.
const hashAnswer = change => reply => ({
  ...reply,
  entries: reply.entries.map(result => {
    if (!('value' in result) || result.value.folder) return result;
    const value = {...result.value};
    change(value);
    return {value};
  }),
});
async function created(kind, answer) {
  const f = fixture();
  f.change(d => {
    d.songbooks = [
      {id: 'standard', name: 'Standard'},
      {id: 'a', name: 'A'},
    ];
    d.songs = [];
    d.personal = [];
  });
  assert.equal((await sync(f)).pending, false);
  if (answer) onMove(f, {answer});
  f.change(d => kind.add(d));
  f.calls.length = 0;
  return f;
}
for (const [name, kind] of Object.entries(kinds)) {
  test(`#266: a new ${name} whose move answer has the uploaded content_hash is not downloaded after the move`, async () => {
    const f = await created(kind);
    const state = await sync(f);
    assert.equal(state.failure, undefined);
    assert.equal(state.pending, false);
    const file = fileOf(f, kind);
    assert.ok(file.path.startsWith('/Songbooks/A/Private/'), file.path);
    assert.deepEqual(reads(f, file), []);
    assert.equal(rev(f, kind), file.rev);
    assert.equal(library(f)[kind.field][kind.item(f.data).id].path, file.path);
  });

  for (const [what, change] of [
    ['without content_hash', value => delete value.hash],
    ['with another content_hash', value => (value.hash = 'f'.repeat(64))],
  ])
    test(`#266: a new ${name} whose move answer is ${what} is downloaded and checked as before`, async () => {
      const f = await created(kind, hashAnswer(change));
      const state = await sync(f);
      assert.equal(state.failure, undefined);
      const file = fileOf(f, kind);
      assert.ok(file.path.startsWith('/Songbooks/A/Private/'), file.path);
      assert.equal(reads(f, file).length, 1);
      const done = state.pending ? await sync(f) : state;
      assert.equal(done.pending, false);
      assert.equal(rev(f, kind), fileOf(f, kind).rev);
    });
}

/** Dropbox keeps the rev of each moved file, in Dropbox and in the answer. */
const keepRev = (reply, f, before) => ({
  ...reply,
  entries: reply.entries.map(result => {
    if (!('value' in result) || result.value.folder) return result;
    const entry = [...f.entries.values()].find(item => item.id === result.value.id);
    entry.rev = before.get(entry.id);
    return {value: {...result.value, rev: entry.rev}};
  }),
});
// #266: blir flyttingen først ferdig i en senere kjøring, bekrefter svaret fra Dropbox filen også i
// opprydningen etter den avbrutte kjøringen. Mangler bekreftelsen, kontrolleres filen som før.
for (const [name, kind] of Object.entries(kinds))
  for (const [what, answer, downloads] of [
    ['has the uploaded content_hash', reply => reply, 0],
    ['is without content_hash', hashAnswer(value => delete value.hash), 1],
    ['keeps the rev', keepRev, 0],
  ])
    test(`#266: a new ${name} whose move finishes in a later run and whose answer ${what} is downloaded ${downloads} time(s)`, async () => {
      const f = await created(kind);
      const move = f.files.moveBatch;
      let held,
        done = false;
      f.files.moveBatch = async entries => {
        const before = new Map([...f.entries.values()].map(entry => [entry.id, entry.rev]));
        held = answer(await move(entries), f, before);
        return {asyncJobId: 'job'};
      };
      // The run stops while Dropbox moves the files: a local change comes in, and a song is opened, which
      // the run notices while it waits (#269).
      f.files.checkMoveBatch = async () => {
        if (done) return held;
        f.change(() => {});
        f.pause();
        return {inProgress: true};
      };
      const first = await f.run(false).then(
        value => value,
        error => error,
      );
      assert.equal(first.pending ?? true, true);
      assert.ok(f.data.state.placement?.jobId);
      done = true;
      f.resume();
      f.calls.length = 0;
      const state = await sync(f);
      assert.equal(state.failure, undefined);
      const file = fileOf(f, kind);
      assert.ok(file.path.startsWith('/Songbooks/A/Private/'), file.path);
      assert.equal(reads(f, file).length, downloads);
      const finished = state.pending ? await sync(f) : state;
      assert.equal(finished.pending, false);
      assert.equal(rev(f, kind), fileOf(f, kind).rev);
      assert.equal(library(f)[kind.field][kind.item(f.data).id].path, fileOf(f, kind).path);
    });
