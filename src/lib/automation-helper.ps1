param([string]$ResultDir)
$ErrorActionPreference = 'Stop'
try { [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
if (-not $ResultDir) { $ResultDir = Join-Path $env:TEMP 'NaviAutomation' }
[void](New-Item -ItemType Directory -Force -Path $ResultDir)

$nativeDll = Join-Path $PSScriptRoot 'NaviNative.dll'
if (-not (Test-Path -LiteralPath $nativeDll)) { throw 'missing_native_dll' }
$nativeBytes = [System.IO.File]::ReadAllBytes($nativeDll)
[void][System.Reflection.Assembly]::Load($nativeBytes)
$dpiOk = $false
try { $dpiOk = [bool][NaviInput]::Init() } catch { $dpiOk = $false }
if (-not $dpiOk) { throw 'dpi_init_failed' }
$script:selfPid = 0
try {
  if ($env:NAVI_SELF_PID) {
    $selfRaw = [int]$env:NAVI_SELF_PID
    if ($selfRaw -gt 0) {
      $script:selfPid = $selfRaw
      [NaviInput]::SelfPid = $selfRaw
    }
  }
} catch { $script:selfPid = 0 }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$script:lastHwnd = [long]0
$script:lastOwnerHwnd = [long]0
$script:obsHwnd = [long]0
$script:stored = @{}
$script:jsonElements = New-Object System.Collections.ArrayList
$script:candidates = $null
$script:walker = $null
$script:visited = 0
$script:listItemCount = 0
$script:textCount = 0
$script:nameEditCount = 0
$script:candSeq = 0
$script:eidSeq = [long]0
$script:winRectLeft = 0
$script:winRectTop = 0
$script:winRectRight = 0
$script:winRectBottom = 0

function Get-Arg($obj, [string]$name, $default) {
  $p = $obj.PSObject.Properties[$name]
  if ($null -ne $p) { return $p.Value }
  return $default
}

function Clear-ObservedElements {
  $script:stored = @{}
  $script:jsonElements = New-Object System.Collections.ArrayList
  $script:obsHwnd = [long]0
}

function Convert-WinInfo($w) {
  if ($null -eq $w) { return $null }
  return @{
    id = [long]$w.Handle
    title = [string]$w.Title
    process = [string]$w.ProcessName
    pid = [int]$w.Pid
    className = [string]$w.ClassName
    isDialog = ([string]$w.ClassName -eq '#32770' -or [long]$w.Owner -gt 0)
    bounds = @{ x = [int]$w.X; y = [int]$w.Y; width = [int]$w.Width; height = [int]$w.Height }
    minimized = [bool]$w.Minimized
    foreground = [bool]$w.Foreground
    ownerTitle = [string]$w.OwnerTitle
  }
}

function Test-IsOwnWindow($w) {
  if ($null -eq $w) { return $false }
  if ([string]$w.ProcessName -ieq 'Navi') { return $true }
  if ($script:selfPid -gt 0 -and [int]$w.Pid -eq $script:selfPid) { return $true }
  return $false
}

function Set-LastWindow($w) {
  if ($null -eq $w) { return }
  $script:lastHwnd = [long]$w.Handle
  if ([long]$w.Owner -gt 0) { $script:lastOwnerHwnd = [long]$w.Owner } else { $script:lastOwnerHwnd = [long]0 }
}

function Resolve-Window($hwndRaw, $titleRaw, [bool]$preferDialog) {
  $wins = [NaviInput]::ListWindows($false)
  $target = $null
  $requestedId = [long]0
  $hasExplicitId = $false
  $hasExplicitTitle = $false
  if ($null -ne $hwndRaw -and [string]$hwndRaw -ne '') {
    try { $requestedId = [long]$hwndRaw } catch { $requestedId = [long]0 }
    if ($requestedId -gt 0) { $hasExplicitId = $true }
  }
  $titleNeedle = ''
  if ($null -ne $titleRaw -and [string]$titleRaw -ne '') {
    $titleNeedle = ([string]$titleRaw).ToLowerInvariant()
    $hasExplicitTitle = $true
  }
  if ($hasExplicitId) {
    # Explicit hwnd is queried directly without requiring a non-empty title.
    $direct = [NaviInput]::GetWindowInfo($requestedId)
    if ($null -eq $direct -or (Test-IsOwnWindow $direct)) { return $null }
    return $direct
  } elseif ($hasExplicitTitle) {
    foreach ($w in $wins) {
      if (([string]$w.Title).ToLowerInvariant().Contains($titleNeedle)) { $target = $w; break }
    }
    if ($null -eq $target) { return $null }
  } else {
    if ($script:lastHwnd -gt 0) {
      $direct = [NaviInput]::GetWindowInfo($script:lastHwnd)
      if ($null -ne $direct -and -not (Test-IsOwnWindow $direct)) { $target = $direct }
      if ($null -eq $target -and $script:lastOwnerHwnd -gt 0) {
        $direct = [NaviInput]::GetWindowInfo($script:lastOwnerHwnd)
        if ($null -ne $direct -and -not (Test-IsOwnWindow $direct)) {
          $target = $direct
          $script:lastHwnd = [long]$target.Handle
          $script:lastOwnerHwnd = [long]0
        }
      }
    }
    if ($null -eq $target) {
      foreach ($w in $wins) { if ([bool]$w.Foreground) { $target = $w; break } }
    }
    if ($null -eq $target) {
      $bestArea = 0
      foreach ($w in $wins) {
        $area = [int]$w.Width * [int]$w.Height
        if ($area -gt $bestArea -and [string]$w.Title -ne 'Microsoft Text Input Application') {
          $bestArea = $area
          $target = $w
        }
      }
    }
  }
  if ($null -eq $target) { return $null }
  # Explicit window_id must stay on that handle; title match may promote to its active modal dialog.
  if ($preferDialog -and -not $hasExplicitId) {
    $dlg = [NaviInput]::FindOwnedDialog([long]$target.Handle)
    if ($null -ne $dlg) { $target = $dlg }
  }
  return $target
}

function Get-UiaWindowElement([long]$hwnd) {
  if ($hwnd -eq 0) { return $null }
  try {
    $direct = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
    if ($null -ne $direct) { return $direct }
  } catch {}
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $hwndCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NativeWindowHandleProperty, [int]$hwnd)
  $win = [NaviInput]::FindWindowById($hwnd)
  if ($null -ne $win) {
    $pidCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$win.Pid)
    $typeCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)
    $andCond = New-Object System.Windows.Automation.AndCondition($pidCond, $typeCond)
    try {
      $tops = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $andCond)
      foreach ($t in $tops) {
        try {
          if ([long]$t.Current.NativeWindowHandle -eq $hwnd) { return $t }
          $found = $t.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $hwndCond)
          if ($null -ne $found) { return $found }
        } catch {}
      }
    } catch {}
  }
  try { return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $hwndCond) } catch { return $null }
}

function Get-ElementValue($el, $ct, $patterns, [bool]$isPassword) {
  $val = ''
  if ($isPassword) { return '' }
  if ($patterns -contains 'Value') {
    try {
      $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      $val = [string]$vp.Current.Value
    } catch {}
  }
  if (-not $val -and ($patterns -contains 'Text') -and ($ct -eq 'Document' -or $ct -eq 'Edit')) {
    try {
      $tp = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
      $val = [string]$tp.DocumentRange.GetText(800)
    } catch {}
  }
  return $val
}

function Normalize-TextForCompare([string]$s) {
  if ($null -eq $s) { return '' }
  return (($s -replace "`r`n", "`n") -replace "`r", "`n").TrimEnd("`r", "`n")
}

function Consider-Element($el) {
  $c = $null
  try { $c = $el.Current } catch { return }
  try { if ([bool]$c.IsOffscreen) { return } } catch {}
  $ct = ([string]$c.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
  $b = $c.BoundingRectangle
  if ($b.IsEmpty -or $b.Width -le 0 -or $b.Height -le 0) { return }
  $left = [int]$b.X
  $top = [int]$b.Y
  $right = $left + [int]$b.Width
  $bottom = $top + [int]$b.Height
  if ($right -lt ($script:winRectLeft - 2) -or $left -gt ($script:winRectRight + 2)) { return }
  if ($bottom -lt ($script:winRectTop - 2) -or $top -gt ($script:winRectBottom + 2)) { return }
  if ($ct -in @('Window', 'TitleBar', 'ScrollBar', 'Thumb', 'Image', 'Separator', 'Header', 'HeaderItem', 'ToolTip', 'Pane', 'Group', 'Custom', 'MenuBar', 'ToolBar', 'ScrollBar')) { return }
  $name = [string]$c.Name
  if ($name) {
    $name = ($name -replace '[\r\n\t]+', ' ').Trim()
    if ($name.Length -gt 140) { $name = $name.Substring(0, 140) }
  }
  $pats = @()
  try {
    foreach ($pp in $el.GetSupportedPatterns()) {
      $k = ([string]$pp.ProgrammaticName) -replace 'PatternIdentifiers\.Pattern$', ''
      if ($k -and ($pats -notcontains $k)) { $pats += $k }
    }
  } catch {}
  $isPassword = $false
  try { $isPassword = [bool]$c.IsPassword } catch {}
  $canSetValue = $false
  $readOnly = $false
  if ($pats -contains 'Value') {
    try {
      $vp0 = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      $readOnly = [bool]$vp0.Current.IsReadOnly
      $canSetValue = -not $readOnly
    } catch {}
  }
  $interactive = ($pats -contains 'Invoke') -or $canSetValue -or ($pats -contains 'Toggle') -or ($pats -contains 'SelectionItem') -or ($pats -contains 'ExpandCollapse') -or ($ct -in @('Edit', 'Document', 'Button', 'CheckBox', 'RadioButton', 'ComboBox', 'MenuItem', 'TabItem', 'Hyperlink', 'Slider', 'Spinner', 'SplitButton'))
  $keepTypes = @('Button', 'CheckBox', 'ComboBox', 'Edit', 'Document', 'Hyperlink', 'ListItem', 'MenuItem', 'RadioButton', 'Slider', 'Spinner', 'SplitButton', 'TabItem', 'Text', 'TreeItem', 'Tab', 'DataItem')
  if (($keepTypes -notcontains $ct) -and -not ($interactive -and $name)) { return }
  if ($ct -eq 'Text') {
    if (-not $name -and -not $canSetValue) { return }
    $script:textCount = $script:textCount + 1
    if ($script:textCount -gt 14) { return }
  }
  if ($ct -eq 'ListItem' -or $ct -eq 'TreeItem') {
    $selected = $false
    if ($pats -contains 'SelectionItem') {
      try {
        $sp = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
        $selected = [bool]$sp.Current.IsSelected
      } catch {}
    }
    if (-not $selected) {
      $script:listItemCount = $script:listItemCount + 1
      if ($script:listItemCount -gt 10) { return }
    }
  }
  if ($ct -eq 'Edit' -and $name -match '^\u540D\u79F0') {
    $script:nameEditCount = $script:nameEditCount + 1
    if ($script:nameEditCount -gt 4) { return }
  }
  if ($ct -eq 'Edit' -and -not $name -and -not $interactive) { return }
  $val = Get-ElementValue $el $ct $pats $isPassword
  if ($val) {
    $val = ($val -replace "`r`n", "`n").Trim()
    if ($val.Length -gt 500) { $val = $val.Substring(0, 500) + '...' }
  }
  $acts = @()
  if ($pats -contains 'Invoke') { $acts += 'invoke' }
  if ($canSetValue) { $acts += 'set_value' }
  if ($pats -contains 'Toggle') { $acts += 'toggle' }
  if ($pats -contains 'SelectionItem') { $acts += 'select' }
  if ($pats -contains 'ExpandCollapse') { $acts += 'expand' }
  if ($ct -in @('Edit', 'Document', 'ComboBox', 'Spinner')) { $acts += 'type' }
  if ($b.Width -gt 0 -and $b.Height -gt 0) { $acts += 'click' }
  $obj = @{
    el = $el
    type = $ct
    name = $name
    automationId = [string]$c.AutomationId
    value = $val
    patterns = $pats
    actions = $acts
    bounds = @{ x = $left; y = $top; width = [int]$b.Width; height = [int]$b.Height }
    enabled = [bool]$c.IsEnabled
    focused = [bool]$c.HasKeyboardFocus
    hwnd = [long]$script:lastHwnd
    canSetValue = $canSetValue
    readOnly = $readOnly
  }
  $prio = 4
  if ($ct -in @('Button', 'Edit', 'ComboBox', 'Document', 'CheckBox', 'RadioButton', 'Spinner', 'Slider', 'SplitButton', 'MenuItem', 'TabItem', 'Hyperlink', 'Tab')) {
    $prio = 1
    if ($ct -eq 'Edit' -and $name -match '^\u540D\u79F0') { $prio = 3 }
  }
  $obj.priority = $prio
  $script:candSeq = $script:candSeq + 1
  $obj.seq = $script:candSeq
  [void]$script:candidates.Add($obj)
}

function Walk-Uia($parent, [int]$depth) {
  if ($script:visited -ge 700 -or $depth -gt 14) { return }
  $child = $null
  try { $child = $script:walker.GetFirstChild($parent) } catch { return }
  while ($null -ne $child) {
    if ($script:visited -ge 700) { break }
    $script:visited = $script:visited + 1
    $next = $null
    try { $next = $script:walker.GetNextSibling($child) } catch {}
    try { Consider-Element $child } catch {}
    if ($depth -lt 14) {
      try { Walk-Uia $child ($depth + 1) } catch {}
    }
    $child = $next
  }
}

function Reset-CandidateState($w) {
  $script:candidates = New-Object System.Collections.ArrayList
  $script:walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $script:visited = 0
  $script:listItemCount = 0
  $script:textCount = 0
  $script:nameEditCount = 0
  $script:candSeq = 0
  $script:winRectLeft = [int]$w.X
  $script:winRectTop = [int]$w.Y
  $script:winRectRight = [int]$w.X + [int]$w.Width
  $script:winRectBottom = [int]$w.Y + [int]$w.Height
}

function Test-RectChanged($a, $b) {
  if ($null -eq $a -or $null -eq $b) { return $true }
  return ([Math]::Abs([int]$a.X - [int]$b.X) -gt 2 -or [Math]::Abs([int]$a.Y - [int]$b.Y) -gt 2 -or [Math]::Abs([int]$a.Width - [int]$b.Width) -gt 2 -or [Math]::Abs([int]$a.Height - [int]$b.Height) -gt 2)
}

function Get-BitmapOpaqueBounds($bmp, [int]$width, [int]$height) {
  $rect = New-Object System.Drawing.Rectangle(0, 0, $width, $height)
  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try {
    $len = $data.Stride * $height
    $bytes = New-Object byte[] $len
    [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $len)
    return [NaviInput]::OpaqueBounds($bytes, [int]$data.Stride, $width, $height)
  } finally {
    $bmp.UnlockBits($data)
  }
}

function Capture-WindowShot($w) {
  $ww = [int]$w.Width
  $wh = [int]$w.Height
  if ($ww -le 0 -or $wh -le 0) { throw 'bad_window_size' }
  $tag = [Guid]::NewGuid().ToString('N')
  $out = Join-Path $ResultDir ("screen-{0}.png" -f $tag)
  $tmp = Join-Path $ResultDir ("screen-tmp-{0}.png" -f $tag)
  $usedPrint = $false
  $bmp = $null
  try {
    try {
      $bmp = New-Object System.Drawing.Bitmap($ww, $wh, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $hdc = $g.GetHdc()
      try {
        $usedPrint = [NaviInput]::PrintWindow([IntPtr]$w.Handle, $hdc, 2)
      } finally {
        $g.ReleaseHdc($hdc)
        $g.Dispose()
      }
      if ($usedPrint) {
        $bbox = Get-BitmapOpaqueBounds $bmp $ww $wh
        # Only a fully transparent PrintWindow bitmap falls back to CopyFromScreen; never stretch by opaque bounds.
        if ($bbox[0] -lt 0) { $usedPrint = $false }
      }
    } catch {
      $usedPrint = $false
    }
    if ($usedPrint) {
      try {
        try {
          $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
        } finally { $bmp.Dispose(); $bmp = $null }
        Move-Item -LiteralPath $tmp -Destination $out -Force
      } catch {
        try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch {}
        throw ("screenshot_save_failed: " + [string]$_.Exception.Message)
      }
      return @{ path = $out; width = $ww; height = $wh; screenX = [int]$w.X; screenY = [int]$w.Y; method = 'printwindow' }
    }
    if ($null -ne $bmp) { try { $bmp.Dispose() } catch {}; $bmp = $null }
  } catch {
    if ($null -ne $bmp) { try { $bmp.Dispose() } catch {}; $bmp = $null }
    if ([string]$_.Exception.Message -like 'screenshot_save_failed:*') { throw }
  }
  $vx = [NaviInput]::VX
  $vy = [NaviInput]::VY
  $vr = $vx + [NaviInput]::VW
  $vb = $vy + [NaviInput]::VH
  $x1 = [Math]::Max([int]$w.X, $vx)
  $y1 = [Math]::Max([int]$w.Y, $vy)
  $x2 = [Math]::Min([int]$w.X + $ww, $vr)
  $y2 = [Math]::Min([int]$w.Y + $wh, $vb)
  $cw = $x2 - $x1
  $ch = $y2 - $y1
  if ($cw -le 0 -or $ch -le 0) { throw 'window_offscreen' }
  $bmp = New-Object System.Drawing.Bitmap($cw, $ch, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($x1, $y1, 0, 0, (New-Object System.Drawing.Size($cw, $ch)), [System.Drawing.CopyPixelOperation]::SourceCopy)
  } finally {
    $g.Dispose()
  }
  try {
    try {
      $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $bmp.Dispose() }
    Move-Item -LiteralPath $tmp -Destination $out -Force
  } catch {
    try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch {}
    throw ("screenshot_save_failed: " + [string]$_.Exception.Message)
  }
  return @{ path = $out; width = $cw; height = $ch; screenX = $x1; screenY = $y1; method = 'copyfromscreen' }
}

function Observe-Window($hwndRaw, $titleRaw) {
  $w = Resolve-Window $hwndRaw $titleRaw $true
  if ($null -eq $w) { return @{ ok = $false; error = 'window_not_found' } }
  if ([bool]$w.Minimized) {
    [NaviInput]::RestoreWindow([long]$w.Handle)
    Start-Sleep -Milliseconds 150
    $w = [NaviInput]::FindWindowById([long]$w.Handle)
    if ($null -eq $w) { return @{ ok = $false; error = 'window_not_found' } }
  }
  $script:lastHwnd = [long]$w.Handle
  if ([long]$w.Owner -gt 0) { $script:lastOwnerHwnd = [long]$w.Owner } else { $script:lastOwnerHwnd = [long]0 }
  Clear-ObservedElements
  $script:obsHwnd = [long]$w.Handle
  # UIA snapshot and screenshot must describe the same window rect; fail explicitly if the window keeps moving.
  $wFinal = $null
  $shot = $null
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    $wCur = [NaviInput]::GetWindowInfo([long]$w.Handle)
    if ($null -eq $wCur) { return @{ ok = $false; error = 'window_not_found' } }
    if ([bool]$wCur.Minimized) {
      [NaviInput]::RestoreWindow([long]$wCur.Handle)
      Start-Sleep -Milliseconds 150
      $wCur = [NaviInput]::GetWindowInfo([long]$w.Handle)
      if ($null -eq $wCur) { return @{ ok = $false; error = 'window_not_found' } }
    }
    $script:candidates = New-Object System.Collections.ArrayList
    Reset-CandidateState $wCur
    $uia = $null
    try { $uia = Get-UiaWindowElement ([long]$wCur.Handle) } catch { $uia = $null }
    if ($null -ne $uia) {
      try { Walk-Uia $uia 0 } catch {}
    }
    $wAfterUia = [NaviInput]::GetWindowInfo([long]$w.Handle)
    if ($null -eq $wAfterUia) { return @{ ok = $false; error = 'window_not_found' } }
    if (Test-RectChanged $wCur $wAfterUia) { continue }
    $shotTry = Capture-WindowShot $wAfterUia
    $wAfterShot = [NaviInput]::GetWindowInfo([long]$wAfterUia.Handle)
    if ($null -eq $wAfterShot) { return @{ ok = $false; error = 'window_not_found' } }
    if (Test-RectChanged $wAfterUia $wAfterShot) { continue }
    $wFinal = $wAfterShot
    $shot = $shotTry
    break
  }
  if ($null -eq $wFinal -or $null -eq $shot) { return @{ ok = $false; error = 'window_moving' } }
  $script:lastHwnd = [long]$wFinal.Handle
  if ([long]$wFinal.Owner -gt 0) { $script:lastOwnerHwnd = [long]$wFinal.Owner } else { $script:lastOwnerHwnd = [long]0 }
  $picked = @($script:candidates | Sort-Object priority, seq | Select-Object -First 80)
  $picked = @($picked | Sort-Object seq)
  foreach ($cand in $picked) {
    $script:eidSeq = $script:eidSeq + 1
    $eid = 'e' + $script:eidSeq
    $item = @{ el = $cand.el; id = $eid; type = $cand.type; name = $cand.name; hwnd = [long]$wFinal.Handle; enabled = [bool]$cand.enabled; patterns = $cand.patterns; canSetValue = [bool]$cand.canSetValue; readOnly = [bool]$cand.readOnly }
    $script:stored[$eid] = $item
    [void]$script:jsonElements.Add(@{
      id = $eid
      type = $cand.type
      name = $cand.name
      value = $cand.value
      automationId = $cand.automationId
      actions = $cand.actions
      bounds = $cand.bounds
      enabled = $cand.enabled
      focused = $cand.focused
    })
  }
  return @{
    ok = $true
    window = (Convert-WinInfo $wFinal)
    screenshot = @{
      path = $shot.path
      width = [int]$shot.width
      height = [int]$shot.height
      screenX = [int]$shot.screenX
      screenY = [int]$shot.screenY
      windowX = [int]$wFinal.X
      windowY = [int]$wFinal.Y
      windowWidth = [int]$wFinal.Width
      windowHeight = [int]$wFinal.Height
      method = [string]$shot.method
    }
    elements = @($script:jsonElements)
  }
}

function Get-StoredElement($eid) {
  if ($null -eq $eid -or [string]$eid -eq '') { return @{ error = 'empty_element_id' } }
  $s = ([string]$eid).Trim().ToLowerInvariant()
  if ($s -notmatch '^e\d+$') { return @{ error = 'bad_element_id' } }
  if (-not $script:stored.ContainsKey($s)) { return @{ error = 'stale_element_id' } }
  return @{ item = $script:stored[$s] }
}

function Test-ForegroundForTarget([long]$hwnd) {
  if ($hwnd -le 0) { return $false }
  $fg = [NaviInput]::ForegroundHandle()
  if ($fg -eq $hwnd) { return $true }
  if ($fg -le 0) { return $false }
  $fgWin = [NaviInput]::FindWindowById($fg)
  $tWin = [NaviInput]::FindWindowById($hwnd)
  if ($null -eq $fgWin -or $null -eq $tWin) { return $false }
  if ([long]$fgWin.Owner -eq $hwnd) { return $true }
  if ([long]$tWin.Owner -eq $fg) { return $true }
  return $false
}

function Test-EditableForegroundTarget([long]$targetHwnd) {
  if ($targetHwnd -le 0) { return $false }
  if (-not (Test-ForegroundForTarget $targetHwnd)) { return $false }
  try {
    $fe = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $fe) { return $false }
    $cur = $fe.Current
    if (-not [bool]$cur.IsEnabled) { return $false }
    $fct = ([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
    $editable = $false
    if ($fct -eq 'Edit' -or $fct -eq 'Document' -or $fct -eq 'ComboBox') { $editable = $true }
    if (-not $editable) {
      try {
        $vp = $fe.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        if ($null -ne $vp -and -not [bool]$vp.Current.IsReadOnly -and [bool]$cur.IsKeyboardFocusable) { $editable = $true }
      } catch {}
    }
    if (-not $editable) { return $false }
    $fpid = [int]$cur.ProcessId
    $targetPid = [NaviInput]::WindowPid($targetHwnd)
    $fg = [NaviInput]::ForegroundHandle()
    $fgPid = [NaviInput]::WindowPid($fg)
    if ($targetPid -gt 0 -and $fpid -eq $targetPid) { return $true }
    if ($fgPid -gt 0 -and $fpid -eq $fgPid) { return $true }
    # Cross-process host / Chromium subtree: verify the focused element's window ancestor belongs to the target or its foreground owner popup.
    try {
      $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
      $node = $fe
      for ($i = 0; $i -lt 20 -and $null -ne $node; $i++) {
        $nh = [long]$node.Current.NativeWindowHandle
        if ($nh -gt 0 -and ($nh -eq $targetHwnd -or $nh -eq $fg)) { return $true }
        $node = $walker.GetParent($node)
      }
    } catch {}
    return $false
  } catch { return $false }
}

function Focus-TargetWindow([long]$hwnd) {
  $h = $hwnd
  if ($h -eq 0) { $h = $script:lastHwnd }
  if ($h -eq 0) { return $false }
  $w = [NaviInput]::GetWindowInfo($h)
  if ($null -eq $w) {
    if ($script:lastOwnerHwnd -gt 0) {
      $w = [NaviInput]::GetWindowInfo($script:lastOwnerHwnd)
      if ($null -ne $w) {
        $script:lastHwnd = [long]$w.Handle
        $script:lastOwnerHwnd = [long]0
        $h = [long]$w.Handle
      }
    }
  }
  if ($null -eq $w) { return $false }
  if (Test-ForegroundForTarget $h) { return $true }
  for ($i = 0; $i -lt 3; $i++) {
    try { [void][NaviInput]::FocusWindow([IntPtr]$h) } catch {}
    Start-Sleep -Milliseconds 70
    if (Test-ForegroundForTarget $h) { return $true }
  }
  return (Test-ForegroundForTarget $h)
}

function Get-ElementCenter($item) {
  try {
    $el = $item.el
    $c = $el.Current
    if ([bool]$c.IsOffscreen) { return $null }
    if (-not [bool]$c.IsEnabled) { return $null }
    $b = $c.BoundingRectangle
    if ($b.IsEmpty -or $b.Width -le 0 -or $b.Height -le 0) { return $null }
    try {
      $p = $el.GetClickablePoint()
      if ($null -ne $p -and -not [double]::IsNaN($p.X) -and -not [double]::IsNaN($p.Y) -and -not [double]::IsInfinity($p.X) -and -not [double]::IsInfinity($p.Y)) {
        if ($p.X -ge ($b.X - 4) -and $p.X -le ($b.X + $b.Width + 4) -and $p.Y -ge ($b.Y - 4) -and $p.Y -le ($b.Y + $b.Height + 4)) {
          return @{ x = [int][Math]::Round($p.X); y = [int][Math]::Round($p.Y) }
        }
      }
    } catch {}
    return @{ x = [int]($b.X + $b.Width / 2); y = [int]($b.Y + $b.Height / 2) }
  } catch { return $null }
}

function Test-PointBelongsToTarget([int]$x, [int]$y, [long]$hwnd) {
  if ($hwnd -le 0) { return $true }
  try {
    $root = [NaviInput]::WindowRootAtPoint($x, $y)
    if ($root -le 0) { return $true }
    if ($root -eq $hwnd) { return $true }
    $rootWin = [NaviInput]::GetWindowInfo($root)
    if ($null -eq $rootWin) { return $false }
    if (Test-IsOwnWindow $rootWin) { return $true }
    if ([long]$rootWin.Owner -eq $hwnd) { return $true }
    $tpid = [NaviInput]::WindowPid($hwnd)
    if ($tpid -gt 0 -and [int]$rootWin.Pid -eq $tpid) { return $true }
    return $false
  } catch { return $false }
}

function Test-ElevationBlocked([long]$hwnd) {
  if ($hwnd -le 0) { return $false }
  try { return [bool][NaviInput]::NeedsElevation($hwnd) } catch { return $false }
}

function Take-FullScreenshot {
  $vx = [NaviInput]::VX
  $vy = [NaviInput]::VY
  $vw = [NaviInput]::VW
  $vh = [NaviInput]::VH
  if ($vw -le 0 -or $vh -le 0) { throw 'bad_screen_metrics' }
  $bmp = New-Object System.Drawing.Bitmap($vw, $vh, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($vx, $vy, 0, 0, (New-Object System.Drawing.Size($vw, $vh)), [System.Drawing.CopyPixelOperation]::SourceCopy)
  } finally {
    $g.Dispose()
  }
  $tag = [Guid]::NewGuid().ToString('N')
  $tmp = Join-Path $ResultDir ("screen-tmp-{0}.png" -f $tag)
  $out = Join-Path $ResultDir ("screen-{0}.png" -f $tag)
  try { $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $bmp.Dispose() }
  Move-Item -LiteralPath $tmp -Destination $out -Force
  return @{ path = $out; width = $vw; height = $vh; screenX = $vx; screenY = $vy; screens = [NaviInput]::GetSystemMetrics(80); method = 'fullscreen' }
}

function Write-Resp($obj) {
  $json = $obj | ConvertTo-Json -Depth 9 -Compress
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

$running = $true
while ($running) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if (-not $line) { continue }
  $resp = @{ ok = $false }
  $shouldQuit = $false
  $rid = $null
  try {
    $req = $line | ConvertFrom-Json
    $rid = Get-Arg $req 'id' $null
    $cmd = [string](Get-Arg $req 'cmd' '')
    switch ($cmd) {
      'ping' {
        $resp = @{ ok = $true; pong = $true }
      }
      'quit' {
        $resp = @{ ok = $true }
        $shouldQuit = $true
      }
      'windows' {
        $list = @()
        foreach ($w in [NaviInput]::ListWindows($false)) {
          if ([bool]$w.Minimized) { continue }
          $list += Convert-WinInfo $w
        }
        $resp = @{ ok = $true; windows = @($list) }
      }
      'observe' {
        $hwndRaw = Get-Arg $req 'hwnd' $null
        $titleRaw = Get-Arg $req 'title' $null
        $resp = Observe-Window $hwndRaw $titleRaw
      }
      'screenshot' {
        $shot = Take-FullScreenshot
        Clear-ObservedElements
        $fgObj = @{ title = ''; processName = ''; x = 0; y = 0; width = 0; height = 0 }
        try {
          $fg = [NaviInput]::ForegroundWindowInfo()
          if ($null -eq $fg) {
            $all = [NaviInput]::ListWindows($false)
            foreach ($w in $all) {
              if (-not [bool]$w.Minimized -and -not (Test-IsOwnWindow $w)) { $fg = $w; break }
            }
            if ($null -eq $fg) {
              foreach ($w in [NaviInput]::ListWindows($true)) {
                if ([bool]$w.Foreground -and -not (Test-IsOwnWindow $w) -and -not [bool]$w.Minimized) { $fg = $w; break }
              }
            }
          }
          if ($null -ne $fg) {
            $script:lastHwnd = [long]$fg.Handle
            if ([long]$fg.Owner -gt 0) { $script:lastOwnerHwnd = [long]$fg.Owner } else { $script:lastOwnerHwnd = [long]0 }
            $fgObj = @{
              title = [string]$fg.Title
              processName = [string]$fg.ProcessName
              x = [int]$fg.X
              y = [int]$fg.Y
              width = [int]$fg.Width
              height = [int]$fg.Height
            }
          }
        } catch { }
        $resp = @{ ok = $true; path = $shot.path; width = $shot.width; height = $shot.height; virtualX = $shot.screenX; virtualY = $shot.screenY; screenCount = $shot.screens; foreground = $fgObj }
      }
      'launch' {
        $target = [string](Get-Arg $req 'target' '')
        if (-not $target) { $resp = @{ ok = $false; error = 'empty_target' } }
        else {
          $w = [NaviInput]::LaunchAndWait($target, 5500)
          if ($null -eq $w) { $w = [NaviInput]::ForegroundWindowInfo() }
          Clear-ObservedElements
          if ($null -ne $w) {
            [NaviInput]::RestoreWindow([long]$w.Handle)
            $script:lastHwnd = [long]$w.Handle
            if ([long]$w.Owner -gt 0) { $script:lastOwnerHwnd = [long]$w.Owner } else { $script:lastOwnerHwnd = [long]0 }
            $resp = @{ ok = $true; window = (Convert-WinInfo $w) }
          } else {
            $resp = @{ ok = $true; window = $null }
          }
        }
      }
      'focus' {
        $hwndRaw = Get-Arg $req 'hwnd' $null
        $titleRaw = Get-Arg $req 'title' $null
        $w = Resolve-Window $hwndRaw $titleRaw $false
        if ($null -eq $w) { $resp = @{ ok = $false; error = 'window_not_found' } }
        else {
          if ([bool]$w.Minimized) {
            [NaviInput]::RestoreWindow([long]$w.Handle)
            Start-Sleep -Milliseconds 200
            $w2 = [NaviInput]::FindWindowById([long]$w.Handle)
            if ($null -ne $w2) { $w = $w2 }
          }
          Clear-ObservedElements
          $okFocus = Focus-TargetWindow ([long]$w.Handle)
          if (-not $okFocus) { $resp = @{ ok = $false; error = 'focus_failed' } }
          else {
            $script:lastHwnd = [long]$w.Handle
            if ([long]$w.Owner -gt 0) { $script:lastOwnerHwnd = [long]$w.Owner } else { $script:lastOwnerHwnd = [long]0 }
            $resp = @{ ok = $true; window = (Convert-WinInfo $w) }
          }
        }
      }
      'invoke' {
        $eid = Get-Arg $req 'elementId' ''
        $found = Get-StoredElement $eid
        if ($found.error) { $resp = @{ ok = $false; error = $found.error } }
        else {
          $item = $found.item
          $el = $item.el
          if (-not $item.enabled) { $resp = @{ ok = $false; error = 'element_unavailable' } }
          else {
            $done = ''
            try {
              $p = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
              $p.Invoke()
              $done = 'invoke'
            } catch {}
            if (-not $done) {
              try {
                $p = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
                $p.Toggle()
                $done = 'toggle'
              } catch {}
            }
            if (-not $done) {
              try {
                $p = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
                $p.Select()
                $done = 'select'
              } catch {}
            }
            if (-not $done) {
              try {
                $p = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
                $p.Expand()
                $done = 'expand'
              } catch {}
            }
            if (-not $done) {
              $center = Get-ElementCenter $item
              if ($null -eq $center) { $resp = @{ ok = $false; error = 'element_unavailable' } }
              else {
                $targetHwnd = [long]$item.hwnd
                if (-not (Focus-TargetWindow $targetHwnd)) { $resp = @{ ok = $false; error = 'focus_failed' } }
                elseif (Test-ElevationBlocked $targetHwnd) { $resp = @{ ok = $false; error = 'elevation_required' } }
                else {
                  $center = Get-ElementCenter $item
                  if ($null -eq $center) { $resp = @{ ok = $false; error = 'element_unavailable' } }
                  elseif (-not (Test-PointBelongsToTarget $center.x $center.y $targetHwnd)) { $resp = @{ ok = $false; error = 'point_obstructed' } }
                  else {
                    $err = [NaviInput]::Click($center.x, $center.y, 'left', 1)
                    if ($err) { $resp = @{ ok = $false; error = $err } }
                    else { $done = 'click'; $resp = @{ ok = $true; action = $done; target = @{ type = $item.type; name = $item.name } } }
                  }
                }
              }
            } else {
              $resp = @{ ok = $true; action = $done; target = @{ type = $item.type; name = $item.name } }
            }
          }
        }
      }
      'set_value' {
        $eid = Get-Arg $req 'elementId' ''
        $value = [string](Get-Arg $req 'value' '')
        $found = Get-StoredElement $eid
        if ($found.error) { $resp = @{ ok = $false; error = $found.error } }
        else {
          $item = $found.item
          $el = $item.el
          if (-not $item.enabled) { $resp = @{ ok = $false; error = 'element_unavailable' } }
          elseif ($item.readOnly) { $resp = @{ ok = $false; error = 'element_readonly' } }
          else {
          $okSet = $false
          $want = Normalize-TextForCompare $value
          try {
            $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $vp.SetValue($value)
            Start-Sleep -Milliseconds 90
            $read = [string]$vp.Current.Value
            if ((Normalize-TextForCompare $read) -eq $want) {
              $resp = @{ ok = $true; verified = $true; value = $read; action = 'set_value' }
              $okSet = $true
            }
          } catch {}
          if (-not $okSet) {
            $targetHwnd = [long]$item.hwnd
            if (-not (Focus-TargetWindow $targetHwnd)) { $resp = @{ ok = $false; error = 'focus_failed' } }
            elseif (Test-ElevationBlocked $targetHwnd) { $resp = @{ ok = $false; error = 'elevation_required' } }
            else {
              try { $el.SetFocus() } catch {}
              Start-Sleep -Milliseconds 70
              $center = Get-ElementCenter $item
              if ($null -eq $center) { $resp = @{ ok = $false; error = 'element_unavailable' } }
              elseif (-not (Test-PointBelongsToTarget $center.x $center.y $targetHwnd)) { $resp = @{ ok = $false; error = 'point_obstructed' } }
              else {
                $clicked = $false
                $focused = $false
                try { $focused = [bool]$el.Current.HasKeyboardFocus } catch {}
                if ($focused) { $clicked = $true } else {
                  $err = [NaviInput]::Click($center.x, $center.y, 'left', 1)
                  if ($err) { $resp = @{ ok = $false; error = $err }; $clicked = $false; $focused = $false }
                  else {
                    $clicked = $true
                    Start-Sleep -Milliseconds 120
                    try { $focused = [bool]$el.Current.HasKeyboardFocus } catch { $focused = $false }
                  }
                }
                if ($clicked -and -not $resp.ContainsKey('error')) {
                  if (-not $focused) { $resp = @{ ok = $false; error = 'focus_failed' } }
                  else {
                    $err2 = [NaviInput]::PressCombo('Ctrl+A')
                    if ($err2) { $resp = @{ ok = $false; error = $err2 } }
                    else {
                      Start-Sleep -Milliseconds 40
                      # Keyboard fallback clears the selection first so an empty value can really be emptied.
                      $errSel = [NaviInput]::PressCombo('Backspace')
                      if ($errSel) { $resp = @{ ok = $false; error = $errSel } }
                      else {
                      Start-Sleep -Milliseconds 30
                      $err3 = [NaviInput]::TypeText($value)
                      if ($err3) { $resp = @{ ok = $false; error = $err3 } }
                      else {
                        Start-Sleep -Milliseconds 110
                        $read = ''
                        try {
                          $vp2 = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
                          $read = [string]$vp2.Current.Value
                        } catch {}
                        if (-not $read) { $read = [string](Get-ElementValue $el $item.type $item.patterns $false) }
                        if ((Normalize-TextForCompare $read) -eq $want) {
                          $resp = @{ ok = $true; verified = $true; value = $read; action = 'type' }
                        } else {
                          $resp = @{ ok = $false; error = 'set_value_unverified'; verified = $false; value = $read; action = 'type' }
                        }
                      }
                      }
                    }
                  }
                }
              }
            }
          }
          }
        }
      }
      'click' {
        $eid = [string](Get-Arg $req 'elementId' '')
        $button = [string](Get-Arg $req 'button' 'left')
        $clicks = [int](Get-Arg $req 'clicks' 1)
        if ($eid) {
          $found = Get-StoredElement $eid
          if ($found.error) { $resp = @{ ok = $false; error = $found.error } }
          else {
            $item = $found.item
            if (-not $item.enabled) { $resp = @{ ok = $false; error = 'element_unavailable' } }
            else {
              $targetHwnd = [long]$item.hwnd
              if (-not (Focus-TargetWindow $targetHwnd)) { $resp = @{ ok = $false; error = 'focus_failed' } }
              elseif (Test-ElevationBlocked $targetHwnd) { $resp = @{ ok = $false; error = 'elevation_required' } }
              else {
                $center = Get-ElementCenter $item
                if ($null -eq $center) { $resp = @{ ok = $false; error = 'element_unavailable' } }
                elseif (-not (Test-PointBelongsToTarget $center.x $center.y $targetHwnd)) { $resp = @{ ok = $false; error = 'point_obstructed' } }
                else {
                  $err = [NaviInput]::Click($center.x, $center.y, $button, $clicks)
                  if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } }
                }
              }
            }
          }
        } else {
          $x = [int](Get-Arg $req 'x' 0)
          $y = [int](Get-Arg $req 'y' 0)
          $root = [long][NaviInput]::WindowRootAtPoint($x, $y)
          if (Test-ElevationBlocked $root) { $resp = @{ ok = $false; error = 'elevation_required' } }
          else {
            $rootWin = $null
            if ($root -gt 0) { $rootWin = [NaviInput]::GetWindowInfo($root) }
            $skipFocus = ($null -eq $rootWin) -or (Test-IsOwnWindow $rootWin)
            if (-not $skipFocus) {
              if (-not (Focus-TargetWindow $root)) { $resp = @{ ok = $false; error = 'focus_failed' } }
              else { Set-LastWindow $rootWin }
            }
            if (-not $resp.ContainsKey('error')) {
              $err = [NaviInput]::Click($x, $y, $button, $clicks)
              if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } }
            }
          }
        }
      }
      'move' {
        $eid = [string](Get-Arg $req 'elementId' '')
        if ($eid) {
          $found = Get-StoredElement $eid
          if ($found.error) { $resp = @{ ok = $false; error = $found.error } }
          else {
            $center = Get-ElementCenter $found.item
            if ($null -eq $center) { $resp = @{ ok = $false; error = 'element_unavailable' } }
            else { $err = [NaviInput]::Move($center.x, $center.y); if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } } }
          }
        } else {
          $x = [int](Get-Arg $req 'x' 0)
          $y = [int](Get-Arg $req 'y' 0)
          $err = [NaviInput]::Move($x, $y)
          if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } }
        }
      }
      'drag' {
        $x1 = [int](Get-Arg $req 'fromX' 0)
        $y1 = [int](Get-Arg $req 'fromY' 0)
        $x2 = [int](Get-Arg $req 'toX' 0)
        $y2 = [int](Get-Arg $req 'toY' 0)
        $dur = [int](Get-Arg $req 'durationMs' 360)
        $root = [long][NaviInput]::WindowRootAtPoint($x1, $y1)
        if (Test-ElevationBlocked $root) { $resp = @{ ok = $false; error = 'elevation_required' } }
        else {
          $rootWin = $null
          if ($root -gt 0) { $rootWin = [NaviInput]::GetWindowInfo($root) }
          $skipFocus = ($null -eq $rootWin) -or (Test-IsOwnWindow $rootWin)
          if (-not $skipFocus) {
            if (-not (Focus-TargetWindow $root)) { $resp = @{ ok = $false; error = 'focus_failed' } }
            else { Set-LastWindow $rootWin }
          }
          if (-not $resp.ContainsKey('error')) {
            $err = [NaviInput]::Drag($x1, $y1, $x2, $y2, $dur)
            if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } }
          }
        }
      }
      'scroll' {
        $eid = [string](Get-Arg $req 'elementId' '')
        $delta = [int](Get-Arg $req 'delta' 0)
        if ($eid) {
          $found = Get-StoredElement $eid
          if ($found.error) { $resp = @{ ok = $false; error = $found.error } }
          else {
            $item = $found.item
            if (-not $item.enabled) { $resp = @{ ok = $false; error = 'element_unavailable' } }
            else {
              $targetHwnd = [long]$item.hwnd
              if (-not (Focus-TargetWindow $targetHwnd)) { $resp = @{ ok = $false; error = 'focus_failed' } }
              elseif (Test-ElevationBlocked $targetHwnd) { $resp = @{ ok = $false; error = 'elevation_required' } }
              else {
                $center = Get-ElementCenter $item
                if ($null -eq $center) { $resp = @{ ok = $false; error = 'element_unavailable' } }
                elseif (-not (Test-PointBelongsToTarget $center.x $center.y $targetHwnd)) { $resp = @{ ok = $false; error = 'point_obstructed' } }
                else {
                  $err = [NaviInput]::Scroll($center.x, $center.y, $delta)
                  if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } }
                }
              }
            }
          }
        } else {
          $x = [int](Get-Arg $req 'x' 0)
          $y = [int](Get-Arg $req 'y' 0)
          $root = [long][NaviInput]::WindowRootAtPoint($x, $y)
          if (Test-ElevationBlocked $root) { $resp = @{ ok = $false; error = 'elevation_required' } }
          else {
            # Coordinate-only scroll sends the wheel event at the pointer without activating or raising any window.
            $rootWin = $null
            if ($root -gt 0) { $rootWin = [NaviInput]::GetWindowInfo($root) }
            if ($null -ne $rootWin -and -not (Test-IsOwnWindow $rootWin)) { Set-LastWindow $rootWin }
            $err = [NaviInput]::Scroll($x, $y, $delta)
            if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } }
          }
        }
      }
      'type' {
        $text = [string](Get-Arg $req 'text' '')
        $eid = [string](Get-Arg $req 'elementId' '')
        $targetHwnd = [long]$script:lastHwnd
        if ($eid) {
          $found = Get-StoredElement $eid
          if ($found.error) { $resp = @{ ok = $false; error = $found.error }; $text = $null }
          else {
            $item = $found.item
            if (-not $item.enabled) { $resp = @{ ok = $false; error = 'element_unavailable' }; $text = $null }
            else {
              $targetHwnd = [long]$item.hwnd
              if (-not (Focus-TargetWindow $targetHwnd)) { $resp = @{ ok = $false; error = 'focus_failed' }; $text = $null }
              elseif (Test-ElevationBlocked $targetHwnd) { $resp = @{ ok = $false; error = 'elevation_required' }; $text = $null }
              else {
                $focused = $false
                try {
                  $item.el.SetFocus()
                  Start-Sleep -Milliseconds 70
                  $focused = [bool]$item.el.Current.HasKeyboardFocus
                } catch {}
                if (-not $focused) {
                  $center = Get-ElementCenter $item
                  if ($null -eq $center) { $resp = @{ ok = $false; error = 'element_unavailable' }; $text = $null }
                  elseif (-not (Test-PointBelongsToTarget $center.x $center.y $targetHwnd)) { $resp = @{ ok = $false; error = 'point_obstructed' }; $text = $null }
                  else {
                    $err = [NaviInput]::Click($center.x, $center.y, 'left', 1)
                    if ($err) { $resp = @{ ok = $false; error = $err }; $text = $null }
                    else {
                      Start-Sleep -Milliseconds 120
                      try { $focused = [bool]$item.el.Current.HasKeyboardFocus } catch { $focused = $false }
                      if (-not $focused) { $resp = @{ ok = $false; error = 'focus_failed' }; $text = $null }
                    }
                  }
                }
              }
            }
          }
        } else {
          # Without element_id, type into the real current foreground focus; only an explicit hwnd is focused and validated.
          $targetHwnd = [long](Get-Arg $req 'hwnd' 0)
          if ($targetHwnd -gt 0) {
            $tw = [NaviInput]::GetWindowInfo($targetHwnd)
            if ($null -eq $tw -or (Test-IsOwnWindow $tw)) { $resp = @{ ok = $false; error = 'window_not_found' }; $text = $null }
            elseif (-not (Focus-TargetWindow $targetHwnd)) { $resp = @{ ok = $false; error = 'focus_failed' }; $text = $null }
            else { Set-LastWindow $tw }
          } else {
            $targetHwnd = [long][NaviInput]::ForegroundHandle()
            if ($targetHwnd -le 0) { $resp = @{ ok = $false; error = 'focus_failed' }; $text = $null }
          }
          if ($null -ne $text) {
            if (Test-ElevationBlocked $targetHwnd) { $resp = @{ ok = $false; error = 'elevation_required' }; $text = $null }
            elseif (-not (Test-EditableForegroundTarget $targetHwnd)) { $resp = @{ ok = $false; error = 'focus_failed' }; $text = $null }
            else {
              $twOk = [NaviInput]::GetWindowInfo($targetHwnd)
              if ($null -ne $twOk -and -not (Test-IsOwnWindow $twOk)) { Set-LastWindow $twOk }
            }
          }
        }
        if ($null -ne $text) {
          $err = [NaviInput]::TypeText($text)
          if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } }
        }
      }
      'key' {
        $keys = [string](Get-Arg $req 'keys' '')
        $targetHwnd = [long](Get-Arg $req 'hwnd' 0)
        if ($targetHwnd -gt 0) {
          $tw = [NaviInput]::GetWindowInfo($targetHwnd)
          if ($null -eq $tw -or (Test-IsOwnWindow $tw)) { $resp = @{ ok = $false; error = 'window_not_found' } }
          elseif (-not (Focus-TargetWindow $targetHwnd)) { $resp = @{ ok = $false; error = 'focus_failed' } }
          elseif (Test-ElevationBlocked $targetHwnd) { $resp = @{ ok = $false; error = 'elevation_required' } }
          else {
            Set-LastWindow $tw
            $err = [NaviInput]::PressCombo($keys)
            if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } }
          }
        } else {
          # Without a target, send directly to the current foreground window instead of reactivating the old observed window.
          $targetHwnd = [long][NaviInput]::ForegroundHandle()
          if ($targetHwnd -le 0) { $resp = @{ ok = $false; error = 'focus_failed' } }
          elseif (Test-ElevationBlocked $targetHwnd) { $resp = @{ ok = $false; error = 'elevation_required' } }
          else {
            $fgWin = [NaviInput]::GetWindowInfo($targetHwnd)
            if ($null -ne $fgWin -and -not (Test-IsOwnWindow $fgWin)) { Set-LastWindow $fgWin }
            $err = [NaviInput]::PressCombo($keys)
            if ($err) { $resp = @{ ok = $false; error = $err } } else { $resp = @{ ok = $true } }
          }
        }
      }
      default {
        $resp = @{ ok = $false; error = 'unknown_command' }
      }
    }
  } catch {
    $resp = @{ ok = $false; error = [string]$_.Exception.Message }
  }
  if ($null -ne $rid) { $resp['id'] = $rid }
  Write-Resp $resp
  if ($shouldQuit) { $running = $false }
}