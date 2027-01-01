# Pharness 桌面操控的 Windows 端：从标准输入读一行 JSON 请求，执行一个动作，向标准输出写一行 JSON 结果。
# 全部动作都在后台定向到目标窗口：只用 UI Automation 与窗口消息，不移动真实鼠标、不模拟物理按键、不切换前台窗口。
# 目标程序不接受这种输入时直接报错，绝不改用会占用用户键鼠的方式。
# 本文件须保存为带 BOM 的 UTF-8：Windows PowerShell 5.1 会把没有 BOM 的脚本按系统代码页读取，中文消息会变成乱码。
# 先找系统自带模块：装了很多模块的电脑，逐个扫描会卡十几秒。
$env:PSModulePath = "$PSHOME\Modules;$env:PSModulePath"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

# 直接写字节流，结果编码不依赖控制台设置；与异步钩子线程共用锁避免行交错。
function Write-Reply($value) {
    $json = ConvertTo-Json -InputObject $value -Compress -Depth 8
    if ('Desk' -as [type]) { [Desk]::WriteOut($json); return }
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes($json + "`n")
    $stream = [Console]::OpenStandardOutput()
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
}

$header = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// 带错误码的异常，由脚本末尾统一转成 {error:{code,message}}。
public class DeskError : Exception {
    public string Code;
    public DeskError(string code, string message) : base(message) { Code = code; }
}
'@

# 窗口、截图与窗口消息，只依赖 user32。
$native = @'
public static class Desk {
    public delegate bool EnumProc(IntPtr hwnd, IntPtr param);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO {
        public int size, flags; public IntPtr active, focus, capture, menuOwner, moveSize, caret; public RECT caretRect;
    }

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr param);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hwnd, ref POINT p);
    [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr parent, POINT p, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessageW(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr SendMessageTimeoutW(IntPtr hwnd, uint message, IntPtr w, string l, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SendMessageTimeoutW(IntPtr hwnd, uint message, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr hwnd, int index);
    [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint type);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] static extern bool GetKeyboardState(byte[] state);
    [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] state);
    [DllImport("user32.dll")] static extern IntPtr SetActiveWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool LockSetForegroundWindow(uint code);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    public delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] struct KBDLLHOOKSTRUCT { public uint vkCode, scanCode, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public POINT pt; }
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookExW(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
    [DllImport("user32.dll", SetLastError = true)] static extern bool UnhookWindowsHookEx(IntPtr hhk);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetMessageW(out MSG lpMsg, IntPtr hWnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG lpMsg);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessageW(ref MSG lpMsg);
    [DllImport("user32.dll", SetLastError = true)] static extern bool PostThreadMessageW(uint idThread, uint msg, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string moduleName);

    static readonly object OutLock = new object();
    public static void WriteOut(string json) {
        byte[] bytes = Encoding.UTF8.GetBytes(json + "\n");
        lock (OutLock) {
            var stream = Console.OpenStandardOutput();
            stream.Write(bytes, 0, bytes.Length);
            stream.Flush();
        }
    }

    // 被动低级键盘钩子：在独立阻塞消息循环线程上运行（零轮询 CPU），只认物理 Esc 按下、不吞按键、排除注入标记。
    static readonly object EscLock = new object();
    static Thread escThread = null;
    static uint escThreadId = 0;
    static IntPtr escHook = IntPtr.Zero;
    static HookProc escProc = null;
    static int escFired = 0;
    public static bool ShouldTriggerEsc(uint message, uint vkCode, uint flags) {
        return (message == 0x0100u || message == 0x0104u) && vkCode == 0x1Bu && (flags & 0x12u) == 0u;
    }
    public static bool StartEscWatch() {
        StopEscWatch();
        lock (EscLock) {
            escFired = 0;
            ManualResetEventSlim ready = new ManualResetEventSlim(false);
            bool installed = false, abandoned = false;
            object gate = new object();
            Thread t = new Thread(delegate() {
                uint tid = GetCurrentThreadId();
                HookProc proc = delegate(int nCode, IntPtr wParam, IntPtr lParam) {
                    if (nCode >= 0) {
                        uint msg = (uint)wParam.ToInt64();
                        if (msg == 0x0100u || msg == 0x0104u) {
                            KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
                            if (ShouldTriggerEsc(msg, k.vkCode, k.flags) && Interlocked.Exchange(ref escFired, 1) == 0) {
                                WriteOut("{\"event\":\"esc\"}");
                                PostThreadMessageW(tid, 0x0012u, IntPtr.Zero, IntPtr.Zero);
                            }
                        }
                    }
                    return CallNextHookEx(escHook, nCode, wParam, lParam);
                };
                IntPtr h = SetWindowsHookExW(13, proc, GetModuleHandleW(null), 0);
                lock (gate) {
                    // 等太久、外面已经当作失败：马上拆掉，不留下没人管的钩子。
                    if (abandoned) { if (h != IntPtr.Zero) UnhookWindowsHookEx(h); return; }
                    escProc = proc;
                    escHook = h;
                    escThreadId = h == IntPtr.Zero ? 0 : tid;
                    installed = h != IntPtr.Zero;
                }
                ready.Set();
                if (!installed) { escProc = null; return; }
                try {
                    MSG m;
                    while (GetMessageW(out m, IntPtr.Zero, 0, 0) > 0) {
                        TranslateMessage(ref m);
                        DispatchMessageW(ref m);
                    }
                }
                finally {
                    if (escHook != IntPtr.Zero) { UnhookWindowsHookEx(escHook); escHook = IntPtr.Zero; }
                    escThreadId = 0;
                    escProc = null;
                }
            });
            t.IsBackground = true;
            escThread = t;
            t.Start();
            ready.Wait(2000);
            lock (gate) { if (!installed) { abandoned = true; escThread = null; return false; } }
            return true;
        }
    }
    public static void StopEscWatch() {
        Thread t;
        uint tid;
        lock (EscLock) {
            t = escThread;
            tid = escThreadId;
            escThread = null;
            if (tid != 0) PostThreadMessageW(tid, 0x0012u, IntPtr.Zero, IntPtr.Zero);
        }
        if (t != null && t.IsAlive && t != Thread.CurrentThread) t.Join(500);
    }

    // 使用物理像素坐标，窗口矩形、控件矩形与截图尺寸才能对上。
    public static void DpiAware() {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch (EntryPointNotFoundException) { }
        SetProcessDPIAware();
    }
    // UAC、锁屏等安全桌面下拿不到输入桌面，此时读写都不进行。
    public static void CheckDesktop() {
        IntPtr desktop = OpenInputDesktop(0, false, 1);
        if (desktop == IntPtr.Zero) throw new DeskError("secure_desktop", "当前无法操作系统安全桌面");
        CloseDesktop(desktop);
    }
    static string Title(IntPtr hwnd) {
        StringBuilder text = new StringBuilder(1024);
        GetWindowTextW(hwnd, text, text.Capacity);
        return text.ToString();
    }
    static string App(uint pid) {
        try { using (Process p = Process.GetProcessById((int)pid)) return p.ProcessName; } catch { return ""; }
    }
    // EnumWindows 按从上到下的层叠顺序返回。
    public static List<object> Windows() {
        List<object> list = new List<object>();
        IntPtr active = GetForegroundWindow();
        EnumWindows(delegate(IntPtr hwnd, IntPtr param) {
            string title = IsWindowVisible(hwnd) ? Title(hwnd) : "";
            if (title.Trim().Length == 0) return true;
            uint pid; RECT r;
            GetWindowThreadProcessId(hwnd, out pid);
            GetWindowRect(hwnd, out r);
            Dictionary<string, object> item = new Dictionary<string, object>();
            item["id"] = hwnd.ToInt64(); item["title"] = title; item["app"] = App(pid); item["pid"] = pid;
            item["x"] = r.Left; item["y"] = r.Top; item["w"] = r.Right - r.Left; item["h"] = r.Bottom - r.Top;
            item["active"] = hwnd == active;
            list.Add(item);
            return list.Count < 100;
        }, IntPtr.Zero);
        return list;
    }
    public static IntPtr Find(long id) {
        IntPtr hwnd = id == 0 ? GetForegroundWindow() : new IntPtr(id);
        if (!IsWindow(hwnd)) throw new DeskError("stale_window", "窗口已关闭，请重新列出窗口");
        return hwnd;
    }
    public static Dictionary<string, object> Capture(long id, string path) {
        IntPtr hwnd = Find(id);
        if (IsIconic(hwnd)) throw new DeskError("minimized", "窗口已最小化，无法截图，请由用户还原窗口");
        RECT r; GetWindowRect(hwnd, out r);
        int w = r.Right - r.Left, h = r.Bottom - r.Top;
        if (w <= 0 || h <= 0 || w > 16384 || h > 16384) throw new DeskError("bad_size", "窗口尺寸异常，无法截图");
        // 24 位不带透明通道，避免 GDI 窗口留下全透明的像素。
        using (Bitmap bitmap = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
            using (Graphics g = Graphics.FromImage(bitmap)) {
                IntPtr hdc = g.GetHdc();
                bool ok;
                // 只让窗口自己绘制，不从屏幕取像素：后者会带上遮挡在上面的其他窗口。
                try { ok = PrintWindow(hwnd, hdc, 2) || PrintWindow(hwnd, hdc, 0); } finally { g.ReleaseHdc(hdc); }
                if (!ok) throw new DeskError("capture_failed", "该窗口不支持后台截图");
            }
            bitmap.Save(path, ImageFormat.Png);
        }
        Dictionary<string, object> result = new Dictionary<string, object>();
        result["width"] = w; result["height"] = h; result["title"] = Title(hwnd);
        return result;
    }
    static string Class(IntPtr hwnd) {
        StringBuilder text = new StringBuilder(256);
        GetClassNameW(hwnd, text, text.Capacity);
        return text.ToString();
    }
    // 这些界面框架自行管理输入，会忽略投递的窗口消息，或只在前台时处理。提前报错，不假装成功。
    static readonly string[] Deaf = {
        "Chrome_", "MozillaWindowClass", "ApplicationFrameWindow", "Windows.UI.", "Microsoft.UI.", "WinUIDesktopWin32WindowClass",
        "CASCADIA_HOSTING_WINDOW_CLASS", "HwndWrapper[", "UnityWndClass", "UnrealWindow", "FLUTTER", "SDL_app", "GLFW"
    };
    static void CheckMessages(IntPtr hwnd) {
        foreach (IntPtr each in new IntPtr[] { hwnd, GetAncestor(hwnd, 2) }) {
            string name = Class(each);
            foreach (string prefix in Deaf) if (name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                throw new DeskError("background_unsupported", "该窗口不支持后台虚拟输入，请改用界面树中的控件编号");
        }
        if (!IsWindowEnabled(hwnd)) throw new DeskError("disabled", "控件当前不可用");
    }
    static void Post(IntPtr hwnd, uint message, long w, long l) {
        for (int i = 0; i < 20; i++) {
            if (PostMessageW(hwnd, message, new IntPtr(w), new IntPtr(l))) return;
            int error = Marshal.GetLastWin32Error();
            if (error == 5) throw new DeskError("permission", "系统拒绝了后台输入，目标程序可能以管理员身份运行");
            // 1816：对方消息队列已满，等它处理一部分。
            if (error != 1816) throw new DeskError("stale_window", "窗口已关闭，请重新列出窗口");
            Thread.Sleep(50);
        }
        throw new DeskError("timeout", "目标窗口没有响应");
    }
    static long Pack(int x, int y) { return (long)(uint)((y << 16) | (x & 0xffff)); }
    // 消息要投给坐标处最内层的子窗口，投给顶层窗口时子控件收不到。被其他程序遮挡不影响结果。
    public static IntPtr ChildAt(IntPtr root, int x, int y) {
        IntPtr hwnd = root;
        while (true) {
            POINT p; p.X = x; p.Y = y;
            ScreenToClient(hwnd, ref p);
            IntPtr child = ChildWindowFromPointEx(hwnd, p, 1 | 4);
            if (child == IntPtr.Zero || child == hwnd) return hwnd;
            hwnd = child;
        }
    }
    public static void CheckInside(IntPtr hwnd, int x, int y) {
        RECT r; GetWindowRect(hwnd, out r);
        if (IsIconic(hwnd)) throw new DeskError("minimized", "窗口已最小化，不能按坐标操作，请改用控件编号");
        if (x < r.Left || y < r.Top || x >= r.Right || y >= r.Bottom) throw new DeskError("outside", "坐标不在目标窗口内");
    }
    // x、y 为屏幕物理像素，与界面树和窗口列表一致。
    public static void Click(long id, int x, int y) {
        IntPtr root = Find(id);
        CheckInside(root, x, y);
        IntPtr hwnd = ChildAt(root, x, y);
        CheckMessages(hwnd);
        POINT p; p.X = x; p.Y = y;
        ScreenToClient(hwnd, ref p);
        RECT c; GetClientRect(hwnd, out c);
        if (p.X < 0 || p.Y < 0 || p.X >= c.Right || p.Y >= c.Bottom) throw new DeskError("background_unsupported", "标题栏与边框不支持后台点击");
        Quiet(hwnd);
        Post(hwnd, 0x201, 1, Pack(p.X, p.Y));
        Thread.Sleep(30);
        Post(hwnd, 0x202, 0, Pack(p.X, p.Y));
        Thread.Sleep(30);
    }
    // 按钮、复选框、单选框等传统控件：直接投递点击消息。
    public static bool PressButton(IntPtr hwnd) {
        if (Class(hwnd).IndexOf("BUTTON", StringComparison.OrdinalIgnoreCase) < 0) return false;
        CheckMessages(hwnd);
        Quiet(hwnd);
        Post(hwnd, 0xF5, 0, 0);
        Thread.Sleep(60);
        return true;
    }
    // 传统编辑框：全选后整体替换，程序会照常收到内容变化通知。返回 false 表示不是编辑框。
    public static bool SetText(IntPtr hwnd, string text) {
        if (Class(hwnd).IndexOf("EDIT", StringComparison.OrdinalIgnoreCase) < 0) return false;
        CheckMessages(hwnd);
        if ((GetWindowLongW(hwnd, -16) & 0x800) != 0) throw new DeskError("read_only", "控件为只读，无法输入");
        IntPtr result;
        text = text.Replace("\r\n", "\n").Replace('\r', '\n').Replace("\n", "\r\n");
        if (SendMessageTimeoutW(hwnd, 0xB1, IntPtr.Zero, new IntPtr(-1), 2, 3000, out result) == IntPtr.Zero
            || SendMessageTimeoutW(hwnd, 0xC2, new IntPtr(1), text, 2, 5000, out result) == IntPtr.Zero) {
            if (Marshal.GetLastWin32Error() == 5) throw new DeskError("permission", "系统拒绝了后台输入，目标程序可能以管理员身份运行");
            throw new DeskError("timeout", "目标窗口没有响应");
        }
        return true;
    }
    public static void Scroll(long id, string direction, int amount, bool at, int x, int y) {
        IntPtr root = Find(id);
        if (at) CheckInside(root, x, y);
        else {
            if (IsIconic(root)) throw new DeskError("minimized", "窗口已最小化，无法滚动");
            RECT r; GetWindowRect(root, out r);
            x = (r.Left + r.Right) / 2; y = (r.Top + r.Bottom) / 2;
        }
        IntPtr hwnd = ChildAt(root, x, y);
        CheckMessages(hwnd);
        uint message = direction == "left" || direction == "right" ? 0x20Eu : 0x20Au;
        int step = direction == "up" || direction == "right" ? 120 : -120;
        // 逐格发送：单条消息的滚动量只有 16 位，也有程序忽略过大的数值。
        for (int i = 0; i < amount; i++) Post(hwnd, message, (long)(uint)(step << 16), Pack(x, y));
    }

    // 控件被点击后会取得焦点；如果所在窗口在它自己的输入队列里还不是活动窗口，系统会顺带把它切到前台。
    // 所以投递消息之前先处理好，让用户的前台窗口保持不变（UI Automation 的动作不改变焦点，不需要）：
    // 本进程有前台权限时，暂时禁止任何程序抢前台（用户自己切换窗口不受影响）；
    // 没有前台权限时，替目标在它自己的队列里登记为活动窗口，因为没有权限，这一步不会改变前台。
    static bool holding = false;
    static void Quiet(IntPtr hwnd) {
        IntPtr root = GetAncestor(hwnd, 2);
        if (holding || root == GetForegroundWindow()) return;
        holding = LockSetForegroundWindow(1);
        if (holding) return;
        uint pid, thread = GetWindowThreadProcessId(root, out pid), me = GetCurrentThreadId();
        GUITHREADINFO info = new GUITHREADINFO(); info.size = Marshal.SizeOf(typeof(GUITHREADINFO));
        if (GetGUIThreadInfo(thread, ref info) && info.active == root) return;
        if (!AttachThreadInput(me, thread, true)) return;
        try { SetActiveWindow(root); } finally { AttachThreadInput(me, thread, false); }
    }
    public static void Release() {
        if (!holding) return;
        holding = false;
        // 等目标处理完刚收到的消息再解除。
        Thread.Sleep(200);
        LockSetForegroundWindow(2);
    }
    // 目标窗口所在线程的焦点控件。窗口在后台时仍可读取，可能为空。
    public static IntPtr FocusOf(long id) {
        IntPtr root = Find(id);
        uint pid;
        GUITHREADINFO info = new GUITHREADINFO(); info.size = Marshal.SizeOf(typeof(GUITHREADINFO));
        if (GetGUIThreadInfo(GetWindowThreadProcessId(root, out pid), ref info) && info.focus != IntPtr.Zero
            && GetAncestor(info.focus, 2) == GetAncestor(root, 2)) return info.focus;
        return IntPtr.Zero;
    }
    // 没有子控件的窗口自己处理文字；有子控件却没有焦点时无法判断该投给谁。
    public static IntPtr TextTarget(long id) {
        IntPtr focus = FocusOf(id);
        if (focus != IntPtr.Zero) return focus;
        IntPtr root = Find(id);
        CheckMessages(root);
        if (GetWindow(root, 5) == IntPtr.Zero) return root;
        throw new DeskError("no_focus", "目标窗口没有输入位置，请用控件编号指定输入框，或先点击输入框");
    }
    public static void Text(IntPtr hwnd, string text) {
        CheckMessages(hwnd);
        Quiet(hwnd);
        for (int i = 0; i < text.Length; i++) {
            Post(hwnd, 0x102, text[i], 1);
            if (i % 50 == 49) Thread.Sleep(10);
        }
    }
    static readonly Dictionary<string, byte> Codes = new Dictionary<string, byte> {
        {"enter",13},{"return",13},{"tab",9},{"esc",27},{"escape",27},{"backspace",8},{"delete",46},{"space",32},
        {"up",38},{"down",40},{"left",37},{"right",39},{"home",36},{"end",35},{"pageup",33},{"pagedown",34}
    };
    static readonly Dictionary<string, byte> Modifiers = new Dictionary<string, byte> { {"shift",16},{"ctrl",17},{"control",17},{"alt",18} };
    static byte Code(string name) {
        byte vk;
        if (Codes.TryGetValue(name, out vk)) return vk;
        if (name.Length == 1 && (name[0] >= 'a' && name[0] <= 'z' || name[0] >= '0' && name[0] <= '9')) return (byte)char.ToUpperInvariant(name[0]);
        int f;
        if (name.Length > 1 && name[0] == 'f' && int.TryParse(name.Substring(1), out f) && f >= 1 && f <= 12) return (byte)(111 + f);
        throw new DeskError("bad_key", "不支持的按键");
    }
    static void PostKey(IntPtr hwnd, byte vk, bool down, bool alt) {
        long l = 1 | (long)MapVirtualKeyW(vk, 0) << 16;
        if (vk >= 33 && vk <= 40 || vk == 46) l |= 1L << 24;
        if (alt) l |= 1L << 29;
        if (!down) l |= 3L << 30;
        Post(hwnd, alt ? (down ? 0x104u : 0x105u) : (down ? 0x100u : 0x101u), vk, (long)(uint)l);
    }
    public static void Press(IntPtr hwnd, string key, string[] modifiers) {
        CheckMessages(hwnd);
        Quiet(hwnd);
        byte code = Code(key);
        List<byte> held = new List<byte>();
        foreach (string m in modifiers) {
            byte vk;
            if (m == "win" || m == "meta" || m == "cmd") throw new DeskError("unsupported", "Win 组合键由系统处理，不能在后台发送");
            if (!Modifiers.TryGetValue(m, out vk)) throw new DeskError("bad_key", "不支持的修饰键");
            held.Add(vk);
        }
        bool alt = held.Contains(18) && !held.Contains(17);
        if (held.Count == 0) { PostKey(hwnd, code, true, false); PostKey(hwnd, code, false, false); return; }
        // 程序通过所在线程的键盘状态判断修饰键，只投递消息会让 Ctrl+A 变成输入字母 a。
        // 因此临时设置该线程自己的状态表。目标正在前台时，这张表同时服务于用户的真实键盘，不能改动。
        if (GetAncestor(hwnd, 2) == GetForegroundWindow()) throw new DeskError("background_unsupported", "用户正在使用该窗口，暂不发送组合键");
        uint pid, thread = GetWindowThreadProcessId(hwnd, out pid), me = GetCurrentThreadId();
        if (!AttachThreadInput(me, thread, true)) throw new DeskError("background_unsupported", "该窗口不支持后台组合键");
        byte[] before = new byte[256];
        try {
            GetKeyboardState(before);
            byte[] state = (byte[])before.Clone();
            foreach (byte vk in held) { state[vk] = 0x80; state[vk == 16 ? 0xA0 : vk == 17 ? 0xA2 : 0xA4] = 0x80; }
            SetKeyboardState(state);
            foreach (byte vk in held) PostKey(hwnd, vk, true, alt);
            PostKey(hwnd, code, true, alt);
            PostKey(hwnd, code, false, alt);
            for (int i = held.Count - 1; i >= 0; i--) PostKey(hwnd, held[i], false, false);
            // 等对方把队列里的按键消息处理完再恢复键盘状态。固定睡一小段时间在慢机器上不够：
            // 恢复之后才处理的按键读不到修饰键，Ctrl+A 会退化成输入字母 a。
            Drain(pid, hwnd);
        }
        finally { SetKeyboardState(before); AttachThreadInput(me, thread, false); }
    }
    // 对方处理完队列里的消息后消息循环会进入等待输入的空闲状态，WaitForInputIdle 此时返回；
    // 消息入队时系统会清掉空闲状态，所以不会把刚投递的消息误判为已处理。
    // 有些窗口用 PeekMessage 循环或暂时繁忙，等不到空闲时退回短暂等待，再同步确认窗口线程仍在取消息。
    static void Drain(uint pid, IntPtr hwnd) {
        bool idle = false;
        try { using (Process p = Process.GetProcessById((int)pid)) idle = p.WaitForInputIdle(1000); } catch { }
        if (!idle) Thread.Sleep(180);
        IntPtr result;
        if (SendMessageTimeoutW(hwnd, 0, IntPtr.Zero, IntPtr.Zero, 2, 1000, out result) == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            if (error == 5) throw new DeskError("permission", "系统拒绝了后台输入，目标程序可能以管理员身份运行");
            throw new DeskError("timeout", "目标窗口没有响应");
        }
    }
}
'@

# 界面树：依赖 UIAutomationClient，只在需要时编译。
$tree = @'
public static class Tree {
    const int Depth = 6, Limit = 200, FullLimit = 5000;
    static CacheRequest Request() {
        CacheRequest c = new CacheRequest();
        c.Add(AutomationElement.NameProperty); c.Add(AutomationElement.ControlTypeProperty);
        c.Add(AutomationElement.IsPasswordProperty); c.Add(AutomationElement.IsEnabledProperty);
        c.Add(AutomationElement.IsOffscreenProperty); c.Add(AutomationElement.BoundingRectangleProperty);
        c.Add(AutomationElement.IsTextPatternAvailableProperty); c.Add(ValuePattern.ValueProperty);
        return c;
    }
    static AutomationElement Root(long id) {
        try { return AutomationElement.FromHandle(Desk.Find(id)); }
        catch (ElementNotAvailableException) { throw new DeskError("stale_window", "窗口已关闭，请重新列出窗口"); }
    }
    // 控制视图的先序遍历。读取与解析使用同一上限，编号才一致；depths 供按深度筛选，编号不变。
    static List<AutomationElement> Walk(AutomationElement root, List<int> depths, List<int> parents) {
        List<AutomationElement> list = new List<AutomationElement>();
        CacheRequest c = Request();
        Visit(root.GetUpdatedCache(c), c, 0, -1, list, depths, parents);
        return list;
    }
    static void Visit(AutomationElement el, CacheRequest c, int depth, int parent, List<AutomationElement> list, List<int> depths, List<int> parents) {
        int index = list.Count;
        list.Add(el); depths.Add(depth); parents.Add(parent);
        if (depth >= Depth) return;
        AutomationElement child = null;
        try { child = TreeWalker.ControlViewWalker.GetFirstChild(el, c); } catch (ElementNotAvailableException) { }
        while (child != null && list.Count < Limit) {
            Visit(child, c, depth + 1, index, list, depths, parents);
            try { child = TreeWalker.ControlViewWalker.GetNextSibling(child, c); } catch (ElementNotAvailableException) { child = null; }
        }
    }
    static string Role(AutomationElement el) {
        ControlType type = el.GetCachedPropertyValue(AutomationElement.ControlTypeProperty) as ControlType;
        return type == null ? "" : type.ProgrammaticName.Replace("ControlType.", "");
    }
    static string Cut(string s) { return s.Length > 4000 ? s.Substring(0, 4000) : s; }
    static string Name(AutomationElement el) { return Cut(el.Cached.Name ?? ""); }
    static Dictionary<string, object> Node(AutomationElement el, int index, int parent) {
        Dictionary<string, object> n = new Dictionary<string, object>();
        bool password = el.Cached.IsPassword;
        string value = "";
        // 密码框不读取内容，只标记。
        if (!password) {
            value = el.GetCachedPropertyValue(ValuePattern.ValueProperty) as string ?? "";
            // 富文本与终端等控件只通过文本模式提供内容。
            if (value.Length == 0 && true.Equals(el.GetCachedPropertyValue(AutomationElement.IsTextPatternAvailableProperty))) {
                object pattern;
                try { if (el.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) value = ((TextPattern)pattern).DocumentRange.GetText(4000); }
                catch (Exception) { }
            }
        }
        System.Windows.Rect r = el.Cached.BoundingRectangle;
        bool shown = !r.IsEmpty && !double.IsInfinity(r.Width) && !double.IsInfinity(r.Height);
        n["ref"] = index.ToString(); n["parent"] = parent < 0 ? null : parent.ToString();
        n["role"] = Role(el); n["name"] = Name(el); n["value"] = Cut(value);
        n["password"] = password; n["enabled"] = el.Cached.IsEnabled;
        n["x"] = shown ? (int)Math.Floor(r.X) : 0; n["y"] = shown ? (int)Math.Floor(r.Y) : 0;
        n["w"] = shown ? (int)Math.Ceiling(r.Width) : 0; n["h"] = shown ? (int)Math.Ceiling(r.Height) : 0;
        return n;
    }
    public static List<object> Read(long id, int maxDepth, int maxNodes) {
        List<int> depths = new List<int>(), parents = new List<int>();
        List<AutomationElement> all = Walk(Root(id), depths, parents);
        List<object> nodes = new List<object>();
        for (int i = 0; i < all.Count && nodes.Count < maxNodes; i++) if (depths[i] <= maxDepth) nodes.Add(Node(all[i], i, parents[i]));
        return nodes;
    }
    // 截图涂黑专用：一次取回全部后代，不受深度限制，只保留可见且有文字或为密码框的节点。
    public static List<object> Full(long id, out bool truncated) {
        AutomationElement root = Root(id);
        CacheRequest c = Request();
        List<AutomationElement> all = new List<AutomationElement>();
        all.Add(root.GetUpdatedCache(c));
        using (c.Activate()) foreach (AutomationElement el in root.FindAll(TreeScope.Descendants, Automation.ControlViewCondition)) all.Add(el);
        truncated = all.Count > FullLimit;
        List<object> nodes = new List<object>();
        if (truncated) return nodes;
        for (int i = 0; i < all.Count; i++) {
            // 根节点始终保留，表示界面树可用。标为屏幕外的节点也保留，部分程序会误报，坐标在窗口外的后面会被忽略。
            Dictionary<string, object> n = Node(all[i], i, i == 0 ? -1 : 0);
            if (i == 0 || (bool)n["password"] || ((string)n["name"]).Length + ((string)n["value"]).Length > 0) nodes.Add(n);
        }
        return nodes;
    }
    // 按编号取回控件，并核对它仍是调用方判断过风险的那个。
    static AutomationElement Resolve(long id, string reference, string role, string name) {
        int index;
        if (!int.TryParse(reference, out index)) index = -1;
        List<AutomationElement> all = Walk(Root(id), new List<int>(), new List<int>());
        if (index < 0 || index >= all.Count || role != null && Role(all[index]) != role || name != null && Name(all[index]) != name)
            throw new DeskError("stale_ref", "界面已变化，请重新读取界面树");
        return all[index];
    }
    // 传统 Win32 与 WinForms 控件的 UIA 支持由系统兼容层代为实现，它在执行动作时会短暂激活目标窗口。
    // 这类控件只用窗口消息操作；自带 UIA 实现的控件（XAML、浏览器等）才使用 UIA 动作。
    static bool Legacy(AutomationElement el) {
        string framework = el.Current.FrameworkId;
        return framework == "Win32" || framework == "WinForm";
    }
    static bool Act(AutomationElement el) {
        object p;
        try {
            if (el.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { ((InvokePattern)p).Invoke(); return true; }
            if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { ((SelectionItemPattern)p).Select(); return true; }
            if (el.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { ((TogglePattern)p).Toggle(); return true; }
            if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) {
                ExpandCollapsePattern e = (ExpandCollapsePattern)p;
                if (e.Current.ExpandCollapseState != ExpandCollapseState.LeafNode) {
                    if (e.Current.ExpandCollapseState == ExpandCollapseState.Expanded) e.Collapse(); else e.Expand();
                    return true;
                }
            }
        }
        catch (ElementNotEnabledException) { throw new DeskError("disabled", "控件当前不可用"); }
        catch (InvalidOperationException) { }
        return false;
    }
    public static string Click(long id, string reference, string role, string name) {
        AutomationElement el = Resolve(id, reference, role, name);
        int handle = el.Current.NativeWindowHandle;
        if (handle != 0 && Desk.PressButton(new IntPtr(handle))) return "message";
        if (!Legacy(el) && Act(el)) return "uia";
        System.Windows.Rect r = el.Current.BoundingRectangle;
        if (r.IsEmpty || r.Width <= 0 || r.Height <= 0) throw new DeskError("hidden", "控件当前不可见，无法点击");
        Desk.Click(Desk.Find(id).ToInt64(), (int)(r.X + r.Width / 2), (int)(r.Y + r.Height / 2));
        return "message";
    }
    // 坐标点击前核对实际会被点到的控件（只读查询，不注入输入）。
    // 不用 AutomationElement.FromPoint：它按屏幕叠放顺序取元素，目标窗口在后台被遮挡时会拿到上层其他窗口的控件。
    // 这里从坐标处实际收到点击消息的子窗口开始，沿控制视图逐层取包含该点的最小可用控件，与 desktop.mjs 的命中规则一致。
    // expected=false：调用方没有确认过任何控件，只允许点在窗口本身；否则 role/name（为 null 的项不核对）必须一致。
    public static void CheckPoint(long id, int x, int y, bool expected, string role, string name) {
        IntPtr root = Desk.Find(id);
        Desk.CheckInside(root, x, y);
        CacheRequest c = Request();
        AutomationElement el, top;
        try {
            top = AutomationElement.FromHandle(root);
            el = AutomationElement.FromHandle(Desk.ChildAt(root, x, y)).GetUpdatedCache(c);
            if (!el.Current.IsControlElement) {
                AutomationElement parent = TreeWalker.ControlViewWalker.GetParent(el, c);
                if (parent != null) el = parent;
            }
            int seen = 0;
            for (int depth = 0; depth < 32 && seen < 2000; depth++) {
                AutomationElement best = null, child = null;
                double area = double.MaxValue;
                try { child = TreeWalker.ControlViewWalker.GetFirstChild(el, c); } catch (ElementNotAvailableException) { }
                while (child != null && seen < 2000) {
                    seen++;
                    System.Windows.Rect r = child.Cached.BoundingRectangle;
                    if (child.Cached.IsEnabled && !r.IsEmpty && !double.IsInfinity(r.Width) && !double.IsInfinity(r.Height)) {
                        int left = (int)Math.Floor(r.X), upper = (int)Math.Floor(r.Y), w = (int)Math.Ceiling(r.Width), h = (int)Math.Ceiling(r.Height);
                        if (w > 0 && h > 0 && x >= left && y >= upper && x < left + w && y < upper + h && (double)w * h <= area) { area = (double)w * h; best = child; }
                    }
                    try { child = TreeWalker.ControlViewWalker.GetNextSibling(child, c); } catch (ElementNotAvailableException) { child = null; }
                }
                if (best == null) break;
                el = best;
            }
        }
        catch (DeskError) { throw; }
        catch (Exception) { throw new DeskError("unverified", "无法确认坐标处的控件，已取消点击；请重新读取界面树或改用控件编号"); }
        if (!expected) {
            if (!Automation.Compare(el, top)) throw new DeskError("stale_ref", "坐标处的控件未经确认，界面可能已变化，请重新读取界面树后再点击");
            return;
        }
        if (role != null && Role(el) != role || name != null && Name(el) != name)
            throw new DeskError("stale_ref", "坐标处的控件与界面树不一致，界面可能已变化，请重新读取界面树后再点击");
    }
    static void Refuse() { throw new DeskError("password_field", "密码框不允许自动输入"); }
    // 目标控件本身是密码框，或它内部含有密码框而无法确认焦点位置时，一律不输入。
    static bool Password(IntPtr hwnd) {
        try {
            AutomationElement el = AutomationElement.FromHandle(hwnd);
            return el.Current.IsPassword || el.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.IsPasswordProperty, true)) != null;
        }
        catch (Exception) { throw new DeskError("unknown_focus", "无法确认当前输入位置，已取消输入"); }
    }
    // 制表符和换行可能移动焦点，因此每一段之前都重新确认目标控件。文字只投给确认过的那个控件。
    static void Keys(long id, IntPtr hwnd, string text) {
        text = text.Replace("\r\n", "\n").Replace('\r', '\n');
        if (Password(hwnd)) Refuse();
        int from = 0;
        for (int i = 0; i < text.Length; i++) {
            if (text[i] != '\n' && text[i] != '\t') continue;
            Desk.Text(hwnd, text.Substring(from, i - from));
            Desk.Press(hwnd, text[i] == '\n' ? "enter" : "tab", new string[0]);
            from = i + 1;
            if (from == text.Length) return;
            Thread.Sleep(150);
            hwnd = Desk.TextTarget(id);
            if (Password(hwnd)) Refuse();
        }
        Desk.Text(hwnd, text.Substring(from));
    }
    public static void Type(long id, string reference, string role, string name, string text) {
        if (reference == null) { Keys(id, Desk.TextTarget(id), text); return; }
        AutomationElement el = Resolve(id, reference, role, name);
        if (el.Current.IsPassword) Refuse();
        int handle = el.Current.NativeWindowHandle;
        if (handle != 0 && Desk.SetText(new IntPtr(handle), text)) return;
        object p;
        if (!Legacy(el) && el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) {
            if (((ValuePattern)p).Current.IsReadOnly) throw new DeskError("read_only", "控件为只读，无法输入");
            try { ((ValuePattern)p).SetValue(text); return; }
            catch (ElementNotEnabledException) { throw new DeskError("disabled", "控件当前不可用"); }
            catch (InvalidOperationException) { }
        }
        // 有独立窗口句柄的控件可以直接接收文字消息，其余没有后台输入途径。
        if (handle == 0) throw new DeskError("background_unsupported", "该控件不支持后台虚拟输入");
        Keys(id, new IntPtr(handle), text);
    }
    public static void Key(long id, string key, string[] modifiers) {
        IntPtr focus = Desk.FocusOf(id), hwnd = focus == IntPtr.Zero ? Desk.Find(id) : focus;
        if (key != "esc" && key != "escape" && key != "tab" && Password(hwnd)) Refuse();
        Desk.Press(hwnd, key, modifiers);
    }
}
'@

# 常驻模式下同一个进程里同名类型只能编译一次：编译过的组合直接复用，不再重复 Add-Type。
$script:deskReady = $false
$script:treeReady = $false
function Import-Desk([bool]$withTree) {
    if (($withTree -and $script:treeReady) -or (-not $withTree -and $script:deskReady)) {
        [Desk]::DpiAware()
        [Desk]::CheckDesktop()
        return
    }
    # 只编译过基础类型又要用界面树：同名类型无法追加，如实报错，不假装可用。
    if ($withTree -and $script:deskReady) { throw [DeskError]::new('tree_unavailable', '界面树类型没有在本进程编译，请重启桌面会话后再试') }
    $references = @('System.Drawing')
    $source = $header + "`n" + $native
    if ($withTree) {
        $references += 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'
        $source = $source.Replace("using System.Threading;", "using System.Threading;`nusing System.Windows.Automation;") + "`n" + $tree
    }
    Add-Type -TypeDefinition $source -ReferencedAssemblies $references
    $script:deskReady = $true
    if ($withTree) { $script:treeReady = $true }
    [Desk]::DpiAware()
    [Desk]::CheckDesktop()
}
# WinRT 文字识别：只读截图里的文字，给出每个词在图像上的位置，涂不涂黑由调用方决定。
$script:ocrReady = $false
function Import-Ocr {
    if ($script:ocrReady) { return }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
    $null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $script:ocrReady = $true
}
function Await($operation, $resultType) {
    $method = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
    if ($null -eq $method) { throw [DeskError]::new('ocr_unavailable', '系统不支持 WinRT 异步等待') }
    $task = $method.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $task.Wait(-1) | Out-Null
    $task.Result
}
function Limit($value, [int]$max) { if ($null -eq $value) { $max } else { [Math]::Max(1, [Math]::Min([int]$value, $max)) } }

# -Daemon：常驻模式，标准输入每来一行就处理一个请求，直到输入关闭或收到 quit；
# 不带参数时保持原来的一次一进程行为。
$daemon = $args -contains '-Daemon'
# 常驻模式先把类型编译好（编译只发生一次），失败不致命：之后按需再试，并如实报错。
if ($daemon) { try { Import-Desk $true } catch { } }
do {
$line = [Console]::In.ReadLine()
if ($null -eq $line) { break }
$reqId = $null
try {
    $request = $line | ConvertFrom-Json
    $reqId = $request.id
    $id = if ($null -eq $request.windowId) { [long]0 } else { [long]$request.windowId }
    # C# 的 string 参数收到 $null 会变成空串，这里用 NullString 保留“未提供”。
    $none = [System.Management.Automation.Language.NullString]::Value
    $ref = if ($null -eq $request.ref) { $none } else { [string]$request.ref }
    $role = if ($null -eq $request.expect) { $none } else { [string]$request.expect.role }
    $name = if ($null -eq $request.expect) { $none } else { [string]$request.expect.name }
    # 操作类动作必须指明窗口，不会默认落到用户正在用的前台窗口。
    if ($id -eq 0 -and @('focus', 'click', 'type', 'key', 'scroll') -contains $request.op) { throw '缺少窗口编号' }
    $reply = @{ ok = $true }
    switch ([string]$request.op) {
        'status' {
            $reply = @{ read = $true; control = $true; tree = $true; details = @() }
            try { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase }
            catch { $reply.tree = $false; $reply.details = @('缺少 UIAutomation 组件，无法读取界面树') }
        }
        'listWindows' { Import-Desk $false; $reply = @{ windows = [Desk]::Windows() } }
        'getTree' {
            Import-Desk $true
            if ($request.full) {
                $truncated = $false
                $nodes = [Tree]::Full($id, [ref]$truncated)
                $reply = @{ nodes = $nodes; truncated = $truncated }
            }
            else { $reply = @{ nodes = [Tree]::Read($id, (Limit $request.maxDepth 6), (Limit $request.maxNodes 200)) } }
        }
        'screenshot' { Import-Desk $false; $reply = [Desk]::Capture($id, [string]$request.out) }
        # 只由调用方记录虚拟目标，不激活任何窗口。
        'focus' { }
        'click' {
            if ($null -ne $request.ref) { Import-Desk $true; $reply.via = [Tree]::Click($id, $ref, $role, $name) }
            else {
                # 请求带 expect 字段（含 null）时先核对坐标处的控件，不一致就拒绝且不投递消息；没有该字段时保持原行为。
                $checked = @($request.PSObject.Properties.Name) -contains 'expect'
                Import-Desk $checked
                if ($checked) { [Tree]::CheckPoint($id, [int]$request.x, [int]$request.y, ($null -ne $request.expect), $role, $name) }
                [Desk]::Click($id, [int]$request.x, [int]$request.y); $reply.via = 'message'
            }
        }
        'type' {
            if (([string]$request.text).Length -gt 10000) { throw '文本过长' }
            Import-Desk $true
            [Tree]::Type($id, $ref, $role, $name, [string]$request.text)
        }
        'key' { Import-Desk $true; [Tree]::Key($id, [string]$request.key, [string[]]@($request.modifiers | Where-Object { $_ })) }
        'scroll' {
            Import-Desk $false
            $at = $null -ne $request.x -and $null -ne $request.y
            [Desk]::Scroll($id, [string]$request.direction, (Limit $request.amount 100), $at, [int]$request.x, [int]$request.y)
        }
        'ocr' {
            Import-Desk $false
            Import-Ocr
            $path = [string]$request.in
            if (-not $path -or -not (Test-Path -LiteralPath $path)) { throw [DeskError]::new('bad_args', '缺少要识别的截图文件') }
            $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
            if ($null -eq $engine) { throw [DeskError]::new('ocr_unavailable', '系统没有可用的文字识别语言包') }
            $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
            $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
            try {
                $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
                $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
                $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
                $words = New-Object System.Collections.ArrayList
                foreach ($line in $result.Lines) {
                    foreach ($word in $line.Words) {
                        $rect = $word.BoundingRect
                        $null = $words.Add(@{ text = [string]$word.Text; x = [int][Math]::Floor($rect.X); y = [int][Math]::Floor($rect.Y); w = [int][Math]::Ceiling($rect.Width); h = [int][Math]::Ceiling($rect.Height) })
                    }
                }
                $reply = @{ words = $words.ToArray(); width = [int]$bitmap.PixelWidth; height = [int]$bitmap.PixelHeight }
            }
            finally { $stream.Dispose() }
        }
        'watchEscStart' {
            Import-Desk $false
            $active = [Desk]::StartEscWatch()
            $reply = @{ ok = $true; supported = $true; active = $active; reason = $(if ($active) { '' } else { 'hook_failed' }) }
        }
        'watchEscStop' {
            if ('Desk' -as [type]) { [Desk]::StopEscWatch() }
            $reply = @{ ok = $true; active = $false }
        }
        'quit' { if ('Desk' -as [type]) { [Desk]::StopEscWatch() }; exit 0 }
        default { throw '未知桌面操作' }
    }
    if ('Desk' -as [type]) { [Desk]::Release() }
    # 调用方按 id 认领结果；没有带 id 的旧请求照旧只回一条。
    if ($null -ne $reqId) { $reply.id = $reqId }
    Write-Reply $reply
}
catch {
    if ('Desk' -as [type]) { try { [Desk]::Release() } catch { } }
    # PowerShell 会把 C# 抛出的异常包一层，逐层找到带错误码的那个；其余错误不带原始内容。
    $cause = $_.Exception
    while ($null -ne $cause -and $cause.GetType().Name -ne 'DeskError') { $cause = $cause.InnerException }
    $errReply = if ($null -ne $cause) { @{ error = @{ code = $cause.Code; message = $cause.Message } } }
    else {
        if ($env:PHARNESS_DESKTOP_DEBUG) { [Console]::Error.WriteLine($_.Exception.ToString() + $_.InvocationInfo.PositionMessage) }
        @{ error = @{ code = 'failed'; message = '桌面操作失败' } }
    }
    if ($null -ne $reqId) { $errReply.id = $reqId }
    Write-Reply $errReply
}
} while ($daemon)
if ('Desk' -as [type]) { try { [Desk]::StopEscWatch() } catch { } }
