using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Onyx
{
    class MainForm : Form
    {
        readonly string[] m_Args;
        readonly WebView2 m_Web;
        readonly Library m_Library = new Library();
        bool m_Ready;

        public MainForm(string[] args)
        {
            m_Args = args;
            Text = "Onyx";
            BackColor = Color.FromArgb(5, 5, 7);
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(1240, 760);
            MinimumSize = new Size(980, 620);
            FormBorderStyle = FormBorderStyle.Sizable; // el marco se elimina en WM_NCCALCSIZE (snap + resize + sombra nativos)
            try { Icon = new Icon(Path.Combine(AppInfo.ExeDir, "onyx.ico")); } catch { }

            m_Web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(5, 5, 7) };
            Controls.Add(m_Web);

            // --catalog <archivo>: solo junto con --portable (vista previa sin tocar los datos reales).
            int ci = Array.IndexOf(args, "--catalog");
            if (ci >= 0 && ci + 1 < args.Length)
            {
                if (Array.Exists(args, a => string.Equals(a, "--portable", StringComparison.OrdinalIgnoreCase)))
                {
                    m_Library.LocalCatalog = Path.GetFullPath(args[ci + 1]);
                    Text = "Onyx (vista previa)";
                    Log.Info("Preview catalog: " + m_Library.LocalCatalog);
                }
                else Log.Error("--catalog ignorado: requiere --portable");
            }

            m_Library.Notify += msg => Post(msg);
            Load += async (s, e) => await InitWebAsync();
            FormClosing += OnClosing;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            Native.StyleWindow(Handle);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Native.WM_NCCALCSIZE && m.WParam != IntPtr.Zero)
            {
                if (WindowState == FormWindowState.Maximized)
                {
                    // Al maximizar, Windows extiende la ventana por fuera del monitor el grosor del marco.
                    var p = Marshal.PtrToStructure<Native.NcCalcSizeParams>(m.LParam);
                    int fx = Native.GetSystemMetrics(32) + Native.GetSystemMetrics(92); // SM_CXFRAME + SM_CXPADDEDBORDER
                    int fy = Native.GetSystemMetrics(33) + Native.GetSystemMetrics(92);
                    p.Rgrc0.Left += fx; p.Rgrc0.Right -= fx; p.Rgrc0.Top += fy; p.Rgrc0.Bottom -= fy;
                    Marshal.StructureToPtr(p, m.LParam, false);
                }
                m.Result = IntPtr.Zero;
                return;
            }
            base.WndProc(ref m);
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (m_Ready) Post(new { type = "window", maximized = WindowState == FormWindowState.Maximized });
        }

        async Task InitWebAsync()
        {
            try
            {
                var env = await CoreWebView2Environment.CreateAsync(null, Paths.WebDataDir);
                await m_Web.EnsureCoreWebView2Async(env);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                var r = MessageBox.Show(this,
                    "Onyx necesita Microsoft Edge WebView2 Runtime (viene con Windows 11).\n\n¿Abrir la pagina de descarga?",
                    "Onyx", MessageBoxButtons.YesNo, MessageBoxIcon.Information);
                if (r == DialogResult.Yes)
                    Process.Start("https://go.microsoft.com/fwlink/p/?LinkId=2124703");
                Close();
                return;
            }

            var core = m_Web.CoreWebView2;
            var s = core.Settings;
            s.AreDefaultContextMenusEnabled = false;
            s.IsZoomControlEnabled = false;
            s.IsStatusBarEnabled = false;
            s.AreBrowserAcceleratorKeysEnabled = Debugger.IsAttached;
            s.AreDevToolsEnabled = Debugger.IsAttached || Array.IndexOf(m_Args, "--devtools") >= 0;

            core.SetVirtualHostNameToFolderMapping("onyx.app", Path.Combine(AppInfo.ExeDir, "web"), CoreWebView2HostResourceAccessKind.Allow);
            core.WebMessageReceived += OnWebMessage;
            core.NewWindowRequested += (o, e) => { e.Handled = true; OpenExternal(e.Uri); };
            core.NavigationStarting += (o, e) =>
            {
                if (!e.Uri.StartsWith("https://onyx.app/", StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                    OpenExternal(e.Uri);
                }
            };
            core.Navigate("https://onyx.app/index.html");

            // Herramienta de desarrollo: --screenshot <png> [segundos] captura la UI y cierra.
            int si = Array.IndexOf(m_Args, "--screenshot");
            if (si >= 0 && si + 1 < m_Args.Length)
            {
                int secs = si + 2 < m_Args.Length && int.TryParse(m_Args[si + 2], out var n) ? n : 4;
                await Task.Delay(secs * 1000);
                using (var fs = File.Create(m_Args[si + 1]))
                    await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fs);
                m_ForceClose = true;
                Close();
            }
        }

        static void OpenExternal(string uri)
        {
            if (uri != null && (uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase)))
                Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true });
        }

        void Post(object msg)
        {
            if (IsDisposed) return;
            if (InvokeRequired) { BeginInvoke(new Action(() => Post(msg))); return; }
            if (m_Web.CoreWebView2 == null) return;
            m_Web.CoreWebView2.PostWebMessageAsJson(Library.Serialize(msg));
        }

        async void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            Dictionary<string, object> msg;
            try { msg = Library.Parse(e.WebMessageAsJson); }
            catch { return; }

            string Str(string k) => msg.TryGetValue(k, out var v) && v != null ? v.ToString() : null;
            string cmd = Str("cmd");

            try
            {
                switch (cmd)
                {
                    case "ready":
                        m_Ready = true;
                        Post(new
                        {
                            type = "init",
                            version = AppInfo.Version,
                            args = m_Args,
                            maximized = WindowState == FormWindowState.Maximized,
                            preview = m_Library.Preview,
                            state = m_Library.Snapshot()
                        });
                        goto case "catalog";
                    case "catalog":
                        try
                        {
                            var json = await m_Library.FetchCatalogAsync();
                            Post(new { type = "catalog", json });
                        }
                        catch (Exception ex)
                        {
                            Post(new { type = "catalog-error", message = ex.Message });
                        }
                        break;
                    case "install":
                        await m_Library.InstallAsync(Str("id"), Str("version"), Str("url"), Str("sha256"), Str("exe"));
                        break;
                    case "cancel": m_Library.Cancel(Str("id")); break;
                    case "play": m_Library.Play(Str("id")); break;
                    case "uninstall": m_Library.Uninstall(Str("id")); break;
                    case "folder": m_Library.OpenFolder(Str("id")); break;
                    case "selfupdate":
                        if (m_Library.AnyRunningOrBusy())
                        {
                            Post(new { type = "error", id = "__onyx", message = "Cerra los juegos y espera las descargas antes de actualizar Onyx." });
                            break;
                        }
                        await m_Library.SelfUpdateAsync(Str("version"), Str("url"), Str("sha256"), () => BeginInvoke(new Action(() => { m_ForceClose = true; Close(); })));
                        break;
                    case "link": OpenExternal(Str("url")); break;
                    case "drag": Native.BeginDrag(Handle); break;
                    case "resize": if (WindowState != FormWindowState.Maximized) Native.BeginResize(Handle, Str("edge")); break;
                    case "minimize": WindowState = FormWindowState.Minimized; break;
                    case "maximize":
                        WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                        break;
                    case "close": Close(); break;
                    case "log": Log.Info("[ui] " + Str("message")); break;
                }
            }
            catch (Exception ex)
            {
                Log.Error($"cmd {cmd}: {ex}");
                Post(new { type = "error", id = Str("id"), message = ex.Message });
            }
        }

        bool m_ForceClose;

        void OnClosing(object sender, FormClosingEventArgs e)
        {
            if (m_ForceClose || !m_Library.AnyRunningOrBusy()) return;
            var r = MessageBox.Show(this, "Hay una descarga o un juego en curso. ¿Cerrar Onyx igual?", "Onyx",
                MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (r != DialogResult.Yes) e.Cancel = true;
        }
    }
}
