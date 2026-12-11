# Lager prøvefilene for importen av Word-, LibreOffice-, RTF- og PDF-filer (#191, #192, #193) med Microsoft Word via COM.
# .odt-filene er lagret av Word som OpenDocument-tekst, ikke av LibreOffice; derfor «word» i navnet.
# .rtf- og .pdf-filene er lagret av Word. textedit-etterligning.rtf er håndlaget og lages ikke her.
# passord.pdf skriver skriptet selv, fordi Word ikke kan lagre en PDF med passord via COM.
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

  # PDF (wdFormatPDF = 17). En akkord står ved et tabulatorstopp der ordet under starter
  # (wdHorizontalPositionRelativeToPage = 5); Word måler mellomrom for unøyaktig til å plassere akkorder med mellomrom.
  function Set-Chords($doc, $chordIndex, $chords) {
    $lyric = $doc.Paragraphs.Item($chordIndex + 1).Range
    $left = $doc.Range($lyric.Start, $lyric.Start).Information(5)
    $line = $doc.Paragraphs.Item($chordIndex)
    $text = ''
    foreach ($pair in $chords) {
      $at = $lyric.Start + $lyric.Text.IndexOf($pair[1])
      $position = $doc.Range($at, $at).Information(5) - $left
      if ($position -gt 0) {
        $line.TabStops.Add($position) | Out-Null
        $text += $tab
      }
      $text += $pair[0]
    }
    $line.Range.InsertBefore($text)
  }
  function Save-Pdf($doc, $name) {
    $doc.SaveAs2([string](Join-Path $dir "$name.pdf"), [int]17)
    $doc.Close(0)
  }
  function Write-Verses($doc, $first) {
    Write-Paragraphs $doc @(
      $first,
      '',
      'Over fjellet brenner lyset',
      '',
      '',
      '',
      "Og natta synger stille over vidda i det blå${lineBreak}    og venter"
    )
    Set-Chords $doc 2 @(@('C', 'Over'), @('G', 'brenner'), @('Am', 'lyset'))
    Set-Chords $doc 6 @(@('F', 'Og'), @('C', 'stille'), @('G', 'vidda'), @('Dm', 'blå'))
  }
  # Én spalte: tittel i stor skrift (Tittel), akkordlinjer over teksten, et bilde og flere tomme avsnitt etter hverandre.
  $doc = $word.Documents.Add()
  Write-Verses $doc 'Nordlys'
  Set-Style $doc 1 -63
  $doc.InlineShapes.AddPicture($image, $false, $true, $doc.Paragraphs.Item(4).Range) | Out-Null
  Save-Pdf $doc 'en-spalte'

  # Første tekst i vanlig skrift.
  $doc = $word.Documents.Add()
  Write-Verses $doc 'Nordlys'
  Save-Pdf $doc 'vanlig-tittel'

  # To spalter med spalteskift under en tittel over hele bredden (kontinuerlig seksjonsskift = 3).
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Nordlys', '', 'Over fjellet brenner lyset', 'Venstre to', '', 'Venstre tre', 'Høyre en', 'Høyre to', 'Høyre tre')
  Set-Style $doc 1 -63
  $doc.Paragraphs.Item(1).Alignment = 1 # wdAlignParagraphCenter: tittelen står over begge spaltene.
  Set-Chords $doc 2 @(@('D', 'fjellet'), @('Em', 'lyset'))
  $mark = $doc.Paragraphs.Item(1).Range
  $mark.MoveStart(1, $mark.Characters.Count - 1) | Out-Null
  $mark.InsertBreak(3)
  $doc.Sections.Item(2).PageSetup.TextColumns.SetCount(2)
  $start = ($doc.Paragraphs | Where-Object { $_.Range.Text -eq "Høyre en`r" }).Range
  $start.Collapse(1)
  $start.InsertBreak(8)
  Save-Pdf $doc 'to-spalter'

  # To spalter med korte linjer under en kort, sentrert tittel.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Nordlys', 'Over fjellet', 'brenner lyset', 'i natt', 'Og natta synger', 'stille over vidda', 'i det blå')
  Set-Style $doc 1 -63
  $doc.Paragraphs.Item(1).Alignment = 1
  $mark = $doc.Paragraphs.Item(1).Range
  $mark.MoveStart(1, $mark.Characters.Count - 1) | Out-Null
  $mark.InsertBreak(3)
  $doc.Sections.Item(2).PageSetup.TextColumns.SetCount(2)
  $start = ($doc.Paragraphs | Where-Object { $_.Range.Text -eq "Og natta synger`r" }).Range
  $start.Collapse(1)
  $start.InsertBreak(8)
  Save-Pdf $doc 'to-spalter-kort-tittel'

  # Én spalte i Courier New med mellomrom, der akkordene i siste vers står til høyre for alle ordene under dem.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Nordlys', 'C         G', 'Over fjellet brenner lyset', 'Am        F', 'Og natta synger stille', '', 'C             G', 'Ja, ja', 'C             G', 'Nei, nei')
  $doc.Content.Font.Name = 'Courier New'
  Save-Pdf $doc 'en-spalte-mono'

  # Tre sider med sidetall øverst og nederst, og sideskift (wdPageBreak = 7) midt i et vers.
  $doc = $word.Documents.Add()
  Write-Paragraphs $doc @('Vers en linje en', 'Vers en linje to', '', 'Vers to linje en', 'Vers to linje to', 'Vers to linje tre')
  foreach ($index in 6, 5) {
    $start = $doc.Paragraphs.Item($index).Range
    $start.Collapse(1)
    $start.InsertBreak(7)
  }
  foreach ($part in $doc.Sections.Item(1).Headers.Item(1), $doc.Sections.Item(1).Footers.Item(1)) {
    $part.PageNumbers.Add(1, $true) | Out-Null
  }
  Save-Pdf $doc 'flere-sider'

  # Skannet: bare et bilde av tekst, uten tekst i PDF-en.
  $scan = Join-Path $env:TEMP 'skannet-tekst.png'
  Add-Type -AssemblyName System.Drawing
  $bitmap = New-Object System.Drawing.Bitmap 600, 200
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.Clear([System.Drawing.Color]::White)
  $font = New-Object System.Drawing.Font 'Arial', 28
  $graphics.DrawString("Nordlys`nOver fjellet brenner lyset", $font, [System.Drawing.Brushes]::Black, 10, 10)
  $graphics.Dispose()
  $bitmap.Save($scan, [System.Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
  $doc = $word.Documents.Add()
  $doc.InlineShapes.AddPicture($scan, $false, $true, $doc.Content) | Out-Null
  Save-Pdf $doc 'skannet'
  Remove-Item $scan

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
[IO.File]::WriteAllBytes((Join-Path $dir 'skadet.pdf'), [IO.File]::ReadAllBytes((Join-Path $dir 'en-spalte.pdf'))[0..1999])

# Passordbeskyttet PDF: en liten PDF med teksten «Hemmelig», kryptert med standard sikkerhet (RC4, 40 bit, revisjon 2),
# brukerpassordet «hemmelig» og eierpassordet «eier».
function Get-Md5([byte[]]$data) { [Security.Cryptography.MD5]::Create().ComputeHash($data) }
function Invoke-Rc4([byte[]]$key, [byte[]]$data) {
  $s = [byte[]](0..255)
  $j = 0
  for ($i = 0; $i -lt 256; $i++) {
    $j = ($j + $s[$i] + $key[$i % $key.Length]) % 256
    $t = $s[$i]; $s[$i] = $s[$j]; $s[$j] = $t
  }
  $i = 0; $j = 0
  $out = New-Object byte[] $data.Length
  for ($k = 0; $k -lt $data.Length; $k++) {
    $i = ($i + 1) % 256
    $j = ($j + $s[$i]) % 256
    $t = $s[$i]; $s[$i] = $s[$j]; $s[$j] = $t
    $out[$k] = $data[$k] -bxor $s[($s[$i] + $s[$j]) % 256]
  }
  $out
}
$latin = [Text.Encoding]::GetEncoding('iso-8859-1')
$padding = [byte[]](0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
  0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A)
function Get-Padded($password) { [byte[]](($latin.GetBytes($password) + $padding)[0..31]) }
$id = [byte[]](1..16)
$permissions = -44
$owner = Invoke-Rc4 ([byte[]](Get-Md5 (Get-Padded 'eier'))[0..4]) (Get-Padded 'hemmelig')
$key = [byte[]](Get-Md5 ((Get-Padded 'hemmelig') + $owner + [BitConverter]::GetBytes([int]$permissions) + $id))[0..4]
$user = Invoke-Rc4 $key $padding
function Get-Hex([byte[]]$data) { -join ($data | ForEach-Object { $_.ToString('X2') }) }
function Protect-Object([int]$number, [byte[]]$data) {
  $objectKey = [byte[]](Get-Md5 ($key + [byte[]](($number -band 255), (($number -shr 8) -band 255), 0, 0, 0)))[0..9]
  Invoke-Rc4 $objectKey $data
}
$content = Protect-Object 4 ($latin.GetBytes('BT /F1 24 Tf 72 720 Td (Hemmelig) Tj ET'))
$objects = @(
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
  "<< /Length $($content.Length) >>`nstream`n$($latin.GetString($content))`nendstream",
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  "<< /Filter /Standard /V 1 /R 2 /O <$(Get-Hex $owner)> /U <$(Get-Hex $user)> /P $permissions >>"
)
$pdf = "%PDF-1.4`n"
$offsets = @()
for ($n = 0; $n -lt $objects.Count; $n++) {
  $offsets += $latin.GetByteCount($pdf)
  $pdf += "$($n + 1) 0 obj`n$($objects[$n])`nendobj`n"
}
$xref = $latin.GetByteCount($pdf)
$pdf += "xref`n0 $($objects.Count + 1)`n0000000000 65535 f `n"
foreach ($offset in $offsets) { $pdf += '{0:D10} 00000 n {1}' -f $offset, "`n" }
$pdf += "trailer`n<< /Size $($objects.Count + 1) /Root 1 0 R /Encrypt 6 0 R /ID [<$(Get-Hex $id)> <$(Get-Hex $id)>] >>`nstartxref`n$xref`n%%EOF`n"
[IO.File]::WriteAllBytes((Join-Path $dir 'passord.pdf'), $latin.GetBytes($pdf))
