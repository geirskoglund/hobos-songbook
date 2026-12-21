# Registeret over sangfiler

> **Her står:** hvordan registeret over sangfiler på GitHub lages på nytt, hvordan en samling legges til, og reglene for hvilke filer som tas med.
>
> **Ikke her:** hvordan søket i appen virker.

Registeret er `assets/song-register/register.json`. Det har bare tittel, artist, samling og adresse for hver sangfil. Sangtekster og sangfiler legges aldri i repoet. Registeret lages for hånd med ujevne mellomrom av `scripts/song-register.mjs`.

## Lage registeret på nytt

1. Lag en mappe utenfor repoet, med én undermappe per samling. Undermappen har samme navn som samlingen har i `collections` i `src/domain/song-sources.ts`.
2. Last ned hver samling og pakk den ut i sin undermappe. GitHub legger alt i én mappe øverst, og den skal være med:

   ```sh
   mkdir -p <mappe>/TUG
   curl -fL https://codeload.github.com/TuesdayUkes/TUG/tar.gz/HEAD | tar xz -C <mappe>/TUG
   ```

3. Kjør skriptet fra repoet:

   ```sh
   node scripts/song-register.mjs <mappe>
   ```

   Det skriver registeret i repoet og `utelatt.txt`, listen over utelatte filer med grunn, i mappen med samlingene.
4. Se over endringene i registeret (`git diff`) og `utelatt.txt` før registeret tas i bruk.
5. Kjør `npm test`. Et register med feil stoppes her og i CI.

Skriptet leser samlingene bare som tekst. Kjør aldri noe fra dem.

## Legge til en samling

1. Se over samlingen. Rene lovsangsamlinger velges bort her, for hånd.
2. Legg samlingen til i `collections` i `src/domain/song-sources.ts`, på plassen den skal ha i rekkefølgen. Listen er også de godkjente samlingene som registeret kontrolleres mot, og som appen henter sanger fra.
3. Lag registeret på nytt.

## Regler for vaskingen

- Samlingene i rekkefølge: chordprotools, HarmonyHelper, TUG, chordmaster, setlists, california-bloodlines-archiver, sidechannelio.
- Ved samme tittel og artist vinner en utgave med akkorder, deretter samlingens plass i rekkefølgen, deretter oppgitt toneart, deretter flest akkorder.
- Bare engelsk og skandinavisk tas med.
- En fil må ha minst 25 ord sangtekst. Akkorder er ikke et krav.
- Salmer siles ikke ut automatisk. Rene lovsangsamlinger velges bort for hånd.
- Resultatet, og listen over utelatte filer, ses over av noen før det tas i bruk.
