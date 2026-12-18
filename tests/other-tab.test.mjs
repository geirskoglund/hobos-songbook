import {test, beforeEach, afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import {createDraftSaver} from '../src/ui/draft-saver.ts';
import {messageRules} from '../src/ui/message-rules.ts';
import {setlistDraft, setlistKind} from '../src/ui/setlist-draft.ts';
import {songKind} from '../src/ui/song-draft.ts';
import {createEditSession} from '../src/domain/edit-session.ts';
import {MissingSongbookError} from '../src/domain/songbook.ts';
import {ReplacedFile} from '../src/storage/songs.ts';
import {rememberDeleted, restoreDeleted} from '../src/storage/journal.ts';
import {emptyJournal} from '../src/core/sync-model.ts';

// #302, #303: en åpen setliste eller sang som er endret eller slettet i en annen fane, med falsk lagring, falske
// dialogsvar og en klokke som står stille. Dialogen selv, og flyten på siden, prøves i
// tests/e2e/setlists.spec.mjs.

beforeEach(() => {
  mock.timers.enable({apis: ['setTimeout', 'Date'], now: 0});
  globalThis.document = Object.assign(new EventTarget(), {visibilityState: 'visible'});
  globalThis.window = new EventTarget();
});
afterEach(() => mock.timers.reset());

/** Lar ventende løfter gå ferdig, og klokken gå `ms` millisekunder. */
async function run(ms = 0) {
  for (let left = ms; ; left -= 10) {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    if (left <= 0) return;
    mock.timers.tick(Math.min(10, left));
  }
}
const comeBack = () => globalThis.window.dispatchEvent(new Event('focus'));
const full = () => new Error('Kunne ikke lagre.', {cause: new DOMException('', 'QuotaExceededError')});

/** Meldingsboksen med falske bokser: `shown` er tekstene som vises. */
function messageBox() {
  const boxes = [];
  const messages = messageRules(
    (close, gone) => {
      const box = {
        leaving: false,
        close,
        show(kind, text) {
          Object.assign(box, {kind, text});
          if (!boxes.includes(box)) boxes.push(box);
        },
        setText: text => (box.text = text),
        leave() {
          box.leaving = true;
          boxes.splice(boxes.indexOf(box), 1);
          gone();
        },
      };
      return box;
    },
    () => Date.now(),
  );
  return {messages, shown: () => boxes.map(box => box.text)};
}

/**
 * Spørsmålene appen stiller: `asked` er dialogene den har åpnet, og `answer` svarene brukeren gir, ett per
 * dialog, eller det brukeren gjør før svaret. Uten svar utsetter brukeren spørsmålet, som med Escape. `books` er svarene i bokvalget.
 */
function user() {
  const asked = [],
    answers = [],
    books = [],
    left = [];
  return {
    asked,
    answers,
    books,
    left,
    ask: async (title, question, actions) => {
      asked.push({title, question, buttons: actions.map(action => action.label), actions});
      const answer = answers.shift();
      return (typeof answer === 'function' ? await answer() : answer) ?? null;
    },
    /** Bokvalget når sangboken er slettet, som SongLibrary.saveInBook. */
    async saveInBook(book, opener, save) {
      for (;;) {
        try {
          return await save(book);
        } catch (error) {
          if (!(error instanceof MissingSongbookError)) throw error;
          assert.ok(opener());
          asked.push({title: 'Velg sangbok'});
          book = books.shift();
          if (!book) return null;
        }
      }
    },
    confirmLeave: async () => {
      left.push('Ulagrede endringer');
      return 'save';
    },
  };
}

const item = id => ({id, type: 'song', songId: id, title: id, key: null});
const oving = {id: 'øving', name: 'Øving', createdAt: 1, songbookId: 'standard', items: [item('ola'), item('hold')]};

/** Setlisten Øving, åpen med falsk lagring. Den lagrede setlisten er den lagringen har, under sin ID. */
function openSetlist() {
  const stored = new Map([[oving.id, oving]]),
    bookIds = new Set(['standard', 'ny']),
    deleted = [],
    fail = [];
  const you = user(),
    box = messageBox();
  let draft = setlistDraft(oving);
  const storage = {
    async saveSetlist(setlist, baseline) {
      const current = stored.get(setlist.id);
      if (!current) throw new ReplacedFile();
      if (current !== baseline) throw new ReplacedFile(current);
      stored.set(setlist.id, setlist);
      return setlist;
    },
    async storedSetlist(id) {
      const current = stored.get(id);
      if (!current) throw new ReplacedFile();
      return current;
    },
    async keepSetlist(setlist, book) {
      const error = fail.shift();
      if (error) throw error;
      if (!bookIds.has(book)) throw new MissingSongbookError();
      if (stored.has(setlist.id)) throw new Error('Finnes.');
      const saved = {...setlist, songbookId: book};
      stored.set(saved.id, saved);
      return saved;
    },
  };
  const kind = setlistKind(storage, you, {
    messages: box.messages,
    restart() {},
    ask: you.ask,
    opener: () => 'Rediger',
    deleted: leaving => deleted.push(leaving),
  });
  // Biblioteket gir siden den lagrede setlisten tilbake, som oversikten gjør.
  const library = {saved: (_field, setlist) => draft.stored(setlist)};
  const saver = createDraftSaver(kind, library, () => ({changed: () => Promise.resolve()}), {
    draft: () => draft,
    dirty: () => draft.dirty(),
    confirmLeave: you.confirmLeave,
  });
  return {
    ...you,
    saver,
    stored,
    deleted,
    fail,
    shown: box.shown,
    draft: () => draft,
    /** Brukeren endrer setlisten, som siden gjør det. */
    change(items = list => list.slice(1)) {
      draft.change(items);
      saver.edited();
      return saver.flush();
    },
    /** En annen fane lagrer setlisten med et annet navn og annet innhold. */
    changeElsewhere(change = {name: 'Annen fane', items: [item('derfra')]}) {
      stored.set(oving.id, {...stored.get(oving.id), ...change});
    },
    deleteElsewhere(book) {
      stored.delete(oving.id);
      if (book) bookIds.delete(book);
    },
    ids: () => [...stored.values()].map(setlist => setlist.items.map(known => known.id)),
  };
}

test('#302: a setlist changed in another tab asks which version applies, and a question put off is not saved', async () => {
  const page = openSetlist();
  page.changeElsewhere();
  assert.equal(await page.change(), false);
  assert.deepEqual(
    page.asked.map(({title, question, buttons}) => ({title, question, buttons})),
    [
      {
        title: 'Endret i en annen fane',
        question: 'Setlisten "Øving" er endret både her og i en annen fane. Hvilken versjon skal gjelde?',
        buttons: ['Denne fanen', 'Den andre fanen'],
      },
    ],
  );
  assert.deepEqual(
    page.asked[0].actions.filter(action => action.primary).map(action => action.label),
    ['Den andre fanen'],
  );
  assert.deepEqual(page.ids(), [['derfra']]);
  assert.deepEqual(
    page.draft().setlist.items.map(known => known.id),
    ['hold'],
  );
  assert.ok(page.draft().dirty());
  assert.deepEqual(page.shown(), []);
  // Å komme tilbake til appen er ingen endring; spørsmålet kommer igjen ved neste endring.
  comeBack();
  await run();
  assert.equal(page.asked.length, 1);
  page.answers.push('here');
  assert.equal(await page.change(list => [...list, item('pause')]), true);
  assert.equal(page.asked.length, 2);
  assert.deepEqual(page.ids(), [['hold', 'pause']]);
  assert.equal(page.stored.get('øving').name, 'Øving');
  // Neste endring lagres uten spørsmål.
  assert.equal(await page.change(), true);
  assert.equal(page.asked.length, 2);
  assert.deepEqual(page.ids(), [['pause']]);
});

test('#302: Den andre fanen shows the version from there without the change here, and the next change is made to it', async () => {
  const page = openSetlist();
  page.changeElsewhere();
  // Den andre fanen fortsetter mens spørsmålet står åpent.
  page.answers.push(() => {
    page.changeElsewhere({items: [item('derfra'), item('senere')]});
    return 'there';
  });
  assert.equal(await page.change(), true);
  assert.equal(page.draft().setlist.name, 'Annen fane');
  assert.deepEqual(
    page.draft().setlist.items.map(known => known.id),
    ['derfra', 'senere'],
  );
  assert.equal(page.draft().dirty(), false);
  assert.equal(await page.change(list => [...list, item('pause')]), true);
  assert.deepEqual(page.ids(), [['derfra', 'senere', 'pause']]);
  assert.equal(page.asked.length, 1);
});

test('#302: on the way out, a question put off stays without Ulagrede endringer, and the answer lets the user go', async () => {
  for (const choice of ['here', 'there']) {
    const page = openSetlist();
    page.changeElsewhere();
    await page.change();
    for (let times = 0; times < 2; times++) assert.equal(await page.saver.leave(), false);
    assert.equal(page.asked.length, 3);
    page.answers.push(choice);
    assert.equal(await page.saver.leave(), true);
    assert.deepEqual(page.left, []);
    assert.deepEqual(page.ids(), [choice === 'here' ? ['hold'] : ['derfra']]);
  }
});

test('#302: a question put off comes again also when the library is read anew meanwhile', async () => {
  const page = openSetlist();
  page.changeElsewhere();
  await page.change();
  // Biblioteket leses på nytt med versjonen fra den andre fanen; utkastet står.
  page.draft().stored(page.stored.get('øving'));
  assert.deepEqual(
    page.draft().setlist.items.map(known => known.id),
    ['hold'],
  );
  await page.change(list => [...list, item('pause')]);
  assert.equal(page.asked.length, 2);
  assert.equal(page.asked[1].title, 'Endret i en annen fane');
  assert.equal(page.stored.get('øving').name, 'Annen fane');
});

test('#302: a setlist deleted in another tab asks whether to keep it; Behold saves it anew with the changes', async () => {
  const page = openSetlist();
  page.deleteElsewhere();
  assert.equal(await page.change(), false);
  assert.deepEqual(
    page.asked.map(({title, question, buttons}) => ({title, question, buttons})),
    [
      {
        title: 'Slettet i en annen fane',
        question: 'Setlisten "Øving" er slettet i en annen fane. Vil du beholde den?',
        buttons: ['Slett', 'Behold'],
      },
    ],
  );
  assert.deepEqual(
    page.asked[0].actions.filter(action => action.primary).map(action => action.label),
    ['Behold'],
  );
  assert.deepEqual(page.ids(), []);
  assert.deepEqual(page.shown(), []);
  page.answers.push('keep');
  assert.equal(await page.change(list => [...list, item('pause')]), true);
  // Den beholdte setlisten har samme ID som før, så det som viser til den, finner den fortsatt (etter brukertest).
  assert.deepEqual([...page.stored.values()], [{...oving, items: [item('hold'), item('pause')]}]);
  assert.deepEqual(page.deleted, []);
  // Siden fortsetter med den beholdte setlisten.
  assert.equal(await page.change(), true);
  assert.deepEqual(page.ids(), [['pause']]);
  assert.equal(page.asked.length, 2);
});

test('#302: Slett discards the change and goes to Setlister without asking about unsaved changes', async () => {
  const page = openSetlist();
  page.deleteElsewhere();
  page.answers.push('delete');
  await page.change();
  assert.equal(page.draft().dirty(), false);
  assert.deepEqual(page.deleted, [false]);
  assert.deepEqual(page.ids(), []);
  assert.deepEqual(page.shown(), []);
  assert.equal(await page.saver.leave(), true);
  assert.deepEqual(page.left, []);
});

test('#302: on the way out of a deleted setlist, a question put off stays, and Behold and Slett let the user go', async () => {
  for (const choice of ['keep', 'delete']) {
    const page = openSetlist();
    page.deleteElsewhere();
    await page.change();
    assert.equal(await page.saver.leave(), false);
    page.answers.push(choice);
    assert.equal(await page.saver.leave(), true);
    assert.deepEqual(page.left, []);
    assert.deepEqual(page.ids(), choice === 'keep' ? [['hold']] : []);
    // Slett på vei ut: brukeren går dit den var på vei.
    assert.deepEqual(page.deleted, choice === 'keep' ? [] : [true]);
  }
});

test('#302: when the songbook is deleted too, Behold asks for a new one, and cancelling it puts the question off', async () => {
  const page = openSetlist();
  page.deleteElsewhere('standard');
  page.answers.push('keep');
  assert.equal(await page.change(), false);
  assert.deepEqual(
    page.asked.map(({title}) => title),
    ['Slettet i en annen fane', 'Velg sangbok'],
  );
  assert.deepEqual(page.ids(), []);
  assert.deepEqual(page.shown(), []);
  assert.ok(page.draft().dirty());
  page.answers.push('keep');
  page.books.push('ny');
  assert.equal(await page.saver.leave(), true);
  assert.equal(page.asked.length, 4);
  assert.deepEqual(
    [...page.stored.values()].map(({id, songbookId}) => ({id, songbookId})),
    [{id: 'øving', songbookId: 'ny'}],
  );
  assert.deepEqual(page.left, []);
});

test('#302: Behold that cannot be saved at once is saved by the app itself, without asking again', async () => {
  const page = openSetlist();
  page.deleteElsewhere();
  page.answers.push('keep');
  page.fail.push(full());
  assert.equal(await page.change(), false);
  assert.deepEqual(page.shown(), ['Kunne ikke lagre setlisten. Hvis du frigjør plass på enheten, prøver jeg igjen.']);
  comeBack();
  await run(2000);
  assert.equal(page.asked.length, 1);
  assert.deepEqual(page.ids(), [['hold']]);
  assert.deepEqual([...page.stored.keys()], ['øving']);
  assert.deepEqual(page.shown(), []);
});

test('#302, #303: a file kept with Behold is taken out of the deletion journal, so the sync does not delete it again', () => {
  const journal = emptyJournal();
  rememberDeleted(journal, 'setlists', 'øving');
  rememberDeleted(journal, 'setlists', 'annen');
  rememberDeleted(journal, 'songs', 'hold');
  restoreDeleted(journal, 'setlists', 'øving');
  restoreDeleted(journal, 'songs', 'hold');
  restoreDeleted(journal, 'songs', 'aldri-slettet');
  assert.deepEqual(journal.deleted, {setlists: ['annen'], songs: []});
});

const hold = {
  id: 'hold',
  title: 'Hold On',
  original: '{title: Hold On}\n[Am]Ord\n',
  key: 'Am',
  songbookId: 'standard',
  origin: {kind: 'local', filename: 'Hold On.cho', importedAt: 'nå'},
};
const retitled = (song, title) => ({
  ...song,
  title,
  original: song.original.replace(/\{title: [^}]*\}/, `{title: ${title}}`),
});

/** Sangen Hold On, åpen i Rediger med falsk lagring. */
function openSong({song = hold, personal = {songId: 'hold', chorus: {}, version: 3}} = {}) {
  const songs = new Map([[song.id, song]]),
    personals = new Map([[song.id, personal]]),
    books = new Set(['standard', 'ny']),
    removed = [],
    replaced = [],
    events = [];
  const you = user(),
    box = messageBox();
  const session = createEditSession(song, personal);
  const listView = {page: 'library', focusId: 'song-row-hold', anchor: {itemId: 'hold'}};
  const storage = {
    async saveDraft(next, baseline, change) {
      const current = songs.get(next.id);
      if (!current) throw new ReplacedFile();
      if (JSON.stringify(current) !== JSON.stringify(baseline)) throw new ReplacedFile(current);
      songs.set(next.id, next);
      if (change) personals.set(next.id, change(personals.get(next.id)));
    },
    async storedSong(id) {
      if (!songs.has(id)) throw new ReplacedFile();
      return {song: songs.get(id), personal: personals.get(id)};
    },
    async keepSong(next, layer, book) {
      if (!books.has(book)) throw new MissingSongbookError();
      if (songs.has(next.id)) throw new Error('Finnes.');
      const saved = {...next, songbookId: book};
      songs.set(saved.id, saved);
      personals.set(saved.id, layer);
      return saved;
    },
  };
  const library = {
    saveInBook: you.saveInBook,
    deleted: (field, id) => removed.push(id),
    saved() {},
  };
  const {kind} = songKind(
    storage,
    library,
    {replaced: (holder, id) => (replaced.push([holder, id]), Promise.resolve())},
    {
      messages: box.messages,
      restart() {},
      ask: you.ask,
      opener: () => 'Rediger',
      redraw: () => events.push('redraw'),
      moved: draft => events.push(`moved:${draft.song.id}`),
      deleted: () => events.push('deleted'),
    },
  );
  const saver = createDraftSaver(kind, library, () => ({changed: () => Promise.resolve()}), {
    draft: () => session,
    dirty: () => session.dirty(),
    confirmLeave: you.confirmLeave,
  });
  return {
    ...you,
    saver,
    session,
    songs,
    personals,
    removed,
    replaced,
    events,
    listView,
    shown: box.shown,
    /** Brukeren gir sangen en ny tittel, som Tittel i verktøylinjen. */
    retitle(title) {
      session.replaceOriginal(retitled(session.song, title));
      saver.edited();
      return saver.flush();
    },
    changeElsewhere() {
      songs.set('hold', {...songs.get('hold'), title: 'Annen fane', original: '{title: Annen fane}\n[Am]Derfra\n'});
    },
    deleteElsewhere(book) {
      songs.delete('hold');
      personals.delete('hold');
      if (book) books.delete(book);
    },
    others: () => [...songs.values()].filter(known => known.id !== 'hold'),
  };
}

test('#303: a song changed in another tab asks which version applies; a question put off is not saved, and Denne fanen saves what is shown', async () => {
  const page = openSong();
  page.changeElsewhere();
  assert.equal(await page.retitle('Ny tittel'), false);
  assert.deepEqual(
    page.asked.map(({title, question, buttons}) => ({title, question, buttons})),
    [
      {
        title: 'Endret i en annen fane',
        question: 'Sangen "Ny tittel" er endret både her og i en annen fane. Hvilken versjon skal gjelde?',
        buttons: ['Denne fanen', 'Den andre fanen', 'Opprett ny fil'],
      },
    ],
  );
  assert.deepEqual(
    page.asked[0].actions.filter(action => action.primary).map(action => action.label),
    ['Den andre fanen'],
  );
  assert.deepEqual(page.shown(), []);
  assert.equal(page.songs.get('hold').title, 'Annen fane');
  assert.equal(page.session.song.title, 'Ny tittel');
  comeBack();
  await run();
  assert.equal(page.asked.length, 1);
  page.answers.push('here');
  assert.equal(await page.retitle('Igjen'), true);
  assert.equal(page.songs.get('hold').title, 'Igjen');
  assert.doesNotMatch(page.songs.get('hold').original, /Derfra/);
  assert.deepEqual(page.others(), []);
  // Neste endring lagres uten spørsmål.
  assert.equal(await page.retitle('Tredje'), true);
  assert.equal(page.songs.get('hold').title, 'Tredje');
  assert.equal(page.asked.length, 2);
});

test('#303: Den andre fanen shows the song from there without the change here, and the next change is made to it', async () => {
  const page = openSong();
  page.changeElsewhere();
  page.answers.push('there');
  assert.equal(await page.retitle('Ny tittel'), true);
  assert.equal(page.session.song.title, 'Annen fane');
  assert.equal(page.session.dirty(), false);
  assert.deepEqual(page.events, ['redraw']);
  assert.equal(await page.retitle('Videre'), true);
  assert.equal(page.songs.get('hold').title, 'Videre');
  assert.match(page.songs.get('hold').original, /Derfra/);
  assert.deepEqual(page.others(), []);
  assert.equal(page.asked.length, 1);
});

test('#303: Opprett ny fil keeps the version from the other tab and saves this one as a new private song with the personal adaptations, where the user goes on', async () => {
  const page = openSong({personal: {songId: 'hold', chorus: {}, version: 3, tuning: 'DADGAD'}});
  page.changeElsewhere();
  page.answers.push('copy');
  page.session.replaceOriginal(retitled(page.session.song, 'Min versjon'));
  assert.equal(await page.saver.flush(), true);
  const [copy] = page.others();
  assert.notEqual(copy.id, 'hold');
  assert.deepEqual(copy, {...retitled(hold, 'Min versjon'), id: copy.id});
  assert.equal(page.personals.get(copy.id).tuning, 'DADGAD');
  assert.equal(page.personals.get(copy.id).songId, copy.id);
  assert.equal(page.songs.get('hold').title, 'Annen fane');
  // Brukeren er i den nye sangen, og senere endringer lagres der.
  assert.equal(page.session.song.id, copy.id);
  assert.deepEqual(page.events, [`moved:${copy.id}`, 'redraw']);
  assert.deepEqual(page.replaced, [['song', copy.id]]);
  assert.equal(await page.retitle('Videre'), true);
  assert.equal(page.songs.get(copy.id).title, 'Videre');
  assert.equal(page.songs.get('hold').title, 'Annen fane');
  // Originalen er ikke slettet, og Tilbake går dit sangen ble åpnet fra, også fra en setliste.
  assert.deepEqual(page.removed, []);
  assert.deepEqual(page.listView, {page: 'library', focusId: 'song-row-hold', anchor: {itemId: 'hold'}});
  assert.deepEqual(page.shown(), []);
  assert.equal(page.asked.length, 1);
});

test('#303: on the way out of a changed song, a question put off stays without Ulagrede endringer, and Opprett ny fil creates the song and lets the user go', async () => {
  const page = openSong();
  page.changeElsewhere();
  await page.retitle('Ny tittel');
  assert.equal(await page.saver.leave(), false);
  assert.equal(page.session.song.title, 'Ny tittel');
  page.answers.push('copy');
  assert.equal(await page.saver.leave(), true);
  assert.deepEqual(page.left, []);
  assert.deepEqual(
    page.others().map(song => song.title),
    ['Ny tittel'],
  );
  assert.equal(page.songs.get('hold').title, 'Annen fane');
});

test('#303: a song deleted in another tab asks whether to keep it; Behold saves it anew with the changes, and the user stays', async () => {
  const page = openSong();
  page.deleteElsewhere();
  assert.equal(await page.retitle('Ny tittel'), false);
  assert.deepEqual(
    page.asked.map(({title, question, buttons}) => ({title, question, buttons})),
    [
      {
        title: 'Slettet i en annen fane',
        question: 'Sangen "Ny tittel" er slettet i en annen fane. Vil du beholde den?',
        buttons: ['Slett', 'Behold'],
      },
    ],
  );
  assert.deepEqual(page.shown(), []);
  assert.equal(page.songs.size, 0);
  page.answers.push('keep');
  assert.equal(await page.retitle('Beholdt'), true);
  // Sangen har samme ID som før, så setlister som har den, finner den fortsatt (etter brukertest).
  assert.deepEqual([...page.songs.values()], [retitled(hold, 'Beholdt')]);
  assert.deepEqual(page.removed, []);
  assert.deepEqual(page.replaced, []);
  assert.deepEqual(page.events, ['moved:hold', 'redraw']);
  // Tilbake går til raden sangen ble åpnet fra.
  assert.deepEqual(page.listView, {page: 'library', focusId: 'song-row-hold', anchor: {itemId: 'hold'}});
  assert.equal(await page.retitle('Videre'), true);
  assert.equal(page.songs.get('hold').title, 'Videre');
  assert.equal(page.asked.length, 2);
});

test('#303: an imported song deleted in another tab and kept with Behold is put back as it was, with the personal adaptations', async () => {
  const imported = {...hold, origin: {kind: 'external', filename: 'Hold On.cho', importedAt: 'nå'}};
  const page = openSong({song: imported});
  page.deleteElsewhere();
  page.answers.push('keep');
  page.session.update(personal => ({...personal, capo: 1}));
  assert.equal(await page.saver.flush(), true);
  assert.deepEqual([...page.songs.values()], [imported]);
  assert.equal(page.personals.get('hold').capo, 1);
});

test('#303: Slett discards the change and goes to the page the song was opened from', async () => {
  const page = openSong();
  page.deleteElsewhere();
  page.answers.push('delete');
  await page.retitle('Ny tittel');
  assert.equal(page.session.dirty(), false);
  assert.deepEqual(page.removed, ['hold']);
  assert.deepEqual(page.events, ['deleted']);
  assert.equal(page.songs.size, 0);
  assert.deepEqual(page.shown(), []);
});

test('#303: on the way out of a deleted song, a question put off stays, and Behold and Slett let the user go', async () => {
  for (const choice of ['keep', 'delete']) {
    const page = openSong();
    page.deleteElsewhere();
    await page.retitle('Ny tittel');
    assert.equal(await page.saver.leave(), false);
    page.answers.push(choice);
    assert.equal(await page.saver.leave(), true);
    assert.deepEqual(page.left, []);
    assert.deepEqual(
      [...page.songs.values()].map(song => [song.id, song.title]),
      choice === 'keep' ? [['hold', 'Ny tittel']] : [],
    );
    // Slett på vei ut: brukeren går dit den var på vei, ikke dit sangen ble åpnet fra.
    assert.equal(page.events.includes('deleted'), false);
    assert.equal(page.listView.focusId, 'song-row-hold');
  }
});

test('#303: when the songbook is deleted too, Behold asks for a new one, and cancelling it puts the question off', async () => {
  const page = openSong();
  page.deleteElsewhere('standard');
  page.answers.push('keep');
  assert.equal(await page.retitle('Ny tittel'), false);
  assert.deepEqual(
    page.asked.map(({title}) => title),
    ['Slettet i en annen fane', 'Velg sangbok'],
  );
  assert.equal(page.songs.size, 0);
  assert.deepEqual(page.shown(), []);
  page.answers.push('keep');
  page.books.push('ny');
  assert.equal(await page.saver.leave(), true);
  assert.deepEqual(
    [...page.songs.values()].map(({id, title, songbookId}) => ({id, title, songbookId})),
    [{id: 'hold', title: 'Ny tittel', songbookId: 'ny'}],
  );
});
