param([Parameter(Mandatory=$true)][string[]]$Paths)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
foreach ($path in $Paths) {
  if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw 'An expected Windows icon resource is missing.' }
  $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($path)
  if ($null -eq $icon) { throw 'Windows could not extract an application icon.' }
  $bitmap = $icon.ToBitmap()
  try {
    $black = 0
    for ($x=0; $x -lt $bitmap.Width; $x++) {
      for ($y=0; $y -lt $bitmap.Height; $y++) {
        $pixel = $bitmap.GetPixel($x,$y)
        if ($pixel.A -gt 128 -and $pixel.R -lt 48 -and $pixel.G -lt 48 -and $pixel.B -lt 48) { $black++ }
      }
    }
    if ($black -lt 5) { throw 'The Windows icon does not contain the black Sylon mark required on light installation surfaces.' }
    @{file=[System.IO.Path]::GetFileName($path); blackLogoPixels=$black; width=$bitmap.Width; height=$bitmap.Height} | ConvertTo-Json -Compress
  } finally { $bitmap.Dispose(); $icon.Dispose() }
}
