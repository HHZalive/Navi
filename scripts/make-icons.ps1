param(
  [string]$OutDir = (Join-Path $PSScriptRoot '..\assets')
)

Add-Type -AssemblyName System.Drawing

$OutDir = [System.IO.Path]::GetFullPath($OutDir)
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# Navi 图标：极细线条的「N + A」连体字标。
# 设计取自参考草图：高瘦、细线、手写感的 N 与 A 融合在一起；
# N 的右斜边与 A 的左斜边共用同一条主笔画，A 的横杠从这条共用边伸出。
# 黑底白线；整个字标（含线宽）按原版 60% 缩小，居中留白。
$MarkScale = 0.6
# 原版坐标围绕 (128,128) 整体乘以 0.6 后的结果。
$NPoints = @(@(75.2, 182.0), @(102.8, 72.8), @(122.0, 182.0), @(158.0, 72.8))
$APoints = @(@(122.0, 182.0), @(158.0, 72.8), @(188.0, 182.0))

function New-NaviBitmap([int]$Size) {
  if ($Size -lt 16) { throw "Size $Size is too small." }

  # 先用固定 1024 级别的超采样画布绘制矢量线条，再高质量缩到目标尺寸。
  [int]$ss = [Math]::Max(4, [int][Math]::Ceiling(1024.0 / $Size))
  [int]$masterSize = $Size * $ss
  [single]$k = [single]($masterSize / 256.0)

  $master = [System.Drawing.Bitmap]::new($masterSize, $masterSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($master)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.Clear([System.Drawing.Color]::FromArgb(255, 0, 0, 0))

  # 最终像素里的线宽：原版为 3.75% / 最小约 1.55px，整体按 60% 同步缩放。
  [single]$ratio = if ($Size -le 32) { 0.046 } else { 0.0375 }
  [single]$strokeFinal = [Math]::Max([single]($Size * $ratio), [single]1.55) * $MarkScale
  [single]$strokeMaster = [single]($strokeFinal * $ss)

  $lineColor = [System.Drawing.Color]::FromArgb(255, 255, 255, 255)
  $pen = [System.Drawing.Pen]::new($lineColor, $strokeMaster)
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round

  function New-Points([object[]]$pts) {
    $arr = [System.Drawing.PointF[]]::new($pts.Count)
    for ($i = 0; $i -lt $pts.Count; $i++) {
      $arr[$i] = [System.Drawing.PointF]::new([single]($pts[$i][0] * $k), [single]($pts[$i][1] * $k))
    }
    return ,$arr
  }

  $nPath = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $nPath.AddLines((New-Points $NPoints))
  $g.DrawPath($pen, $nPath)
  $nPath.Dispose()

  $aPath = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $aPath.AddLines((New-Points $APoints))
  $g.DrawPath($pen, $aPath)
  $aPath.Dispose()

  # A 的横杠：从共用斜边到右斜边，平头端点藏在笔画内部（按 60% 比例）。
  [single]$yBar = 138.8
  [single]$t = ($yBar - 72.8) / (182.0 - 72.8)
  [single]$xShared = 158.0 + (122.0 - 158.0) * $t
  [single]$xRight = 158.0 + (188.0 - 158.0) * $t
  $barPen = [System.Drawing.Pen]::new($lineColor, $strokeMaster)
  $barPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Flat
  $barPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Flat
  $g.DrawLine($barPen, [single]($xShared * $k), [single]($yBar * $k), [single]($xRight * $k), [single]($yBar * $k))
  $barPen.Dispose()
  $pen.Dispose()

  $final = [System.Drawing.Bitmap]::new($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g2 = [System.Drawing.Graphics]::FromImage($final)
  $g2.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g2.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g2.DrawImage($master, 0, 0, $Size, $Size)
  $g2.Dispose()
  $g.Dispose()
  $master.Dispose()
  return $final
}

function New-NaviPngBytes([int]$Size) {
  $bmp = New-NaviBitmap $Size
  $ms = [System.IO.MemoryStream]::new()
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  [byte[]]$bytes = $ms.ToArray()
  $ms.Dispose()
  $bmp.Dispose()
  return ,$bytes
}

function Write-IcoFile([string]$Path, [int[]]$Sizes) {
  $images = @()
  foreach ($sz in $Sizes) {
    $images += [pscustomobject]@{ Size = $sz; Data = (New-NaviPngBytes $sz) }
  }
  $fs = [System.IO.File]::Open($Path, [System.IO.FileMode]::Create)
  $bw = [System.IO.BinaryWriter]::new($fs)
  $bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$images.Count)
  [int]$offset = 6 + 16 * $images.Count
  foreach ($img in $images) {
    [int]$sz = [int]$img.Size
    [byte[]]$data = $img.Data
    [byte]$dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
    $bw.Write($dim); $bw.Write($dim); $bw.Write([byte]0); $bw.Write([byte]0)
    $bw.Write([uint16]1); $bw.Write([uint16]32)
    $bw.Write([uint32]$data.Length); $bw.Write([uint32]$offset)
    $offset += $data.Length
  }
  foreach ($img in $images) { $bw.Write([byte[]]$img.Data) }
  $bw.Flush(); $fs.Dispose()
}

foreach ($size in @(256, 128, 64, 32)) {
  [byte[]]$bytes = New-NaviPngBytes $size
  [System.IO.File]::WriteAllBytes((Join-Path $OutDir "icon-$size.png"), $bytes)
  if ($size -eq 256) { [System.IO.File]::WriteAllBytes((Join-Path $OutDir 'icon.png'), $bytes) }
  if ($size -eq 32) { [System.IO.File]::WriteAllBytes((Join-Path $OutDir 'tray.png'), $bytes) }
}

# 应用图标与托盘图标分别给足常用 DPI 尺寸，每个尺寸单独做细线可读性优化。
Write-IcoFile (Join-Path $OutDir 'icon.ico') @(256, 128, 64, 48, 40, 32, 24, 20, 16)
Write-IcoFile (Join-Path $OutDir 'tray.ico') @(64, 48, 40, 32, 24, 20, 16)
Write-Output "Thin-line N+A icons generated in $OutDir"