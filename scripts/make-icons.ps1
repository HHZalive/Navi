param(
  [string]$OutDir = (Join-Path $PSScriptRoot '..\assets')
)

Add-Type -AssemblyName System.Drawing

$OutDir = [System.IO.Path]::GetFullPath($OutDir)
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

function New-RoundedRectPath([System.Drawing.RectangleF]$rect, [single]$radius) {
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  [single]$d = $radius * 2
  $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
  $path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
  $path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
  $path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return ,$path
}

function New-JimiPngBytes([int]$Size) {
  $bmp = [System.Drawing.Bitmap]::new($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.Clear([System.Drawing.Color]::Transparent)

  [single]$s = [single]$Size / 256.0
  [single]$pad = 14 * $s
  $rect = [System.Drawing.RectangleF]::new($pad, $pad, [single]($Size - 2 * $pad), [single]($Size - 2 * $pad))

  # 圆角方形底色：简洁的蓝色渐变，不使用星光/光球元素。
  [single]$radius = 58 * $s
  [single]$d = $radius * 2
  [single]$x1 = $rect.X
  [single]$y1 = $rect.Y
  [single]$x2 = $rect.Right - $d
  [single]$y2 = $rect.Bottom - $d
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $path.AddArc($x1, $y1, $d, $d, [single]180, [single]90)
  $path.AddArc($x2, $y1, $d, $d, [single]270, [single]90)
  $path.AddArc($x2, $y2, $d, $d, [single]0, [single]90)
  $path.AddArc($x1, $y2, $d, $d, [single]90, [single]90)
  $path.CloseFigure()
  $c1 = [System.Drawing.Color]::FromArgb(255, 64, 132, 255)
  $c2 = [System.Drawing.Color]::FromArgb(255, 30, 86, 214)
  $bg = [System.Drawing.Drawing2D.LinearGradientBrush]::new($rect, $c1, $c2, [single]135)
  $g.FillPath($bg, $path)
  $bg.Dispose()
  $path.Dispose()

  # 白色 J 字母
  $family = [System.Drawing.FontFamily]::new('Segoe UI')
  $style = [System.Drawing.FontStyle]::Bold
  if (-not $family.IsStyleAvailable($style)) { $family = [System.Drawing.FontFamily]::new('Arial') }
  $font = [System.Drawing.Font]::new($family, [single](146 * $s), $style, [System.Drawing.GraphicsUnit]::Pixel)
  $fmt = [System.Drawing.StringFormat]::new()
  $fmt.Alignment = [System.Drawing.StringAlignment]::Center
  $fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
  $fmt.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
  $textRect = [System.Drawing.RectangleF]::new(0, [single](-6 * $s), [single]$Size, [single]$Size)
  $brush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(255, 250, 252, 255))
  $g.DrawString('J', $font, $brush, $textRect, $fmt)
  $brush.Dispose(); $fmt.Dispose(); $font.Dispose(); $family.Dispose()

  $ms = [System.IO.MemoryStream]::new()
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  [byte[]]$bytes = $ms.ToArray()
  $ms.Dispose(); $g.Dispose(); $bmp.Dispose()
  return ,$bytes
}

foreach ($size in @(256, 128, 64, 32)) {
  [byte[]]$bytes = New-JimiPngBytes $size
  [System.IO.File]::WriteAllBytes((Join-Path $OutDir "icon-$size.png"), $bytes)
  if ($size -eq 256) { [System.IO.File]::WriteAllBytes((Join-Path $OutDir 'icon.png'), $bytes) }
  if ($size -eq 32) { [System.IO.File]::WriteAllBytes((Join-Path $OutDir 'tray.png'), $bytes) }
}

$sizes = @(256, 64, 48, 32, 24, 16)
$images = @()
foreach ($sz in $sizes) {
  [byte[]]$data = New-JimiPngBytes $sz
  $images += [pscustomobject]@{ Size = $sz; Data = $data }
}

$icoPath = Join-Path $OutDir 'icon.ico'
$fs = [System.IO.File]::Open($icoPath, [System.IO.FileMode]::Create)
$bw = [System.IO.BinaryWriter]::new($fs)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$images.Count)
$offset = 6 + 16 * $images.Count
foreach ($img in $images) {
  $sz = [int]$img.Size
  [byte[]]$data = $img.Data
  $dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
  $bw.Write($dim); $bw.Write($dim); $bw.Write([byte]0); $bw.Write([byte]0)
  $bw.Write([uint16]1); $bw.Write([uint16]32)
  $bw.Write([uint32]$data.Length); $bw.Write([uint32]$offset)
  $offset += $data.Length
}
foreach ($img in $images) { $bw.Write([byte[]]$img.Data) }
$bw.Flush(); $fs.Dispose()
Copy-Item (Join-Path $OutDir 'icon.ico') (Join-Path $OutDir 'tray.ico') -Force
Write-Output "Icons generated in $OutDir"