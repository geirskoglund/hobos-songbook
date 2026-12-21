import {test, expect} from './fixtures.mjs';
import {
  beginImport,
  errorMessages,
  fillValue,
  goSongs,
  importAndOpenSong,
  importListChecked,
  openMenu,
  rawEditor,
  savedSongs,
  tool,
} from './song-helpers.mjs';
import {field, goSearch, hits, onlineHits} from './search-helpers.mjs';
import {dropboxMock} from './dropbox-mock.mjs';

// #320: ondsinnet innhold vises som tekst, uansett hvor det kom inn. At innholdet kommer uendret inn i appen, prøves i
// enhetstester (tests/harmless-content.test.mjs). Her er nettleserens vern (#314) slått av, så et hull i appen ville
// kjørt koden.
test.use({bypassCSP: true});
const url = '/hobos-songbook/test/';
const image = '<img src=x onerror=hacked()>';
const attack = `">${image}<script>hacked()</script><b style=color:red>ond</b><a href=javascript:hacked()>lenke</a>`;

/** Alt på siden som bare kan komme av at innhold ble HTML, og kode som kjørte, også når det bare var der et øyeblikk. */
async function watchHarm(context) {
  const harm = [];
  await context.exposeFunction('reportHarm', text => harm.push(text));
  await context.addInitScript(() => {
    window.hacked = () => window.reportHarm('koden kjørte');
    const check = node => {
      if (!(node instanceof Element) || !node.closest('body')) return;
      for (const element of [node, ...node.querySelectorAll('*')])
        if (
          element.matches('script, style, iframe, b, img[src=x], a:not([href^="blob:"])') ||
          [...element.attributes].some(
            ({name, value}) =>
              name.startsWith('on') ||
              (name === 'style' && value.includes('color:red')) ||
              (/^(?:href|src|srcdoc|action|formaction)$/.test(name) && value.includes('javascript:')),
          )
        )
          window.reportHarm(element.outerHTML);
    };
    document.addEventListener('DOMContentLoaded', () =>
      new MutationObserver(records => {
        for (const {target, addedNodes} of records) [target, ...addedNodes].forEach(check);
      }).observe(document.body, {subtree: true, childList: true, attributes: true}),
    );
  });
  return harm;
}
async function go(page, name) {
  await openMenu(page);
  await page.locator('#main-menu').getByRole('button', {name, exact: true}).click();
}
const button = (scope, name) => scope.getByRole('button', {name, exact: true});
async function setRaw(page, text) {
  await (await rawEditor(page)).fill(text);
  await button(page.getByRole('dialog', {name: 'Råtekst', exact: true}), 'Lagre').click();
  await expect(page.locator('.raw-editor')).toHaveCount(0);
}

test.beforeEach(async ({request}) => {
  await request.post('/__test__/reset');
});

test('#320: en trygg sang og setliste som blir ondsinnet i appen, vises som tekst overalt, også etter omstart', async ({
  page,
  context,
}) => {
  const harm = await watchHarm(context);
  await page.goto(url);
  await importAndOpenSong(page, 'trygg.cho', '{title: Trygg}\n{key: D}\n[D]Hei på deg\n');
  await go(page, 'Setlister');
  await page.locator('#add-setlist').click();
  await button(page.getByRole('dialog', {name: 'Opprett i sangbok', exact: true}), 'Fortsett').click();
  await page.getByLabel('Navn', {exact: true}).fill(attack);
  await button(page, 'Lagre').click();
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Sanger', exact: true}).click();
  await page.getByRole('option', {name: /^Trygg/}).click();
  await button(page, 'Legg til').last().click();
  await expect(page.locator('#setlist-items .row-title')).toHaveText(['Trygg']);
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Påminnelse', exact: true}).click();
  await page.getByLabel('Tekst', {exact: true}).fill(attack);
  await page.locator('dialog [data-action=save]').click();
  await expect(page.locator('#setlist-items .row-title')).toHaveText(['Trygg', attack]);

  // Redigeringsverktøyene: verdiene, en anvisning, et notat og et akkordskjema blir ondsinnet, og en akkord avvises.
  await goSongs(page);
  await page.locator('#song-list .row-choice').click();
  await tool(page, 'Tittel');
  await fillValue(page, 'Tittel', attack);
  await tool(page, 'Takt');
  await fillValue(page, 'Takt', attack);
  await tool(page, 'Stemming', true);
  await fillValue(page, 'Stemming', attack);
  await tool(page, 'Anvisninger');
  await page.locator('.song-line').first().click();
  await fillValue(page, 'Anvisning', attack);
  await tool(page, 'Notater', true);
  await page.locator('.song-line').first().click();
  await fillValue(page, 'Notat', attack);
  await tool(page, 'Akkordskjema', true);
  await page.getByRole('textbox', {name: 'Skjematekst', exact: true}).fill(`${attack} | ${image} |`);
  await button(page, 'OK').click();
  await tool(page, 'Akkorder');
  await page.locator('.chord[data-chord-start]').first().click();
  await page.getByRole('textbox', {name: 'Akkord', exact: true}).fill(image);
  await page.keyboard.press('Enter');
  await expect(page.locator('.value-control .field-error')).toContainText('gyldig akkord');
  await page.keyboard.press('Escape');
  await expect(page.locator('#song-title')).toHaveText(attack);
  await expect(page.locator('.song-metadata')).toContainText(attack);
  await expect(page.locator('.song-tuning')).toHaveText(attack);
  await expect(page.locator('.comment')).toContainText(attack);
  await expect(page.locator('.personal-note')).toHaveText(attack);
  await expect(page.locator('#chart-dock .grid-note')).toHaveText(attack);

  // Råtekst: alt sangen kan ha, blir ondsinnet.
  await setRaw(
    page,
    [
      `{title: ${attack}}`,
      `{key: ${attack}}`,
      `{time: ${attack}}`,
      '{soc}',
      `[D]${attack}`,
      `[${image}]Ord`,
      `{comment: ${attack}}`,
      '{eoc}',
      '{chorus}',
      `{x_ukjent: ${attack}}`,
      `{sog label="${image}"}`,
      `${attack} | D . |`,
      '{eog}',
    ].join('\n'),
  );
  const everywhere = async () => {
    await goSongs(page);
    await expect(page.locator('#song-list .row-title')).toHaveText([attack]);
    await page.locator('#song-list .row-choice').click();
    for (const mode of ['Visning', 'Rediger']) {
      if (mode === 'Rediger') await button(page, 'Rediger').click();
      await expect(page.locator('#song-title')).toHaveText(attack);
      await expect(page.locator('.song-metadata .song-key').first()).toHaveText(attack);
      await expect(page.locator('.song-tuning')).toHaveText(attack);
      await expect(page.locator('.chorus').first()).toContainText(`[${image}]Ord`);
      await expect(page.locator('.chorus .comment').first()).toContainText(attack);
      await expect(page.locator('.unknown')).toContainText(`{x_ukjent: ${attack}}`);
      await expect(page.locator('.personal-note')).toHaveText(attack);
      await expect(page.locator('#chart-dock .grid-note')).toHaveText(attack);
    }
    await go(page, 'Setlister');
    await expect(page.locator('#setlist-list .row-title')).toHaveText([attack]);
    await page.locator('#setlist-list .row-choice').click();
    await expect(page.locator('#page-title')).toHaveText(attack);
    await expect(page.locator('#setlist-items .row-title')).toHaveText([attack, attack]);
    await page.locator('#setlist-items .row-choice').last().click();
    await expect(page.locator('#setlist-entry-title')).toHaveText(attack);
  };
  await everywhere();
  // Uten eget skjema vises sangens, med navnet det har i sangen.
  await goSongs(page);
  await page.locator('#song-list .row-choice').click();
  await tool(page, 'Akkordskjema', true);
  await page.getByRole('textbox', {name: 'Skjematekst', exact: true}).fill('');
  await button(page, 'OK').click();
  await expect(page.locator('#chart-dock figcaption')).toHaveText(image);
  await page.reload();
  await everywhere();
  expect(harm).toEqual([]);

  // Kontrollen selv: hadde teksten blitt HTML, ville koden kjørt og blitt sett.
  await page.evaluate(html => (document.querySelector('#setlist-entry').innerHTML = html), attack);
  await expect.poll(() => harm).toContain('koden kjørte');
  expect(harm.some(text => text.startsWith('<b '))).toBe(true);
});

test('#320: et ondsinnet filnavn vises som tekst i spørsmålene og feilene fra importen', async ({page, context}) => {
  const harm = await watchHarm(context);
  await page.goto(url);
  const choose = async (...files) => {
    await beginImport(page);
    await page
      .locator('#song-file')
      .setInputFiles(files.map(([name, text]) => ({name, mimeType: '', buffer: Buffer.from(text)})));
  };
  const song = [`${image}.cho`, '[D]Hei'],
    damaged = [`${image}.docx`, 'skadet'];
  const unreadable = `Innholdet i ${damaged[0]} kunne ikke leses`;
  await choose(damaged, song);
  await expect(page.locator('dialog[open]')).toContainText(unreadable);
  await button(page.locator('dialog[open]'), 'Fortsett').click();
  await expect(page.locator('#song-list .row-title')).toHaveText([image]);
  await choose(song);
  await expect(page.locator('.import-copy')).toContainText(`Fil ${song[0]} er allerede importert.`);
  await button(page.locator('.import-copy'), 'Avbryt').click();
  await choose(damaged);
  await expect(errorMessages(page)).toContainText(unreadable);
  expect(harm).toEqual([]);
});

test('#320: ondsinnede navn og innhold fra Dropbox og en delt mappe vises som tekst på alle sidene', async ({
  page,
  context,
}) => {
  const harm = await watchHarm(context),
    source = 'https://www.dropbox.com/scl/fo/kilde/Bandet?rlkey=a',
    // Et sangboknavn kan ikke ha < og >.
    book = '&lt;img src=x onerror=hacked()&gt;';
  const mock = await dropboxMock(context, {sharing: true});
  mock.shareForeign(source, {
    files: {
      [`/${image}/${image}.cho`]: `{t: ${attack}}\n[C]${attack}`,
      [`/${image}/${image}.setlist`]: JSON.stringify({
        version: 1,
        id: 'fremmed',
        name: attack,
        createdAt: 1,
        items: [
          {id: attack, type: 'song', songId: 'borte', title: `Borte ${attack}`, key: attack},
          {id: 'b', type: 'reminder', text: attack},
        ],
      }),
    },
  });
  await page.goto(url);
  await expect.poll(() => Boolean(mock.find('/.app/library.json'))).toBe(true);
  mock.rename('/Songbooks/Standard', `/Songbooks/${book}`);
  mock.put(`/Songbooks/${book}/Private/egen.cho`, `{t: Egen ${attack}}\n[C]${attack}`);
  mock.put(
    '/.app/imports.json',
    JSON.stringify({version: 1, imports: {bandet: {name: image, folder: source, songbookId: 'standard'}}}),
  );
  await go(page, 'Synkronisering');
  await importListChecked(page);
  await page.locator('#dropbox-sync').click();
  await expect(page.locator('#import-list .row-title')).toHaveText([image]);
  await expect(page.locator('#import-list .row-metadata > span').first()).toHaveText(book);
  await expect.poll(async () => (await savedSongs(page)).length).toBe(2);

  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText([attack, `Egen ${attack}`]);
  await page.locator('#song-list .row-choice').first().click();
  await expect(page.locator('#song-title')).toHaveText(attack);
  await expect(page.locator('#song-body')).toContainText(attack);
  await go(page, 'Sangbøker');
  await expect(page.locator('#songbook-list .row-title')).toHaveText([book]);
  await go(page, 'Setlister');
  await expect(page.locator('#setlist-list .row-title')).toHaveText([attack]);
  await page.locator('#setlist-list .row-choice').click();
  await expect(page.locator('#setlist-items .row-title')).toHaveText([`Borte ${attack}`, attack]);
  await page.locator('#setlist-items .row-choice').first().click();
  await expect(page.locator('#setlist-entry .setlist-entry-detail')).toHaveText(attack);
  await go(page, 'Publisering');
  await expect(page.locator('#publication .row-title')).toHaveText([`Egen ${attack}`]);
  await goSearch(page);
  await field(page).fill('ond');
  await expect(hits(page)).toHaveCount(2);
  expect(harm).toEqual([]);
});

test('#315, #316: en ondsinnet fil fra GitHub vises som tekst i forhåndsvisningen, og overalt når den er importert', async ({
  page,
  context,
}) => {
  const harm = await watchHarm(context);
  await dropboxMock(context);
  await context.route('https://raw.githubusercontent.com/**', route =>
    route.fulfill({
      contentType: 'text/html',
      body: [
        `{title: ${attack}}`,
        `{artist: ${attack}}`,
        `{key: ${attack}}`,
        `{time: ${attack}}`,
        '{soc}',
        `[D]${attack}`,
        `[${image}]Ord`,
        `{comment: ${attack}}`,
        '{eoc}',
        '{chorus}',
        `{x_ukjent: ${attack}}`,
        `{start_of_verse: Del ${attack}}`,
        `{sog label="${image}"}`,
        `${attack} | D . |`,
        '{eog}',
      ].join('\n'),
    }),
  );
  // Taggene appen ikke kjenner, er ryddet (#324): artisten og navnet på delen er kommentarer, og resten er borte.
  const showsCleaned = async () => {
    await expect(page.locator('#song-body .comment').first()).toContainText(attack);
    await expect(page.locator('#song-body .comment').last()).toContainText(`Del ${attack}`);
    await expect(page.locator('.unknown')).toHaveCount(0);
    await expect(page.locator('#song-body')).not.toContainText('x_ukjent');
  };
  await page.goto(url);
  await goSearch(page);
  await field(page).fill('road');
  await onlineHits(page).first().click();
  await expect(page.locator('#song-title')).toHaveText(attack);
  await expect(page.locator('.song-metadata .song-key').first()).toHaveText(attack);
  await expect(page.locator('.chorus').first()).toContainText(`[${image}]Ord`);
  await expect(page.locator('.chorus .comment').first()).toContainText(attack);
  await showsCleaned();
  await expect(page.locator('#chart-dock')).toContainText(image);

  await button(page.locator('.preview-origin'), 'Importer').click();
  await button(page.getByRole('dialog', {name: 'Importer i sangbok', exact: true}), 'Fortsett').click();
  await expect(page.locator('.message').filter({hasText: `«${attack}» er importert`})).toBeVisible();
  for (const mode of ['Visning', 'Rediger']) {
    if (mode === 'Rediger') await button(page, 'Rediger').click();
    await expect(page.locator('#song-title')).toHaveText(attack);
    await showsCleaned();
    await expect(page.locator('.chorus').first()).toContainText(`[${image}]Ord`);
  }
  await page.locator('#back').click();
  await expect(hits(page).first().locator('.row-title')).toHaveText(attack);
  await goSongs(page);
  await expect(page.locator('#song-list .row-title')).toHaveText([attack]);
  await go(page, 'Setlister');
  await page.locator('#add-setlist').click();
  await button(page.getByRole('dialog', {name: 'Opprett i sangbok', exact: true}), 'Fortsett').click();
  await page.getByLabel('Navn', {exact: true}).fill('Liste');
  await button(page, 'Lagre').click();
  await page.locator('#add-setlist-item').click();
  await page.getByRole('menuitem', {name: 'Sanger', exact: true}).click();
  await page.getByRole('option').first().click();
  await button(page, 'Legg til').last().click();
  await expect(page.locator('#setlist-items .row-title')).toHaveText([attack]);
  await go(page, 'Publisering');
  await expect(page.locator('#publication .row-title')).toHaveText([attack]);
  expect(harm).toEqual([]);
});
