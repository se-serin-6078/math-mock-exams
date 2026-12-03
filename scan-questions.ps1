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
function Read-Words($Path, $Engine) {
  $file = Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
  $stream = Await-Result ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $pixels = Await-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    try {
      $result = Await-Result ($Engine.RecognizeAsync($pixels)) ([Windows.Media.Ocr.OcrResult])
      $result.Lines | ForEach-Object { $_.Words }
    } finally { $pixels.Dispose() }
  } finally { $stream.Dispose() }
}
$lang = [Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]::new('ko')
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
if (!$engine) { throw 'Korean OCR engine unavailable' }
$bitmap = [System.Drawing.Bitmap]::new($ImagePath)
try {
  $w = $bitmap.Width
  $h = $bitmap.Height
  $words = @(Read-Words $ImagePath $engine)
  $gutterX = [int]($w * .50)
  $gutterWidth = [int]($w * .086)
  $gutter = [System.Drawing.Bitmap]::new($gutterWidth * 2, $h * 2)
  $gutterPath = Join-Path ([IO.Path]::GetDirectoryName($ImagePath)) ("gutter-" + [guid]::NewGuid() + ".png")
  try {
    $graphics = [System.Drawing.Graphics]::FromImage($gutter)
    try {
      $graphics.DrawImage($bitmap, [System.Drawing.Rectangle]::new(0, 0, $gutter.Width, $gutter.Height),
        [System.Drawing.Rectangle]::new($gutterX, 0, $gutterWidth, $h), [System.Drawing.GraphicsUnit]::Pixel)
    } finally { $graphics.Dispose() }
    $gutter.Save($gutterPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $numberLanguage = [Windows.Globalization.Language]::new('en-US')
    $numberEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($numberLanguage)
    $passes = @(@{ Words = $words })
    foreach ($gutterEngine in @($engine, $numberEngine)) {
      if (!$gutterEngine) { continue }
      $gutterWords = @(foreach ($word in (Read-Words $gutterPath $gutterEngine)) {
        $box = $word.BoundingRect
        @{ Text = $word.Text; BoundingRect = [System.Drawing.RectangleF]::new(
          ($gutterX + $box.X / 2), ($box.Y / 2), ($box.Width / 2), ($box.Height / 2)) }
      })
      $passes += @{ Words = $gutterWords }
    }
  } finally {
    $gutter.Dispose()
    if ([IO.File]::Exists($gutterPath)) { [IO.File]::Delete($gutterPath) }
  }
  $candidates = @(foreach ($pass in $passes) {
    $words = $pass.Words
    foreach ($word in $words) {
      $id = $word.Text.Normalize().Trim() -replace '[\u2010-\u2015\u2212]', '-'
      if ($id -notmatch '^0*[1-9][0-9]{0,2}(?:-[1-9][0-9]?)?-?$') { continue }
      $r = $word.BoundingRect
      $x = $r.X / $w
      $y = $r.Y / $h
      if (($x -lt .055 -or $x -gt .135) -and ($x -lt .503 -or $x -gt .565)) { continue }
      if ($y -lt .105 -or $y -gt .925) { continue }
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
      # A colored main number and black suffix can be separate OCR lines.
      if ($id -match '^\d+-?$') {
        $nearby = @($words | Where-Object {
          $other = $_.BoundingRect
          $other.Left -gt $r.Left -and $other.Left -le $r.Right + $w * .025 -and
            [Math]::Abs($other.Top - $r.Top) -le $h * .008
        } | Sort-Object { $_.BoundingRect.Left } | Select-Object -First 2)
        foreach ($part in $nearby) {
          $suffix = $part.Text.Normalize().Trim() -replace '[\u2010-\u2015\u2212]', '-'
          if ($suffix -notmatch '^(?:-|-?[1-9][0-9]?|-?[Il])$') { break }
          if (!$id.EndsWith('-') -and !$suffix.StartsWith('-')) { break }
          $tail = $suffix.TrimStart('-') -replace '^[Il]$', '1'
          $id = $id.TrimEnd('-') + '-' + $tail
          if ($tail) { break }
        }
      }
      if ($id.EndsWith('-')) { continue }
      $parts = $id -split '-'
      $number = if ($parts.Length -eq 2) { "$([int]$parts[0])-$($parts[1])" } else { [string][int]$parts[0] }
      @{ number = $number; x = $x; y = $y; column = [int]($x -gt .5) }
    }
  })
  $labels = [System.Collections.Generic.List[object]]::new()
  foreach ($candidate in ($candidates | Sort-Object { $_.number.Contains('-') } -Descending)) {
    $overlapping = $labels | Where-Object {
      $_.column -eq $candidate.column -and [Math]::Abs($_.y - $candidate.y) -lt .008
    }
    if (!$overlapping) { $labels.Add($candidate) }
  }
  ConvertTo-Json -Depth 4 -Compress -InputObject @{ width = $w; height = $h; labels = $labels }
} finally {
  $bitmap.Dispose()
}
