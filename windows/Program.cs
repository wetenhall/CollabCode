using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace CollabCode
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset,
                @"Local\CollabCode.Desktop.Activate", out bool first))
            {
                if (args.Length == 1 && Regex.IsMatch(args[0], @"\Acollabcode://join/#[-A-Za-z0-9_]{60,7900}\z"))
                {
                    var home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".collabcode");
                    Directory.CreateDirectory(home);
                    File.WriteAllText(Path.Combine(home, "pending-invite"), args[0]);
                }
                if (!first) { activate.Set(); return; }
                using (var window = new Desktop(activate)) Application.Run(window);
            }
        }
    }

    internal sealed class Desktop : Form
    {
        private const string Page = "http://127.0.0.1:47831/desktop";
        private readonly WebView2 view = new WebView2();
        private readonly System.Windows.Forms.Timer activation = new System.Windows.Forms.Timer { Interval = 250 };
        private Process service;
        private bool closing, edited;
        private readonly string root = AppDomain.CurrentDomain.BaseDirectory;

        internal Desktop(EventWaitHandle activate)
        {
            Text = "Opening CollabCode…";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor = Color.FromArgb(24, 25, 32);
            ClientSize = new Size(1340, 815);
            MinimumSize = new Size(760, 540);
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            view.Dock = DockStyle.Fill;
            view.DefaultBackgroundColor = BackColor;
            Controls.Add(view);
            activation.Tick += (_, __) => {
                if (!activate.WaitOne(0)) return;
                if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                Activate();
                view.Focus();
            };
            activation.Start();
            Shown += Open;
        }

        private async void Open(object sender, EventArgs args)
        {
            try
            {
                var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "CollabCode", "WebView2");
                var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                if (closing) return;
                await view.EnsureCoreWebView2Async(environment);
                if (closing) return;
                var web = view.CoreWebView2;
                web.Settings.AreHostObjectsAllowed = false;
                web.Settings.AreDevToolsEnabled = false;
                web.Settings.IsStatusBarEnabled = false;
                web.Settings.AreBrowserAcceleratorKeysEnabled = false;
                web.Settings.IsZoomControlEnabled = false;
                web.Settings.IsGeneralAutofillEnabled = false;
                web.Settings.IsPasswordAutosaveEnabled = false;
                web.NavigationStarting += (_, e) => {
                    if (e.Uri.Split('#')[0] != Page) e.Cancel = true;
                };
                web.FrameNavigationStarting += (_, e) => e.Cancel = true;
                web.NewWindowRequested += (_, e) => {
                    e.Handled = true;
                    if (e.IsUserInitiated && Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri)
                        && uri.Scheme == Uri.UriSchemeHttps && !uri.IsLoopback && uri.UserInfo.Length == 0)
                        OpenSite(uri.AbsoluteUri);
                };
                web.WebMessageReceived += (_, e) => {
                    if (e.Source.Split('#')[0] != Page) return;
                    if (e.WebMessageAsJson == "\"edited\"") edited = true;
                    if (e.WebMessageAsJson == "\"saved\"") edited = false;
                    if (e.WebMessageAsJson == "\"ready\"") Text = "CollabCode";
                };
                web.NavigationCompleted += (_, e) => {
                    if (!closing && !e.IsSuccess && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                        Fail("The project window could not load. Close other copies and reopen CollabCode.");
                };
                web.ProcessFailed += (_, e) => {
                    if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                        e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                        Fail("The project window stopped unexpectedly. Reopen CollabCode.");
                };

                // Keep the private launch key in a pipe. Never expose it in a URL passed
                // to the shell, a process command line, a log or a crash dialog.
                var start = new ProcessStartInfo(Path.Combine(root, "node.exe"), "server.cjs --desktop") {
                    WorkingDirectory = root, CreateNoWindow = true, UseShellExecute = false,
                    RedirectStandardInput = true, RedirectStandardOutput = true,
                    RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8
                };
                service = new Process { StartInfo = start, SynchronizingObject = this };
                service.Start();
                service.BeginErrorReadLine();
                service.Exited += (_, __) => {
                    if (closing) return;
                    if (service.ExitCode == 42) { Close(); return; }
                    Fail(service.ExitCode == 48
                        ? "Another app is using port 47831. Close any older CollabCode console and try again."
                        : "The local project service stopped. Check that your home folder is writable and reopen CollabCode.");
                };
                service.EnableRaisingEvents = true;
                var read = service.StandardOutput.ReadLineAsync();
                if (await Task.WhenAny(read, Task.Delay(25000)) != read)
                    throw new TimeoutException();
                if (closing) return;
                var line = await read;
                if (line == null) return; // The exit handler reports the error.
                const string prefix = "CollabCode • " + Page + "#";
                if (!line.StartsWith(prefix, StringComparison.Ordinal) ||
                    !Regex.IsMatch(line.Substring(prefix.Length), @"\A[a-zA-Z0-9_-]{43}\z"))
                    throw new InvalidDataException();
                web.Navigate(line.Substring("CollabCode • ".Length));
            }
            catch (WebView2RuntimeNotFoundException)
            {
                if (!closing && MessageBox.Show(this, "CollabCode needs the Microsoft Edge WebView2 Runtime. Open Microsoft's download page?",
                    "WebView2 required", MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                    OpenSite("https://developer.microsoft.com/microsoft-edge/webview2/");
                if (!closing) Close();
            }
            catch (Exception)
            {
                Fail("Cannot start CollabCode. Extract the entire ZIP, check that WebView2 is installed and try again.");
            }
        }

        private void OpenSite(string url)
        {
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
            catch { MessageBox.Show(this, "Windows could not open the link.", "CollabCode"); }
        }

        private void Fail(string message)
        {
            if (closing) return;
            closing = true;
            MessageBox.Show(this, message, "CollabCode", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            Close();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!closing && edited && MessageBox.Show(this, "Discard unsaved file changes and close CollabCode?",
                "Unsaved changes", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
            {
                e.Cancel = true;
                return;
            }
            closing = true;
            activation.Dispose();
            view.Dispose();
            if (service != null)
            {
                try
                {
                    // EOF also reaches the service if the desktop host crashes.
                    if (!service.HasExited)
                    {
                        service.StandardInput.Close();
                        if (!service.WaitForExit(7000)) service.Kill();
                    }
                }
                catch (InvalidOperationException) { }
                catch (IOException) { }
                finally { service.Dispose(); }
            }
            base.OnFormClosing(e);
        }
    }
}
