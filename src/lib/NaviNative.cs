using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class WinInfo {
  public long Handle;
  public string Title = "";
  public string ClassName = "";
  public int Pid;
  public string ProcessName = "";
  public int X;
  public int Y;
  public int Width;
  public int Height;
  public bool Minimized;
  public bool Foreground;
  public long Owner;
  public string OwnerTitle = "";
}

public static class NaviInput {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern short VkKeyScan(char ch);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

  [StructLayout(LayoutKind.Explicit, Size = 40)]
  public struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; }

  public static void Init() { SetProcessDPIAware(); }
  public static int VX { get { return GetSystemMetrics(76); } }
  public static int VY { get { return GetSystemMetrics(77); } }
  public static int VW { get { return GetSystemMetrics(78); } }
  public static int VH { get { return GetSystemMetrics(79); } }

  static string SafeTitle(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    StringBuilder sb = new StringBuilder(1024);
    GetWindowText(h, sb, sb.Capacity);
    return sb.ToString().Trim();
  }

  static string SafeClass(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    StringBuilder sb = new StringBuilder(256);
    GetClassName(h, sb, sb.Capacity);
    return sb.ToString();
  }

  public static List<WinInfo> ListWindows(bool includeShell) {
    List<WinInfo> list = new List<WinInfo>();
    IntPtr fg = GetForegroundWindow();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      try {
        if (!IsWindowVisible(h)) return true;
        string title = SafeTitle(h);
        if (title.Length == 0) return true;
        string cls = SafeClass(h);
        uint pid = 0;
        GetWindowThreadProcessId(h, out pid);
        string pn = "";
        try { pn = Process.GetProcessById((int)pid).ProcessName; } catch {}
        if (!includeShell) {
          if (pn == "Navi") return true;
          if (cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") return true;
          if (cls == "Progman" && title == "Program Manager") return true;
          if (cls == "WorkerW") return true;
        }
        WinInfo w = new WinInfo();
        w.Handle = h.ToInt64();
        w.Title = title;
        w.ClassName = cls;
        w.Pid = (int)pid;
        w.ProcessName = pn;
        RECT r;
        if (GetWindowRect(h, out r)) {
          w.X = r.Left; w.Y = r.Top; w.Width = r.Right - r.Left; w.Height = r.Bottom - r.Top;
        }
        w.Minimized = IsIconic(h);
        w.Foreground = (h == fg);
        IntPtr owner = GetWindow(h, 4);
        if (owner != IntPtr.Zero) {
          w.Owner = owner.ToInt64();
          w.OwnerTitle = SafeTitle(owner);
        }
        list.Add(w);
      } catch {}
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static WinInfo FindWindowById(long hwnd) {
    foreach (WinInfo w in ListWindows(true)) {
      if (w.Handle == hwnd) return w;
    }
    return null;
  }

  public static WinInfo FindOwnedDialog(long hwnd) {
    if (hwnd == 0) return null;
    foreach (WinInfo w in ListWindows(false)) {
      if (w.Owner == hwnd) return w;
    }
    return null;
  }

  public static WinInfo ForegroundWindowInfo() {
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return null;
    long id = fg.ToInt64();
    foreach (WinInfo w in ListWindows(false)) {
      if (w.Handle == id) return w;
    }
    return null;
  }

  public static WinInfo LaunchAndWait(string target, int timeoutMs) {
    HashSet<long> before = new HashSet<long>();
    foreach (WinInfo w in ListWindows(false)) before.Add(w.Handle);
    ProcessStartInfo psi = new ProcessStartInfo(target);
    psi.UseShellExecute = true;
    Process.Start(psi);
    Stopwatch sw = Stopwatch.StartNew();
    while (sw.ElapsedMilliseconds < timeoutMs) {
      Thread.Sleep(160);
      foreach (WinInfo w in ListWindows(false)) {
        if (!before.Contains(w.Handle) && w.Title.Length > 0) return w;
      }
    }
    return null;
  }

  public static void RestoreWindow(long hwnd) {
    IntPtr h = new IntPtr(hwnd);
    if (hwnd != 0 && IsWindow(h) && IsIconic(h)) ShowWindow(h, 9);
  }

  public static bool ValidWindow(long hwnd) {
    return hwnd != 0 && IsWindow(new IntPtr(hwnd));
  }

  // 从当前光标位置平滑移动到目标：短程快速缓出曲线，最后一步精确定位；兼顾连续感与操作速度。
  static bool MoveCursorSmooth(int x, int y, int durationMs) {
    POINT cur;
    if (!GetCursorPos(out cur)) return SetCursorPos(x, y);
    int dx = x - cur.X;
    int dy = y - cur.Y;
    double dist = Math.Sqrt((double)dx * dx + (double)dy * dy);
    if (dist < 2.0) return SetCursorPos(x, y);
    int dur = durationMs;
    if (dur <= 0) dur = (int)Math.Round(34.0 + Math.Min(dist, 1600.0) * 0.045);
    if (dur < 34) dur = 34;
    if (dur > 110) dur = 110;
    int steps = (int)Math.Round(dur / 9.0);
    if (steps < 5) steps = 5;
    if (steps > 12) steps = 12;
    Stopwatch sw = Stopwatch.StartNew();
    for (int i = 1; i <= steps; i++) {
      double t = (double)i / steps;
      double remain = 1.0 - t;
      double ease = 1.0 - remain * remain * remain;
      int nx = cur.X + (int)Math.Round(dx * ease);
      int ny = cur.Y + (int)Math.Round(dy * ease);
      SetCursorPos(nx, ny);
      if (i < steps) {
        int targetMs = (int)Math.Round(dur * t);
        int wait = targetMs - (int)sw.ElapsedMilliseconds;
        if (wait > 0) Thread.Sleep(wait);
      }
    }
    return SetCursorPos(x, y);
  }

  static void MoveAcross(int x1, int y1, int x2, int y2, int durationMs) {
    int steps = (int)Math.Round(durationMs / 14.0);
    if (steps < 10) steps = 10;
    if (steps > 90) steps = 90;
    Stopwatch sw = Stopwatch.StartNew();
    for (int i = 1; i <= steps; i++) {
      double t = (double)i / steps;
      double ease = t * t * (3.0 - 2.0 * t);
      int x = x1 + (int)Math.Round((x2 - x1) * ease);
      int y = y1 + (int)Math.Round((y2 - y1) * ease);
      SetCursorPos(x, y);
      if (i < steps) {
        int targetMs = (int)Math.Round(durationMs * t);
        int wait = targetMs - (int)sw.ElapsedMilliseconds;
        if (wait > 0) Thread.Sleep(wait);
      }
    }
    SetCursorPos(x2, y2);
  }

  public static string Click(int x, int y, string button, int clicks) {
    if (!MoveCursorSmooth(x, y, 0)) return "set_cursor_failed";
    Thread.Sleep(27);
    uint down = 0x0002, up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    else if (button == "middle") { down = 0x0020; up = 0x0040; }
    if (clicks < 1) clicks = 1;
    if (clicks > 3) clicks = 3;
    for (int i = 0; i < clicks; i++) {
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      Thread.Sleep(18);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
      if (i + 1 < clicks) Thread.Sleep(55);
    }
    return "";
  }

  public static string Move(int x, int y) {
    return MoveCursorSmooth(x, y, 0) ? "" : "set_cursor_failed";
  }

  public static string Drag(int x1, int y1, int x2, int y2, int durationMs) {
    if (!MoveCursorSmooth(x1, y1, 0)) return "set_cursor_failed";
    Thread.Sleep(30);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(45);
    if (durationMs < 150) durationMs = 150;
    if (durationMs > 3000) durationMs = 3000;
    MoveAcross(x1, y1, x2, y2, durationMs);
    Thread.Sleep(45);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(20);
    return "";
  }

  public static string Scroll(int x, int y, int delta) {
    if (!MoveCursorSmooth(x, y, 0)) return "set_cursor_failed";
    Thread.Sleep(16);
    int remaining = delta;
    int guard = 0;
    while (remaining != 0 && guard < 60) {
      int step = remaining > 0 ? Math.Min(140, remaining) : Math.Max(-140, remaining);
      mouse_event(0x0800, 0, 0, step, UIntPtr.Zero);
      remaining -= step;
      guard++;
      Thread.Sleep(15);
    }
    return "";
  }

  static void Send(INPUT[] arr) {
    if (arr == null || arr.Length == 0) return;
    SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
  }

  static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
    INPUT inp = new INPUT();
    inp.type = 1;
    inp.ki.wVk = vk; inp.ki.wScan = scan; inp.ki.dwFlags = flags; inp.ki.time = 0; inp.ki.dwExtraInfo = IntPtr.Zero;
    return inp;
  }

  public static string TypeText(string text) {
    const uint UNICODE = 0x0004, KEYUP = 0x0002;
    if (text == null) text = "";
    int i = 0;
    while (i < text.Length) {
      List<INPUT> batch = new List<INPUT>();
      int chars = 0;
      while (i < text.Length && chars < 24) {
        char c = text[i];
        if (c == '\r') {
          i++;
          if (i < text.Length && text[i] == '\n') i++;
          continue;
        }
        if (c == '\n') {
          batch.Add(KeyInput(0x0D, 0, 0)); batch.Add(KeyInput(0x0D, 0, KEYUP)); i++; chars++; continue;
        }
        if (c == '\t') {
          batch.Add(KeyInput(0x09, 0, 0)); batch.Add(KeyInput(0x09, 0, KEYUP)); i++; chars++; continue;
        }
        batch.Add(KeyInput(0, c, UNICODE));
        batch.Add(KeyInput(0, c, UNICODE | KEYUP));
        i++; chars++;
      }
      Send(batch.ToArray());
      Thread.Sleep(14);
    }
    return "";
  }

  static ushort VkFor(string raw) {
    string s = raw.Trim().ToUpperInvariant();
    switch (s) {
      case "CTRL": case "CONTROL": return 0x11;
      case "ALT": case "MENU": return 0x12;
      case "SHIFT": return 0x10;
      case "WIN": case "WINDOWS": case "META": case "LWIN": return 0x5B;
      case "ENTER": case "RETURN": return 0x0D;
      case "TAB": return 0x09;
      case "ESC": case "ESCAPE": return 0x1B;
      case "SPACE": return 0x20;
      case "BACKSPACE": case "BACK": case "BS": return 0x08;
      case "DELETE": case "DEL": return 0x2E;
      case "INSERT": case "INS": return 0x2D;
      case "UP": return 0x26; case "DOWN": return 0x28; case "LEFT": return 0x25; case "RIGHT": return 0x27;
      case "HOME": return 0x24; case "END": return 0x23; case "PAGEUP": case "PGUP": return 0x21; case "PAGEDOWN": case "PGDN": return 0x22;
      case "CAPSLOCK": return 0x14; case "PRINTSCREEN": case "PRTSC": return 0x2C;
    }
    if (s.Length >= 2 && s[0] == 'F') {
      int n;
      if (int.TryParse(s.Substring(1), out n) && n >= 1 && n <= 24) return (ushort)(0x70 + n - 1);
    }
    if (s.Length == 1) {
      short v = VkKeyScan(s[0]);
      if (v != -1) return (ushort)(v & 0xFF);
    }
    return 0;
  }

  public static string PressCombo(string keys) {
    if (keys == null) keys = "";
    string[] parts = keys.Split('+');
    List<ushort> vks = new List<ushort>();
    foreach (string p in parts) {
      if (p.Trim().Length == 0) return "empty_key";
      ushort vk = VkFor(p);
      if (vk == 0) return "unknown_key:" + p;
      vks.Add(vk);
    }
    List<INPUT> down = new List<INPUT>();
    List<INPUT> up = new List<INPUT>();
    foreach (ushort vk in vks) { down.Add(KeyInput(vk, 0, 0)); up.Insert(0, KeyInput(vk, 0, 0x0002)); }
    Send(down.ToArray());
    Thread.Sleep(20);
    Send(up.ToArray());
    return "";
  }

  public static void FocusWindow(IntPtr h) {
    if (h == IntPtr.Zero) return;
    if (IsIconic(h)) ShowWindow(h, 9);
    uint pid;
    uint targetThread = GetWindowThreadProcessId(h, out pid);
    uint curThread = GetCurrentThreadId();
    IntPtr fg = GetForegroundWindow();
    uint fgPid;
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
    if (fgThread != 0) AttachThreadInput(curThread, fgThread, true);
    if (targetThread != 0) AttachThreadInput(curThread, targetThread, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (targetThread != 0) AttachThreadInput(curThread, targetThread, false);
    if (fgThread != 0) AttachThreadInput(curThread, fgThread, false);
  }

  public static long ForegroundHandle() {
    IntPtr h = GetForegroundWindow();
    return h == IntPtr.Zero ? 0 : h.ToInt64();
  }

  public static string ForegroundTitle() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return "";
    return SafeTitle(h);
  }

  public static int ForegroundPid() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return 0;
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    return (int)pid;
  }
}
