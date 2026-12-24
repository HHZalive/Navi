using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("卸载 Navi")]
[assembly: AssemblyDescription("卸载 Navi 并清理本机配置、API Key、对话记录、屏幕缓存与开机自启")]
[assembly: AssemblyProduct("Navi")]
[assembly: AssemblyCompany("Navi")]
[assembly: AssemblyVersion("1.0.1.0")]
[assembly: AssemblyFileVersion("1.0.1.0")]

namespace NaviUninstaller
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool silent = HasArg(args, "--silent") || HasArg(args, "/S");
            string sandbox = GetArg(args, "--sandbox");
            bool testMode = !string.IsNullOrEmpty(sandbox);
            string baseDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

            string roamingDir;
            string localRoot;
            string desktopDir;
            string commonDesktopDir;
            string programsDir;
            string tempAutomation;

            if (testMode)
            {
                // 隔离测试模式：所有目标都映射到 sandbox 目录，不碰真实用户配置、注册表与进程。
                string root = Path.GetFullPath(sandbox);
                roamingDir = Path.Combine(Path.Combine(root, "Roaming"), "Navi");
                localRoot = Path.Combine(Path.Combine(root, "Local"), "Navi");
                desktopDir = Path.Combine(root, "Desktop");
                commonDesktopDir = Path.Combine(root, "PublicDesktop");
                programsDir = Path.Combine(root, "Programs");
                tempAutomation = Path.Combine(Path.Combine(root, "Temp"), "NaviAutomation");
            }
            else
            {
                roamingDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Navi");
                localRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Navi");
                desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                commonDesktopDir = Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory);
                programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                tempAutomation = Path.Combine(Path.GetTempPath(), "NaviAutomation");
            }

            if (!silent)
            {
                string msg = "确定要卸载 Navi 并清除所有本机数据吗？\r\n\r\n将执行：\r\n" +
                    "• 结束正在运行的 Navi\r\n" +
                    "• 删除应用数据（加密 API Key、对话记录、屏幕截图与缓存）\r\n" +
                    "• 删除开机自启项和桌面快捷方式\r\n" +
                    "• 删除已安装副本以及本目录中的 Navi 程序文件\r\n\r\n此操作不可撤销。";
                DialogResult answer = MessageBox.Show(msg, "卸载 Navi", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
                if (answer != DialogResult.Yes) return 0;
            }

            List<string> errors = new List<string>();

            if (!testMode)
            {
                StopNavi(errors);
                RemoveStartupEntries(errors);
            }

            bool runningFromLocal = IsSameOrInside(baseDir, localRoot);
            DeleteDirWithRetry(localRoot, errors, "安装目录", testMode ? false : runningFromLocal);
            DeleteDirWithRetry(roamingDir, errors, "用户数据目录", false);
            DeleteDirWithRetry(tempAutomation, errors, "临时目录", false);

            RemoveShortcuts(desktopDir, commonDesktopDir, programsDir, errors);

            if (!testMode)
            {
                ScheduleSelfCleanup(baseDir, errors);
            }

            if (!silent)
            {
                if (errors.Count == 0)
                {
                    MessageBox.Show("Navi 已卸载完成。\r\n\r\n本机 API Key、对话记录、屏幕截图缓存、开机自启项和程序文件均已清除。", "卸载 Navi", MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                else
                {
                    MessageBox.Show("卸载完成，但以下项目未能完全清除：\r\n\r\n" + string.Join("\r\n", errors.ToArray()) +
                        "\r\n\r\n请先确认 Navi 已退出，然后重新运行 Uninstall.exe。", "卸载 Navi", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }

            return errors.Count > 0 ? 1 : 0;
        }

        static bool IsSameOrInside(string path, string root)
        {
            if (string.IsNullOrEmpty(path) || string.IsNullOrEmpty(root)) return false;
            string p = Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string r = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (string.Equals(p, r, StringComparison.OrdinalIgnoreCase)) return true;
            return p.StartsWith(r + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
        }

        static void StopNavi(List<string> errors)
        {
            DateTime deadline = DateTime.UtcNow.AddSeconds(8);
            while (DateTime.UtcNow < deadline)
            {
                Process[] procs;
                try { procs = Process.GetProcessesByName("Navi"); }
                catch { procs = new Process[0]; }
                if (procs.Length == 0) return;
                foreach (Process p in procs)
                {
                    try { if (!p.HasExited) p.Kill(); } catch { }
                    try { p.Dispose(); } catch { }
                }
                Thread.Sleep(250);
            }
            try
            {
                if (Process.GetProcessesByName("Navi").Length > 0)
                {
                    errors.Add("仍有 Navi 进程未能结束，请先从托盘退出 Navi 后重新运行卸载器");
                }
            }
            catch { }
        }

        static bool DeleteDirWithRetry(string path, List<string> errors, string label, bool deferError)
        {
            if (string.IsNullOrEmpty(path) || !Directory.Exists(path)) return true;
            for (int i = 0; i < 12; i++)
            {
                try
                {
                    Directory.Delete(path, true);
                    return true;
                }
                catch
                {
                    Thread.Sleep(250);
                }
            }
            if (!Directory.Exists(path)) return true;
            if (!deferError) errors.Add(label + " 未完全删除：" + path);
            return false;
        }

        static void DeleteFileWithRetry(string path, List<string> errors, string label)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) return;
            for (int i = 0; i < 6; i++)
            {
                try
                {
                    File.SetAttributes(path, FileAttributes.Normal);
                    File.Delete(path);
                    return;
                }
                catch
                {
                    Thread.Sleep(150);
                }
            }
            if (File.Exists(path)) errors.Add(label + " 未删除：" + path);
        }

        static void RemoveShortcuts(string desktopDir, string commonDesktopDir, string programsDir, List<string> errors)
        {
            DeleteFileWithRetry(Path.Combine(desktopDir, "Navi.lnk"), errors, "桌面快捷方式");
            if (!string.IsNullOrEmpty(commonDesktopDir))
            {
                DeleteFileWithRetry(Path.Combine(commonDesktopDir, "Navi.lnk"), errors, "公共桌面快捷方式");
            }
            if (!string.IsNullOrEmpty(programsDir))
            {
                DeleteFileWithRetry(Path.Combine(programsDir, "Navi.lnk"), errors, "开始菜单快捷方式");
                DeleteFileWithRetry(Path.Combine(Path.Combine(programsDir, "Navi"), "Navi.lnk"), errors, "开始菜单快捷方式");
                try
                {
                    string dir = Path.Combine(programsDir, "Navi");
                    if (Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length == 0) Directory.Delete(dir, false);
                }
                catch { }
            }
        }

        static void RemoveStartupEntries(List<string> errors)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                {
                    if (key != null)
                    {
                        string[] names = key.GetValueNames();
                        foreach (string name in names)
                        {
                            bool nameMatch = name.Equals("com.navi.assistant", StringComparison.OrdinalIgnoreCase)
                                || name.Equals("Navi", StringComparison.OrdinalIgnoreCase)
                                || name.Equals("navi-assistant", StringComparison.OrdinalIgnoreCase);
                            string val = string.Empty;
                            try { val = Convert.ToString(key.GetValue(name)) ?? string.Empty; } catch { }
                            bool valMatch = val.IndexOf("Navi.exe", StringComparison.OrdinalIgnoreCase) >= 0
                                && val.IndexOf("--autostart", StringComparison.OrdinalIgnoreCase) >= 0;
                            if (nameMatch || valMatch)
                            {
                                try { key.DeleteValue(name, false); }
                                catch (Exception ex) { errors.Add("开机自启项 " + name + " 未删除：" + ex.Message); }
                            }
                        }
                    }
                }
                using (RegistryKey approved = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run", true))
                {
                    if (approved != null)
                    {
                        foreach (string name in new string[] { "com.navi.assistant", "Navi" })
                        {
                            try { approved.DeleteValue(name, false); } catch { }
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                errors.Add("清理开机自启项失败：" + ex.Message);
            }
        }

        static bool IsDedicatedBaseDir(string baseDir)
        {
            string name = Path.GetFileName(baseDir);
            if (string.IsNullOrEmpty(name)) return false;
            return Regex.IsMatch(name, @"^Navi([\s._-].*)?$", RegexOptions.IgnoreCase);
        }

        static void ScheduleSelfCleanup(string baseDir, List<string> errors)
        {
            List<string> commands = new List<string>();
            if (IsDedicatedBaseDir(baseDir))
            {
                // 仅当本目录本身就是 Navi 的安装/解压目录时才整目录删除，避免误删“下载”等公共目录。
                commands.Add("rmdir /s /q \"" + baseDir + "\"");
            }
            else
            {
                string appDir = Path.Combine(baseDir, "Navi-win32-x64");
                if (Directory.Exists(appDir)) commands.Add("rmdir /s /q \"" + appDir + "\"");
                string launcher = Path.Combine(baseDir, "Navi.exe");
                if (File.Exists(launcher)) commands.Add("del /f /q \"" + launcher + "\"");
                string self = Path.Combine(baseDir, "Uninstall.exe");
                if (File.Exists(self)) commands.Add("del /f /q \"" + self + "\"");
            }
            if (commands.Count == 0) return;
            try
            {
                string cmd = "/c ping 127.0.0.1 -n 3 >nul & " + string.Join(" & ", commands.ToArray());
                ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", cmd);
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                psi.WorkingDirectory = Path.GetTempPath();
                Process.Start(psi);
            }
            catch (Exception ex)
            {
                errors.Add("无法安排删除程序文件，请手动删除本目录：" + ex.Message);
            }
        }

        static bool HasArg(string[] args, string target)
        {
            foreach (string a in args)
            {
                if (string.Equals(a, target, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        static string GetArg(string[] args, string name)
        {
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            }
            return string.Empty;
        }
    }
}