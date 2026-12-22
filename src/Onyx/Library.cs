using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Onyx
{
    /// <summary>Un juego instalado (persistido en installed.json).</summary>
    class InstalledGame
    {
        public string id { get; set; }
        public string version { get; set; }
        public string exe { get; set; }
        public string installedAt { get; set; }
        public long sizeOnDisk { get; set; }
    }

    /// <summary>
    /// Instalar / actualizar / jugar / desinstalar juegos y auto-actualizar el launcher.
    /// Todo lo que viene del catalogo se valida (id, sha256) antes de tocar el disco.
    /// </summary>
    class Library
    {
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        static readonly HttpClient Http = CreateHttp();

        readonly object m_Gate = new object();
        Dictionary<string, InstalledGame> m_Installed;
        // Versiones de prueba instaladas en esta PC (onyx.version.json). Solo en memoria: nunca van a installed.json.
        readonly Dictionary<string, Dictionary<string, object>> m_Test = new Dictionary<string, Dictionary<string, object>>();
        readonly Dictionary<string, Process> m_Running = new Dictionary<string, Process>();
        readonly HashSet<string> m_Busy = new HashSet<string>();
        readonly Dictionary<string, CancellationTokenSource> m_Cancels = new Dictionary<string, CancellationTokenSource>();

        public event Action<object> Notify;

        /// <summary>
        /// Vista previa (--portable --catalog archivo): lee un catalogo local y no toca los datos reales
        /// (no instala, no desinstala, no se auto-actualiza, no pisa catalog.cache.json).
        /// </summary>
        public string LocalCatalog { get; set; }
        public bool Preview => LocalCatalog != null;

        public Library()
        {
            m_Installed = LoadState();
            foreach (var g in m_Installed.Values)
            {
                var test = ReadTestVersion(g);
                if (test != null) m_Test[g.id] = test;
            }
        }

        static HttpClient CreateHttp()
        {
            var c = new HttpClient { Timeout = TimeSpan.FromMinutes(30) };
            c.DefaultRequestHeaders.UserAgent.ParseAdd("Onyx-Launcher/" + AppInfo.Version);
            return c;
        }

        // ---------------- Estado ----------------

        static Dictionary<string, InstalledGame> LoadState()
        {
            try
            {
                if (File.Exists(Paths.StateFile))
                {
                    var list = Json.Deserialize<List<InstalledGame>>(File.ReadAllText(Paths.StateFile));
                    var d = new Dictionary<string, InstalledGame>();
                    foreach (var g in list)
                        if (g?.id != null && Directory.Exists(Paths.GameDir(g.id)))
                            d[g.id] = g;
                    return d;
                }
            }
            catch (Exception e) { Log.Error("LoadState: " + e.Message); }
            return new Dictionary<string, InstalledGame>();
        }

        const string TestVersionFile = "onyx.version.json";
        const long TestVersionMaxBytes = 64 * 1024;
        static readonly string[] TestVersionFields = { "version", "released", "stage", "news", "fixes", "breaksOnline", "notes" };

        /// <summary>
        /// Datos de una version de prueba (los deja tools\Install-Test.ps1 en la carpeta del juego), con los mismos
        /// campos que una entrada del changelog. Null si no hay archivo o no sirve; la interfaz valida cada campo.
        /// </summary>
        static Dictionary<string, object> ReadTestVersion(InstalledGame g)
        {
            try
            {
                if (!IsValidId(g.id)) return null;
                var file = new FileInfo(Path.Combine(Paths.GameDir(g.id), TestVersionFile));
                if (!file.Exists || file.Length >= TestVersionMaxBytes) return null;
                var data = Json.DeserializeObject(File.ReadAllText(file.FullName, Encoding.UTF8)) as Dictionary<string, object>;
                if (data == null || !data.TryGetValue("version", out var v) || !(v is string version) || version != g.version)
                    return null;
                var test = new Dictionary<string, object>();
                foreach (var k in TestVersionFields)
                    if (data.TryGetValue(k, out var value)) test[k] = value;
                return test;
            }
            catch (Exception e)
            {
                Log.Error($"{TestVersionFile} de {g.id}: {e.Message}");
                return null;
            }
        }

        void SaveState()
        {
            lock (m_Gate)
            {
                var tmp = Paths.StateFile + ".tmp";
                File.WriteAllText(tmp, Json.Serialize(new List<InstalledGame>(m_Installed.Values)));
                if (File.Exists(Paths.StateFile)) File.Delete(Paths.StateFile);
                File.Move(tmp, Paths.StateFile);
            }
        }

        public object Snapshot()
        {
            lock (m_Gate)
            {
                var installed = new Dictionary<string, object>();
                foreach (var g in m_Installed.Values)
                {
                    m_Test.TryGetValue(g.id, out var test);
                    installed[g.id] = new { g.version, g.exe, g.installedAt, g.sizeOnDisk, test };
                }
                return new
                {
                    installed,
                    running = new List<string>(m_Running.Keys),
                    busy = new List<string>(m_Busy)
                };
            }
        }

        void PushState() => Notify?.Invoke(new { type = "state", state = Snapshot() });

        // ---------------- Catalogo ----------------

        public async Task<string> FetchCatalogAsync()
        {
            if (Preview)
            {
                var local = File.ReadAllText(LocalCatalog, Encoding.UTF8);
                Json.DeserializeObject(local); // valida que sea JSON
                return local;
            }
            try
            {
                var url = AppInfo.CatalogUrl + "?t=" + DateTime.UtcNow.Ticks;
                var json = await Http.GetStringAsync(url).ConfigureAwait(false);
                Json.DeserializeObject(json); // valida que sea JSON
                File.WriteAllText(Paths.CatalogCache, json);
                return json;
            }
            catch (Exception e)
            {
                Log.Error("Catalog fetch failed: " + e.Message);
                if (File.Exists(Paths.CatalogCache))
                    return File.ReadAllText(Paths.CatalogCache);
                throw;
            }
        }

        // ---------------- Instalar / actualizar ----------------

        public static bool IsValidId(string id)
        {
            if (string.IsNullOrEmpty(id) || id.Length > 64) return false;
            foreach (char c in id)
                if (!(char.IsLetterOrDigit(c) || c == '-' || c == '_')) return false;
            return true;
        }

        static bool IsValidExe(string exe) =>
            !string.IsNullOrEmpty(exe) && exe.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 &&
            exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase);

        static bool IsTrustedUrl(string url) =>
            url != null && (url.StartsWith("https://github.com/1ilence/", StringComparison.OrdinalIgnoreCase));

        public async Task InstallAsync(string id, string version, string url, string sha256, string exe)
        {
            if (Preview) { Error(id, "Vista previa: no se instalan juegos con un catalogo de prueba."); return; }
            if (!IsValidId(id) || !IsValidExe(exe) || !IsTrustedUrl(url) || string.IsNullOrEmpty(sha256))
            {
                Error(id, "Entrada de catalogo invalida.");
                return;
            }
            lock (m_Gate)
            {
                if (m_Busy.Contains(id)) return;
                if (m_Running.ContainsKey(id)) { Error(id, "Cerra el juego antes de actualizarlo."); return; }
                m_Busy.Add(id);
            }
            var cts = new CancellationTokenSource();
            lock (m_Gate) m_Cancels[id] = cts;
            PushState();

            string zipPath = Path.Combine(Paths.DownloadsDir, $"{id}-{version}.zip");
            string stage = Paths.GameDir(id) + ".new";
            string old = Paths.GameDir(id) + ".old";
            try
            {
                Log.Info($"Install {id} {version} from {url}");
                await DownloadAsync(id, url, zipPath, cts.Token).ConfigureAwait(false);

                Progress(id, "verify", 1, 1);
                var hash = await Task.Run(() => Sha256File(zipPath)).ConfigureAwait(false);
                if (!string.Equals(hash, sha256, StringComparison.OrdinalIgnoreCase))
                    throw new Exception("La descarga esta corrupta (hash distinto). Proba de nuevo.");

                Progress(id, "extract", 0, 1);
                await Task.Run(() =>
                {
                    if (Directory.Exists(stage)) Directory.Delete(stage, true);
                    ExtractSafe(zipPath, stage);
                    if (!File.Exists(Path.Combine(stage, exe)))
                        throw new Exception($"El paquete no contiene {exe}.");

                    string dir = Paths.GameDir(id);
                    if (Directory.Exists(old)) Directory.Delete(old, true);
                    if (Directory.Exists(dir)) Directory.Move(dir, old);
                    Directory.Move(stage, dir);
                    if (Directory.Exists(old)) Directory.Delete(old, true);
                    File.Delete(zipPath);
                }).ConfigureAwait(false);

                lock (m_Gate)
                {
                    m_Test.Remove(id); // la carpeta se reemplazo entera: ya no es una version de prueba
                    m_Installed[id] = new InstalledGame
                    {
                        id = id,
                        version = version,
                        exe = exe,
                        installedAt = DateTime.UtcNow.ToString("o"),
                        sizeOnDisk = DirSize(Paths.GameDir(id))
                    };
                }
                SaveState();
                Log.Info($"Installed {id} {version}");
                Notify?.Invoke(new { type = "installed", id, version });
            }
            catch (OperationCanceledException)
            {
                Log.Info($"Install {id} cancelled");
                Notify?.Invoke(new { type = "cancelled", id });
            }
            catch (Exception e)
            {
                Log.Error($"Install {id} failed: {e}");
                Error(id, e.Message);
            }
            finally
            {
                TryDelete(zipPath);
                try { if (Directory.Exists(stage)) Directory.Delete(stage, true); } catch { }
                lock (m_Gate) { m_Busy.Remove(id); m_Cancels.Remove(id); }
                PushState();
            }
        }

        public void Cancel(string id)
        {
            lock (m_Gate)
                if (m_Cancels.TryGetValue(id ?? "", out var cts)) cts.Cancel();
        }

        async Task DownloadAsync(string id, string url, string dest, CancellationToken ct)
        {
            using (var resp = await Http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
            {
                resp.EnsureSuccessStatusCode();
                long total = resp.Content.Headers.ContentLength ?? -1;
                using (var src = await resp.Content.ReadAsStreamAsync().ConfigureAwait(false))
                using (var dst = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16, true))
                {
                    var buf = new byte[1 << 16];
                    long received = 0;
                    var sw = Stopwatch.StartNew();
                    long lastTick = 0;
                    int n;
                    while ((n = await src.ReadAsync(buf, 0, buf.Length, ct).ConfigureAwait(false)) > 0)
                    {
                        await dst.WriteAsync(buf, 0, n, ct).ConfigureAwait(false);
                        received += n;
                        if (sw.ElapsedMilliseconds - lastTick > 120)
                        {
                            lastTick = sw.ElapsedMilliseconds;
                            double speed = received / Math.Max(0.001, sw.Elapsed.TotalSeconds);
                            Progress(id, "download", received, total, speed);
                        }
                    }
                    Progress(id, "download", received, total);
                }
            }
        }

        static void ExtractSafe(string zip, string destDir)
        {
            var root = Path.GetFullPath(destDir) + Path.DirectorySeparatorChar;
            using (var archive = ZipFile.OpenRead(zip))
            {
                foreach (var entry in archive.Entries)
                {
                    var target = Path.GetFullPath(Path.Combine(destDir, entry.FullName.Replace('/', Path.DirectorySeparatorChar)));
                    if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                        throw new Exception("Paquete invalido.");
                    if (entry.FullName.EndsWith("/") || entry.FullName.EndsWith("\\"))
                    {
                        Directory.CreateDirectory(target);
                        continue;
                    }
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    entry.ExtractToFile(target, true);
                }
            }
        }

        // ---------------- Jugar / desinstalar ----------------

        public void Play(string id)
        {
            InstalledGame g;
            lock (m_Gate)
            {
                if (!m_Installed.TryGetValue(id ?? "", out g)) { Error(id, "El juego no esta instalado."); return; }
                if (m_Running.ContainsKey(id)) return;
                if (m_Busy.Contains(id)) return;
            }
            var exePath = Path.Combine(Paths.GameDir(id), g.exe);
            if (!File.Exists(exePath)) { Error(id, "No se encontro el ejecutable. Reinstala el juego."); return; }

            try
            {
                var p = new Process
                {
                    StartInfo = new ProcessStartInfo(exePath) { WorkingDirectory = Paths.GameDir(id), UseShellExecute = false },
                    EnableRaisingEvents = true
                };
                p.Exited += (s, e) =>
                {
                    lock (m_Gate) m_Running.Remove(id);
                    Log.Info($"{id} exited");
                    PushState();
                };
                p.Start();
                lock (m_Gate) m_Running[id] = p;
                Log.Info($"Play {id} pid={p.Id}");
                PushState();
            }
            catch (Exception e)
            {
                Error(id, "No se pudo abrir el juego: " + e.Message);
            }
        }

        public void Uninstall(string id)
        {
            if (Preview) { Error(id, "Vista previa: no se desinstalan juegos con un catalogo de prueba."); return; }
            lock (m_Gate)
            {
                if (!m_Installed.ContainsKey(id ?? "")) return;
                if (m_Running.ContainsKey(id)) { Error(id, "Cerra el juego antes de desinstalarlo."); return; }
                if (m_Busy.Contains(id)) return;
                m_Installed.Remove(id);
                m_Test.Remove(id);
            }
            try
            {
                if (Directory.Exists(Paths.GameDir(id))) Directory.Delete(Paths.GameDir(id), true);
            }
            catch (Exception e) { Log.Error("Uninstall: " + e.Message); }
            SaveState();
            Log.Info($"Uninstalled {id}");
            Notify?.Invoke(new { type = "uninstalled", id });
            PushState();
        }

        public void OpenFolder(string id)
        {
            var dir = Paths.GameDir(id ?? "");
            if (IsValidId(id) && Directory.Exists(dir))
                Process.Start("explorer.exe", "\"" + dir + "\"");
        }

        public bool AnyRunningOrBusy()
        {
            lock (m_Gate) return m_Running.Count > 0 || m_Busy.Count > 0;
        }

        // ---------------- Auto-actualizacion del launcher ----------------

        public async Task SelfUpdateAsync(string version, string url, string sha256, Action exitApp)
        {
            const string id = "__onyx";
            if (Preview) { Error(id, "Vista previa: Onyx no se actualiza con un catalogo de prueba."); return; }
            if (!IsTrustedUrl(url) || string.IsNullOrEmpty(sha256)) { Error(id, "Actualizacion invalida."); return; }
            string zip = Path.Combine(Paths.DownloadsDir, $"Onyx-{version}.zip");
            string stage = Path.Combine(Paths.Root, "App.new");
            try
            {
                Log.Info($"Self update to {version}");
                await DownloadAsync(id, url, zip, CancellationToken.None).ConfigureAwait(false);
                if (!string.Equals(Sha256File(zip), sha256, StringComparison.OrdinalIgnoreCase))
                    throw new Exception("La descarga esta corrupta (hash distinto).");
                if (Directory.Exists(stage)) Directory.Delete(stage, true);
                ExtractSafe(zip, stage);
                if (!File.Exists(Path.Combine(stage, "Onyx.exe"))) throw new Exception("Paquete del launcher invalido.");
                File.Delete(zip);

                string target = Paths.IsRunningFromAppDir() ? Paths.AppDir : AppInfo.ExeDir;
                string script = Path.Combine(Paths.Root, "update.cmd");
                int pid = Process.GetCurrentProcess().Id;
                var sb = new StringBuilder();
                sb.AppendLine("@echo off");
                sb.AppendLine(":wait");
                sb.AppendLine($"tasklist /FI \"PID eq {pid}\" | find \"{pid}\" >nul && (timeout /t 1 /nobreak >nul & goto wait)");
                sb.AppendLine($"robocopy \"{stage}\" \"{target}\" /E /R:5 /W:1 /NFL /NDL /NJH /NJS >nul");
                sb.AppendLine($"rmdir /s /q \"{stage}\"");
                sb.AppendLine($"start \"\" \"{Path.Combine(target, "Onyx.exe")}\" --updated");
                sb.AppendLine("del \"%~f0\"");
                File.WriteAllText(script, sb.ToString(), Encoding.ASCII);

                Process.Start(new ProcessStartInfo("cmd.exe", $"/c \"{script}\"")
                { CreateNoWindow = true, UseShellExecute = false, WindowStyle = ProcessWindowStyle.Hidden });
                exitApp();
            }
            catch (Exception e)
            {
                Log.Error("Self update failed: " + e);
                Error(id, e.Message);
                TryDelete(zip);
            }
        }

        // ---------------- Utilidades ----------------

        void Progress(string id, string phase, long received, long total, double speed = 0) =>
            Notify?.Invoke(new { type = "progress", id, phase, received, total, speed });

        void Error(string id, string message) => Notify?.Invoke(new { type = "error", id, message });

        public static string Sha256File(string path)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(path))
            {
                var h = sha.ComputeHash(fs);
                var sb = new StringBuilder(h.Length * 2);
                foreach (var b in h) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        static long DirSize(string dir)
        {
            long s = 0;
            try { foreach (var f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)) s += new FileInfo(f).Length; }
            catch { }
            return s;
        }

        static void TryDelete(string f)
        {
            try { if (File.Exists(f)) File.Delete(f); } catch { }
        }

        public static string Serialize(object o) => Json.Serialize(o);
        public static Dictionary<string, object> Parse(string json) => Json.Deserialize<Dictionary<string, object>>(json);
    }
}
