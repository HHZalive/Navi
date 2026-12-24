param(
  [Parameter(Mandatory = $true)][string]$OutPath,
  [Parameter(Mandatory = $true)][string]$ResultPath,
  [string]$Exclude = 'Navi',
  [int]$MaxText = 12000
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-Result($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 4
  [System.IO.File]::WriteAllText($ResultPath, $json, $utf8)
}

try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName System.Runtime.WindowsRuntime

  if (-not ('NaviWin' -as [type])) {
    Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class NaviWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
  }
  try { [void][NaviWin]::SetProcessDPIAware() } catch { }

  $procCache = @{}
  function Get-VirtualScreenRect() {
    $vx = [NaviWin]::GetSystemMetrics(76)
    $vy = [NaviWin]::GetSystemMetrics(77)
    $vw = [NaviWin]::GetSystemMetrics(78)
    $vh = [NaviWin]::GetSystemMetrics(79)
    if ($vw -le 0 -or $vh -le 0) {
      try {
        $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
        $vx = $vs.X; $vy = $vs.Y; $vw = $vs.Width; $vh = $vs.Height
      } catch { }
    }
    return @{ x = [int]$vx; y = [int]$vy; width = [int]$vw; height = [int]$vh }
  }

  function Get-ProcName([uint32]$procId) {
    if ($procCache.ContainsKey($procId)) { return $procCache[$procId] }
    $name = ''
    try { $name = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { }
    $procCache[$procId] = $name
    return $name
  }

  function Get-WindowInfo([IntPtr]$hwnd) {
    if ($hwnd -eq [IntPtr]::Zero) { return $null }
    if (-not [NaviWin]::IsWindowVisible($hwnd)) { return $null }
    if ([NaviWin]::IsIconic($hwnd)) { return $null }
    try {
      $cloaked = 0
      $hr = [NaviWin]::DwmGetWindowAttribute($hwnd, 14, [ref]$cloaked, 4)
      if ($hr -eq 0 -and $cloaked -ne 0) { return $null }
    } catch { }
    $sb = New-Object System.Text.StringBuilder 1024
    [void][NaviWin]::GetWindowText($hwnd, $sb, 1024)
    $title = $sb.ToString().Trim()
    if (-not $title) { return $null }
    $cls = New-Object System.Text.StringBuilder 256
    [void][NaviWin]::GetClassName($hwnd, $cls, 256)
    $clsName = $cls.ToString()
    if ($clsName -match 'ConsoleWindow|Shell_TrayWnd|Progman|WorkerW|Shell_SecondaryTrayWnd') { return $null }
    $style = [NaviWin]::GetWindowLongPtr($hwnd, -20).ToInt64()
    if (($style -band 0x80) -ne 0) { return $null }
    $procId = [uint32]0
    [void][NaviWin]::GetWindowThreadProcessId($hwnd, [ref]$procId)
    $procName = Get-ProcName $procId
    if (-not $procName -or $procName -eq $Exclude -or $procName -eq 'powershell' -or $procName -eq 'pwsh') { return $null }
    $rect = New-Object NaviWin+RECT
    [void][NaviWin]::GetWindowRect($hwnd, [ref]$rect)
    $w = $rect.Right - $rect.Left
    $h = $rect.Bottom - $rect.Top
    $vr = Get-VirtualScreenRect
    if ($w -lt 480 -or $h -lt 320) { return $null }
    if ($rect.Right -le $vr.x -or $rect.Left -ge ($vr.x + $vr.width) -or $rect.Bottom -le $vr.y -or $rect.Top -ge ($vr.y + $vr.height)) { return $null }
    return @{ hwnd = $hwnd; title = $title; processName = $procName; pid = [int]$procId; left = $rect.Left; top = $rect.Top; width = $w; height = $h; class = $clsName; desktop = $false }
  }

  function New-DesktopTarget() {
    $desktopTitle = ([string][char]0x684C) + ([string][char]0x9762)
    return @{ hwnd = [IntPtr]::Zero; title = $desktopTitle; processName = 'explorer'; pid = 0; left = 0; top = 0; width = 0; height = 0; class = 'Desktop'; desktop = $true }
  }

  function Find-TargetWindow() {
    $fg = [NaviWin]::GetForegroundWindow()
    $fgInfo = Get-WindowInfo $fg
    if ($null -ne $fgInfo) { return $fgInfo }
    if ($fg -ne [IntPtr]::Zero) {
      $cls = New-Object System.Text.StringBuilder 256
      [void][NaviWin]::GetClassName($fg, $cls, 256)
      if ($cls.ToString() -match '^(Progman|WorkerW|SHELLDLL_DefView|SysListView32|Shell_TrayWnd|Shell_SecondaryTrayWnd)$') {
        return New-DesktopTarget
      }
    }
    $hwnd = [NaviWin]::GetTopWindow([IntPtr]::Zero)
    while ($hwnd -ne [IntPtr]::Zero) {
      $candidate = Get-WindowInfo $hwnd
      if ($null -ne $candidate) { return $candidate }
      $hwnd = [NaviWin]::GetWindow($hwnd, 2)
    }
    return New-DesktopTarget
  }

  function Get-UiaContext([IntPtr]$hwnd) {
    $out = @{ url = ''; text = '' }
    try {
      $el = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
      if ($null -eq $el) { return $out }
      $editCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
      $edits = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
      $urlBest = ''
      $addrChars = @([string][char]0x5730 + [char]0x5740, [string][char]0x641C + [char]0x7D22)
      for ($i = 0; $i -lt $edits.Count -and $i -lt 80; $i += 1) {
        $e = $edits.Item($i)
        $val = ''
        try { $val = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch { continue }
        if (-not $val) { continue }
        $val = $val.Trim()
        $name = [string]$e.Current.Name
        $nameHit = $name -match '(?i)address|search bar|location|url' -or ($addrChars[0] -and $name.Contains($addrChars[0])) -or ($addrChars[1] -and $name.Contains($addrChars[1]))
        $valHit = $val -match '^(https?|file)://' -or $val -match '^[A-Za-z]:[\\/]' -or $val -match '^[\w.-]+\.[A-Za-z]{2,}(/|$)'
        if (($nameHit -or $valHit) -and $val.Length -le 2048) { $urlBest = $val; if ($nameHit) { break } }
      }
      if ($urlBest -match '^[A-Za-z]:[\\/]') {
        $u = $urlBest -replace '\\', '/'
        $out.url = 'file:///' + $u
      } elseif ($urlBest -and $urlBest -notmatch '^(https?|file)://') {
        $out.url = 'https://' + $urlBest
      } else {
        $out.url = $urlBest
      }

      $docCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
      $docs = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, $docCond)
      $best = ''
      for ($j = 0; $j -lt $docs.Count -and $j -lt 12; $j += 1) {
        try {
          $txt = $docs.Item($j).GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
          if ($txt -and $txt.Trim().Length -gt $best.Length) { $best = $txt.Trim() }
        } catch { }
      }
      $out.text = $best
    } catch { }
    return $out
  }

  function Get-OcrText([string]$path) {
    try {
      $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
      $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
      $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
      $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
      $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
      $awaitMethod = {
        param($winRtTask, $resultType)
        $asTask = $asTaskGeneric.MakeGenericMethod($resultType)
        $netTask = $asTask.Invoke($null, @($winRtTask))
        $netTask.Wait(-1) | Out-Null
        return $netTask.Result
      }
      $file = & $awaitMethod ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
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
            if ($null -ne $eng) { $engines += $eng }
          } catch { }
        }
      } catch { }
      try {
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
        if ($null -ne $engine) { $engines += $engine }
      } catch { }
      if ($engines.Count -eq 0) { return '' }
      $best = ''
      foreach ($engine in $engines) {
        try {
          $result = & $awaitMethod ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
          $candidate = [string]$result.Text
          $candidate = $candidate -replace '(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', ''
          $candidate = $candidate -replace '(?<=[\u4e00-\u9fff])\s+(?=[\uFF0C\u3002\uFF01\uFF1F\uFF1A\uFF1B\u3001\uFF09\u3011\u300B])', ''
          $candidate = $candidate -replace '(?<=[\uFF08\u3010\u300A])\s+(?=[\u4e00-\u9fff])', ''
          $candidate = $candidate.Trim()
          if ($candidate.Length -gt $best.Length) { $best = $candidate }
        } catch { }
      }
      try { $stream.Dispose() } catch { }
      return $best.Trim()
    } catch { return '' }
  }

  $target = Find-TargetWindow
  if ($null -eq $target) { $target = New-DesktopTarget }

  $uia = @{ url = ''; text = '' }
  if (-not [bool]$target.desktop) {
    $uia = Get-UiaContext $target.hwnd
  }
  $text = [string]$uia.text
  $url = [string]$uia.url

  $dir = Split-Path -Parent $OutPath
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }

  $screenCount = 1
  try { $screenCount = [int][System.Windows.Forms.Screen]::AllScreens.Count } catch { }
  $vr = Get-VirtualScreenRect
  $w = [int]$vr.width
  $h = [int]$vr.height
  $shotOk = $false
  if ($w -gt 0 -and $h -gt 0 -and $w -le 16000 -and $h -le 16000) {
    try {
      $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.CopyFromScreen($vr.x, $vr.y, 0, 0, (New-Object System.Drawing.Size($w, $h)), [System.Drawing.CopyPixelOperation]::SourceCopy)
      } finally {
        $g.Dispose()
      }
      try { $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $bmp.Dispose() }
      $shotOk = $true
    } catch { $shotOk = $false }
  }

  $ocrUsed = $false
  if (-not [bool]$target.desktop -and $text.Length -lt 20 -and $shotOk) {
    $ocr = Get-OcrText $OutPath
    if ($ocr -and $ocr.Length -gt 0) {
      $text = $ocr
      $ocrUsed = $true
    }
  }

  if ($text.Length -gt $MaxText) { $text = $text.Substring(0, $MaxText) + "`n...(truncated)" }

  Write-Result @{
    ok = $true
    title = [string]$target.title
    processName = [string]$target.processName
    url = $url
    pageText = $text
    ocrUsed = $ocrUsed
    screenshotPath = $(if ($shotOk) { $OutPath } else { '' })
    width = $w
    height = $h
    virtualX = [int]$vr.x
    virtualY = [int]$vr.y
    windowX = [int]$target.left
    windowY = [int]$target.top
    windowWidth = [int]$target.width
    windowHeight = [int]$target.height
    screenCount = $screenCount
    screenshotScope = $(if ($shotOk) { 'all-screens' } else { '' })
    method = $(if ($target.desktop) { 'screenshot' } elseif ($ocrUsed) { 'ocr' } elseif ($text) { 'uia-text' } else { 'screenshot' })
  }
} catch {
  try { Write-Result @{ ok = $false; error = [string]$_.Exception.Message } } catch { }
  exit 0
}