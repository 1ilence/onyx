using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Threading;
using System.Windows.Forms;

namespace Onyx
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12 | (SecurityProtocolType)12288 /* Tls13 */;
            Paths.EnsureDataDirs();
            Log.Info($"Onyx {AppInfo.Version} start args=[{string.Join(" ", args)}] dir={AppInfo.ExeDir}");

            bool portable = args.Contains("--portable", StringComparer.OrdinalIgnoreCase);

            // Primera ejecucion desde el ZIP descargado: se instala en %LOCALAPPDATA%\Onyx\App,
            // crea accesos directos y se relanza desde ahi. Asi las auto-actualizaciones siempre
            // reemplazan la misma carpeta.
            if (!portable && !Paths.IsRunningFromAppDir())
            {
                try
                {
                    SelfInstall.InstallFrom(AppInfo.ExeDir);
                    Process.Start(new ProcessStartInfo(Paths.AppExe, string.Join(" ", args.Select(Quote)))
                    { WorkingDirectory = Paths.AppDir, UseShellExecute = false });
                    return;
                }
                catch (Exception e)
                {
                    Log.Error("Self install failed, running in place: " + e);
                }
            }

            using (var mutex = new Mutex(true, "Onyx.Launcher.SingleInstance.1lence", out bool first))
            {
                if (!first)
                {
                    Native.BringExistingToFront("Onyx");
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(args));
            }
        }

        static string Quote(string a) => a.Contains(" ") ? "\"" + a + "\"" : a;
    }

    static class AppInfo
    {
        public static string Version
        {
            get
            {
                var v = typeof(Program).Assembly.GetName().Version;
                return $"{v.Major}.{v.Minor}.{v.Build}";
            }
        }

        public static string ExeDir => Path.GetDirectoryName(Application.ExecutablePath);
        public const string CatalogUrl = "https://raw.githubusercontent.com/1ilence/onyx-library/main/catalog.json";
    }

    static class Paths
    {
        public static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Onyx");
        public static readonly string AppDir = Path.Combine(Root, "App");
        public static readonly string AppExe = Path.Combine(AppDir, "Onyx.exe");
        public static readonly string GamesDir = Path.Combine(Root, "Games");
        public static readonly string DownloadsDir = Path.Combine(Root, "Downloads");
        public static readonly string WebDataDir = Path.Combine(Root, "WebView2");
        public static readonly string StateFile = Path.Combine(Root, "installed.json");
        public static readonly string CatalogCache = Path.Combine(Root, "catalog.cache.json");
        public static readonly string LogFile = Path.Combine(Root, "onyx.log");

        public static void EnsureDataDirs()
        {
            foreach (var d in new[] { Root, GamesDir, DownloadsDir, WebDataDir })
                Directory.CreateDirectory(d);
        }

        public static bool IsRunningFromAppDir() =>
            string.Equals(Path.GetFullPath(AppInfo.ExeDir).TrimEnd('\\'), Path.GetFullPath(AppDir).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);

        public static string GameDir(string id) => Path.Combine(GamesDir, id);
    }

    static class Log
    {
        static readonly object Gate = new object();

        public static void Info(string msg) => Write("INFO", msg);
        public static void Error(string msg) => Write("ERROR", msg);

        static void Write(string level, string msg)
        {
            try
            {
                lock (Gate)
                {
                    if (File.Exists(Paths.LogFile) && new FileInfo(Paths.LogFile).Length > 2_000_000)
                        File.Delete(Paths.LogFile);
                    File.AppendAllText(Paths.LogFile, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} [{level}] {msg}{Environment.NewLine}");
                }
            }
            catch { }
        }
    }
}
