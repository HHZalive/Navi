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
  public static int SelfPid = 0;
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
  [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr value);
  [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int awareness);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetLastActivePopup(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT pt);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern short VkKeyScan(char ch);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr tokenHandle, int tokenInformationClass, IntPtr tokenInformation, int tokenInformationLength, out int returnLength);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

  [StructLayout(LayoutKind.Explicit, Size = 40)]
  public struct INPUT {
    [FieldOffset(0)] public uint type;
    [FieldOffset(8)] public MOUSEINPUT mi;
    [FieldOffset(8)] public KEYBDINPUT ki;
  }

  static bool DpiIsPerMonitor() {
    try {
      IntPtr ctx = GetThreadDpiAwarenessContext();
      if (ctx == IntPtr.Zero) return false;
      return GetAwarenessFromDpiAwarenessContext(ctx) >= 2;
    } catch { return false; }
  }

  public static bool Init() {
    try {
      if (DpiIsPerMonitor()) return true;
      if (SetProcessDpiAwarenessContext(new IntPtr(-4)) && DpiIsPerMonitor()) return true;
    } catch (EntryPointNotFoundException) {
    } catch (DllNotFoundException) {
    } catch (Exception) { }
    if (DpiIsPerMonitor()) return true;
    try {
      int hr = SetProcessDpiAwareness(2);
      if ((hr == 0 || hr == unchecked((int)0x80070005)) && DpiIsPerMonitor()) return true;
    } catch (EntryPointNotFoundException) {
    } catch (DllNotFoundException) {
    } catch (Exception) { }
    if (DpiIsPerMonitor()) return true;
    try { SetProcessDPIAware(); } catch { }
    return DpiIsPerMonitor();
  }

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

  static bool IsOwnProcess(int pid, string pn) {
    if (pid > 0 && SelfPid > 0 && pid == SelfPid) return true;
    return string.Equals(pn, "Navi", StringComparison.OrdinalIgnoreCase);
  }

  // Raw window info for an explicit handle: does NOT require a non-empty title and does NOT hide own windows.
  static WinInfo BuildWindowInfo(IntPtr h) {
    if (h == IntPtr.Zero || !IsWindow(h) || !IsWindowVisible(h)) return null;
    string title = SafeTitle(h);
    string cls = SafeClass(h);
    uint pid = 0;
    GetWindowThreadProcessId(h, out pid);
    string pn = "";
    try { pn = Process.GetProcessById((int)pid).ProcessName; } catch {}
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
    w.Foreground = (h == GetForegroundWindow());
    IntPtr owner = GetWindow(h, 4);
    if (owner != IntPtr.Zero) {
      w.Owner = owner.ToInt64();
      w.OwnerTitle = SafeTitle(owner);
    }
    return w;
  }

  public static WinInfo GetWindowInfo(long hwnd) {
    if (hwnd <= 0) return null;
    return BuildWindowInfo(new IntPtr(hwnd));
  }

  public static List<WinInfo> ListWindows(bool includeShell) {
    List<WinInfo> list = new List<WinInfo>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      try {
        WinInfo w = BuildWindowInfo(h);
        if (w == null) return true;
        // 对外窗口列表仍只展示有标题窗口；显式 hwnd / 前台 / 遮挡判定走 GetWindowInfo。
        if (w.Title.Length == 0) return true;
        if (!includeShell) {
          if (IsOwnProcess(w.Pid, w.ProcessName)) return true;
          if (w.ClassName == "Shell_TrayWnd" || w.ClassName == "Shell_SecondaryTrayWnd") return true;
          if (w.ClassName == "Progman" && w.Title == "Program Manager") return true;
          if (w.ClassName == "WorkerW") return true;
        }
        list.Add(w);
      } catch {}
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static WinInfo FindWindowById(long hwnd) {
    return GetWindowInfo(hwnd);
  }

  public static WinInfo FindOwnedDialog(long hwnd) {
    if (hwnd == 0) return null;
    IntPtr owner = new IntPtr(hwnd);
    if (!IsWindow(owner)) return null;
    IntPtr lastPopup = IntPtr.Zero;
    try { lastPopup = GetLastActivePopup(owner); } catch {}
    if (lastPopup != IntPtr.Zero && lastPopup != owner) {
      WinInfo pop = FindWindowById(lastPopup.ToInt64());
      if (pop != null && pop.Owner == hwnd && pop.Title.Length > 0 && IsWindowEnabled(lastPopup)) return pop;
    }
    // 只有 owner 被禁用时才说明存在模态 owned 对话框；非模态浮窗/工具窗不顶替目标窗口。
    if (IsWindowEnabled(owner)) return null;
    WinInfo fallback = null;
    foreach (WinInfo w in ListWindows(false)) {
      if (w.Owner != hwnd) continue;
      if (w.Title.Length == 0) continue;
      IntPtr wh = new IntPtr(w.Handle);
      if (!IsWindowVisible(wh) || !IsWindowEnabled(wh)) continue;
      if (w.Foreground) return w;
      if (fallback == null) fallback = w;
    }
    return fallback;
  }

  public static WinInfo ForegroundWindowInfo() {
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return null;
    WinInfo w = BuildWindowInfo(fg);
    if (w == null) return null;
    if (IsOwnProcess(w.Pid, w.ProcessName)) return null;
    return w;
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

  public static int WindowPid(long hwnd) {
    if (hwnd == 0) return 0;
    uint pid = 0;
    GetWindowThreadProcessId(new IntPtr(hwnd), out pid);
    return (int)pid;
  }

  public static long WindowRootAtPoint(int x, int y) {
    POINT pt = new POINT();
    pt.X = x; pt.Y = y;
    IntPtr h = WindowFromPoint(pt);
    if (h == IntPtr.Zero) return 0;
    IntPtr root = GetAncestor(h, 2);
    if (root != IntPtr.Zero) h = root;
    return h.ToInt64();
  }

  public static int[] OpaqueBounds(byte[] bgra, int stride, int width, int height) {
    int minX = width, minY = height, maxX = -1, maxY = -1;
    if (bgra == null || width <= 0 || height <= 0 || stride < width * 4) {
      return new int[] { -1, -1, -1, -1 };
    }
    int limit = Math.Min(height, bgra.Length / stride);
    for (int y = 0; y < limit; y++) {
      int row = y * stride;
      for (int x = 0; x < width; x++) {
        if (bgra[row + x * 4 + 3] >= 16) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0 || maxY < 0) return new int[] { -1, -1, -1, -1 };
    return new int[] { minX, minY, maxX, maxY };
  }

  static bool CursorAt(int x, int y) {
    POINT p;
    if (!GetCursorPos(out p)) return false;
    return Math.Abs(p.X - x) <= 1 && Math.Abs(p.Y - y) <= 1;
  }

  // 从当前光标位置平滑移动到目标：短程快速缓出曲线，最后一步精确定位；兼顾连续感与操作速度。
  static bool MoveCursorSmooth(int x, int y, int durationMs) {
    POINT cur;
    if (!GetCursorPos(out cur)) return SetCursorPos(x, y) && CursorAt(x, y);
    int dx = x - cur.X;
    int dy = y - cur.Y;
    double dist = Math.Sqrt((double)dx * dx + (double)dy * dy);
    if (dist < 2.0) return SetCursorPos(x, y) && CursorAt(x, y);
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
    return SetCursorPos(x, y) && CursorAt(x, y);
  }

  static bool MoveAcross(int x1, int y1, int x2, int y2, int durationMs) {
    int steps = (int)Math.Round(durationMs / 14.0);
    if (steps < 10) steps = 10;
    if (steps > 90) steps = 90;
    Stopwatch sw = Stopwatch.StartNew();
    bool ok = true;
    for (int i = 1; i <= steps; i++) {
      double t = (double)i / steps;
      double ease = t * t * (3.0 - 2.0 * t);
      int x = x1 + (int)Math.Round((x2 - x1) * ease);
      int y = y1 + (int)Math.Round((y2 - y1) * ease);
      if (!SetCursorPos(x, y)) ok = false;
      if (i < steps) {
        int targetMs = (int)Math.Round(durationMs * t);
        int wait = targetMs - (int)sw.ElapsedMilliseconds;
        if (wait > 0) Thread.Sleep(wait);
      }
    }
    bool endOk = SetCursorPos(x2, y2) && CursorAt(x2, y2);
    return ok && endOk;
  }

  static INPUT MouseInput(uint flags, int data) {
    INPUT inp = new INPUT();
    inp.type = 0;
    inp.mi.dx = 0; inp.mi.dy = 0; inp.mi.mouseData = unchecked((uint)data);
    inp.mi.dwFlags = flags; inp.mi.time = 0; inp.mi.dwExtraInfo = IntPtr.Zero;
    return inp;
  }

  static bool Send(INPUT[] arr) {
    if (arr == null || arr.Length == 0) return true;
    uint sent = SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
    return sent == (uint)arr.Length;
  }

  static bool SendOne(INPUT inp) {
    return Send(new INPUT[] { inp });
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
      if (!SendOne(MouseInput(down, 0))) {
        SendOne(MouseInput(up, 0));
        return "input_blocked";
      }
      Thread.Sleep(18);
      if (!SendOne(MouseInput(up, 0))) return "input_blocked";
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
    bool downOk = SendOne(MouseInput(0x0002, 0));
    try {
      if (!downOk) return "input_blocked";
      Thread.Sleep(45);
      if (durationMs < 150) durationMs = 150;
      if (durationMs > 3000) durationMs = 3000;
      bool moved = MoveAcross(x1, y1, x2, y2, durationMs);
      if (!moved) return "set_cursor_failed";
      Thread.Sleep(45);
      return "";
    } finally {
      if (downOk) {
        SendOne(MouseInput(0x0004, 0));
        Thread.Sleep(20);
      }
    }
  }

  public static string Scroll(int x, int y, int delta) {
    if (!MoveCursorSmooth(x, y, 0)) return "set_cursor_failed";
    Thread.Sleep(16);
    int remaining = delta;
    int guard = 0;
    while (remaining != 0 && guard < 60) {
      int step = remaining > 0 ? Math.Min(140, remaining) : Math.Max(-140, remaining);
      if (!SendOne(MouseInput(0x0800, step))) return "input_blocked";
      remaining -= step;
      guard++;
      Thread.Sleep(15);
    }
    return "";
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
      if (!Send(batch.ToArray())) return "input_blocked";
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
    if (!Send(down.ToArray())) { Send(up.ToArray()); return "input_blocked"; }
    Thread.Sleep(20);
    if (!Send(up.ToArray())) return "input_blocked";
    return "";
  }

  public static bool FocusWindow(IntPtr h) {
    if (h == IntPtr.Zero) return false;
    if (IsIconic(h)) ShowWindow(h, 9);
    uint pid;
    uint targetThread = GetWindowThreadProcessId(h, out pid);
    uint curThread = GetCurrentThreadId();
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return true;
    uint fgPid;
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
    if (fgThread != 0) AttachThreadInput(curThread, fgThread, true);
    if (targetThread != 0) AttachThreadInput(curThread, targetThread, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (targetThread != 0) AttachThreadInput(curThread, targetThread, false);
    if (fgThread != 0) AttachThreadInput(curThread, fgThread, false);
    return GetForegroundWindow() == h;
  }

  static bool IsProcessElevated(IntPtr processHandle) {
    IntPtr token = IntPtr.Zero;
    if (!OpenProcessToken(processHandle, 0x0008, out token)) return false;
    try {
      int size = 0;
      GetTokenInformation(token, 20, IntPtr.Zero, 0, out size);
      if (size <= 0) return false;
      IntPtr buf = Marshal.AllocHGlobal(size);
      try {
        if (!GetTokenInformation(token, 20, buf, size, out size)) return false;
        return Marshal.ReadInt32(buf) != 0;
      } finally {
        Marshal.FreeHGlobal(buf);
      }
    } finally {
      CloseHandle(token);
    }
  }

  public static bool NeedsElevation(long hwnd) {
    try {
      IntPtr h = new IntPtr(hwnd);
      if (hwnd == 0 || !IsWindow(h)) return false;
      int pid = WindowPid(hwnd);
      if (pid <= 0) return false;
      bool selfElevated = IsProcessElevated(Process.GetCurrentProcess().Handle);
      if (selfElevated) return false;
      Process p;
      try { p = Process.GetProcessById(pid); } catch { return false; }
      IntPtr ph;
      try { ph = p.Handle; } catch { return true; }
      return IsProcessElevated(ph);
    } catch { return false; }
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