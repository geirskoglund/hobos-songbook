# Lager prøvefilene for importen av Word-, LibreOffice- og RTF-filer (#191, #192) med Microsoft Word via COM.
# .odt-filene er lagret av Word som OpenDocument-tekst, ikke av LibreOffice; derfor «word» i navnet.
# .rtf-filene er lagret av Word. textedit-etterligning.rtf er håndlaget og lages ikke her.
# Kjør: powershell -ExecutionPolicy Bypass -File tests/fixtures/documents/lag-prøvefiler.ps1
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$image = Join-Path $PSScriptRoot '..\..\..\assets\icons\test\icon-192.png' | Resolve-Path
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
# Word henger ved lagring når filnavnet ikke er en ren streng; derfor [string] og [int] i SaveAs2.
$tab = [char]9
$lineBreak = [char]11
$song = @(
  "Nordlys",
  "C       G/B     Am",
  "Over fjellet${lineBreak}brenner lyset",
  "",
  "",
  "",
  "F${tab}C${tab}G",
  "  Og natta    synger"
)
function Write-Paragraphs($doc, $paragraphs) {
  $doc.Content.Text = ($paragraphs -join "`r")
}
function Set-Style($doc, $index, $style) {
  $doc.Paragraphs.Item($index).Style = [int]$style
}
function Save-Both($doc, $name) {
  $doc.SaveAs2([string](Join-Path $dir "$name.docx"), [int]16)
  $doc.SaveAs2([string](Join-Path $dir "$name.word.odt"), [int]23)
  $doc.SaveAs2([string](Join-Path $dir "$name.rtf"), [int]6)
  $doc.Close(0)
}
function Save-Rtf($doc, $name) {
  $doc.SaveAs2([string](Join-Path $dir "$name.rtf"), [int]6)
  $doc.Close(0)
}
try {
  # Tittelstil (wdStyleTitle = -63), tomme avsnitt, linjeskift inne i avsnitt, akkordlinjer med mellomrom og tabulator.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc $song
  Set-Style $doc 1 -63
  Save-Both $doc 'tittel'

  # Overskrift 1 (wdStyleHeading1 = -2) etter et tomt avsnitt.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc (@('') + $song)
  Set-Style $doc 2 -2
  Save-Both $doc 'overskrift'

  # Ingen tittelstil: første avsnitt er vanlig tekst.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc $song
  Save-Both $doc 'uten-tittelstil'

  # To spalter med spalteskift: venstre spalte før høyre.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Venstre 1', 'Venstre 2', 'Høyre 1', 'Høyre 2')
  $doc.PageSetup.TextColumns.SetCount(2)
  $start = $doc.Paragraphs.Item(3).Range
  $start.Collapse(1) # wdCollapseStart
  $start.InsertBreak(8) # wdColumnBreak
  Save-Both $doc 'spalter'

  # Tabell med to kolonner: kolonne for kolonne.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Før tabellen', '')
  $table = $doc.Tables.Add($doc.Paragraphs.Item(2).Range, 2, 2)
  $table.Cell(1, 1).Range.Text = "Am      C${lineBreak}Vers en"
  $table.Cell(1, 2).Range.Text = 'Refreng en'
  $table.Cell(2, 1).Range.Text = 'Vers to'
  $table.Cell(2, 2).Range.Text = 'Refreng to'
  $doc.Content.InsertParagraphAfter()
  $doc.Content.InsertAfter('Etter tabellen')
  Save-Both $doc 'tabell'

  # Bilde, tekstboks, topp- og bunntekst, fotnote og kommentar tas ikke med.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Sangen', 'Første linje', 'Andre linje')
  $doc.Sections.Item(1).Headers.Item(1).Range.Text = 'Topptekst'
  $doc.Sections.Item(1).Footers.Item(1).Range.Text = 'Bunntekst'
  $doc.InlineShapes.AddPicture($image, $false, $true, $doc.Paragraphs.Item(2).Range) | Out-Null
  $box = $doc.Shapes.AddTextbox(1, 100, 100, 200, 50)
  $box.TextFrame.TextRange.Text = 'Tekstboks'
  $end = $doc.Paragraphs.Item(3).Range
  $end.MoveEnd(1, -1) | Out-Null
  $end.Collapse(0)
  $doc.Footnotes.Add($end, [Type]::Missing, 'Fotnote') | Out-Null
  $doc.Comments.Add($doc.Paragraphs.Item(1).Range, 'Kommentar') | Out-Null
  Save-Both $doc 'utelatt'

  # Sporede endringer: slettet tekst tas ikke med, innsatt tekst tas med.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Sangen', 'Gammel linje som blir', 'Slettet avsnitt')
  $doc.TrackRevisions = $true
  $doc.Paragraphs.Item(2).Range.Words.Item(1).Delete() | Out-Null
  $doc.Paragraphs.Item(2).Range.InsertBefore('Ny ')
  $doc.Paragraphs.Item(3).Range.Delete() | Out-Null
  $doc.Content.InsertAfter("`rInnsatt avsnitt")
  Save-Both $doc 'sporede-endringer'

  # Tegn utenfor engelsk: æ, ø og å lagres som \'xx, tegn utenfor tegnsettet (č, ő, Ω, gitar-emoji) som \uN.
  $doc = $word.Documents.Add()
  $guitar = [char]::ConvertFromUtf32(0x1F3B8)
  Write-Paragraphs $doc @('Blåbærsyltetøy', 'Æ Ø Å æ ø å', "Čeština ő Ω $guitar", 'Am      Dm')
  Set-Style $doc 1 -63
  Save-Rtf $doc 'tegn'

  # Skjult tekst og felt: den skjulte teksten og feltkoden tas ikke med, feltets viste tekst tas med.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Sangen', 'Første linje', 'Andre linje')
  $line = $doc.Paragraphs.Item(2).Range
  $line.MoveEnd(1, -1) | Out-Null
  $line.Collapse(0)
  $line.InsertAfter(' skjult')
  $line.Font.Hidden = 1
  $link = $doc.Paragraphs.Item(3).Range
  $link.MoveEnd(1, -1) | Out-Null
  $link.Collapse(0)
  $link.InsertAfter(' ')
  $link.Collapse(0)
  $doc.Hyperlinks.Add($link, 'https://example.com/', [Type]::Missing, [Type]::Missing, 'lenke') | Out-Null
  Save-Rtf $doc 'skjult-og-felt'

  # Et avsnitt som er skjult i sin helhet, med avsnittstegnet, forsvinner uten å gi en tom linje.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('En', 'Skjult avsnitt', 'To')
  $doc.Paragraphs.Item(2).Range.Font.Hidden = 1
  Save-Rtf $doc 'skjult-avsnitt'

  # Kontinuerlige seksjonsskift (wdSectionBreakContinuous = 3) i stedet for avsnittstegnet etter «Linje en» og «Høyre»;
  # den midterste seksjonen har to spalter med spalteskift. Word legger inn tomme avsnitt etter skiftene; de fjernes.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Linje en', 'Venstre', 'Høyre', 'Linje to')
  foreach ($index in 3, 1) {
    $mark = $doc.Paragraphs.Item($index).Range
    $mark.MoveStart(1, $mark.Characters.Count - 1) | Out-Null
    $mark.InsertBreak(3)
  }
  for ($index = $doc.Paragraphs.Count; $index -ge 1; $index--) {
    if ($doc.Paragraphs.Item($index).Range.Text -eq "`r") { $doc.Paragraphs.Item($index).Range.Delete() | Out-Null }
  }
  $doc.Sections.Item(2).PageSetup.TextColumns.SetCount(2)
  $start = $doc.Sections.Item(2).Range.Paragraphs.Item(2).Range
  $start.Collapse(1)
  $start.InsertBreak(8)
  Save-Rtf $doc 'seksjonsskift'

  # Passordbeskyttet.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Hemmelig')
  $doc.Password = 'hemmelig'
  $doc.SaveAs2([string](Join-Path $dir 'passord.docx'), [int]16)
  $doc.Close(0)

  # Uten tekst.
  $doc = $word.Documents.Add()
  $doc.SaveAs2([string](Join-Path $dir 'tom.docx'), [int]16)
  $doc.SaveAs2([string](Join-Path $dir 'tom.word.odt'), [int]23)
  $doc.SaveAs2([string](Join-Path $dir 'tom.rtf'), [int]6)
  $doc.Close(0)
} finally {
  $word.Quit()
}
# Skadet: de første 2000 bytene av en ekte fil.
foreach ($name in 'tittel.docx', 'tittel.word.odt', 'tittel.rtf') {
  $bytes = [IO.File]::ReadAllBytes((Join-Path $dir $name))
  [IO.File]::WriteAllBytes((Join-Path $dir ('skadet' + $name.Substring(6))), $bytes[0..1999])
}
