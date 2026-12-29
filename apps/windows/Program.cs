using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace OrbeAI;

static class Program
{
    [STAThread]
    static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new OrbeMainForm());
    }
}

public class OrbeMainForm : Form
{
    private const string StartUrl = "https://orbeai-pro.vercel.app/";
    private readonly WebView2 _webView = new() { Dock = DockStyle.Fill };

    public OrbeMainForm()
    {
        Text = "Orbe AI";
        Width = 1280;
        Height = 820;
        MinimumSize = new Size(820, 560);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(250, 249, 245);

        try
        {
            var icoPath = Path.Combine(AppContext.BaseDirectory, "OrbeAI.ico");
            if (File.Exists(icoPath))
            {
                Icon = new Icon(icoPath);
            }
            else if (!string.IsNullOrEmpty(Environment.ProcessPath))
            {
                Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath);
            }
        }
        catch { }

        Controls.Add(_webView);
        Load += async (_, _) => await InitWebViewAsync();
    }

    private async System.Threading.Tasks.Task InitWebViewAsync()
    {
        try
        {
            var userData = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "OrbeAI",
                "WebView2"
            );
            var env = await CoreWebView2Environment.CreateAsync(null, userData);
            await _webView.EnsureCoreWebView2Async(env);

            var core = _webView.CoreWebView2;
            core.Settings.AreDevToolsEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.UserAgent = $"{core.Settings.UserAgent} OrbeWindows/2.5";

            core.NewWindowRequested += (_, e) =>
            {
                if (!string.IsNullOrWhiteSpace(e.Uri) &&
                    Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri) &&
                    (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp))
                {
                    e.Handled = true;
                    Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
                }
            };

            core.PermissionRequested += (_, e) =>
            {
                if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri) &&
                    (uri.Host.Equals("orbeai-pro.vercel.app", StringComparison.OrdinalIgnoreCase) ||
                     uri.Host.Equals("orbe-gateway.vercel.app", StringComparison.OrdinalIgnoreCase)))
                {
                    if (e.PermissionKind is CoreWebView2PermissionKind.Microphone
                        or CoreWebView2PermissionKind.ClipboardRead)
                    {
                        e.State = CoreWebView2PermissionState.Allow;
                    }
                }
            };

            _webView.Source = new Uri(StartUrl);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            var res = MessageBox.Show(
                "Microsoft Edge WebView2 Runtime est requis pour exécuter Orbe AI.\n\nVoulez-vous ouvrir la page officielle de téléchargement Microsoft ?",
                "Orbe AI — Composant requis",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Information
            );
            if (res == DialogResult.Yes)
            {
                Process.Start(new ProcessStartInfo("https://go.microsoft.com/fwlink/p/?LinkId=2124703") { UseShellExecute = true });
            }
            Close();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"Erreur d'initialisation d'Orbe AI :\n{ex.Message}",
                "Orbe AI",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
        }
    }
}
