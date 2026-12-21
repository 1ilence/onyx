using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

namespace Onyx
{
    static class Native
    {
        public const int WM_NCLBUTTONDOWN = 0xA1;
        public const int WM_NCCALCSIZE = 0x83;
        public const int HTCAPTION = 2;

        [DllImport("user32.dll")] public static extern bool ReleaseCapture();
        [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref Margins margins);

        [StructLayout(LayoutKind.Sequential)]
        public struct Margins { public int Left, Right, Top, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        public struct Rect { public int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        public struct NcCalcSizeParams
        {
            public Rect Rgrc0, Rgrc1, Rgrc2;
            public IntPtr LpPos;
        }

        /// <summary>Esquinas redondeadas, modo oscuro y sombra de DWM (Windows 11; en Windows 10 se ignora).</summary>
        public static void StyleWindow(IntPtr hwnd)
        {
            try
            {
                int dark = 1;
                DwmSetWindowAttribute(hwnd, 20, ref dark, sizeof(int));      // DWMWA_USE_IMMERSIVE_DARK_MODE
                int round = 2;
                DwmSetWindowAttribute(hwnd, 33, ref round, sizeof(int));     // DWMWA_WINDOW_CORNER_PREFERENCE = ROUND
                int border = unchecked((int)0xFFFFFFFE);
                DwmSetWindowAttribute(hwnd, 34, ref border, sizeof(int));    // DWMWA_BORDER_COLOR = NONE
                var m = new Margins { Left = 0, Right = 0, Top = 1, Bottom = 0 };
                DwmExtendFrameIntoClientArea(hwnd, ref m);                   // sombra nativa
            }
            catch { }
        }

        public static void BeginResize(IntPtr hwnd, string edge)
        {
            int ht;
            switch (edge)
            {
                case "l": ht = 10; break;
                case "r": ht = 11; break;
                case "t": ht = 12; break;
                case "tl": ht = 13; break;
                case "tr": ht = 14; break;
                case "b": ht = 15; break;
                case "bl": ht = 16; break;
                case "br": ht = 17; break;
                default: return;
            }
            ReleaseCapture();
            SendMessage(hwnd, WM_NCLBUTTONDOWN, (IntPtr)ht, IntPtr.Zero);
        }

        public static void BeginDrag(IntPtr hwnd)
        {
            ReleaseCapture();
            SendMessage(hwnd, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
        }

        public static void BringExistingToFront(string title)
        {
            foreach (var p in Process.GetProcessesByName("Onyx"))
            {
                if (p.Id == Process.GetCurrentProcess().Id || p.MainWindowHandle == IntPtr.Zero) continue;
                ShowWindow(p.MainWindowHandle, 9); // SW_RESTORE
                SetForegroundWindow(p.MainWindowHandle);
            }
        }
    }

    static class SelfInstall
    {
        /// <summary>Copia el launcher a %LOCALAPPDATA%\Onyx\App y crea accesos directos.</summary>
        public static void InstallFrom(string sourceDir)
        {
            CopyDirectory(sourceDir, Paths.AppDir);
            CreateShortcuts();
            Log.Info("Self-installed to " + Paths.AppDir);
        }

        public static void CopyDirectory(string src, string dst)
        {
            Directory.CreateDirectory(dst);
            foreach (var dir in Directory.GetDirectories(src, "*", SearchOption.AllDirectories))
                Directory.CreateDirectory(dir.Replace(src, dst));
            foreach (var file in Directory.GetFiles(src, "*", SearchOption.AllDirectories))
                File.Copy(file, file.Replace(src, dst), true);
        }

        public static void CreateShortcuts()
        {
            try
            {
                var desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                var programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                CreateShortcut(Path.Combine(desktop, "Onyx.lnk"));
                CreateShortcut(Path.Combine(programs, "Onyx.lnk"));
            }
            catch (Exception e)
            {
                Log.Error("Shortcuts: " + e.Message);
            }
        }

        static void CreateShortcut(string lnkPath)
        {
            var shellType = Type.GetTypeFromProgID("WScript.Shell");
            dynamic shell = Activator.CreateInstance(shellType);
            dynamic lnk = shell.CreateShortcut(lnkPath);
            lnk.TargetPath = Paths.AppExe;
            lnk.WorkingDirectory = Paths.AppDir;
            lnk.IconLocation = Paths.AppExe + ",0";
            lnk.Description = "Onyx";
            lnk.Save();
            Marshal.FinalReleaseComObject(lnk);
            Marshal.FinalReleaseComObject(shell);
        }
    }
}
