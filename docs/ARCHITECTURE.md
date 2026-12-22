# Arkitektur

> **Her står:** det koden ikke sier selv, det vil si lagdeling og grenser, kanaler, offline, Dropbox-strukturen og regler for synk og lagring der et brudd kan koste brukerdata.
>
> **Ikke her:** hva modulene gjør, oppførsel i brukergrensesnittet eller begreper.

## Lag og avhengigheter

Statisk HTML, CSS og TypeScript bygget med Vite. Ingen backend, skydatabase, Dropbox-SDK eller CDN ved kjøring.

| Mappe | Ansvar | Grense |
| --- | --- | --- |
| `src/core/` | Typer, feil og små felles konstanter og fabrikker: sangdata, lokal journal, Dropbox-kontrakt, faste stier og lagringsnøkler, feilkoder, filgrenser | Importerer ingen andre lag |
| `src/domain/` | Regler for sang, ChordPro-tolkning, personlig lag, sangbok, setliste | Ingen DOM, lagring eller Dropbox |
| `src/storage/` | IndexedDB og localStorage per kanal, unntatt synkens egne poster, som `src/sync/` eier | Ingen nettkall |
| `src/adapters/` | Dropbox: OAuth/PKCE, HTTP, ratebegrensning. Henting av sangfiler fra GitHub | Ingen domenelogikk |
| `src/sync/` | Synk-motor, synktilstand og journalens økter i IndexedDB, Dropbox-plan, diagnostikk | Ingen DOM |
| `src/ui/` | Ren DOM uten rammeverk | Eier visning, ikke lagringsbetydning |
| `scripts/`, `.github/workflows/` | Bygg og publisering | Se [TESTING](TESTING.md) |

Tabellen lister lagene i `src/` med laveste lag først. Et lag importerer bare fra seg selv og lavere lag, og alle lag unntatt `core` kan bruke `src/environment.ts`. ESLint håndhever regelen (`eslint.config.mjs`).

Domenet importerer aldri Dropbox. Originalteksten er autoritativ; parserens struktur og DOM-en er avledet og skrives aldri tilbake som original. Kildehandlinger endrer avgrensede tekstområder og bevarer BOM, linjeskift, ukjente direktiver og uberørt whitespace.

## Felles UI og layout

Én implementasjon per kontrolltype, brukt fra alle steder med innhold, tilstand og callbacks som parametere. Felleskomponenten eier form, tilgjengelighet og betjening; bruksstedet eier domenehandlingen. Varianter bygges ved komposisjon, ikke lokale kopier.

| Fil | Eier |
| --- | --- |
| `src/theme.css` | Farger, fonter, bredder, dialogmål |
| `src/ui/layout.ts` | Aktiv hovedflate, viewport, målt header- og verktøylinjehøyde |
| `src/ui/controls.ts`, `dialog.ts` | Knapper, felt, brytere, dialogramme og -livssyklus |
| `src/ui/list-controls.ts` | Listerader, overskrifter og velgere (H01/H04, L01/L05, D09/D10) |
| `src/ui/messages.ts`, `message-rules.ts` | Meldingsboksen (M01): stabelen, og når meldinger vises og forsvinner |
| `src/ui/app-interactions.ts` | Tastaturmarkering (`data-keyboard-focus` på roten) og appens egen tekst- og kontekstbetjening |

Normative mål står i [DESIGN](DESIGN.md).

## Kanaler

Produksjon og test er to fullt adskilte PWA-er på samme origin (`geirskoglund.github.io`).

| Egenskap | Produksjon | Test |
| --- | --- | --- |
| Sti og worker-scope | `/hobos-songbook/app/` | `/hobos-songbook/test/` |
| Appnavn | Hobo's Songbook | Hobo's Songbook Test |
| Namespace (IndexedDB, cache, localStorage-prefiks) | `hobos-songbook-production` | `hobos-songbook-test` |
| Dropbox-app | `hobos.songbook.app` | `hobos.songbook.test.app` |
| Dropbox klient-ID | `9hivdq3nxrgtquz` | `le5cddh388klcjz` |

- `src/environment.ts` er eneste kilde for kanalens identitet. SHA og PR er bare byggmetadata; ingen lagringsnavn følger dem.
- Navnene hindrer kollisjon, men skript på samme origin er ikke sikkerhetsisolert fra hverandre. Data kopieres aldri automatisk mellom kanalene.
- Ingen root-worker for `/hobos-songbook/`.

## Vern i nettleseren

Bygget legger en Content Security Policy i `index.html` (`scripts/content-security.mjs`), siden GitHub Pages ikke kan sende egne headere.

- Alt som ikke er tillatt der, stanses av nettleseren. En ny adresse, eller et skript, en stil eller en fil på en ny måte, krever en endring der.
- En arbeidstråd med egen filadresse følger ikke vernet. Arbeidstråder startes derfor fra kode som ligger i appen (`?worker&inline`). En slik følger service workeren bare når siden gjør det; `src/app-update-flow.ts` ber derfor service workeren ta over en side som er åpnet utenom den.
- Service workeren er heller ikke omfattet. Den kjører bare appens egne filer og henter ingenting utenfra.
- Utviklingsserveren har ikke vernet. E2E-testene kjører mot bygget og feiler ved ethvert brudd.

## Lokal lagring

IndexedDB har skjemaversjon 5 med lagrene `songs`, `personal`, `songbooks`, `setlists` og `sync`.

- Oppgraderinger er additive. Eldre versjoner oppgraderes uten nullstilling. Ukjent nyere versjon eller avvikende nøkler avvises uten å slette noe.
- Ingenting slettes ved appstart, oppdatering eller publisering.
- Lokale skrivinger til sang, personlig lag og bok tar `sync` med i samme transaksjon og øker en varig generasjon. Lagring er bekreftet først ved `oncomplete`.
- `add` overskriver aldri en eksisterende sang. Sletting av bok etterlater tombstone med ID og navn.
- Personlig lag (`personal`, format 3) ligger separat fra originalen. Ankre er logiske linjer (`line:N`) og UTF-16-tegnspenn, uten kopi av originaltekst. Ved tekstendring går laget gjennom `reconcilePersonal`: notater beholder posisjon, sikre markeringer justeres og usikre fjernes.

localStorage-nøkler, alle med prefikset `<namespace>:`:

| Nøkkel | Innhold |
| --- | --- |
| `display` | Valgene i Innstillinger, også hva sangradene viser i Sanger og i setlister, og tema |
| `app-versions` | SHA og PR for versjonene enheten har hatt (de siste 100), så «Appen er oppdatert.» ikke gjentas for en versjon brukeren ikke har bedt om |
| `songbook-filter` | Valgt sangbok; tom streng betyr Alle |
| `sync-diagnostics-v1` | Inntil 20 lokale synkrapporter |

Dropbox-tilkoblingen, med access- og refresh-token, og ventetiden Dropbox sist ba om ligger i en egen IndexedDB-database, `<namespace>-dropbox`, som også en arbeidstråd når (`src/adapters/dropbox-saved.ts`). Tokens lagres ikke andre steder. Det eldre versjoner lagret i localStorage, flyttes dit ved oppstart. En endring meldes til de andre fanene.

## Offline og oppdatering

- Workbox genererer én `sw.js` per kanal med alt appskallet i precache, også fonter og ikoner. Ingen runtime-cache av Dropbox eller eksterne tjenester. Bred `cleanupOutdatedCaches` er av.
- Søket hos LRCLIB (`src/adapters/lyrics.ts`) går bare på nettet, uten cache, og svaret holdes bare i minnet.
- Registeret over sangfiler ([SONG_REGISTER](SONG_REGISTER.md)) følger med i precache som en egen fil. Det leses først når søket trenger det (`src/domain/song-register.ts`), aldri ved oppstart, og legges aldri på Dropbox.
- `<html>` får `data-ready` først når workeren er ferdig installert og appen kan brukes uten nett. Merket vises ikke; E2E-testene venter på det.
- `src/app-updates.ts` ser etter oppdatering ved oppstart, fokus, nettilbakekomst og hvert minutt mens appen er synlig. `updateViaCache: none`.
- Varsel om ny versjon krever at den ventende workeren melder en annen SHA eller PR enn den som kjører (`src/worker-build.ts`). `waiting` eller `controllerchange` alene er ikke nok.
- Aktivering krever eksplisitt trykk (`SKIP_WAITING`). Omlasting venter på lagringskøen og stopper ved ulagret arbeid eller lagringsfeil.
- Loggen «Hva er nytt» legges inn i appen ved bygging (`scripts/whats-new.mjs`), med datoer fra merge-historikken til `master`. Bygget krever derfor hele git-historikken og stopper uten den.
- `src/ui/update-view.ts` lagrer et engangsøyeblikksbilde av visningen i `history.state`, slik at brukeren kommer tilbake til samme side, sang og lesested. Originaltekst kopieres ikke dit.

## Privat Dropbox-synk

### Tilgang

Begge Dropbox-appene er App Folder med `account_info.read`, `files.metadata.read`, `files.content.read`, `files.content.write`, `sharing.read` og `sharing.write`. Redirect er kanalens eksakte adresse.

- OAuth med PKCE S256 og offentlig klient-ID. Verifier og state ligger i `sessionStorage` i ti minutter og brukes én gang.
- Tokens skrives aldri til synkfiler, byggmetadata eller worker-cache. Fornyelse serialiseres mellom faner.
- Bare bekreftet `invalid_access_token` eller `invalid_grant` fjerner lagret tilkobling. HTTP 401 uten slik kode, 403, serverfeil og venting beholder den.
- Avslag eller kontobytte ved etterfølgende samtykke til delingstilgang beholder vanlig filtilgang.

### Mappestruktur i app-mappen

```text
/Songbooks/<sangbok>/Private/<sang>.cho   egne sanger
/Songbooks/<sangbok>/Private/<navn>.setlist  setlister: ID, navn og elementer; sanger med sky-ID, sist kjent tittel og toneart
/Songbooks/<sangbok>/Shared/<sang>.cho    publiserte sanger
/Songbooks/<sangbok>/Import/              opprettes for hver sangbok
/Songbooks/<sangbok>/Import/<import>/     kopi av importens delte mappe med kildens undermapper
/Songbooks/<sangbok>/Originals/<fil>      bare i eldre sangbøker: uendret kopi av importert fil; nye lages ikke
/Songbooks/<sangbok>/Deleted/             arkiv for filer som er tatt ut av appen
/Deleted/<sangbok> YYYY-MM-DD HHmm/       arkiv av slettet bokmappe
/.app/library.json                        manifest: bøker, sanger, setlister, fil- og mappekoblinger, slettemarkører for sanger og setlister, målbok for slettede bøker
/.app/songs/<sang-ID>.json                personlig lag og original-rev/SHA-256
/.app/mutation.json                       delt skrivevern (CAS)
/.app/upload-index.json                   proveniens for opplastinger som ikke er ferdige
/.app/uploads/<operasjons-ID>.cho         midlertidig fil før plassering
/.app/sync-errors.json                    opplastede diagnoserapporter
/.app/imports.json                        registrerte importer: navn, delingslenke og sangbok-ID; importer slettet med innhold som ikke er fjernet ennå
/.app/import-state.json                   per import: kildens fil-ID-er koblet til sang- eller setliste-ID og kopi, og en cursor per kildemappe
```

- Sangens ID og personlige lag skrives aldri inn i `.cho`-filen.
- En setlistefil skrives under skrivevernet med forventet rev og bærer setliste-ID-en. Første opplasting går via mellomlageret og opplastingsindeksen som for sangfiler. En ny fil uten kobling får ID-en i filen når ingen kobling eller slettemarkør har den, ellers en ny, og filen skrives ikke om for det. Ellers følger setlistefiler reglene for sangfiler.
- Innholdet i en slettet sangbok følger målboken (regel 5). Målboken brukeren velger ved sletting eller i svaret på spørsmålet om innholdet, lagres som `target` (sky-ID) på bokens oppføring i manifestet, og gjelder på alle enheter. Er boken alt slettet i manifestet, gjelder målboken som ble lagret der først. Sangene og setlistene den lokale slettingen flyttet, også de som ikke er lastet opp, flyttes dit én gang, hvis de fortsatt står i enhetens eget mål; slettejournalen husker hva slettingen flyttet, og `followedDeletions` i synktilstanden hvilke slettinger som er fulgt. Enhetens egne slettinger som ikke er skrevet ennå, regnes med når målet følges. Er målboken ny for enheten, venter sangene og setlistene til Synkroniser. Er målboken også slettet, følges dens lagrede mål videre. Uten gjeldende målbok gjettes ingen målbok; innholdet venter (regel 5).
- `imports.json` skrives alene med forventet rev, uten skrivevernet, og leses på nytt etter hver fullført manuell Synkroniser. Feltreglene sjekkes mot den ferskeste listen før skriving.
- Nye filnavn kommer fra importert filnavn eller sangtittel. Kollisjoner (uavhengig av store/små bokstaver og NFC) får `(2)`, `(3)` osv. Ingen fil overskrives.
- Manuell Synkroniser oppdager nye `.cho`-filer i Private og nye mapper under `/Songbooks/`. En omdøpt kjent mappe følges via Dropbox-ID og blir navneendring på samme bok. Andre mapper skannes ikke.
- Filer over 10 000 000 byte hoppes over. De regnes aldri som slettet.

### Lokal synktilstand

Lageret `sync` har `private-local-v1` (generasjon, slettemarkører, aktive økter), `private-account-v1:<konto-ID>` (felles basis, rev-er, metadataindeks, reservasjoner, konfliktvalg, journal) og `imports-v1:<konto-ID>` (sist leste importliste, vist uten nett). Kontotilstanden har også `sharedImports`: sist leste `import-state.json` og hver imports hentestatus på denne enheten. Konto-ID er kontogrensen; e-post er bare visningstekst. `bindings` oversetter mellom lokale ID-er og sky-ID-er for sangbøker, sanger og setlister, slik at lokale poster og setlister beholder sine ID-er og referanser. Synktilstanden fører sanger og setlister etter sky-ID, hver filtype i egne kart: sangenes `reservations` og `bases`, setlistenes `setlistReservations` (stien som er reservert før første skriving, og filens ID) og `setlistBases` (innholdet og rev-en enheten og Dropbox sist var enige om). Journalen fører også sangene og setlistene brukeren har slettet på enheten (`deleted`), etter filtype; bare de får slettemerke ved neste synk. ID-en i en setlistefil er sky-ID-en. Har biblioteket koblet en fil til en annen ID enn enheten ga den før koblingen ble skrevet, gjelder bibliotekets ID: enheten binder sin lokale ID til den og forkaster grunnlaget, for sanger og setlister likt.

### Regler synk-motoren må holde

Dropbox har ingen transaksjon over flere filer. Reglene under erstatter den.

**Identitet og sletting**

1. Første samordning kobler bare entydige par: bøker med samme normaliserte navn, sanger med samme ikke-tomme opprinnelige filnavn i samme bok. Ingen matching på tittel og ingen gjetning ved flere kandidater.
2. Fravær er ikke slettingsbevis, verken for sangfiler eller setlistefiler. Tilgangsfeil, ufullstendig paginering, store filer og manglende manifestoppføring sletter aldri lokale data.
3. Bekreftet fysisk sletting av en kjent sangfil eller setlistefil, eller av en bokmappe med sanger, gir slettemarkør og fjerner sangen med dens personlige lag, eller setlisten, lokalt ved Synkroniser, også når den er endret lokalt, med mindre samme ID er bekreftet i en aktiv bok.
4. Flytting mellom Private og Shared beholder identiteten, og en fil flyttet til en annen sangboks `Private` tar sangen eller setlisten med til den boken. Flytting til `Originals`, bokens `Deleted` eller ut av sangbøkene (utenfor en sangboks mappe) tar sangen eller setlisten ut av appen med slettemarkør, men filen beholdes. Sletting i appen er slettemarkør i manifestet og flytting av filen til bokens `Deleted`. Appen leser aldri innhold i `Deleted`, og endrer, flytter eller sletter aldri noe der.
5. En slettet bokmappe arkiveres i `/Deleted/` først når alle overføringer er bekreftet i manifestet og ingen kobling, sang eller setliste, peker på boken. Innhold i en slettet sangbok følger gjeldende målbok: målboken som ble lagret med slettingen, fulgt videre til en aktiv bok hvis den også er slettet. Uten gjeldende målbok venter innholdet på brukerens valg, også når bokmappen er slettet for hånd, og bokmappen arkiveres ikke før.

**Skriving**

6. Alle filskrivinger bruker forventet rev eller streng add. Overskriving er aldri tillatt.
7. Muterende synk tar skrivevernet i `/.app/mutation.json` før den leser fersk basis, og slipper det først etter manifestkvittering. Andre enheter venter. Vernet virker bare mellom klienter som følger protokollen. En kjøring fornyer vernet omtrent hvert minutt, betinget på sin egen rev, og aldri etter at den er ferdig; en kjøring som tar enhetens eget gamle vern, fornyer det før den gjør noe annet, og lander en sen fornyelse fra en tidligere kjøring på enheten først, skrives fornyelsen på nytt fordi vernet fortsatt har enheten som eier; mislykkes fornyelsen, stopper kjøringen straks uten flere endringer i Dropbox. Hvert steg venter først på en fornyelse som er underveis, og sender en som er forfalt, så en enhet som våkner, handler ikke på noe den leste etter at den ble tatt over. En annen enhet noterer vernets rev og når den selv så den først; uendret i 3 minutter tar neste kjøring over uten dialog, betinget på den reven, og enheten ser på vernet igjen av seg selv når de 3 minuttene er gått, mens appen er åpen. Taper overtakelsen, venter enheten og ser på vernet igjen 3 minutter senere. Klokker på ulike enheter sammenlignes aldri, og et utskiftet vern tas aldri over. Den som tar over, plasserer den forlatte eierens første opplastinger som ligger i mellomlageret, etter eieren i opplastingsindeksen; er sangboken slettet, plasseres filen der innholdet i den slettede sangboken skal. Et krav fjernes når filen er plassert eller ikke lenger ligger i mellomlageret; nekter Dropbox plasseringen, stopper kjøringen med feilen, og neste Synkroniser prøver igjen. Har en annen enhet sluppet vernet med uferdige første opplastinger, og står kravene deres uendret i 3 minutter etter enhetens egen klokke, plasserer neste kjøring dem på samme måte uten dialog, mens den holder vernet. Et krav uten eier, skrevet av eldre kode, regnes som en annen enhets når enheten ikke selv har filen i mellomlageret. En enhet som finner vernet tatt, forkaster egne uferdige flyttinger, første opplastinger og krav, og planlegger på nytt; en forespørsel den alt hadde sendt, ryddes opp av neste Synkroniser.
8. Rekkefølgen er sangfil, så personlig sidefil, så manifest. Manifestet kvitterer bare ferdig filarbeid.
9. Nye filer lastes først opp til en unik sti i `/.app/uploads/`, registreres i `upload-index.json`, og flyttes så til målmappen med `autorename:false`. Andre enheter tolker dermed ikke en halvferdig fil som en ny sang.
10. Flytting og mappeoppretting skjer med Dropbox-ID og mappe-ID-relative mål, slik at omdøping underveis ikke flytter feil. Sangfiler, setlistefiler og mapper flyttes og slettes gjennom navneromskøen. Køen godtar bare oppføringstyper den kjenner, og kontrollerer hver oppføring mot journalen og fersk plassering før kallet. En setlistefil flyttes som en sangfil, med enhetens egen kobling eller koblingen i manifestet som fullmakt, når koblingen har filens ID. Flytting til `Deleted` godkjennes av slettemarkøren: køen flytter bare en fil hvis ID står i en slettemarkør, og bare til `Deleted` i sangbokmappen filen ligger i.

**Avbrudd og nye forsøk**

11. Intensjoner, reserverte ID-er og navn, økt-ID-er og jobb-ID-er journalføres før nettkallet. Et avbrutt eller tapt svar kan da prøves igjen uten dubletter.
12. Et kall med ukjent utfall regnes som sendt. Det spilles ikke av på nytt fra ID, men avklares mot jobbstatus eller faktisk plassering i en fersk metadataindeks. Til det er avklart, beholdes skrivevernet.
13. Synkøkt og lokal generasjon kontrolleres mot lokal lagring én gang før hvert steg som endrer noe i Dropbox, og i den lokale commit-transaksjonen. Konto og åpen sang sjekkes i minnet før hvert nettkall; en sang som åpnes i en annen fane, meldes til de andre fanene og stopper kjøringen der straks. Synkmotoren kjører i en egen arbeidstråd (`src/sync/engine-worker.ts`), så den ikke kan stoppe skjermen; skjermen eier køen mellom fanene, statusen, konfliktvalgene og tidsloggen (`src/sync/controller.ts`). I en synkkjøring åpner skjermen og arbeidstråden lagringen én gang hver, og slipper den når appen skal oppdateres. Et gammelt svar kvitterer aldri nyere lokale endringer.
14. Nettventing skjer aldri inne i en IndexedDB-transaksjon.

**Konflikter**

15. Hver identitet, også setlister, vurderes treveis mot felles basis. Hele det personlige laget sammenlignes. Ulike versjoner krever uttrykkelig valg; uavhengige lag får ingen oppdiktet felles basis.
16. Et original- og personvalg fra ulike grunnlag går én gang gjennom `reconcilePersonal`. Et kopivalg remapper ankrene.

**Import**

17. Importerte sanger og mottatte setlister står i manifestet som andre sanger og setlister, med `origin.kind: external` og import-ID som `sourceId`. Synken laster dem ned og synker sangenes personlige lag, men laster aldri opp innholdet. Bare hentingen skriver i og flytter kopier til `Import/<import>/` for importer som finnes eller venter på å bli fjernet med innhold. Filer i importmappen fra en import som ikke lenger finnes, flyttes av den vanlige synken når sangboken slettes med målbok, til samme sti under målbokens `Import/`. En import i en sangbok som er slettet med målbok, får målboken i `imports.json` ved manuell Synkroniser, og hentingen flytter kopiene dit som ved flytting i kilden. Arkiveringen av boken venter på det; en automatisk kjøring venter uten nytt forsøk.
18. Henting skjer bare ved manuell Synkroniser, under skrivevernet, etter at sangbokmappene finnes og før sangene synkes. Hver kildemappe fortsettes fra sin cursor, fordi Dropbox ikke lister en delingslenke rekursivt. Uendret kilde gir ett kall per mappe og ingen nedlasting.
19. En kopi er oppdatert når kildens `content_hash` og kopiens rev er de samme som da appen skrev den. Ellers lastes kildefilen ned og skrives med forventet rev eller streng add.
20. Kildens fil-ID følger filen ved navneendring og flytting. En ny fil med samme sti som en fjernet fil får samme sang- eller setliste-ID. En sang som forsvinner fra kilden, beholdes. En setliste som forsvinner, fjernes med kopien i importmappen. Gir kilden en annen fil navnet til en beholdt sang i samme import, fjernes den beholdte sangen på samme måte, og kildens fil får navnet.
21. `import-state.json` skrives før manifestet, så et avbrudd aldri gir to sanger for samme kildefil.
22. Svar fra delingslenken stopper bare den ene importen. Nett-, tilgangs- og ratefeil stopper synken som ellers.
23. Sletting av en import fjerner den fra `imports.json`, og ingen enhet henter den mer. Slettes den med innhold, står den i `removals` til en manuell Synkroniser har fjernet innholdet. Synken gjør da sangene med importens `sourceId` til bekreftet slettede før flettingen, sletter `Import/<import>/` med innhold som en egen sletteoppføring i navneromskøen, og fjerner oppføringen fra `removals` først etter at manifestet er skrevet. Et avbrudd fullføres av neste manuelle Synkroniser på hvilken som helst enhet. Er mappen omdøpt eller flyttet, blir den liggende.
24. En ny import med samme navn og sangbok som en slettet import tar over sangene som ligger igjen i mappen. Samme sti er samme sang, som i regel 20, og sangene beholder ID og personlig lag.

### Når synk kjører

- Første tilkobling samordner med nedlasting. Senere oppstart og nettretur kan bare laste opp ventende arbeid.
- Bare manuell Synkroniser laster ned og gjenåpner utsatte konflikter. Ingen polling eller bakgrunnsnedlasting.
- En tidtaker starter synk bare i to tilfeller, mens appen er åpen: enheten holder låsen og venter på en jobb hos Dropbox (etter omtrent ett minutt, og når appen blir synlig igjen), eller enheten venter på en annen enhets lås (når låsen har stått uendret i 3 minutter).
- Web Locks serialiserer synk mellom faner. Uten Web Locks stopper Dropbox-arbeidet, men lokal bruk fortsetter.
- En åpen sang eller setliste pauser synk gjennom den samme redigeringsøkten. En forlatt økt etter krasj krever vanlig manuell synk før automatisk opplasting fortsetter.

### Dropbox-grenser

- Batcher med opptil 100 oppføringer (`move_batch_v2`, `delete_batch`, `create_folder_batch`, `upload_session/finish_batch_v2`). Append-grupper holdes under 150 MiB. HTTP 200 kan inneholde delvise feil per oppføring.
- Inntil fire samtidige lesinger eller opplastinger. Etter HTTP 429 én om gangen resten av kjøringen.
- Ved HTTP 429 eller skrivelås følges `Retry-After`. Høyst to ekstra forsøk per forespørsel og 30 s samlet venting per kjøring; deretter SYNC-007.
- 30 s tidsgrense per nettkall. Statussjekk av en batchjobb høyst seks ganger innenfor 5,5 s.

Kontrakten er Dropbox' egen dokumentasjon: [Performance](https://docs.dropboxapi.com/dropbox-api/docs/performance), [API-spec](https://github.com/dropbox/dropbox-api-spec) og [stityper](https://docs.dropboxapi.com/dropbox-api/docs/technical-reference/request-response-formats).

### Diagnostikk

- Feilkodene `SYNC-001` til `SYNC-024` er konstanter i [failure.ts](../src/core/failure.ts). `SYNC-023` er ubrukt og gjenbrukes ikke.
- En rapport inneholder tilfeldig hendelses-ID, tid, byggidentitet, feilkode, steg, siste 30 API-operasjoner uten argumenter, Dropbox-request-ID-er og filtrerte plattformopplysninger.
- Rapporten inneholder aldri tokens, konto-ID, e-post, sang- eller boknavn, private stier, rå feiltekst eller API-svar.
- Opplasting til `/.app/sync-errors.json` går bare til kontoen som laget rapporten, og påvirker ikke synkresultatet.
