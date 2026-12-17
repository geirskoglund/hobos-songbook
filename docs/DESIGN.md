# Designprinsipper

> **Her står:** bindende designregler og mål som ikke står i CSS-en, navneindeksen med komponent-ID-er og SVG-er, og ikonregisteret.
>
> **Ikke her:** produktoppførsel, funksjonsbeslutninger eller kontrollrapporter.

## Bruk av designsystemet

Bruk [navneindeksen](#navneindeks) for komponentnavn, ID-er og SVG-er. Entydige navn er tilstrekkelig. Bevar navn og ID-er.

- Godkjent designgrunnlag, komponentkart og ikonbibliotek er bindende ved alt UI-arbeid. Nye eller avvikende kontrolltyper krever uttrykkelig produktavklaring. Seneste uttrykkelige produktavklaring styrer og innarbeides i gjeldende dokumentasjon. Designgrunnlaget styrer farge- og fontroller; riktig enkelt-SVG og komponentvariant styrer geometri og komponentens tekststørrelser. Ikonregisteret styrer ikonform og betydning. Reell motstrid som disse reglene ikke løser, avklares før en lokal utforming innføres.
- Skjermbildeskisser ved nåværende og fremtidige issues beskriver ønsket funksjon, innhold og flyt. Dersom skissen avviker fra eksisterende avklart design, legges det avklarte designet til grunn. Avvikende farger, former, marger eller menyknapper i en skisse er ikke en designendring; det krever en uttrykkelig produktbeslutning.
- Innfør komponenter ved konkret behov. Katalogen skal ikke implementeres på forhånd.
- Sjekk først om komponenten finnes. Hvis ikke, implementer den én gang som en felles, gjenbrukbar komponent.
- Alle brukssteder bruker samme implementasjon med parametere og varianter. Ikke lag lokale kopier.
- Overordnet layout vedlikeholdes ett sted. Se [arkitekturen](ARCHITECTURE.md#felles-ui-og-layout).
- Generelle meldinger vises i meldingsboksen (M01), og synk og manglende nett med ikonene i N01. Ingen andre generelle statusindikatorer.
- Ingen særskilt Takt-kontroll: samme generelle tekstlige verdikontroll som toneart.
- Komponentene N01, N02, L01, L03–L06, D01–D06, E01 og F01–F06 er rekonstruert fra oppgitte godkjente SVG-er og må ikke tolkes som nye produktbeslutninger.

Oppgaven bestemmer funksjon og innhold; designets eksempeltekst utvider ikke bestillingen. Avklar bare manglende eller tvetydig design.

### Fokus og tilstand på kontroller

Gule eller gylne «aktiv»-rammer, fokusrammer og hoverrammer rundt kontroller skal ikke forekomme. Dette gjelder gjennomgående for menyer, rader, felt, verdikontroller og dialoghandlinger. Trykk med mus, berøring eller penn og programmatisk fokusretur skal ikke etterlate en dekorativ ramme. Fokus, fokusretur, markør og skjermtastatur beholdes funksjonelt. Dette gjelder også dialogoverskrifter med programmatisk startfokus: de skal ikke få nettleserens blå eller automatiske fokusramme. E03/E04 beholder de spesifiserte 26 px/500 i vanlig overskrift og 18 px i handlingene.

Tastaturnavigasjon har en diskret, 1 px fokusmarkering i den eksisterende Sekundærtekst-rollen, trukket 2 px inn for å unngå klipping og ekstra rammer utenfor kontrollen. Tab, piltaster, Home/End og Page Up/Down aktiverer markeringen; neste pekertrykk fjerner den. Samme regel brukes av alle felleskontroller, også felt som nettleseren ellers ville ha markert etter berøring. Ingen lokal gul/gyllen fokusvariant innføres. Fargerollen som heter Handling/fokus i det opprinnelige grunnlaget er ikke en tillatelse til slike rammer; denne uttrykkelige produktavklaringen styrer kontrollfokus.

Vedtatte tilstander som valgt sangbok med flate/sjekkmerke, primærknappens fyll og sangredigeringens faktiske innholdsutvalg beholder sin betydning. De skal ikke brukes til å dekorere en kontroll som bare har fått fokus. D04: Valgt radiopunkt følger aksentrollen; kontrollfokus følger den felles, dempede tastaturmarkeringen. Ingen gul/gyllen aktiv- eller fokusramme rundt kontrollen.

### Målregler for komponenter i bruk

Alle mål er CSS-piksler. SVG-koordinater må leses relativt til selve komponenten, uten arkets ytterkant, eksempeltekst og oversettelsestransformasjoner. Normalgeometrien gjelder ved plass til vanlig enlinjet innhold. Høyder er minimum ved tekstbryting; bredder begrenses av viewport og safe-area. Lange navn/etiketter får vokse og brytes, og dialoginnhold rulles uten å krympe kontrollene eller skjule footeren. En responsiv tilpasning skal være felles for varianten og bevare fontroller, farger og form. Nettleserens avrunding av brøkstreker vurderes med liten måletoleranse.

| Komponent / variant | Normalgeometri og roller | Tilpasning og kilde |
| --- | --- | --- |
| N02, navigasjonspanel | Høyrestilt panel med rette hjørner, normalbredde 350 px og 19 px Inter. Ikonene er 24 px med 24 px venstre innrykk i raden; teksten starter 68 px inn, med 20 px luft etter ikonet. Aktiv rad bruker Hevet flate og vekt 600; ordinære rader vekt 400. | Panelet står inntil høyre kant av appens ramme, begrenses av viewport og går fra headeren til tilgjengelig skjermbunn. Innstillinger er bunnforankret. [N02](design/komponenter/Komponenter/N02_Navigasjonspanel.svg). |
| D02, navnefelt i felles navnedialog | Minst 59 px høyt, 18 px Inter Regular, radius 8 px, Overflate, Kontur og Primærtekst. Etikett 17 px. Innvendig tekstluft følger feltreferansen. | Feltet bruker tilgjengelig bredde og beholder høyden. Etiketten fokuserer feltet; feltgeometri og samlet betjeningsflate vurderes hver for seg. [D02](design/komponenter/Komponenter/D02_Tekstfelt_enlinjet.svg). D07/D08s små verdikontroller er egne varianter. |
| E02/E03/E04, dialog med 1/2/3 handlinger | Samme integrerte footer: minst 80 px handlinger, 18 px Inter, sekundærtekst på Overflate, primær Handling/fokus med Appbakgrunn som tekst. Normal ramme har radius 24 px og 32 px innvendig luft; vanlig dialogoverskrift er 26 px/500. | Bredden begrenses av viewport. Ikon/tekst kan stables ved smal bredde; lang tekst kan øke høyden. Skillelinje i E04 bare mellom likestilte sekundærhandlinger, med 12 px luft øverst/nederst. [E02](design/komponenter/Komponenter/02_Dialog_footer_1_handling.svg), [E03](design/komponenter/Komponenter/02_Dialog_footer_2_handlinger.svg), [E04](design/komponenter/Komponenter/02_Dialog_footer_3_handlinger.svg). |
| E01, fullskjerm | Rette ytterhjørner og samme footerhandlinger. | Fyller app-flaten: rammens bredde og hele høyden, med safe-area; ingen radius på skjermrammen. [E01](design/komponenter/Komponenter/E01_Dialog_fullskjerm.svg). |
| H04, kontekstmeny | Hevet flate, radius 16 px, 265 px bredde, 17 px Inter Regular. To enlinjede valg gir omtrent 139 px panelhøyde, med 24 px ikoner og inntrukket separator. | Menyen holdes innenfor viewport; lange handlingsnavn kan øke radhøyden. Den tidligere svake bakgrunnsnedtoningen beholdes: svart med 2/15 opasitet (`#0002`), også for D09/D10. [H04](design/komponenter/Komponenter/06_Kontekstmeny.svg). |
| D09/D10, verdifelt | Minst 68 px høyt, 23 px Inter Regular, radius 16 px, Overflate/Kontur. Ett felles felt og én valgliste. Kontekstuell ikonoverskrift er 22 px/500, også når D10 komponeres med E03-footer. | Feltet fyller popupens innholdsbredde. Lange navn kan brytes og øke høyden. D10s separator over Ny sangbok er trukket 22 px inn fra listens ytterramme på begge sider. [D09](design/komponenter/Komponenter/07_Sangbokvelger_kun_valg.svg), [D10](design/komponenter/Komponenter/07_Sangbokvelger.svg). |
| L01, listerad | Én rad for alle lister: tittel i Inter 500, 3vw begrenset til 21–24 px, linjehøyde 1,3; undertekst 15 px Sekundærtekst med 10 px over; 20 px luft over og under; 1 px skillelinje i Kontur med 45 % dekning. Listen bestemmer bare undertekst, radmeny (H04), statusikoner og radtrykk. H04 står ytterst til høyre, 60 px bred og like høy som raden. Statusikonene (24 px, Sekundærtekst, 8 px mellom) står rett foran H04, eller ytterst til høyre uten meny. Publisering kan i tillegg vise L05s hake ytterst til høyre. Raden går 12 px ut i sidemargen på hver side, med skillelinje, markering og valgt felt; innholdet står på linje med sidens innhold. Markering under pekeren og valgt felt dekker hele raden, også H04, med rette hjørner. Markeringen vises også etter berøring. | Tittel og undertekst brytes foran ikonene og menyen og øker radhøyden; ikoner og meny endrer ikke tittelens plass eller radens høyde. En rad uten radtrykk er ikke en knapp og får ikke fokus. [L01](design/komponenter/Komponenter/L01_Listerad.svg). |
| M01, meldingsboks | Minst 62 px høy med avrundede ender, 15 px Inter, tett flate og en dempet skygge under. Info: flate `#34493d`, kant `#637d6c`, knapp `#506b5b` og `info.svg`. Feil: flate `#603631`, kant `#9a5f56`, knapp `#85524b` og `varsel.svg`. Tekst og ikoner i Primærtekst. `kryss.svg` til høyre på alle meldinger, og høyst én fylt knapp i tillegg, begge med trykkflate på minst 44 × 44 px. | Nederst på skjermen, 24 px fra bunnen, på samme sted på alle sider. Ligger over innholdet, også H01 og handlingsfeltet i Publisering, men under dialoger. På mobil full bredde med 16 px luft på hver side; på bredere skjerm så bred som teksten, midtstilt. Knappen er høyrestilt ved siden av teksten, også på mobil, der teksten brytes over flere linjer. Blir det for trangt også for det, det vil si mer enn fire linjer, står knappen under teksten, fortsatt til høyre. Flere meldinger stables oppover med den nyeste øverst. Stabelen stopper under N01 og rulles, med de nyeste synlige først. Boksen glir inn nedenfra og toner ut; ved redusert bevegelse vises og forsvinner den direkte. |

Disse reglene presiserer implementerte komponenter; øvrige typer innføres først ved behov. Komponentvariantenes konkrete radier gjelder foran den generelle panel-/feltradien. En komponert D10 bruker dialogrammens 24 px når den har E03-footer, feltets 16 px og listens 17 px. En selvstendig D09 beholder picker-rammen. Alle brukssteder bruker de samme reglene; sidevise CSS-unntak skal ikke reparere en feil i felleskomponenten.

## Designreferanser

Godkjent designgrunnlag, komponentkart med 32 enkeltkomponenter og ikonregister v3 er bindende for alt UI-arbeid. Grunnlaget er levert med issue #23; nye eller avvikende kontrolltyper krever uttrykkelig produktavklaring. `design/grunnlag/` beskriver farger og typografi, `design/komponenter/` inneholder kart og enkelt-SVG-er, og `design/ikoner/` inneholder originalfiler. Repoet bevarer de redigerbare SVG-ene; PNG-forhåndsvisninger og det redundante ZIP-arkivet finnes i issuevedleggene. Individuelle SVG-er er geometrisk referanse; eksempelinnhold bestiller ikke nye funksjoner. Issueskisser endrer ikke vedtatt design; ved avvik brukes eksisterende avklart design.

Gjeldende avklaringer: kontroller får ingen gule/gylne aktiv-, fokus- eller hoverrammer; felles, dempet tastaturmarkering og stille fokusretur følger [DESIGN](#fokus-og-tilstand-på-kontroller). F06s kryss er historisk referanse; sangredigeringen bruker long press/outline og Fjern på ett valgt element. F05 følger notatet under flytting. Små verdikontroller er alltid énlinjet. Feilmeldinger i dialoger, som feltfeil og mislykket tilkoblingstest, bruker feilfargen `--error`; dialogrammen selv får aldri fokusramme. Øvrige avklaringer: bare mørkt tema i v1; hovedmenyen bruker hamburger; Råtekst har Avbryt/Lagre; dialogfootere med 1/2/3 handlinger gjenbrukes, og sangens små verdiredigerere bruker D07/D08 uten OK/Avbryt. Innstillinger vedlikeholdes i appen.

De fem godkjente statusikonene fra #37 er bevart uendret i ikonbiblioteket, inkludert status-slettet v18. Dropbox-glyphen er levert/godkjent av produktansvarlig, har transparent bakgrunn og beholder sin blåfarge. Synkronisering komponerer eksisterende paneler og E03/E04.

Runtimeikonene i `assets/ui-icons/` følger de bevarte referanseformene og brukes gjennom appens felles ikonregister. Fontfiler og lisenser ligger i `assets/fonts/` (Fontsource Inter, Gentium Book Plus og Cousine, latin med norske tegn). Referansearkene er ikke runtime-ressurser.

Sangbøker gjenbruker Setlisters L01, H01/H04 og felles D02/E03-navnedialog. D09 og D10 deler verdifelt og L05-rader; D10 har separat Ny sangbok-handling. D10 er selve popupen med kontekstuell overskrift og integrert E03-footer: Opprett i sangbok / Importer i sangbok med Avbryt/Fortsett før Råtekst/filvalg, eller Slett sangbok med konsekvensbeskrivelse og Avbryt/Slett. Feltet og den utvidbare listen ligger i samme popup, uten en ekstra Sangbok-header eller verdikopi. Sangbokikonet brukes i hovedmenyen, filterutløseren og én gang i hver popupheader. Menyrekkefølgen er Sanger, Setlister, Synkronisering, Sangbøker, Filer, bunnforankret Innstillinger.

### Navneindeks

Navn og stabile ID-er følger komponentbiblioteket.

| Navn i komponentbiblioteket | Stabil ID | Visuell referanse |
| --- | --- | --- |
| Toppfelt | `N01_Toppfelt` | [SVG](design/komponenter/Komponenter/N01_Toppfelt.svg) |
| Navigasjonspanel | `N02_Navigasjonspanel` | [SVG](design/komponenter/Komponenter/N02_Navigasjonspanel.svg) |
| Flytende handling | `H01_Flytende_handling` | [SVG](design/komponenter/Komponenter/01_Flytende_plussknapp.svg) |
| Verktøyknapp | `H02_Verktoyknapp` | [SVG](design/komponenter/Komponenter/04_Verktoyknapp.svg) |
| Fanevelger | `H03_Fanevelger` | [SVG](design/komponenter/Komponenter/05_Fanevelger.svg) |
| Kontekstmeny | `H04_Kontekstmeny` | [SVG](design/komponenter/Komponenter/06_Kontekstmeny.svg) |
| Listerad | `L01_Listerad` | [SVG](design/komponenter/Komponenter/L01_Listerad.svg) |
| Listerad – nummerert | `L03_Listerad_nummerert` | [SVG](design/komponenter/Komponenter/L03_Listerad_nummerert.svg) |
| Listerad – spesialelement | `L04_Listerad_spesial` | [SVG](design/komponenter/Komponenter/L04_Listerad_spesial.svg) |
| Listerad – valgbar | `L05_Listerad_valgbar` | [SVG](design/komponenter/Komponenter/L05_Listerad_valgbar.svg) |
| Listerad – separat handling | `L06_Listerad_separat_handling` | [SVG](design/komponenter/Komponenter/L06_Listerad_separat_handling.svg) |
| Meldingsboks | `M01_Meldingsboks` | [Målregler](#målregler-for-komponenter-i-bruk) |
| Visningspille | `D01_Visningspille` | [SVG](design/komponenter/Komponenter/D01_Visningspille.svg) |
| Tempopille | `D11_Tempopille` | [SVG](design/komponenter/Komponenter/D11_Tempopille.svg) |
| Liten verdikontroll – numerisk | `D07_Liten_verdikontroll_numerisk` | [SVG](design/komponenter/Komponenter/03_Liten_verdikontroll_Capo.svg) |
| Liten verdikontroll – tekstlig | `D08_Liten_verdikontroll_tekstlig` | [SVG](design/komponenter/Komponenter/03_Liten_verdikontroll_Toneart.svg) |
| Tekstfelt – enlinjet | `D02_Tekstfelt_enlinjet` | [SVG](design/komponenter/Komponenter/D02_Tekstfelt_enlinjet.svg) |
| Tekstfelt – flerlinjet | `D03_Tekstfelt_flerlinjet` | [SVG](design/komponenter/Komponenter/D03_Tekstfelt_flerlinjet.svg) |
| Valgkontroll – ett valg | `D04_Valgkontroll_radio` | [SVG](design/komponenter/Komponenter/D04_Valgkontroll_radio.svg) |
| Valgkontroll – av/på | `D05_Valgkontroll_bryter` | [SVG](design/komponenter/Komponenter/D05_Valgkontroll_bryter.svg) |
| Valgkontroll – skyver | `D06_Valgkontroll_skyver` | [SVG](design/komponenter/Komponenter/D06_Valgkontroll_skyver.svg) |
| Sangbokvelger – kun valg | `D09_Sangbokvelger_kun_valg` | [SVG](design/komponenter/Komponenter/07_Sangbokvelger_kun_valg.svg) |
| Sangbokvelger – med handling | `D10_Sangbokvelger_med_handling` | [SVG](design/komponenter/Komponenter/07_Sangbokvelger.svg) |
| Dialog – én handling | `E02_Dialog_en_handling` | [SVG](design/komponenter/Komponenter/02_Dialog_footer_1_handling.svg) |
| Dialog – to handlinger | `E03_Dialog_to_handlinger` | [SVG](design/komponenter/Komponenter/02_Dialog_footer_2_handlinger.svg) |
| Dialog – tre handlinger | `E04_Dialog_tre_handlinger` | [SVG](design/komponenter/Komponenter/02_Dialog_footer_3_handlinger.svg) |
| Dialog – fullskjerm | `E01_Dialog_fullskjerm` | [SVG](design/komponenter/Komponenter/E01_Dialog_fullskjerm.svg) |
| Akkordskjema | `F01_Akkordskjema` | [SVG](design/komponenter/Komponenter/F01_Akkordskjema.svg) |
| Refrengstruktur | `F02_Refreng` | [SVG](design/komponenter/Komponenter/F02_Refreng.svg) |
| Akkord og anvisning | `F03_Akkord_og_anvisning` | [SVG](design/komponenter/Komponenter/F03_Akkord_og_anvisning.svg) |
| Dynamikk | `F04_Dynamikk` | [SVG](design/komponenter/Komponenter/F04_Dynamikk.svg) |
| Personlig annotering | `F05_Annotering` | [SVG](design/komponenter/Komponenter/F05_Annotering.svg) |
| Fjerningskontroll | `F06_Fjerningskontroll` | [SVG](design/komponenter/Komponenter/F06_Fjerningskontroll.svg) |

Farge- og typografiregler: [designgrunnlag](design/grunnlag/01_Designgrunnlag_oppdatert.svg).

## Ikonregister

Vedtatt ikonbibliotek for Organisk. Registeret og SVG-kildene er bindende designgrunnlag, med oppdateringer etter produktansvarligs avklaringer.

### Prinsipper og beslutninger

- Ett ikon per funksjonelt konsept, gjenbrukt uansett skjerm. Ikke et krav om at ethvert konsept har en egen permanent knapp.
- Felles/originalt innhold er sangdata fra originalfilen (eventuelt endret i privat arbeidskopi), ikke en påstand om at data er publisert eller endret i Dropbox.
- Samme akkordskjemaikon brukes for personlig og originalt skjema; konkret kontekst/tekst viser hvilket som redigeres.
- Personlig notat = post-it. Kommentar i original = samme rene, sirkulære informasjonssymbol som appinformasjon.
- Setlisteelementer flyttes med flyttehåndtaket `flytt.svg` ytterst til venstre på raden, bare i Rediger. Dra starter med en gang, uten langt trykk.
- Lagre = diskett. Synkroniser = sirkelpil. Publiser = systemdeling. Eksporter = fil med nedoverpil.
- Flytende pluss er en komponent med transparent glassflate og subtil kant; selve ikonformen er et vanlig pluss.
- Sticky bruker pin-on for aktiv og pin-off for frigjort tilstand. Knappen er synlig og betjenbar i begge tilstander og veksler sticky av/på. Den dempede pinnen betyr ikke at knappen er deaktivert.
- Privat og Delt viser delingsstatus i Publisering med de godkjente statusikonene. Begge fanene har også tekst.

### Status

- Dette er det **godkjente ikonbiblioteket**, bevart i repositoryet og gjenbrukt gjennom appens felles ikonregister. Biblioteket er designgrunnlag; funksjonsimplementering bestilles fortsatt særskilt.
- «Akkord» bruker den avtalte enkle, åpne noten (i stedet for teknisk `[C]`).
- «Kommentar» og «Informasjon» bruker nøyaktig samme `info.svg`-symbol.
- «Toneart» viser ren G-nøkkel uten ekstra fortegn; «Stemming» viser stemmegaffel med lange armer og skaft.
- «Påminnelse» er kun «NB!» uten ramme. «Gulmarkering» viser bare merkepennen, uten strek/underlag.
- «Legg i setliste» holder pluss og setliste adskilt. «Dupliser» viser to ark og en pil opp mot høyre.
- «Festet» og «Frigjort» deler én symmetrisk, skråstilt pin-form. Frigjort er tydelig dempet.
- «Taktart» har den vedtatte metronomen med ledeteksten «Taktart». «Tempo» har samme metronom med to lydbuer (`tempo.svg`), slik at de to verktøyene skilles. Metronomen for Takt endres ikke uten ny avklaring.

### Ikoner

#### MUSIKALSKE BEGREPER OG TAGGER

| Fil | Visningstekst | Betydning |
|---|---|---|
| `fil-sang.svg` | Sang | G-nøkkel i dokument. Også i hovedmenyen for Filer. |
| `akkord.svg` | Akkord | Åpen note |
| `akkordskjema.svg` | Akkordskjema | Felles eller personlig |
| `key.svg` | Toneart | G-nøkkel uten fortegn |
| `time.svg` | Taktart | Metronom |
| `tempo.svg` | Tempo | Metronom med lydbuer |
| `capo.svg` | Capo | Klemme i profil |
| `stemming.svg` | Stemming | Stemmegaffel |
| `vers.svg` | Vers | Tekstlinjer |
| `refreng.svg` | Refreng | Markert tekstblokk |
| `gjenta-refreng.svg` | Gjenta refreng | Løkkepil |
| `dynamikk.svg` | Dynamikk | Kurve |
| `info.svg` | Kommentar | Samme infoikon som systeminformasjon |
| `notat.svg` | Personlig notat | Post-it med brettet hjørne |
| `gulmarkering.svg` | Gulmarkering | Bare merkepennens tupp |
| `pause.svg` | Pause | Halvliter i setliste |
| `paaminnelse.svg` | Påminnelse | NB! uten ramme |
| `ratekst.svg` | Råtekst | ChordPro-kilde |
| `personlig.svg` | Personlig | Personlig datalag |
| `felles.svg` | Originalinnhold | ChordPro / arbeidskopi |

#### HANDLINGER OG REDIGERING

| Fil | Visningstekst | Betydning |
|---|---|---|
| `tilbake.svg` | Tilbake | Navigasjon |
| `meny.svg` | Flere handlinger | Når meny faktisk finnes |
| `ny.svg` | Legg til her | Pluss i glassknapp |
| `legg-til.svg` | Legg i setliste | Fra sangbibliotek |
| `rediger.svg` | Rediger | Direkte redigering |
| `lagre.svg` | Lagre | Diskett |
| `angre.svg` | Angre | Felles historikk |
| `gjenta.svg` | Gjør om | Felles historikk |
| `viskelaer.svg` | Viskelær | Fjern formatering |
| `fjern.svg` | Fjern fra liste | Fjerner bare referansen |
| [flytt.svg](../assets/ui-icons/flytt.svg) | Flytt | Pil opp og ned med to streker; flyttehåndtak på setlisterader i Rediger og Flytt til sangbok i sangradens meny. Godkjent av produktansvarlig 4. desember 2026. |
| `slett.svg` | Slett | Faktisk sletting |
| `dupliser.svg` | Dupliser / Kopier til sangbok | To ark med pil ↗ |
| [kopier.svg](../assets/ui-icons/kopier.svg) | Kopier | To overlappende, avlange rektangler uten dokumentbrett eller pil. Godkjent av produktansvarlig 16. november 2026; Kopier feillogg bruker samme SVG i runtime. |
| `filter.svg` | Filter | Bibliotek / kilde |
| `innstillinger.svg` | Innstillinger | Appvalg |
| `kryss.svg` | Lukk | Lukk panel |
| `avbryt.svg` | Avbryt | Kryss i sirkel fra E03-footeren |
| `pin-on.svg` | Festet | Sticky på |
| `pin-off.svg` | Frigjort | Samme pin, tydelig dempet |
| [spill.svg](../assets/ui-icons/spill.svg) | Spill av tempo | Avrundet trekant mot høyre. Godkjent av produktansvarlig 11. desember 2026. |
| [stopp.svg](../assets/ui-icons/stopp.svg) | Stopp tempo | Avrundet kvadrat. Godkjent av produktansvarlig 11. desember 2026. |

#### FILER, STATUS OG NAVIGASJON

| Fil | Visningstekst | Betydning |
|---|---|---|
| `synkroniser.svg` | Synkroniser | Sirkelpil |
| `importer.svg` | Importer | Fil inn |
| `eksporter.svg` | Eksporter | Fil ut |
| `publiser.svg` | Publisering | Systemdelingssymbolet i hovedmenyen for Publisering. |
| `kilde.svg` | Kilde | Ekstern eller lokal |
| `offline.svg` | Offline | Ingen nett |
| `ok.svg` | Fullført | Bekreftet handling |
| `konflikt.svg` | Konflikt | Brukervalg kreves |
| `info.svg` | Informasjon | Systeminformasjon. Står foran status og informasjon i meldingsboksen (M01). |
| `varsel.svg` | Advarsel | Ved behov. Står foran feil i meldingsboksen (M01). |
| `kryss.svg` | Lukk | Lukker en melding i meldingsboksen (M01). Står til høyre på alle meldinger. |
| `songlist.svg` | Sangbibliotek | Liste over sanger |
| [sangbok.svg](../assets/ui-icons/sangbok.svg) | Sangbøker / Sangbok | Åpen bok; hovedmenyens Sangbøker, sangbokfilter og Sangbok-headeren i D09 og den kontekstuelle headeren i D10 (Opprett i sangbok, Importer i sangbok, Flytt til sangbok, Kopier til sangbok, Slett sangbok). Godkjent SVG-kilde fra #35; runtime bruker samme kilde. |
| `setliste.svg` | Setlister | Ordnet sangliste |
| `visning.svg` | Visning | Sang kan spilles |
| `personlig.svg` | Personlig data | Privat datalag |
| [status-privat.svg](../assets/ui-icons/status-privat.svg) | Privat | Privat sang. I Publisering står symbolet foran Upublisert, og i setlistemenyen foran Avpubliser. |
| [status-delt.svg](../assets/ui-icons/status-delt.svg) | Delt | Delt sang. Symbolet står foran Publisert, Kopier delingslenke og Publiser i setlistemenyen, og på raden til en publisert sang eller setliste i Sanger og Setlister. |
| [status-importert.svg](../assets/ui-icons/status-importert.svg) | Importert | Importert sang eller setliste på raden i Sanger og Setlister. |
| [status-slettet.svg](../assets/ui-icons/status-slettet.svg) | Slettet | Godkjent versjon 18; tilgjengelig for senere leveranse. |
| [status-slettet-hos-kilden.svg](../assets/ui-icons/status-slettet-hos-kilden.svg) | Slettet hos kilden | Slettet kildefil; tilgjengelig for senere leveranse. |
| [dropbox-glyph-blue.svg](../assets/dropbox-glyph-blue.svg) | Koble til Dropbox | Transparent Dropbox-glyph, blå #0061FE. Fil levert og godkjent av produktansvarlig 16. november 2026; bevares uendret og brukes som bilde uten omfarging. Skissesymbolet brukes ikke. |

## Implementert sangflyt

Startsiden Sanger viser én alfabetisk sangliste med L01-rader. Toneart, capo/grep, stemming, takt og tempo står under tittelen, i samme rekkefølge som pillene i sangvisningen; capo og stemming vises bare ved avvik og tempo bare når det er satt. Metadata brytes etter tilgjengelig bredde. En importert sang har `status-importert.svg` som statusikon, og en publisert sang har `status-delt.svg` mens Dropbox er tilkoblet; skjermleseren leser Importert eller Publisert i radens navn. Radtrykk åpner valgt sang. En egen sang har H04-radmeny med Last ned (`eksporter.svg`), Flytt til sangbok (`flytt.svg`), Kopier til sangbok (`dupliser.svg`) og Slett (`slett.svg`). Flytt til sangbok åpner D10 med overskriften Flytt til sangbok, Ny sangbok og Avbryt/Fortsett, uten sangens egen sangbok; en publisert sang med Dropbox tilkoblet får først E03 med «Dette medfører at sangen avpubliseres.» og Avbryt/OK, og en sang med samme tittel i målboken gir E03 med «En sang med samme navn ligger allerede i den nye sangboken.» og Avbryt/Legg til. Kopier til sangbok åpner D10 med overskriften Kopier til sangbok, Ny sangbok og Avbryt/Fortsett, uten sangens egen sangbok; en sang med samme tittel i målboken gir E03 med «En sang med samme navn ligger allerede i den nye sangboken.» og Avbryt/Legg til. Slett er bekreftet som Slett setliste med overskriften Slett sang og sangens tittel; er sangen publisert mens Dropbox er tilkoblet, står det i bekreftelsen at sangen avpubliseres. En importert sang har H04-radmeny med Last ned og Kopier til sangbok. Last ned bruker nettleserens vanlige nedlasting uten dialog i appen og lukker menyen. Alle hovedsider bruker samme toppfelt uten branding, med sidetittel/handling, plassen til miljømerket og hamburger. Bare testappen viser miljømerket, Testversjon; i produksjonsappen er plassen tom når appen ikke synkroniserer. Sangbokfilteret står midtstilt i sanglistens header med sangbokikon og Alle eller boknavnet. D09 åpnes med L05-rader, Alle øverst og bøker alfabetisk, uten opprettelseshandling eller footer. H01 nederst til høyre i appens ramme åpner H04 med Opprett og Importer; Rediger ligger i sangvisningens header. Felles safe-area, fokus/lukking og min. 44 px treffområder gjelder. Hovedmenyen er et høyre sidepanel under headeren til skjermbunnen, med Sanger, Setlister, Synkronisering, Sangbøker, Publisering ved konfigurert Dropbox-tilkobling, Filer og bunnforankret Innstillinger. Headerens hamburger åpner/lukker panelet; underlaget er beskyttet, Escape og fokusretur støttes. Setlisteoversikten har D09 midtstilt i headeren som Sanger og bruker L01 med navn/antall og radmeny; ved Alle står sangboken under navnet. Statusikonene er de samme som i Sanger: `status-importert.svg` på en importert setliste og, mens Dropbox er tilkoblet, `status-delt.svg` på en publisert. H01 åpner D10 Opprett i sangbok med Avbryt/Fortsett og deretter navnedialogen, og H04 tilbyr Endre info, Dupliser, ved Dropbox-tilkobling Publiser med `status-delt.svg` eller Avpubliser med `status-privat.svg`, og Slett. Navnedialogens E03 har Avbryt/Lagre. Vellykket opprettelse åpner den nye setlisten direkte; navneendring blir i oversikten; sletting bekreftes med trygg Avbryt-fokus. Detaljsiden har tilbakepil, setlistens navn som sidetittel på én linje fram til midtkontrollen, avkortet med ellipse, hamburger og midtstilt Rediger/Visning med blyant/øye som sangvisningen. Sangradene er L01 med samme undertekst som i Sanger. Rediger har H01 som åpner H04 med Sanger (`legg-til.svg`), Pause og Påminnelse, og H04-radmeny på hver rad med Fjern (`fjern.svg`), på pauser og påminnelser med Endre (`rediger.svg`) først; Visning har ingen radmeny. Pause- og påminnelsesrader er L01 med `pause.svg` eller `paaminnelse.svg` (24 px, Sekundærtekst) foran teksten, som står i Sekundærtekst, kursiv og vanlig vekt. Pause og Påminnelse bruker navnedialogens ramme med ikonoverskrift og E03 Avbryt/Legg til, ved Endre Avbryt/Lagre. Pausen har ledeteksten Varighet i minutter og D07s tallkontroll fra 0 til 120, der 0 betyr ingen varighet; påminnelsen har D02 med ledeteksten Tekst. I Visning er radene knapper som åpner elementet. Pauser, påminnelser og sanger som mangler, vises på en egen side uten headerhandling: midtstilt innhold med 96 px ikon i Sekundærtekst over teksten i 32–48 px Inter 500, og for en sang som mangler tittelen med toneart under i Sekundærtekst, uten ikon. Tilbake til setlisten gir raden L01s valgte felt (Hevet flate). Legg til sanger er fast fullskjerm som Råtekst: overskrift med `legg-til.svg`, en egen filterseksjon med sangbokknappen fra Sanger-headeren (sangbokikon og Alle eller boknavnet på én linje), som åpner den vanlige D09-velgeren over dialogen, deretter en luftig, rullbar liste med kompakte L05-rader og diskret tynt rullefelt som fyller resten, og E03 Avbryt/Legg til nederst. Listen er eneste rullefelt, og dialogen endrer aldri størrelse ved bokbytte. Den kompakte L05-varianten er minst 48 px høy med 19 px tittel; ved Alle står sangboken tett under tittelen i 15 px Sekundærtekst. Oppbygningen er implementert fra #28; skjermutformingen vedlikeholdes i appen, uten kopier av issueskissene. Sangbøker gjenbruker samme toppfelt, alfabetiske L01-rader med navn/antall og H04 med Endre navn, Last ned (`eksporter.svg`) og Slett. Last ned laster ned sangbokens sanger som én ZIP gjennom nettleserens vanlige nedlasting, uten dialog i appen, og lukker menyen. Med Dropbox tilkoblet tilbyr menyen også Kopier delingslenke med `status-delt.svg` foran teksten. H01 åpner Ny sangbok. Setlister og Sangbøker bruker én felles D02/E03-navnedialog med Avbryt/Lagre og appstyrte feltfeil. Bokrad åpner Sanger med bok-ID som filter. Slettebekreftelsen viser navn, sangantall og konsekvens, inkludert at egne sanger og setlister blir private i målboken ved Dropbox-tilkobling. Avbryt har startfokus, og siste bok er beskyttet. En bok med sanger eller setlister krever et annet mål valgt med D10, inkludert Ny sangbok; en tom bok krever ikke mål.

D09 og D10 bruker samme valgkontroll, L05-rader, valgtmarkering, tastatur/fokus og viewportplassering. D09 er en selvstendig popup med sangbokikon foran Sangbok, Alle, alfabetiske bøker og ingen opprettelseshandling/footer. D10 brukes som selve popupen i valgtrinnet, med sangbokikon foran den kontekstuelle overskriften Opprett i sangbok, Importer i sangbok, Flytt til sangbok, Kopier til sangbok eller Slett sangbok. Den har ett verdifelt, en utvidbar valgliste og separat Ny sangbok-handling med pluss/separator som i referansen. Listen åpnes i samme popup; det legges ikke en ny Sangbok-popup, overskrift eller kopi av verdifeltet oppå den eksisterende. Ved sletting ligger konsekvensbeskrivelsen mellom headeren og velgeren, og kildesangboken utelates fra målene. D10 komponeres med felles E03 Avbryt/Fortsett før Råtekst/filvalg, eller Avbryt/Slett ved sletting. Avbryt har trygt startfokus ved sletting. Escape lukker først en åpen valgliste og gir fokus tilbake til feltet; fra lukket liste avbrytes dialogen. Forslaget kan endres, og Fortsett er deaktivert uten gyldig bok. Ny bok velges automatisk; Avbryt i navnedialogen gir tilbake tidligere valg. En lagret ny bok beholdes ved senere avbrudd. Mulige duplikater ved boksletting bruker eksisterende E03-ramme med overskrift Flytt kopi, sangtittel, filnavn og mål, og Avbryt/Behold begge. Avbryt har startfokus; Escape/trykk utenfor avbryter hele slettingen før overføring. Spørsmålene vises ett om gangen før transaksjonen. Ingen ny kontrolltype eller kilde-/målversjonsvalg innføres. Etter vellykket oppretting/import viser D09-filteret den valgte boken. Vellykket filimport avsluttes på Sanglisten med L01-rader og H01 tilgjengelig for neste import; sangvisning åpnes ved radtrykk. Importfeil vises i meldingsboksen (M01), og under filbehandling bruker sangradene eksisterende deaktivert knappetilstand. Sangboknavn beskyttes ved appoppdatering; oversiktsposisjon, meny og Innstillinger-retur gjenopprettes.

Synkronisering har før tilkobling én midtstilt Koble til Dropbox med den lokalt leverte, transparente blå Dropbox-logoen godkjent av produktansvarlig, og ingen status under. Etter tilkobling er siden én side uten faner og uten paneloverskrifter: display-settings med Synkroniser med synkroniser.svg og diskret status under, deretter importlisten med L01-rader uten radtrykk og med separat H04-radmeny med Slett import og Slett import og innhold, begge bekreftet i E03 med Avbryt/Slett og trygt Avbryt-fokus, deretter app-info med kontoidentitet og sekundær Koble fra. Tom importliste viser ingen rader. Raden viser importnavnet med sangboken under, og etter sangboken Aldri synkronisert før første henting på enheten eller Feilet, sist synkronisert: [dato] etter mislykket henting. H01 vises bare med tilkoblet konto og åpner registreringsdialogen: name-dialog-ramme med D02 Navn og Mappe (hjelpeteksten står som plassholder i tomt felt), D10-feltet Sangbok med Ny sangbok, testsvaret som diskret status og E03 Avbryt / Test tilkobling, som blir Lagre etter vellykket test. actionButton og etablert knappestil brukes med 8 px ikon/tekst-luft; kontopanelet er ikke bunnforankret. Statusfeltet er avgrenset til Ikke synkronisert, Synkroniserer…, Synkroniserer… Venter på Dropbox, Sist synkronisert med dato/klokkeslett eller kodet synkfeil, med hjelpetekst bare etter kravet om synkfeil i REQUIREMENTS §8. Første vellykkede samordning etter uttrykkelig tilkobling regnes som manuell; automatisk opplasting endrer ikke tidspunkt/initialtilstand. Synkroniser er deaktivert uten nett.

Synkfeil bruker vanlig statustekst med feilkode, uten lenkefarge eller understreking. Teksten er ikke klikkbar. Det uttrykkelig avklarte spesialtilfellet er kopierikonet direkte etter feilmeldingen: `kopier.svg` med to avlange rektangler, 20 px ikon i minst 44×44 px betjeningsflate, uten egen knappebakgrunn eller kontur. Tastaturfokus følger felles dempet regel. Ikonet vises bare når en tilhørende lokal feilrapport finnes; trykk/Enter kopierer både vist feiltekst og rapport, uten popup. Ingen kopieringsbeskjeder legges til statusfeltet. Uten feilrapport og uten pågående synk viser det samme ikonet Kopier synklogg når tidsloggen har kjøringer; den kopierer tidsloggen for de ti siste kjøringene, uten sangnavn, stier eller innhold, og loggen sendes ikke til Dropbox. Andre tilstander har ikke kopierhandling.

Koble fra bruker E03, Avbryt/Koble fra, med Avbryt som trygt fokus og teksten «Lokale sanger og tilpasninger beholdes. Synkronisering stopper.» Sangkonflikt bruker E04 med synkroniser.svg + Synkroniseringskonflikt, F27-teksten og Lokal versjon / Dropbox / Opprett ny fil. Personkonflikt bruker E03 med samme header, F29-teksten og Lokal versjon / Dropbox. Setlistekonflikt bruker samme dialog som personkonflikt, med teksten «Setlisten "[navn]" er endret både i Dropbox og her lokalt. Hvilken versjon skal gjelde?» og setlistens lokale navn. En sangbok med to navn bruker samme dialog med teksten «Sangboken "[navn]" heter "[navn i Dropbox]" i Dropbox og "[lokalt navn]" her lokalt. Hvilket navn skal gjelde?», der første navn er det enhetene sist var enige om. En åpen setliste som er endret i en annen fane, bruker samme dialog med overskriften «Endret i en annen fane», teksten «Setlisten "[navn]" er endret både her og i en annen fane. Hvilken versjon skal gjelde?» og Denne fanen / Den andre fanen. Er den slettet der, er overskriften «Slettet i en annen fane», teksten «Setlisten "[navn]" er slettet i en annen fane. Vil du beholde den?» og knappene Slett / Behold. Ufarlig overskrift har startfokus; Enter avgjør ingen versjon. Innhold i en slettet sangbok uten målbok bruker E04-rammen med samme header, teksten «3 sanger og 1 setliste er lagt til sangboken "[navn]", som er slettet. Skal de slettes eller legges i en annen sangbok?» («Skal den …» for én ting, og et slag uten innhold utelates), målbokfeltet fra Slett sangbok uten den slettede boken, og to knapper, Slett / Flytt. Flytt er deaktivert til en sangbok er valgt. Escape eller trykk utenfor utsetter uten ekstra footerhandling. De samme E03/E04-variantene brukes for forskjeller i sanger som gjenkjennes under første samordning etter #37 F65; identiske versjoner krever ingen dialog. Synkroniser åpner utsatte konflikter én om gangen; ingen ny konfliktliste, kontrolltype eller sangradstatus innføres. Alle tilstander følger samme dialogramme/footer, font/farger og felles responsiv plassering.

Publisering bruker N01 og samme midtstilte D09 og lagrede sangbokvalg som Sanger. I N02 bruker den `publiser.svg`. Øverst står antall egne sanger totalt, publisert og upublisert. H03 bruker samme aktive markering og dempede inaktive tekst som sangredigeringen. `status-privat.svg` står først i Upublisert og `status-delt.svg` står først i Publisert. Til høyre i faneraden står Velg alle som en egen dempet tekstknapp uten ramme og med minst 44 × 44 px trefflate. Den veksler mellom å velge alle og å oppheve valgene i gjeldende fane og filter. Knappen formidler at den er trykket inn når hele visningen er valgt. Første sangrad har egen trefflate under faneraden. L01-radene har tittel og relevant toneart/takt. Det samme valgte bakgrunnsfeltet og den samme 24 px haken som i L05 viser flervalg uten radioknapper eller avkrysningsfelt.

Filer bruker N01 med sidetittelen Filer og `fil-sang.svg` i N02. Siden har én handling, Last ned alle sanger med `eksporter.svg`, i samme knapp som Synkroniser. Den laster ned alle sangbøkene som én ZIP gjennom nettleserens vanlige nedlasting, uten dialog i appen.

Det faste handlingsfeltet bruker eksisterende Organisk-farger, Inter, eksisterende handlingsknapp, minst 44 px treffmål og safe-area. Begge antallene kan brytes ved liten bredde. Den rullbare listen har plass til hele siste rad over handlingsfeltet. Samme felles fokusregel gjelder for filter, faner, sangrader, Velg alle og Utfør. Under oppdatering og uten fungerende Dropbox-forbindelse er valghandlingene deaktivert. Bunnteksten viser valg, fremdrift og bekreftede flyttinger etter §8 i REQUIREMENTS, med samme `·` mellom retningene. Feil og gjenstående valg vises i meldingsboksen (M01). PNG-skissen i #39 beskriver innhold og tilstander. Komponentkildene og SVG-ikonene styrer utformingen.

Synkroniser og Utfør viser `synkroniser.svg` foran knappeteksten. Ikonet står stille i hvile og roterer med én omdreining på to sekunder mens handlingen pågår. Deaktivert Utfør har vanlig musepeker. På alle sider tones samme ikon inn i N01 i dempet 18 px størrelse og 65 prosent opasitet med 180 ms overgang, på plassen til miljømerket. I testappen tones merket samtidig ut. Så lenge nettet er borte, bruker `offline.svg` samme plass, størrelse og opasitet som synkikonet, og miljømerket viker. Plassen i toppfeltet holdes fast. Ved redusert bevegelse vises ikonet statisk og overgangen skjer direkte.

Manuell kopiering av delingslenke bruker felles dialogramme, skrivebeskyttet D02 og E02 med Lukk. Feltet støtter appens Merk alt og Kopier. Kopieringsbekreftelsen vises i meldingsboksen (M01) når utklippstavlen er oppdatert.

N01 med midtkontroll (filter/Rediger/Visning) gir midtkontrollen den bredden den trenger, høyst en tredjedel, og deler resten likt mellom sidene, så midtkontrollen står reelt midtstilt. Uten midtkontroll bruker sidetittelen tilgjengelig plass fram til høyrenavigasjonen, uten ordbrudd, skjuling eller avkorting. Plassen til miljømerket og hamburgeren beholdes. Lange dialogoverskrifter brytes innenfor felles controlHeading, med ikonet beholdt.

Innstillinger har skriftstørrelse, av/på for skjema/profil, offline-/installasjonsinformasjon, oppdatering, nettstatus og faktisk byggidentitet. Besøk fra sang/redigering bevarer kontekst og har tilbakevei. Faktisk øktbytte bruker eksisterende utgangsvern. Vanlig sangåpning starter øverst; appoppdatering gjenoppretter hovedside, sang, lesested, meny og innstillingsretur i samme fane/miljø. Nedtrekk ved øvre scrollgrense utløser ikke nettleserens sideoppdatering.

Tittel og toneart bruker lite plass. Tonearten vises alene i en diskret pille, uten synlig ledetekst; skjermleser får «Toneart: …». En egen pille ved siden av viser for eksempel «Capo 7: Am» når personlig capo er større enn 0. Pillene står i rekkefølgen toneart, capo, stemming, takt og tempo; tempo vises som «120 BPM» med samme utforming som de andre pillene. Med tempo over 0 er tempopillen D11 i stedet en knapp: samme høyde, kant, bakgrunn, skrift og tekst som de andre pillene, og ytterst til høyre et felt i Hevet flate (`--raised`) som følger pillens avrunding, med `spill.svg` i hvile og `stopp.svg` under avspilling i lys tekstfarge (`--text`); stopp tegnes litt større enn play, slik at de ser like store ut. Hele pillen er én knapp med minst 44 px trykkflate i høyden uten å se større ut, og avstanden i pilleraden er som ellers. Tilgjengelig navn er «Spill av tempo, 128 BPM» eller «Stopp tempo, 128 BPM» med det viste tempoet. «Uten tempo» i Rediger er en vanlig visningspille. Sangtekst har lesbar seriffont med 1,2 linjeavstand, akkorder en varm kontrastfarge og kommentarer egen dempet typografi. Første refreng vises fullt. Refrengteksten har en smal, dempet linje til venstre og et lite innrykk, både i den første blokken og i åpne henvisninger. Linjen vises bare langs selve teksten og forsvinner sammen med skjult refrengtekst. Alle «Refreng»-overskrifter har samme aksentfarge, også før trykk på en henvisning. Senere henvisninger er en diskret tekstkontroll «Refreng», uten ramme rundt kontrollen, bakgrunn eller pluss/minus. Kontrollen har ingen vertikal padding og bruker minst 24 px høyde, uten å reservere en ekstra tekstlinje. I Visning åpner/lukker direkte trykk eller tastatur og lagrer tilstanden. Fokus og `aria-expanded` beholdes.

Samlet visuell avstand mellom rendret sanginnhold er høyst én tekstlinje. Blanklinjer fra filen og layoutavstand summeres ikke; én eller flere blanklinjer gir en kompakt pause på en halv tekstlinje. Kommentarer og refrengoverskrifter bruker også 1,2 linjeavstand; akkordrekken har tettere sats uten å bryte koblingen til teksten. Når kilden ikke har blanklinje mellom innholdselementene, legges ingen ekstra avstand til, heller ikke rundt kommentarer og refrengoverskrifter. Originalfilen bevares uendret.

Det finnes én kompakt skjemavisning: personlig innhold først, ellers felles grid fra filen, ellers ingen. Alle felles blokker samles i original rekkefølge i den samme flaten, med eventuelle musikalske etiketter og merknader. Ingen generisk overskrift om at skjemaet er felles vises. Grunnstørrelsen i skjemaet er 16 px, og selve akkordene vises med 18 px, uavhengig av sangtekstens 16–36 px. Visningen fester seg under toppen i fremføringsmodus. Takter og akkorder vises kompakt, uten å strekkes over hele skjemaflaten. Pin-knappen veksler sticky av/på for aktuell åpning. Aktiv tilstand viser pin-on; frigjort tilstand viser den dempede pin-off, som fortsatt er klikkbar og fester skjemaet igjen. Skjemaet beholder sin opprinnelige plass i dokumentet. Neste åpning har sticky på igjen. For høyt innhold komprimeres samlet til omtrent 30 prosent av vindushøyden uten egen scrolling. Privat skjema bruker identisk presentasjon; opprettelse/redigering ligger i «Rediger».

Dynamikk vises i en fast 30 px venstremarg ved sangteksten, nedenfor tittel og akkordskjema. Én sammenhengende SVG-søyle har rett, fast venstrekant og en høyrekant som varierer inn mot teksten. Nivå 1–5 er 5/10/15/20/25 px brede; nivå 5 gir 5 px luft til teksten. Breddene påvirkes ikke av tekststørrelsen. Myke lokale overganger følger eksplisitte nivåskifter, uten speiling, animasjon, gradient eller automatisk crescendo. Profilfargen bruker Organisk-rollen Dynamikk (`#9B8573`). Normalnivå er 3 frem til første gyldige tagg. Uten gyldige tagger tegnes ingen profil og reserveres ingen marg; det samme gjelder ved global av eller skjermbredde under 320 px. Høyden beregnes på nytt ved ombrekking, skriftendring og refrengfolding. Dynamikkendringer har også tekst for skjermleser.

Appen bruker fast mørkt Organisk-tema i v1. Inter brukes til UI, Gentium Book Plus til sangtekst og Cousine til akkorder/skjema. Farger, avstander og komponentreferanser finnes i [designgrunnlaget](#designreferanser). Fonter og ikoner leveres lokalt/offline. Skriftstørrelse og av/på for skjema/profil huskes per miljø. Alle flater har synlig fokus, tydelige kontrollnavn og lesbarhet ved 320 px, nettbrett og desktop. En ekte appoppdatering varsles uavhengig av åpen meny; aktivering krever brukerens trykk.

Dialoger bruker én gjenbrukbar ramme/livssyklus og integrert footer med 1, 2 eller 3 handlinger. Primærhandling og trygg standardfokus angis eksplisitt. Små sangverdier bruker D07/D08 uten footer. Råtekst bruker fullskjerm med Avbryt/Lagre uten hovedmeny.

## Vedtatte prinsipper for v1

- Fremføring prioriterer lesbarhet og nødvendig informasjon uten å åpne notater/menyer. Manuell scroll, ingen autoscroll. Ingen unødig lys/støy eller preg av gammeldags administrasjon.
- Fast mørkt Organisk-tema i v1, uavhengig av OS. Personlig skriftstørrelse huskes på tvers av sanger. Bryteren «Hold skjermen våken» (D05) i Innstillinger holder skjermen våken mens appen er åpen og er på som standard. Mangler enheten støtte, er bryteren deaktivert og av, med «Støttes ikke av enheten.» rett under i feilfargen. Ingen ekstra fullskjermkontroll kreves.
- Biblioteket er én alfabetisk liste med husket sangbokfilter. Radene viser tittel med metadata som beskrevet for startsiden Sanger. Ingen søk/bokstavgrupper i v1.
- Personlige notater/markeringer er synlige under spilling, endres i den felles redigeringsmodusen og skrives i énlinjefelt; visningen kan bryte lange notater etter bredden. Selektive gule tekstspenn/hele linjer støttes; ingen ekstra vertikal strek eller frihånd.
- **Vedtatt retning, tatt i bruk:** notater mot høyre side når plassen tillater det, også i overlegg med halvgjennomsiktig bakgrunn slik at underliggende tekst kan skimtes. Den implementerte betjeningen står under «Sangredigering og personlige tilpasninger». Fysisk lesbarhet og bruk med skjermtastatur gjenstår å verifisere, uten generelt overlappsforbud.
- Faktisk toneart, capo og grep er samtidig synlige, også i den senere sangraden inne i en setliste. Stemming vises som tekst, på raden bare ved avvik fra standard. Capo endres i «Rediger» og bestemmer akkordvisningen.
- Første refreng er alltid fullt og kan ikke foldes; refrenghenvisninger åpnes/lukkes direkte i Visning og huskes personlig hver for seg. Rediger overstyrer visningen midlertidig til sammenfoldet.
- Én skjemavisning bruker personlig innhold først, ellers felles innhold. Den har sticky på som standard; pin-on frigjør sticky, og den fortsatt synlige pin-off fester skjemaet igjen. Innholdet beholder sin opprinnelige plass. For høyt skjema komprimeres uten separat scrolling.
- Felles dynamikk er en diskret profil i en 30 px venstremarg, med rett venstrekant og fem faste nivåbredder inn mot teksten. Bredde er intensitet, ingen automatisk crescendo eller påstått musikalsk tidslinje fra tekstlinjeantall. Profilens utforming og av/på er implementert som beskrevet over. Nivåkontroller og individuelle redigeringsmarkører er implementert.
- Sangredigeringen bruker én formatert sangflate med låste sangord og ikon/tekst-verktøy. Full råtekst åpnes ved uttrykkelig valg og har tekstlige taggknapper. Personlig skjema viser aldri rammetagger. God desktop-, tastatur- og markeringsstøtte beholdes. Konverteringsforslag skal fortsatt kontrolleres uten automatisk omskriving av ordlyd.
- Setliste har tydelig adskilt redigering og fremføring, egne rader for pauser/påminnelser, markeringsrekkefølge ved flervalg og langt trykk/dra for omordning. Ingen egen konsertmodus eller Lagre/Angre-knapp i setlisteeditoren.
- Sang starter alltid øverst. Sidesveip følger også pauser/påminnelser. Når sveipet eller piltasten er sluttført, glir neste element inn fra høyre og forrige inn fra venstre på 250 ms uten sprett; toppfeltet står fast, og ved redusert bevegelse byttes elementet direkte. Retur viser sist element markert og posisjonert nær naturlig vertikal midtstilling uten synlig scrollanimasjon eller kunstig luft.
- Kildekonflikter skal kunne utsettes. Annoteringer følger REQUIREMENTS §4: behold notater ved fast logisk posisjon og sikre gulmarkeringer, la usikre markeringer falle bort, uten egne dialoger/lister/historisk gjennomgang. Manuell synk og diskrete påminnelser gir ingen overraskende bakgrunnsendringer. En særskilt «sist gjennomgått fremføringsversjon» inngår ikke i v1; manuell synk og den spesifiserte håndteringen av usikre annoteringer er tilstrekkelig. Gjenforankring og databevaring følger fortsatt REQUIREMENTS §4.

## Åpne utformingsoppgaver

Administrasjon av eksterne kilder, setlistenes innholdseditor/fremføring, originaleditorens konvertering gjenstår å utforme. Faste notatposisjoner og sikker koordinatjustering av gulmarkeringer ved ny originaltekst er implementert; Dropbox-synk og avklart speiling av privat mastersletting er implementert, sammen med Publisering og delingslenker for egne sangbøker. Den bestiller ingen «Vis slettede sanger», lokal reservesamling eller brukerrettet slettet-status. Fremtidig ekstern kildesynk følger senere.

Den samlede sangredigeringen fra #30 er utformet og implementert på samme sangflate, med Råtekst, musikalske verktøy, transponering og autosparing. Kompakt sangvisning, sticky-høyde, dynamikkprofil og personlig redigering er utformet og implementert gjennom godkjente PR-er #5, #7 og #9. Dette omfatter notatoverlegg, fast verktøylinje, flerlinjemarkering, notatflytting, capo og skjemaeditor. Gjenværende fysisk iPad/Safari-, Android/Chrome- og PWA-verifikasjon av plassbruk, lesbarhet, berøring, skjermtastatur og navigasjon er kontroll av implementert utforming, ikke ustartet designarbeid.

Dette er ikke en ny runde med avklarte domenespørsmål eller et krav om ferdig visuelt v1-design for å godkjenne appskallet. De bindende funksjonsreglene står i [REQUIREMENTS](REQUIREMENTS.md), mens faktisk verifikasjon og fysiske plattformer står i [TESTING](TESTING.md).

## Felles interaksjonsprinsipp

Appen styrer tekst- og kontekstbetjening i oversikt, innstillinger, fremføring og redigering. Nettleserens tekstmarkering, kontekst-/lenkemenyer, native verktøytips og valideringsballonger skal ikke overta samspillet. Innholdet er derfor ikke nativt markerbart. Sangens utvalg og håndtak tegnes av appen, og tekstfelter har appstyrte tekstvalg ved langt trykk eller høyreklikk. Merk alt, klipp ut, kopier og lim inn bevarer vanlig redigering; innliming leser bare utklippstavlen ved allerede gitt tilgang, ellers brukes tastaturets lim inn uten ny tillatelsesdialog. Korte feltberøringer beholder nettleserens vanlige fokus-/markørhandling slik at skjermtastaturet kan åpnes. Feltet scroller normalt; langt trykk åpner appens tekstmeny og nettleserens kontekstmeny stoppes. Felles dialogbetjening eier fokus, lukking og viewporttilpasning. Dialogenes OK/Avbryt beholder aktivt skrivefelt under nedtrykk, slik at tastaturlukking ikke flytter knappen før slipp. Deaktivert OK gjør ingenting og flytter ikke fokus. Tastatursnarveier og angre i tekstfelt beholdes. Verktøytips og nødvendige feltfeil vises av appen.

Prinsippet gjelder UI som siden kan styre. Nettleserens hovedmenyer, filvalg, skjermtastatur og OS-/sikkerhetsdialoger kan ikke generelt fjernes av en nettside. Vanlige appdialoger og meningsfulle skjemakontroller beholdes. Varsel ved lukking/omlasting med ulagret arbeid følger nettleserens egen sikkerhetsflyt. Fysisk Android/Chrome og iPad/Safari må verifiseres særskilt.

## Sangredigering og personlige tilpasninger

Headerhandlingen er midtstilt og viser øye/Visning under redigering, blyant/Rediger under fremføring. Tilbake forlater sangen. Én sangrenderer og én sangøkt brukes i begge modi. Lesestedet forankres til synlig innhold når den faste verktøylinjen endrer tilgjengelig høyde. Skjema scroller alltid under redigering; retur til Visning gjenoppretter tidligere pin-tilstand.

H03 velger Filinnhold/Egentilpasning. En importert sang har bare Egentilpasning, uten H03. H02 viser ikon over kort tekst. Angre/Gjør om/Fjern står først med en kort vertikal skillelinje. Deretter følger verktøyene i #30s rekkefølge. Verktøy brytes til nye rader fra hele venstrekanten; de faste knappene reserverer ingen venstrekolonne under første rad. Begge fanene reserverer den høyeste panelhøyden ved gjeldende bredde, med felles målt høyde fra appskallet. Inaktive faner er skjult for betjening, mens panelgeometrien beholdes. Ingen underliggende Lagre-knapp eller gamle teksteditorinnganger finnes.

Filinnhold har Tittel, Toneart, Takt, Tempo, felles Akkordskjema, Akkorder, Refreng, Gjenta refreng, Anvisninger, Dynamikk og Råtekst. Egentilpasning har Capo, Stemming, Tempo, personlig Akkordskjema, Notater og Gulmarkering. Tempo i Egentilpasning står alltid på sin plass, men er deaktivert og dempet som Fjern uten valg, unntatt i importerte sanger uten tempo. Det vises ingen forklaring på hvorfor. Verktøy velges før plassering/utvalg, og vanlig sangtekst er låst. Engangsverktøy slås av etter handlingen. Long press velger ett element med outline; slipp beholder valget, og videre bevegelse kan flytte notater og inline-akkorder. Fjern er en handling på valget, uten slettekryss eller vedvarende slettemodus, og er deaktivert uten valg. Valget beholdes etter flytting og ved fanebytte, men oppheves ved trykk utenfor eller et annet verktøy. Refrengstruktur velges via overskriften; fjerning av formatering beholder ordene. Enter/mellomrom velger fokusert element; tastatur kan også bruke Fjern/Delete.

D07/D08 er felles numeriske og tekstlige kontroller med ikon til venstre og verdi til høyre, uten footer. Tekstfeltene er alltid énlinjet og har ingen størrelseshåndtak. Kontrollen åpnes ved trykkstedet, eller 12 px under verktøylinjen ved den valgte verktøyknappen, med tilpasning til viewport/skjermtastatur. Numeriske verdier bruker minus/pluss og et rent tall med piltaster/Home/End. Gyldige endringer vises og autospares; ett kontrollbesøk er ett angresteg. Trykk utenfor eller Escape lukker alltid og forkaster bare ugyldig, uinnsendt inntasting. Enter kan vise en feil uten å lukke. En innsendt tom akkord rydder bort klammen. Tittel oppdaterer både t og title når begge finnes, og takt er fritekst; toneart valideres for transponering. Stemming oppdateres uten full nytegning av sangen. Store skjemakontroller har fortsatt Avbryt/OK, med OK som bekreftelse og lokal lagring.

Tempokontrollen er en variant av D07 med trykkflate, godkjent av produktansvarlig. Den åpnes, plasseres og lukkes som D07. Øverst står `tempo.svg`, minus, verdien som «120 BPM» eller «Uten tempo», og pluss. Minus og pluss står i hver sin 44 px celle ytterst i raden, og verdien bruker bredden mellom dem, sentrert både på tvers og i høyden. Får verdien ikke plass på én linje, brytes den mellom ordene og forblir sentrert; raden blir høyere uten at noe overlapper. Minus og pluss står derfor på samme sted uansett verdi og skrift. Under raden ligger trykkflaten «Trykk takten» over hele kontrollens bredde, kvadratisk (like høy som bred), på Overflate med 8 px radius og Sekundærtekst. Hvert trykk gir kort synlig respons ved at flaten blir Appbakgrunn; responsen er av ved redusert bevegelse. Trykket teller når fingeren eller museknappen går ned. Langt trykk på verdien eller trykkflaten bruker appens vanlige varighet, 450 ms. Kontrollen har ingen tastaturstøtte utover D07s.

Akkordposisjoner er tegnposisjoner, også midt i ord; sangordene beholdes. Long press og videre drag flytter én inline-akkord med markør ved den faktiske tegnposisjonen. På berøring/penn vises en større akkord over fingeren, med tekst rundt innsettingspunktet; Alt+venstre/høyre gir tastaturalternativ. Flytting er ett angresteg og endrer ikke capo eller akkordens faktiske verdi. Refrengutvalg følger hele logiske linjer og har endehåndtak ved justering. Tastatur kan velge første/siste linje med Enter og Tab; håndtak har pilbetjening. Henvisninger følger nærmeste tidligere definisjon og kan åpnes/lukkes i Visning. Uten tidligere definisjon vises bare «Refreng», uten forklaringstekst; taggen er tillatt over egen refrengtekst. I Rediger er henvisninger sammenfoldet og uten ekspanderende knapp; lagrede foldevalg bevares og gjenopprettes ved retur. Egne dynamikkendringer gjennom et senere refreng krever at brukeren selv legger inn en egen refrengblokk. Ingen automatisk utskriving/omgjøring av henvisninger innføres. Plasseringen ved sangslutt har to 44 px soner: «Rett etter» og «Med luft». Den siste setter inn én kompakt blanklinje før elementet, uten å legge til mer dersom kilden allerede har luft. Enter velger rett etter og Shift+Enter med luft.

Gulmarkering bruker #D6B77C med mørk tekst. Utvalg og endehåndtak følger hele ord, også over flere linjer og akkordsegmenter. Et trykk med aktiv penn kan merke ett ord; vanlige scrollbevegelser kommer tilbake etter engangshandlingen. F05-notater har 10 px avrunding, minst 70 px høyde og luft rundt teksten som i komponentreferansen. De ligger i et overlegg, fordeles uten innbyrdes overlapp og lager ingen ekstra linjebryting eller hopp ved verktøyvalg. Forankringen er tynn, dempet og stiplet. Notatets midtpunkt følger tekstens målte høyde, også når akkorder står over teksten, slik at forbindelsen fra siste teksttegn normalt er vannrett. Ved tom linje og under flytting kan den starte i margen. Tettstående lagrede notater som må fordeles vertikalt, forbindes med rette vinkler, uten skrå linjer. Flytteforhåndsvisningen snapper til en gyldig logisk linje og viser samme plassering som etter slipp; refrengoverskrifter er ikke notatmål. Slipp som ville gi overlapp, beholder opprinnelig plassering. Alt+pil flytter notater på tastatur. Ingen bred mållinjeramme, automatisk sletting av notattekst eller overskriving av et opptatt mål innføres.

Dynamikk viser individuelle 1–5-markører ved eksplisitte tagger under redigering, alltid i sangens faste marg også inne i refrengblokker. Den sammenhengende profilen skjules og kommer tilbake i Visning. Henvisninger gjentar tekst/akkorder og øvrig innhold uten originalblokkens dynamikktagger; nivået før henvisningen gjelder hele gjentakelsen. Redigeringsverktøyene er tilgjengelige selv om global visning av skjema/profil er av. Rene visningsvalg er ikke angresteg.

## Råtekst og opprettelse

Råtekst er en egen fullskjermsmodal over aktiv sangredigering, med tittel Råtekst, rette ytterhjørner, egen tekstscroll og integrert E03-footer med Avbryt/Lagre. Hele ChordPro-kilden med faktiske akkorder er redigerbar, inkludert ukjent syntaks. Ingen separat tittelflate eller formatert modal opprettholdes. Etter sangbokvalgets Fortsett åpner Opprett et råtekstutkast med {t: } og markøren klar for tittel; første Avbryt avvikler uten post, første vellykkede Lagre oppretter én sang og går til redigeringen under. Tittel kreves, sangtekst kan være tom. Feil beholder feltet.

En lokal verktøylinje under overskriften har elleve tekstlige knapper i Cousine: {title: }, {key: }, {time: }, {tempo: }, {soc}, {eoc}, {chorus}, {comment: }, {x_dyn: }, {sog} og {eog}, samt [] med markøren mellom klammene. Samme taggtype får ikke dupliserte alias-knapper. Felles handlingskontroll, farger, fokus og minst 44 px treffområder brukes. Knappene brytes til flere rader; ved sterkt redusert viewport begrenses verktøyområdet slik at knapper, skrivefelt og footer fortsatt kan nås. Råtekstmodalen eier sin lokale layout, uten å påvirke sangflatens globale verktøylinjehøyde.

En fullført knappaktivering setter inn én tagg ved aktuell markørende uten å erstatte markerte ord, flytte sangstruktur eller legge inn skjulte linjeskift. Tom verdi får markøren før }, ellers etter }. Ved mus/touch skal feltet beholde fokus under hele trykket og skjermtastaturet bli stående. Global tekstpolicy må også bevare markøren. Tastaturaktivering bruker siste feltposisjon og gir fokusretur. Avbrutt trykk/drag/scroll setter ikke inn. Råtekstfeltet har én lokal historikk for skriving, lim inn og tagger; Avbryt forkaster hele feltutkastet. Lagre skriver samlet og gir ett steg i sanghistorikken.

Autosparing er lokal og transaksjonell. Sanghistorikken beholdes gjennom lagring/fane/modus/Innstillinger og avsluttes når sangen forlates. Utgang og appoppdatering avventer pågående lagring og beskytter feil eller ubekreftede felt. Faktiske kontroller og SHA rapporteres i PR; fysisk iPad/Safari, Android/Chrome og installert PWA gjenstår før slik plattformvirkning kan anses verifisert.
