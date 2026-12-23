using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace JimiLauncher
{
    static class Program
    {
        internal const string AppName = "Jimi";
        internal const string PipeName = "Jimi-Tray-v1";
        internal const string IpcPrefix = "__DA_IPC__";
        internal static readonly object LogLock = new object();
        internal static readonly object WriteLock = new object();
        internal static string LogPath = Environment.GetEnvironmentVariable("DESKTOP_ASSISTANT_LAUNCHER_LOG");

        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string exePath = Process.GetCurrentProcess().MainModule.FileName;
            int il = IntegrityLevel.GetCurrent();
            bool forceLocal = Array.IndexOf(args, "--local") >= 0;
            Log("start exe=" + exePath + " il=" + il);

            string installed = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), AppName, AppName + ".exe");
            if (!forceLocal && !SamePath(exePath, installed) && File.Exists(installed))
            {
                // 项目目录可能带低完整性标签，低权限进程无法把图标注册到托盘；
                // 统一转交给已安装到 LocalAppData 的普通完整性副本运行。
                Log("redirect to installed=" + installed + " viaExplorer=" + (il < 0x2000));
                try
                {
                    if (il < 0x2000)
                    {
                        Process.Start(new ProcessStartInfo("explorer.exe", "\"" + installed + "\"") { UseShellExecute = true });
                    }
                    else
                    {
                        Process.Start(new ProcessStartInfo(installed) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(installed) });
                    }
                    return;
                }
                catch (Exception ex)
                {
                    Log("redirect failed: " + ex.Message);
                }
            }

            // 已有实例在运行时，不再创建第二个托盘图标，只把主窗口唤出来。
            try
            {
                using (var probe = new NamedPipeClientStream(".", PipeName, PipeDirection.InOut, PipeOptions.Asynchronous))
                {
                    probe.Connect(220);
                    WriteLine(probe, "show");
                    Log("existing instance detected, sent show");
                    return;
                }
            }
            catch { /* 没有正在运行的实例，继续正常启动 */ }

            Application.Run(new TrayContext(exePath, args));
        }

        internal static bool SamePath(string a, string b)
        {
            try { return string.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase); }
            catch { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
        }

        internal static void WriteLine(Stream stream, string line)
        {
            lock (WriteLock)
            {
                byte[] data = Encoding.UTF8.GetBytes(line + "\n");
                stream.Write(data, 0, data.Length);
                stream.Flush();
            }
        }

        internal static void Log(string message)
        {
            if (string.IsNullOrEmpty(LogPath)) return;
            try
            {
                lock (LogLock)
                {
                    File.AppendAllText(LogPath, DateTime.Now.ToString("HH:mm:ss.fff") + " " + message + "\r\n", new UTF8Encoding(false));
                }
            }
            catch { /* 诊断日志失败不影响主流程 */ }
        }
    }

    static class IntegrityLevel
    {
        [DllImport("kernel32.dll")]
        static extern IntPtr GetCurrentProcess();
        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int len, out int ret);
        [DllImport("advapi32.dll")]
        static extern IntPtr GetSidSubAuthority(IntPtr sid, uint idx);
        [DllImport("advapi32.dll")]
        static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

        public static int GetCurrent()
        {
            try
            {
                IntPtr token;
                if (!OpenProcessToken(GetCurrentProcess(), 8, out token)) return -1;
                int need = 0;
                GetTokenInformation(token, 25, IntPtr.Zero, 0, out need);
                if (need <= 0) return -1;
                IntPtr buf = Marshal.AllocHGlobal(need);
                try
                {
                    int ret;
                    if (!GetTokenInformation(token, 25, buf, need, out ret)) return -1;
                    IntPtr sid = Marshal.ReadIntPtr(buf);
                    byte count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
                    if (count == 0) return -1;
                    return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
                }
                finally { Marshal.FreeHGlobal(buf); }
            }
            catch { return -1; }
        }
    }

    class TrayContext : ApplicationContext
    {
        readonly string exePath;
        readonly string[] args;
        readonly string appDir;
        readonly NotifyIcon notifyIcon = new NotifyIcon();
        readonly ContextMenuStrip menu = new ContextMenuStrip();
        readonly ToolStripMenuItem showHideItem = new ToolStripMenuItem("隐藏 " + Program.AppName);
        readonly System.Windows.Forms.Timer uiTimer = new System.Windows.Forms.Timer();
        readonly System.Windows.Forms.Timer connectTimer = new System.Windows.Forms.Timer();

        readonly Queue<string> incoming = new Queue<string>();
        readonly object queueLock = new object();

        Process child;
        NamedPipeClientStream pipe;
        Thread readThread;
        volatile bool pipeConnected;
        volatile bool pipeClosed;
        bool trayReady;
        bool hintShown;
        bool visible = true;
        DateTime startedAt = DateTime.UtcNow;
        int ticks;

        public TrayContext(string exePath, string[] args)
        {
            this.exePath = exePath;
            this.args = args;
            this.appDir = ResolveAppDir(exePath, args);
            Program.Log("tray context exeDir=" + Path.GetDirectoryName(exePath) + " appDir=" + appDir);

            showHideItem.Click += delegate { SendCommand(visible ? "hide" : "show"); };
            var newItem = new ToolStripMenuItem("新建对话");
            newItem.Click += delegate { SendCommand("new"); };
            var settingsItem = new ToolStripMenuItem("设置…");
            settingsItem.Click += delegate { SendCommand("settings"); };
            var hotkeyItem = new ToolStripMenuItem("全局快捷键  Ctrl+Alt+J / Ctrl+Alt+Space");
            hotkeyItem.Enabled = false;
            var quitItem = new ToolStripMenuItem("退出 " + Program.AppName);
            quitItem.Click += delegate { QuitFromMenu(); };
            menu.Items.Add(showHideItem);
            menu.Items.Add(newItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(settingsItem);
            menu.Items.Add(hotkeyItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(quitItem);
            menu.Opening += delegate { showHideItem.Text = (visible ? "隐藏 " : "显示 ") + Program.AppName; };

            // 等消息泵启动后再注册托盘图标，避免 Shell_NotifyIcon 在部分环境里静默失败。
            uiTimer.Interval = 100;
            uiTimer.Tick += OnUiTick;
            uiTimer.Start();

            StartChild();
        }

        string ResolveAppDir(string exePath, string[] cliArgs)
        {
            for (int i = 0; i < cliArgs.Length - 1; i++)
            {
                if (cliArgs[i] == "--app-dir") return Path.GetFullPath(cliArgs[i + 1]);
            }
            string baseDir = Path.GetDirectoryName(exePath);
            string primary = Path.Combine(baseDir, Program.AppName + "-win32-x64");
            if (Directory.Exists(primary)) return primary;
            string legacy = Path.Combine(baseDir, "DesktopAssistant-win32-x64");
            if (Directory.Exists(legacy)) return legacy;
            return primary;
        }

        void StartChild()
        {
            string childExe = Path.Combine(appDir, Program.AppName + ".exe");
            if (!File.Exists(childExe))
            {
                Program.Log("child exe missing: " + childExe);
                MessageBox.Show("找不到 " + childExe + "，请重新运行安装包或打包脚本。", Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                ExitThread();
                return;
            }
            try
            {
                var psi = new ProcessStartInfo(childExe)
                {
                    UseShellExecute = false,
                    WorkingDirectory = appDir,
                    Arguments = "--no-sandbox --launcher-tray",
                };
                child = Process.Start(psi);
                Program.Log("child started pid=" + (child != null ? child.Id : 0));
            }
            catch (Exception ex)
            {
                Program.Log("child start failed: " + ex.Message);
                MessageBox.Show("无法启动 " + Program.AppName + "：" + ex.Message, Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                ExitThread();
                return;
            }

            connectTimer.Interval = 350;
            connectTimer.Tick += delegate { TryConnectPipe(); };
            connectTimer.Start();
        }

        void EnsureTray()
        {
            if (trayReady) return;
            trayReady = true;
            // 托盘统一由 Electron 主进程的 Tray API 创建和重建；启动器不再注册第二个 WinForms NotifyIcon，
            // 避免外部 NotifyIcon 未显示时看起来“没有托盘图标”，或出现两个 Jimi 图标。
            Program.Log("tray handled by Electron main");
        }

        Icon LoadTrayIcon()
        {
            string[] candidates = new string[]
            {
                Path.Combine(appDir, "resources", "assets", "tray.ico"),
                Path.Combine(appDir, "resources", "assets", "icon.ico"),
                Path.Combine(Path.GetDirectoryName(exePath), "resources", "assets", "tray.ico"),
            };
            foreach (string path in candidates)
            {
                try { if (File.Exists(path)) return new Icon(path); } catch { }
            }
            try { return Icon.ExtractAssociatedIcon(exePath); } catch { }
            return SystemIcons.Application;
        }

        void OnUiTick(object sender, EventArgs e)
        {
            ticks++;
            if (!trayReady && ticks >= 2)
            {
                EnsureTray();
            }
            DrainIncoming();
            if (pipeClosed)
            {
                Program.Log("pipe closed; exiting tray host");
                ExitThread();
                return;
            }
            if (child != null && child.HasExited && !pipeConnected)
            {
                // 子进程可能因为已有实例而立刻退出；再试一次连接，仍失败就退出托盘宿主。
                if ((DateTime.UtcNow - startedAt).TotalSeconds > 2.5)
                {
                    Program.Log("child exited before pipe connect code=" + SafeExitCode());
                    ExitThread();
                    return;
                }
            }
            if (!pipeConnected && child != null && child.HasExited && (DateTime.UtcNow - startedAt).TotalSeconds > 8)
            {
                Program.Log("pipe connect timeout; exiting");
                ExitThread();
            }
        }

        int SafeExitCode()
        {
            try { return child != null && child.HasExited ? child.ExitCode : -1; } catch { return -1; }
        }

        void TryConnectPipe()
        {
            if (pipeConnected || pipeClosed) return;
            if (child != null && child.HasExited && (DateTime.UtcNow - startedAt).TotalSeconds > 2.5)
            {
                connectTimer.Stop();
                Program.Log("connect timer stopped (child exited)");
                return;
            }
            if ((DateTime.UtcNow - startedAt).TotalSeconds > 15)
            {
                connectTimer.Stop();
                Program.Log("connect timeout 15s");
                return;
            }
            try
            {
                var client = new NamedPipeClientStream(".", Program.PipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
                client.Connect(250);
                pipe = client;
                pipeConnected = true;
                pipeClosed = false;
                connectTimer.Stop();
                Program.Log("pipe connected");
                SendCommand("__hello__");
                readThread = new Thread(ReadLoop) { IsBackground = true, Name = "JimiPipeReader" };
                readThread.Start();
            }
            catch
            {
                // Electron 还没把命名管道准备好，下一次 timer 再试。
            }
        }

        void ReadLoop()
        {
            try
            {
                using (var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 4096, true))
                {
                    string line;
                    while ((line = reader.ReadLine()) != null)
                    {
                        lock (queueLock) { incoming.Enqueue(line); }
                    }
                }
            }
            catch (Exception ex)
            {
                Program.Log("pipe read ended: " + ex.Message);
            }
            pipeClosed = true;
        }

        void DrainIncoming()
        {
            List<string> lines = new List<string>();
            lock (queueLock)
            {
                while (incoming.Count > 0) lines.Add(incoming.Dequeue());
            }
            foreach (string line in lines) HandleLine(line);
        }

        void HandleLine(string line)
        {
            if (string.IsNullOrEmpty(line)) return;
            if (!line.StartsWith(Program.IpcPrefix)) { Program.Log("ignored line: " + line); return; }
            string json = line.Substring(Program.IpcPrefix.Length);
            string type = JsonField(json, "type");
            if (type == "state")
            {
                visible = json.IndexOf("\"visible\":true", StringComparison.Ordinal) >= 0;
                showHideItem.Text = (visible ? "隐藏 " : "显示 ") + Program.AppName;
                Program.Log("state visible=" + visible);
            }
            else if (type == "hint")
            {
                if (!hintShown)
                {
                    hintShown = true;
                    try
                    {
                        notifyIcon.BalloonTipTitle = Program.AppName + " 仍在后台运行";
                        notifyIcon.BalloonTipText = "点击托盘图标可重新打开；右键托盘图标可设置或退出。";
                        notifyIcon.BalloonTipIcon = ToolTipIcon.Info;
                        notifyIcon.ShowBalloonTip(3200);
                    }
                    catch { }
                }
                Program.Log("hint");
            }
            else if (type == "notify")
            {
                string title = JsonField(json, "title");
                string content = JsonField(json, "content");
                string status = JsonField(json, "status");
                try
                {
                    notifyIcon.BalloonTipTitle = string.IsNullOrEmpty(title) ? Program.AppName : title;
                    notifyIcon.BalloonTipText = content ?? "";
                    notifyIcon.BalloonTipIcon = status == "error" ? ToolTipIcon.Warning : ToolTipIcon.Info;
                    notifyIcon.ShowBalloonTip(4000);
                }
                catch { }
                Program.Log("notify title=" + title);
            }
        }

        void SendCommand(string command)
        {
            if (pipe == null || !pipeConnected) return;
            try
            {
                Program.WriteLine(pipe, command);
                Program.Log("send command: " + command);
            }
            catch (Exception ex)
            {
                Program.Log("send command failed: " + ex.Message);
            }
        }

        void QuitFromMenu()
        {
            Program.Log("menu quit");
            SendCommand("quit");
            var t = new System.Windows.Forms.Timer { Interval = 2500 };
            t.Tick += delegate
            {
                t.Stop();
                Program.Log("quit timeout; kill child");
                try { if (child != null && !child.HasExited) child.Kill(); } catch { }
                ExitThread();
            };
            t.Start();
        }

        protected override void ExitThreadCore()
        {
            Program.Log("exit thread core");
            try { connectTimer.Stop(); uiTimer.Stop(); } catch { }
            try { notifyIcon.Visible = false; notifyIcon.Dispose(); } catch { }
            try { if (pipe != null) pipe.Dispose(); } catch { }
            try { if (child != null && !child.HasExited) child.Kill(); } catch { }
            base.ExitThreadCore();
        }

        static string JsonField(string json, string key)
        {
            if (json == null) return "";
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"");
            if (!m.Success) return "";
            return UnescapeJson(m.Groups[1].Value);
        }

        static string UnescapeJson(string s)
        {
            if (s.IndexOf('\\') < 0) return s;
            var sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c != '\\' || i + 1 >= s.Length) { sb.Append(c); continue; }
                char n = s[++i];
                switch (n)
                {
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case '/': sb.Append('/'); break;
                    case 'u':
                        if (i + 4 < s.Length)
                        {
                            int code;
                            if (int.TryParse(s.Substring(i + 1, 4), System.Globalization.NumberStyles.HexNumber, null, out code))
                            {
                                sb.Append((char)code);
                                i += 4;
                            }
                        }
                        break;
                    default: sb.Append(n); break;
                }
            }
            return sb.ToString();
        }
    }
}
