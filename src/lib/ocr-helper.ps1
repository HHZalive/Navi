param(
  [Parameter(Mandatory = $true)][string]$ImagePath,
  [Parameter(Mandatory = $true)][string]$ResultPath
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-Result($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 4
  [System.IO.File]::WriteAllText($ResultPath, $json, $utf8)
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  $awaitMethod = {
    param($winRtTask, $resultType)
    $asTask = $asTaskGeneric.MakeGenericMethod($resultType)
    $netTask = $asTask.Invoke($null, @($winRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
  }

  $file = & $awaitMethod ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
  $stream = & $awaitMethod ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = & $awaitMethod ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = & $awaitMethod ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

  $engines = @()
  try {
    $langs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
    foreach ($lang in $langs) {
      try {
        $tag = [string]$lang.LanguageTag
        if (-not $tag) { continue }
        $langObj = New-Object Windows.Globalization.Language($tag)
        $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langObj)
        if ($null -ne $eng) { $engines += @{ engine = $eng; tag = $tag } }
      } catch { }
    }
  } catch { }
  try {
    $profileEng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -ne $profileEng) { $engines += @{ engine = $profileEng; tag = 'profile' } }
  } catch { }

  $best = ''
  $bestLang = ''
  foreach ($entry in $engines) {
    try {
      $engine = $entry.engine
      $result = & $awaitMethod ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
      $text = [string]$result.Text
      $text = $text -replace '(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', ''
      $text = $text -replace '(?<=[\u4e00-\u9fff])\s+(?=[\uFF0C\u3002\uFF01\uFF1F\uFF1A\uFF1B\u3001\uFF09\u3011\u300B])', ''
      $text = $text -replace '(?<=[\uFF08\u3010\u300A])\s+(?=[\u4e00-\u9fff])', ''
      $text = $text.Trim()
      if ($text.Length -gt $best.Length) {
        $best = $text
        $bestLang = [string]$entry.tag
      }
    } catch { }
  }
  try { $stream.Dispose() } catch { }
  Write-Result @{ ok = $true; text = $best; language = $bestLang }
} catch {
  try { Write-Result @{ ok = $false; error = [string]$_.Exception.Message; text = '' } } catch { }
}
exit 0