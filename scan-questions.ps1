param([Parameter(Mandatory)][string]$ImagePath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1
} | Select-Object -First 1
function Await-Result($Operation, [type]$ResultType) {
  $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $task.GetAwaiter().GetResult()
}
$ImagePath = [IO.Path]::GetFullPath($ImagePath)
$file = Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
$stream = Await-Result ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$bitmap = [System.Drawing.Bitmap]::new($ImagePath)
try {
  $decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $pixels = Await-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $lang = [Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]::new('ko')
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
  if (!$engine) { throw 'Korean OCR engine unavailable' }
  $result = Await-Result ($engine.RecognizeAsync($pixels)) ([Windows.Media.Ocr.OcrResult])
  $w = $bitmap.Width
  $h = $bitmap.Height
  $labels = @(foreach ($line in $result.Lines) {
    foreach ($word in $line.Words) {
      $id = $word.Text.Trim().Replace([char]0x2013, '-')
      if ($id -notmatch '^(?:0*[1-9][0-9]{0,2})(?:-[1-9][0-9]?)?$') { continue }
      $r = $word.BoundingRect
      $x = $r.X / $w
      $y = $r.Y / $h
      if (($x -lt .06 -or $x -gt .125) -and ($x -lt .515 -or $x -gt .56)) { continue }
      if ($y -lt .11 -or $y -gt .90) { continue }
      $colored = 0
      for ($py = [int]$r.Top; $py -lt [int]$r.Bottom; $py += 2) {
        for ($px = [int]$r.Left; $px -lt [int]$r.Right; $px += 2) {
          $c = $bitmap.GetPixel($px, $py)
          $max = [Math]::Max($c.R, [Math]::Max($c.G, $c.B))
          $min = [Math]::Min($c.R, [Math]::Min($c.G, $c.B))
          if ($max - $min -ge 19 -and $min -lt 175) { $colored++ }
        }
      }
      if ($colored -lt 5) { continue }
      $parts = $id -split '-'
      $number = if ($parts.Length -eq 2) { "$([int]$parts[0])-$($parts[1])" } else { [string][int]$parts[0] }
      @{ number = $number; x = $x; y = $y; column = [int]($x -gt .5) }
    }
  })
  ConvertTo-Json -Depth 4 -Compress -InputObject @{ width = $w; height = $h; labels = $labels }
} finally {
  $bitmap.Dispose()
  $stream.Dispose()
}
