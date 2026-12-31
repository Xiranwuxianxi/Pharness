# 离线识别一份图片或扫描版 PDF：每识别完一页输出一行 JSON，文字用 base64 避开编码问题。
$env:PSModulePath = "$PSHOME\Modules;$env:PSModulePath"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$methods = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$bridge = $methods | Where-Object { $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$plain = $methods | Where-Object { -not $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Wait-Operation($operation, [Type]$type) { $bridge.MakeGenericMethod($type).Invoke($null, @($operation)).GetAwaiter().GetResult() }
function Say($value) { [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
function Read-Stream($stream) {
    $decoder = Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $limit = [Math]::Min([Windows.Media.Ocr.OcrEngine]::MaxImageDimension, 6000)
    $scale = [Math]::Min(1, $limit / [Math]::Max($decoder.PixelWidth, $decoder.PixelHeight))
    $shape = [Windows.Graphics.Imaging.BitmapTransform,Windows.Graphics.Imaging,ContentType=WindowsRuntime]::new()
    $shape.ScaledWidth = [uint32][Math]::Max(1, $decoder.PixelWidth * $scale)
    $shape.ScaledHeight = [uint32][Math]::Max(1, $decoder.PixelHeight * $scale)
    $bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync('Bgra8', 'Premultiplied', $shape, 'RespectExifOrientation', 'DoNotColorManage')) ([Windows.Graphics.Imaging.SoftwareBitmap])
    try {
        $found = Wait-Operation ($ocr.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((@($found.Lines | ForEach-Object { $_.Text }) -join "`n")))
    } finally { $bitmap.Dispose() }
}
$ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $ocr) { Say @{ error = 'no_ocr' }; exit 0 }
$file = Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:PHARNESS_DOC)) ([Windows.Storage.StorageFile])
if ($env:PHARNESS_PAGES) {
    $pdf = Wait-Operation ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
    foreach ($n in $env:PHARNESS_PAGES.Split(',')) {
        $i = [int]$n
        if ($i -lt 1 -or $i -gt $pdf.PageCount) { continue }
        $page = $pdf.GetPage($i - 1)
        $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
        try {
            $how = [Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]::new()
            $how.DestinationWidth = [uint32]([Math]::Min(1900, 2600 * $page.Size.Width / [Math]::Max(1, $page.Size.Height)))
            $null = $plain.Invoke($null, @($page.RenderToStreamAsync($stream, $how))).GetAwaiter().GetResult()
            Say @{ page = $i; text = (Read-Stream $stream) }
        } catch { Say @{ page = $i; text = '' } } finally { $page.Dispose(); $stream.Dispose() }
    }
} else {
    $stream = Wait-Operation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    try { Say @{ page = 1; text = (Read-Stream $stream) } } finally { $stream.Dispose() }
}
