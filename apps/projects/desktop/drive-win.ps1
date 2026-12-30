# Pharness 接管输入（drive）的 Windows 端：真实移动鼠标、发送物理按键、抢占前台窗口。
# 与 win.ps1 完全分离：默认后台路径只使用 UI Automation 与窗口消息，不含任何物理输入，静态扫描也不会在
# 后台路径里看到 SendInput / mouse_event / SetCursorPos。只有用户在设置里显式开启接管、并且对每一次操作
# 确认之后，desktop.mjs 才会加载 drive-win.mjs 并调用本文件。
# 本文件须保存为带 BOM 的 UTF-8：Windows PowerShell 5.1 会把没有 BOM 的脚本按系统代码页读取。
# 先找系统自带模块：装了很多模块的电脑，逐个扫描会卡十几秒。
$env:PSModulePath = "$PSHOME\Modules;$env:PSModulePath"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

function Write-Reply($value) {
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes((ConvertTo-Json -InputObject $value -Compress -Depth 8) + "`n")
    $stream = [Console]::OpenStandardOutput()
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
}

function Fail($code, $message) {
    Write-Reply @{ ok = $false; error = @{ code = $code; message = $message } }
    exit 1
}

$src = @'
using System;
using System.Runtime.InteropServices;
public static class Drive {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, IntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
}
'@
Add-Type -TypeDefinition $src
Add-Type -AssemblyName System.Windows.Forms

# SendKeys 把这些字符当作语法，必须逐个转义，否则文字会被解释成组合键。
function Escape-SendKeys([string]$text) {
    $builder = New-Object Text.StringBuilder
    foreach ($ch in $text.ToCharArray()) {
        switch ($ch) {
            '{' { [void]$builder.Append('{{}'); continue }
            '}' { [void]$builder.Append('{}}'); continue }
            '+' { [void]$builder.Append('{+}'); continue }
            '^' { [void]$builder.Append('{^}'); continue }
            '%' { [void]$builder.Append('{%}'); continue }
            '~' { [void]$builder.Append('{~}'); continue }
            '(' { [void]$builder.Append('{(}'); continue }
            ')' { [void]$builder.Append('{)}'); continue }
            default { [void]$builder.Append($ch) }
        }
    }
    $builder.ToString()
}

function Resolve-Point($request, $hwnd) {
    if ($null -ne $request.x -and $null -ne $request.y) { return , @([int]$request.x, [int]$request.y) }
    $rect = New-Object Drive+RECT
    if (-not [Drive]::GetWindowRect($hwnd, [ref]$rect)) { return $null }
    return , @([int]($rect.Left + ($rect.Right - $rect.Left) / 2), [int]($rect.Top + ($rect.Bottom - $rect.Top) / 2))
}

function Invoke-Click([int]$x, [int]$y) {
    [void][Drive]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 30
    [Drive]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 30
    [Drive]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
}

$line = [Console]::In.ReadLine()
if ($null -eq $line) { Fail 'bad_args' '缺少请求' }
try { $request = $line | ConvertFrom-Json } catch { Fail 'bad_args' '请求不是有效的 JSON' }

$op = [string]$request.op
if (@('click', 'type', 'key', 'scroll') -notcontains $op) { Fail 'bad_args' '不支持的接管操作' }
if ($null -eq $request.windowId) { Fail 'bad_args' '缺少窗口编号' }
$hwnd = [IntPtr][long]$request.windowId
if ($hwnd -eq [IntPtr]::Zero) { Fail 'bad_args' '缺少窗口编号' }
if (-not [Drive]::IsWindow($hwnd)) { Fail 'no_window' '目标窗口不存在或已关闭' }

# 接管输入必须先把目标窗口切到前台；系统不允许时会如实失败，不假装已经输入。
$focused = [Drive]::SetForegroundWindow($hwnd)
if (-not $focused) {
    [void][Drive]::ShowWindow($hwnd, 9)
    Start-Sleep -Milliseconds 40
    $focused = [Drive]::SetForegroundWindow($hwnd)
}
if (-not $focused) { Fail 'focus_failed' '无法把目标窗口切到前台，接管输入已放弃' }

$reply = @{ ok = $true; via = 'drive'; focused = $true }
switch ($op) {
    'click' {
        $point = Resolve-Point $request $hwnd
        if ($null -eq $point) { Fail 'bad_args' '接管点击需要有效的屏幕坐标' }
        Invoke-Click $point[0] $point[1]
        $reply.x = $point[0]; $reply.y = $point[1]
    }
    'type' {
        $text = [string]$request.text
        if ([string]::IsNullOrEmpty($text)) { Fail 'bad_args' '缺少要输入的文字' }
        if ($text.Length -gt 2000) { Fail 'bad_args' '要输入的文字过长' }
        if ($null -ne $request.x -and $null -ne $request.y) { Invoke-Click ([int]$request.x) ([int]$request.y) }
        [System.Windows.Forms.SendKeys]::SendWait((Escape-SendKeys $text))
    }
    'key' {
        $name = ([string]$request.key).ToLowerInvariant()
        $map = @{
            enter = '{ENTER}'; tab = '{TAB}'; esc = '{ESC}'; escape = '{ESC}'; backspace = '{BACKSPACE}'
            delete = '{DELETE}'; home = '{HOME}'; end = '{END}'; pageup = '{PGUP}'; pagedown = '{PGDN}'
            up = '{UP}'; down = '{DOWN}'; left = '{LEFT}'; right = '{RIGHT}'; space = ' '
            f1 = '{F1}'; f2 = '{F2}'; f3 = '{F3}'; f4 = '{F4}'; f5 = '{F5}'; f6 = '{F6}'
            f7 = '{F7}'; f8 = '{F8}'; f9 = '{F9}'; f10 = '{F10}'; f11 = '{F11}'; f12 = '{F12}'
        }
        if (-not $map.ContainsKey($name)) { Fail 'bad_args' '不支持的按键' }
        $prefix = ''
        foreach ($modifier in @($request.modifiers)) {
            switch (([string]$modifier).ToLowerInvariant()) {
                'ctrl' { $prefix += '^' }
                'alt' { $prefix += '%' }
                'shift' { $prefix += '+' }
                default { Fail 'bad_args' '不支持的修饰键' }
            }
        }
        [System.Windows.Forms.SendKeys]::SendWait($prefix + $map[$name])
    }
    'scroll' {
        $amount = [int]$request.amount
        if ($amount -lt 1 -or $amount -gt 100) { Fail 'bad_args' '滚动格数无效' }
        $delta = 120 * $amount
        switch (([string]$request.direction).ToLowerInvariant()) {
            'down' { $flags = 0x0800; $delta = -$delta }
            'up' { $flags = 0x0800 }
            'right' { $flags = 0x1000 }
            'left' { $flags = 0x1000; $delta = -$delta }
            default { Fail 'bad_args' '滚动方向无效' }
        }
        $point = Resolve-Point $request $hwnd
        if ($null -eq $point) { Fail 'bad_args' '接管滚动需要有效的屏幕坐标' }
        [void][Drive]::SetCursorPos($point[0], $point[1])
        Start-Sleep -Milliseconds 30
        [Drive]::mouse_event($flags, 0, 0, $delta, [IntPtr]::Zero)
    }
}

Write-Reply $reply
