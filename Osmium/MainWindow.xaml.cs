using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;
using System.Xml.Linq;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;

namespace Osmium;

public partial class MainWindow : Window
{
    private const string AppOrigin = "https://osmium.app/";
    private const string LegacyAppOrigin = "https://clydesuite.app/";
    private const int MaxImportBytes = 20 * 1024 * 1024;
    private static readonly byte[] LockMagic = Encoding.ASCII.GetBytes("OSMIUMLOCK");
    private static readonly byte[] LegacyLockMagic = Encoding.ASCII.GetBytes("CLYDELOCK1");
    private DispatcherTimer? _ramTimer;
    private readonly CollabService _collab;
    private bool _migratingLegacyOrigin;
    private string? _migrationFlagPath;
    private string? _pendingMigratedStore;
    private string? _pendingMigratedSound;
    private string? _pendingMigratedKeySound;
    private IntPtr _hBigIcon = IntPtr.Zero;
    private IntPtr _hSmallIcon = IntPtr.Zero;

    private const int WM_SETICON = 0x0080;
    private static readonly IntPtr ICON_SMALL = IntPtr.Zero;
    private static readonly IntPtr ICON_BIG = new IntPtr(1);

    [DllImport("dwmapi.dll", PreserveSig = true)]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern uint ExtractIconEx(string lpszFile, int nIconIndex, IntPtr[] phiconLarge, IntPtr[] phiconSmall, uint nIcons);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    private static extern bool SetProcessWorkingSetSize(IntPtr proc, IntPtr min, IntPtr max);

    public MainWindow()
    {
        InitializeComponent();
        _collab = new CollabService(PostToWeb);
        MaxHeight = SystemParameters.MaximizedPrimaryScreenHeight;
        SourceInitialized += MainWindow_SourceInitialized;
        Loaded += MainWindow_Loaded;
        StateChanged += MainWindow_StateChanged;
        Closed += (_, _) =>
        {
            _ramTimer?.Stop();
            _collab.Dispose();
            if (_hSmallIcon != IntPtr.Zero) { DestroyIcon(_hSmallIcon); _hSmallIcon = IntPtr.Zero; }
            if (_hBigIcon != IntPtr.Zero) { DestroyIcon(_hBigIcon); _hBigIcon = IntPtr.Zero; }
        };
    }

    private void BtnClose_Click(object sender, RoutedEventArgs e) => Close();
    private void BtnMinimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;
    private void BtnMaximize_Click(object sender, RoutedEventArgs e) =>
        WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

    private void MainWindow_SourceInitialized(object? sender, EventArgs e)
    {
        try
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            int darkMode = 0;
            DwmSetWindowAttribute(hwnd, 20, ref darkMode, sizeof(int));
            int cornerPref = 2;
            DwmSetWindowAttribute(hwnd, 33, ref cornerPref, sizeof(int));

            var exePath = Environment.ProcessPath;
            if (!string.IsNullOrEmpty(exePath))
            {
                var big = new IntPtr[1];
                var small = new IntPtr[1];
                if (ExtractIconEx(exePath, 0, big, small, 1) > 0)
                {
                    if (big[0] != IntPtr.Zero) { _hBigIcon = big[0]; SendMessage(hwnd, WM_SETICON, ICON_BIG, _hBigIcon); }
                    if (small[0] != IntPtr.Zero) { _hSmallIcon = small[0]; SendMessage(hwnd, WM_SETICON, ICON_SMALL, _hSmallIcon); }
                }
            }
        }
        catch { /* Fallback gracefully */ }
    }

    private void MainWindow_StateChanged(object? sender, EventArgs e)
    {
        OuterBorder.Padding = WindowState == WindowState.Maximized ? new Thickness(0) : new Thickness(4, 0, 4, 4);
        OuterBorder.BorderThickness = WindowState == WindowState.Maximized ? new Thickness(0) : new Thickness(1);

        if (WebView.CoreWebView2 == null) return;
        try
        {
            if (WindowState == WindowState.Minimized)
            {
                WebView.CoreWebView2.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Low;
                TrimWorkingSet();
            }
            else
            {
                WebView.CoreWebView2.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Normal;
            }
        }
        catch { /* Ignore */ }
    }

    private static void TrimWorkingSet()
    {
        try
        {
            GC.Collect(2, GCCollectionMode.Aggressive, false);
            using var proc = Process.GetCurrentProcess();
            SetProcessWorkingSetSize(proc.Handle, (IntPtr)(-1), (IntPtr)(-1));
        }
        catch { /* Ignore */ }
    }

    private static void CopyDirectorySafe(string srcDir, string dstDir)
    {
        Directory.CreateDirectory(dstDir);
        foreach (var file in Directory.GetFiles(srcDir))
        {
            try { File.Copy(file, Path.Combine(dstDir, Path.GetFileName(file)), false); } catch { }
        }
        foreach (var sub in Directory.GetDirectories(srcDir))
        {
            var name = Path.GetFileName(sub);
            if (name.Contains("Cache", StringComparison.OrdinalIgnoreCase)) continue;
            CopyDirectorySafe(sub, Path.Combine(dstDir, name));
        }
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        try
        {
            var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var osmiumDir = Path.Combine(localAppData, "Osmium");
            var userDataFolder = Path.Combine(osmiumDir, "WebView2");
            var legacyUserDataFolder = Path.Combine(localAppData, "ClydeSuite", "WebView2");
            _migrationFlagPath = Path.Combine(osmiumDir, "origin_migrated.flag");

            if (!Directory.Exists(userDataFolder) && Directory.Exists(legacyUserDataFolder))
            {
                try { CopyDirectorySafe(legacyUserDataFolder, userDataFolder); } catch { }
            }
            _migratingLegacyOrigin = !File.Exists(_migrationFlagPath) && Directory.Exists(legacyUserDataFolder);

            var options = new CoreWebView2EnvironmentOptions(
                "--js-flags=--max-old-space-size=32 --renderer-process-limit=1 --disable-background-networking --disable-component-update --disable-default-apps --disable-sync --disable-extensions --disable-speech-api --disable-breakpad --disable-gpu-shader-disk-cache --disable-features=msSmartScreenProtection,Translate,OptimizationHints,MediaRouter"
            );

            var env = await CoreWebView2Environment.CreateAsync(null, userDataFolder, options);
            await WebView.EnsureCoreWebView2Async(env);

            var wwwroot = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "wwwroot");
            var core = WebView.CoreWebView2;

            core.SetVirtualHostNameToFolderMapping(
                "osmium.app",
                wwwroot,
                CoreWebView2HostResourceAccessKind.Allow
            );
            if (_migratingLegacyOrigin)
            {
                core.SetVirtualHostNameToFolderMapping(
                    "clydesuite.app",
                    wwwroot,
                    CoreWebView2HostResourceAccessKind.Allow
                );
            }

            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultScriptDialogsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            WebView.AllowExternalDrop = true;

            core.NavigationStarting += (_, args) =>
            {
                bool allowed = args.Uri.StartsWith(AppOrigin, StringComparison.OrdinalIgnoreCase)
                    || (_migratingLegacyOrigin && args.Uri.StartsWith(LegacyAppOrigin, StringComparison.OrdinalIgnoreCase));
                if (!allowed)
                    args.Cancel = true;
            };
            core.NewWindowRequested += (_, args) => args.Handled = true;
            core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
            core.WebMessageReceived += CoreWebView2_WebMessageReceived;

            core.NavigationCompleted += (_, _) =>
            {
                var curUri = WebView.Source?.AbsoluteUri ?? "";
                if (!curUri.StartsWith(AppOrigin, StringComparison.OrdinalIgnoreCase)) return;
                if (!string.IsNullOrEmpty(_pendingMigratedStore) || !string.IsNullOrEmpty(_pendingMigratedSound) || !string.IsNullOrEmpty(_pendingMigratedKeySound))
                {
                    PostToWeb(new
                    {
                        action = "applyLegacyMigration",
                        store = _pendingMigratedStore ?? "",
                        sound = _pendingMigratedSound ?? "",
                        keySound = _pendingMigratedKeySound ?? ""
                    });
                    _pendingMigratedStore = null;
                    _pendingMigratedSound = null;
                    _pendingMigratedKeySound = null;
                }
                if (!string.IsNullOrEmpty(App.StartupCollabLink))
                {
                    PostToWeb(new { action = "startupCollabLink", link = App.StartupCollabLink });
                }
            };
            core.Navigate(_migratingLegacyOrigin ? $"{LegacyAppOrigin}index.html?migrate=1" : $"{AppOrigin}index.html");

            _ramTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(6) };
            _ramTimer.Tick += (_, _) =>
            {
                TrimWorkingSet();
                SendRamUsage();
            };
            _ramTimer.Start();
            TrimWorkingSet();
        }
        catch (Exception ex)
        {
            MessageBox.Show($"Erreur d'initialisation WebView2 : {ex.Message}", "Osmium", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private void ApplyNativeTheme(bool isDark)
    {
        var bgHex = isDark ? "#0B0B0D" : "#F5F5F7";
        var borderHex = isDark ? "#16FFFFFF" : "#14000000";
        var txtHex = isDark ? "#A1A1A6" : "#6E6E73";
        var bgBrush = new System.Windows.Media.SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(bgHex));
        Background = bgBrush;
        OuterBorder.Background = bgBrush;
        OuterBorder.BorderBrush = new System.Windows.Media.SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(borderHex));
        RootGrid.Background = bgBrush;
        TitleBarGrid.Background = bgBrush;
        WindowBrandText.Foreground = new System.Windows.Media.SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(txtHex));
        WebView.DefaultBackgroundColor = isDark
            ? System.Drawing.Color.FromArgb(11, 11, 13)
            : System.Drawing.Color.FromArgb(245, 245, 247);
        try
        {
            var logoUri = isDark
                ? "pack://application:,,,/Assets/osmium-logo-dark.png"
                : "pack://application:,,,/Assets/osmium-logo.png";
            WindowBrandLogo.Source = new System.Windows.Media.Imaging.BitmapImage(new Uri(logoUri));
            var icoUri = isDark
                ? "pack://application:,,,/Assets/osmium-dark.ico"
                : "pack://application:,,,/Assets/osmium.ico";
            Icon = System.Windows.Media.Imaging.BitmapFrame.Create(new Uri(icoUri));
        }
        catch { /* Ignore */ }
        try
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd != IntPtr.Zero)
            {
                int dm = isDark ? 1 : 0;
                DwmSetWindowAttribute(hwnd, 20, ref dm, sizeof(int));
            }
        }
        catch { /* Ignore */ }
    }

    private void SendRamUsage()
    {
        if (WebView.CoreWebView2 == null) return;
        try
        {
            using var proc = Process.GetCurrentProcess();
            var mb = Math.Round(proc.PrivateMemorySize64 / (1024.0 * 1024.0), 1);
            PostToWeb(new { action = "ramStats", privateMb = mb });
        }
        catch { /* Ignore */ }
    }

    private async void CoreWebView2_WebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            if (!root.TryGetProperty("action", out var actionProp)) return;
            var action = actionProp.GetString();

            switch (action)
            {
                case "legacyStoreExtracted":
                    _pendingMigratedStore = root.TryGetProperty("store", out var msProp) ? msProp.GetString() : null;
                    _pendingMigratedSound = root.TryGetProperty("sound", out var msnProp) ? msnProp.GetString() : null;
                    _pendingMigratedKeySound = root.TryGetProperty("keySound", out var mksProp) ? mksProp.GetString() : null;
                    _migratingLegacyOrigin = false;
                    try
                    {
                        if (!string.IsNullOrEmpty(_migrationFlagPath))
                        {
                            Directory.CreateDirectory(Path.GetDirectoryName(_migrationFlagPath)!);
                            File.WriteAllText(_migrationFlagPath, DateTimeOffset.UtcNow.ToString("O"));
                        }
                    }
                    catch { }
                    WebView.CoreWebView2.Navigate($"{AppOrigin}index.html");
                    break;

                case "setTitle":
                    if (root.TryGetProperty("title", out var titleProp))
                        Title = titleProp.GetString() ?? "Osmium";
                    break;

                case "setWindowTheme":
                    var wTheme = root.TryGetProperty("theme", out var wtProp) ? wtProp.GetString() : "light";
                    ApplyNativeTheme(wTheme == "dark");
                    break;

                case "requestRam":
                    SendRamUsage();
                    break;

                case "openFile":
                    await HandleOpenFileAsync();
                    break;

                case "saveFile":
                    var content = root.TryGetProperty("content", out var cProp) ? cProp.GetString() ?? "" : "";
                    var name = root.TryGetProperty("name", out var nProp) ? nProp.GetString() ?? "Document" : "Document";
                    var ext = root.TryGetProperty("ext", out var eProp) ? eProp.GetString() ?? ".osmium" : ".osmium";
                    var docId = root.TryGetProperty("docId", out var dProp) ? dProp.GetString() : null;
                    var targetPath = root.TryGetProperty("path", out var pProp) ? pProp.GetString() : null;
                    var saveAs = root.TryGetProperty("saveAs", out var saProp) && saProp.ValueKind == JsonValueKind.True;
                    await HandleSaveFileAsync(content, name, ext, docId, targetPath, saveAs);
                    break;

                case "saveBinaryFile":
                    var bName = root.TryGetProperty("name", out var bnProp) ? bnProp.GetString() ?? "Dessin" : "Dessin";
                    var bExt = root.TryGetProperty("ext", out var beProp) ? beProp.GetString() ?? ".png" : ".png";
                    var dataUrl = root.TryGetProperty("dataUrl", out var duProp) ? duProp.GetString() ?? "" : "";
                    HandleSaveBinaryFile(bName, bExt, dataUrl);
                    break;

                case "saveEncrypted":
                    var encContent = root.TryGetProperty("content", out var ecProp) ? ecProp.GetString() ?? "" : "";
                    var encName = root.TryGetProperty("name", out var enProp) ? enProp.GetString() ?? "Document" : "Document";
                    var encPass = root.TryGetProperty("password", out var epProp) ? epProp.GetString() ?? "" : "";
                    await HandleSaveEncryptedAsync(encContent, encName, encPass);
                    break;

                case "decryptFile":
                    var decPath = root.TryGetProperty("path", out var dpProp) ? dpProp.GetString() ?? "" : "";
                    var decPass = root.TryGetProperty("password", out var dpwProp) ? dpwProp.GetString() ?? "" : "";
                    HandleDecryptFile(decPath, decPass);
                    break;

                case "exportPdf":
                    var pdfName = root.TryGetProperty("name", out var pnProp) ? pnProp.GetString() ?? "Document" : "Document";
                    var pdfFmt = root.TryGetProperty("fmt", out var pfProp) ? pfProp.GetString() ?? "a4" : "a4";
                    var orientation = root.TryGetProperty("orientation", out var orProp) ? orProp.GetString() ?? "portrait" : "portrait";
                    await HandleExportPdfAsync(pdfName, orientation, pdfFmt);
                    break;

                case "exportXlsx":
                    var xlsxName = root.TryGetProperty("name", out var xnProp) ? xnProp.GetString() ?? "Classeur" : "Classeur";
                    var sheetsJson = root.TryGetProperty("sheets", out var shProp) ? shProp.GetRawText() : "[]";
                    HandleExportXlsx(xlsxName, sheetsJson);
                    break;

                case "exportDocx":
                    var docxName = root.TryGetProperty("name", out var dxnProp) ? dxnProp.GetString() ?? "Document" : "Document";
                    var docxHtml = root.TryGetProperty("html", out var dxhProp) ? dxhProp.GetString() ?? "" : "";
                    var docxOrient = root.TryGetProperty("orientation", out var dxoProp) ? dxoProp.GetString() ?? "portrait" : "portrait";
                    HandleExportDocx(docxName, docxHtml, docxOrient);
                    break;

                case "exportPptx":
                    var pptxName = root.TryGetProperty("name", out var pxnProp) ? pxnProp.GetString() ?? "Presentation" : "Presentation";
                    var slidesJson = root.TryGetProperty("slides", out var sldProp) ? sldProp.GetRawText() : "[]";
                    HandleExportPptx(pptxName, slidesJson);
                    break;

                case "collabHost":
                    var hDocId = root.TryGetProperty("docId", out var hdi) ? hdi.GetString() ?? "" : "";
                    var hDocJson = root.TryGetProperty("doc", out var hdj) ? hdj.GetRawText() : "{}";
                    var hUser = root.TryGetProperty("userName", out var hu) ? hu.GetString() ?? "Hôte" : "Hôte";
                    var hRole = root.TryGetProperty("defaultRole", out var hr) ? hr.GetString() ?? "editor" : "editor";
                    _collab.StartHost(hDocId, hDocJson, hUser, hRole);
                    break;

                case "collabSetDefaultRole":
                    var defRole = root.TryGetProperty("role", out var dr) ? dr.GetString() ?? "editor" : "editor";
                    _collab.SetDefaultRole(defRole);
                    break;

                case "collabSetRole":
                    var pId = root.TryGetProperty("peerId", out var pidp) ? pidp.GetString() ?? "" : "";
                    var pRole = root.TryGetProperty("role", out var prp) ? prp.GetString() ?? "viewer" : "viewer";
                    await _collab.SetPeerRoleAsync(pId, pRole);
                    break;

                case "collabKick":
                    var kId = root.TryGetProperty("peerId", out var kidp) ? kidp.GetString() ?? "" : "";
                    await _collab.KickPeerAsync(kId);
                    break;

                case "collabJoin":
                    var jCode = root.TryGetProperty("code", out var jc) ? jc.GetString() ?? "" : "";
                    var jUser = root.TryGetProperty("userName", out var ju) ? ju.GetString() ?? "Invité" : "Invité";
                    await _collab.JoinAsync(jCode, jUser);
                    break;

                case "collabSync":
                    var sDocId = root.TryGetProperty("docId", out var sdi) ? sdi.GetString() ?? "" : "";
                    var sDocJson = root.TryGetProperty("doc", out var sdj) ? sdj.GetRawText() : "{}";
                    await _collab.BroadcastDocUpdateAsync(sDocId, sDocJson);
                    break;

                case "collabLeave":
                    _collab.Stop();
                    break;
            }
        }
        catch (Exception ex)
        {
            PostToWeb(new { action = "error", message = ex.Message });
        }
    }

    private Task HandleOpenFileAsync()
    {
        var dlg = new OpenFileDialog
        {
            Title = "Ouvrir un document",
            Filter = "Documents universels & Osmium (*.docx;*.xlsx;*.csv;*.html;*.md;*.txt;*.osmium;*.osmiumdraw;*.osmiumlock;*.clyde;*.clydelock)|*.docx;*.xlsx;*.csv;*.html;*.md;*.txt;*.osmium;*.osmiumdraw;*.osmiumlock;*.clyde;*.clydelock|Tous les fichiers (*.*)|*.*"
        };

        if (dlg.ShowDialog() != true) return Task.CompletedTask;

        var info = new FileInfo(dlg.FileName);
        if (info.Length > MaxImportBytes)
        {
            PostToWeb(new { action = "error", message = "Fichier trop volumineux (max 20 Mo)." });
            return Task.CompletedTask;
        }

        var ext = Path.GetExtension(dlg.FileName).ToLowerInvariant();
        var docName = Path.GetFileNameWithoutExtension(dlg.FileName);

        if (ext == ".osmiumlock" || ext == ".clydelock")
        {
            PostToWeb(new { action = "promptDecrypt", path = dlg.FileName, name = docName });
            return Task.CompletedTask;
        }

        if (ext == ".xlsx")
        {
            HandleImportXlsx(dlg.FileName, docName);
            return Task.CompletedTask;
        }

        if (ext == ".docx")
        {
            var html = DocxService.ImportDocx(dlg.FileName);
            PostToWeb(new { action = "fileOpened", name = docName, ext = ".html", content = html });
            return Task.CompletedTask;
        }

        var text = File.ReadAllText(dlg.FileName, Encoding.UTF8);
        PostToWeb(new { action = "fileOpened", name = docName, ext, path = dlg.FileName, content = text });
        return Task.CompletedTask;
    }

    private Task HandleSaveFileAsync(string content, string suggestedName, string defaultExt, string? docId = null, string? targetPath = null, bool saveAs = false)
    {
        if (!saveAs && !string.IsNullOrWhiteSpace(targetPath))
        {
            var dir = Path.GetDirectoryName(targetPath);
            if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
            {
                var quickEncoding = Path.GetExtension(targetPath).Equals(".csv", StringComparison.OrdinalIgnoreCase)
                    ? new UTF8Encoding(true)
                    : new UTF8Encoding(false);
                File.WriteAllText(targetPath, content, quickEncoding);
                PostToWeb(new { action = "fileSaved", docId, path = targetPath, quick = true });
                return Task.CompletedTask;
            }
        }

        var dlg = new SaveFileDialog
        {
            Title = "Exporter / Enregistrer",
            FileName = !string.IsNullOrWhiteSpace(targetPath)
                ? Path.GetFileNameWithoutExtension(targetPath)
                : SanitizeFileName(suggestedName),
            DefaultExt = defaultExt,
            Filter = "Document Osmium (*.osmium)|*.osmium|Dessin Osmium Draw (*.osmiumdraw)|*.osmiumdraw|Vectoriel SVG (*.svg)|*.svg|Ancien format Clyde (.clyde)|*.clyde|Markdown (*.md)|*.md|Page HTML (*.html)|*.html|Tableau CSV (*.csv)|*.csv|Texte brut (*.txt)|*.txt"
        };
        if (!string.IsNullOrWhiteSpace(targetPath))
        {
            var initDir = Path.GetDirectoryName(targetPath);
            if (!string.IsNullOrEmpty(initDir) && Directory.Exists(initDir))
                dlg.InitialDirectory = initDir;
        }
        if (dlg.ShowDialog() == true)
        {
            var encoding = Path.GetExtension(dlg.FileName).Equals(".csv", StringComparison.OrdinalIgnoreCase)
                ? new UTF8Encoding(true)
                : new UTF8Encoding(false);
            File.WriteAllText(dlg.FileName, content, encoding);
            PostToWeb(new { action = "fileSaved", docId, path = dlg.FileName, quick = false });
        }
        return Task.CompletedTask;
    }

    private void HandleSaveBinaryFile(string suggestedName, string defaultExt, string dataUrl)
    {
        var comma = dataUrl.IndexOf(',');
        if (comma < 0) return;
        byte[] bytes = Convert.FromBase64String(dataUrl[(comma + 1)..]);
        var dlg = new SaveFileDialog
        {
            Title = "Exporter l'image",
            FileName = SanitizeFileName(suggestedName),
            DefaultExt = defaultExt,
            Filter = "Image PNG (*.png)|*.png"
        };
        if (dlg.ShowDialog() == true)
        {
            File.WriteAllBytes(dlg.FileName, bytes);
            PostToWeb(new { action = "fileSaved", quick = false });
        }
    }

    private Task HandleSaveEncryptedAsync(string content, string suggestedName, string password)
    {
        if (string.IsNullOrEmpty(password) || password.Length < 4)
        {
            PostToWeb(new { action = "error", message = "Le mot de passe doit contenir au moins 4 caractères." });
            return Task.CompletedTask;
        }

        var dlg = new SaveFileDialog
        {
            Title = "Enregistrer un document chiffré (AES-256-GCM)",
            FileName = SanitizeFileName(suggestedName),
            DefaultExt = ".osmiumlock",
            Filter = "Document chiffré Osmium (*.osmiumlock)|*.osmiumlock"
        };
        if (dlg.ShowDialog() != true) return Task.CompletedTask;

        byte[] salt = RandomNumberGenerator.GetBytes(16);
        byte[] nonce = RandomNumberGenerator.GetBytes(12);
        byte[] key = Rfc2898DeriveBytes.Pbkdf2(password, salt, 210_000, HashAlgorithmName.SHA256, 32);
        byte[] plaintext = Encoding.UTF8.GetBytes(content);
        byte[] ciphertext = new byte[plaintext.Length];
        byte[] tag = new byte[16];

        try
        {
            using var aes = new AesGcm(key, 16);
            aes.Encrypt(nonce, plaintext, ciphertext, tag);

            using var fs = new FileStream(dlg.FileName, FileMode.Create, FileAccess.Write, FileShare.None);
            fs.Write(LockMagic);
            fs.Write(salt);
            fs.Write(nonce);
            fs.Write(tag);
            fs.Write(ciphertext);

            PostToWeb(new { action = "fileSaved", encrypted = true, path = dlg.FileName });
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
            CryptographicOperations.ZeroMemory(plaintext);
        }

        return Task.CompletedTask;
    }

    private void HandleDecryptFile(string path, string password)
    {
        if (string.IsNullOrEmpty(path) || !File.Exists(path))
        {
            PostToWeb(new { action = "error", message = "Fichier introuvable." });
            return;
        }

        byte[] data = File.ReadAllBytes(path);
        const int headerLen = 10 + 16 + 12 + 16;
        var magic = data.Length >= headerLen ? data.AsSpan(0, 10) : ReadOnlySpan<byte>.Empty;
        if (data.Length < headerLen || (!magic.SequenceEqual(LockMagic) && !magic.SequenceEqual(LegacyLockMagic)))
        {
            PostToWeb(new { action = "error", message = "Format de fichier chiffré invalide." });
            return;
        }

        ReadOnlySpan<byte> salt = data.AsSpan(10, 16);
        ReadOnlySpan<byte> nonce = data.AsSpan(26, 12);
        ReadOnlySpan<byte> tag = data.AsSpan(38, 16);
        ReadOnlySpan<byte> ciphertext = data.AsSpan(54);

        byte[] key = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(password), salt, 210_000, HashAlgorithmName.SHA256, 32);
        byte[] plaintext = new byte[ciphertext.Length];

        try
        {
            using var aes = new AesGcm(key, 16);
            aes.Decrypt(nonce, ciphertext, tag, plaintext);
            string jsonOrHtml = Encoding.UTF8.GetString(plaintext);
            PostToWeb(new
            {
                action = "fileOpened",
                name = Path.GetFileNameWithoutExtension(path),
                ext = ".osmium",
                content = jsonOrHtml
            });
        }
        catch (CryptographicException)
        {
            PostToWeb(new { action = "error", message = "Mot de passe incorrect ou fichier corrompu." });
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
            CryptographicOperations.ZeroMemory(plaintext);
        }
    }

    private async Task HandleExportPdfAsync(string suggestedName, string orientation, string format = "a4")
    {
        var dlg = new SaveFileDialog
        {
            Title = "Exporter en PDF",
            FileName = SanitizeFileName(suggestedName),
            DefaultExt = ".pdf",
            Filter = "Document PDF (*.pdf)|*.pdf"
        };
        if (dlg.ShowDialog() != true) return;

        var printSettings = WebView.CoreWebView2.Environment.CreatePrintSettings();
        printSettings.ShouldPrintBackgrounds = true;
        printSettings.ShouldPrintHeaderAndFooter = false;
        printSettings.ScaleFactor = 1.0;

        bool isLandscape = orientation.StartsWith("landscape", StringComparison.OrdinalIgnoreCase);
        double pageW = format.Equals("letter", StringComparison.OrdinalIgnoreCase)
            ? 8.5
            : (format.Equals("wide", StringComparison.OrdinalIgnoreCase) ? 11.667 : 8.268);
        double pageH = format.Equals("letter", StringComparison.OrdinalIgnoreCase) ? 11.0 : 11.693;

        // WebView2 swaps PageWidth/PageHeight internally when Orientation is Landscape.
        printSettings.Orientation = isLandscape
            ? CoreWebView2PrintOrientation.Landscape
            : CoreWebView2PrintOrientation.Portrait;
        printSettings.PageWidth = pageW;
        printSettings.PageHeight = pageH;
        printSettings.MarginTop = 0.0;
        printSettings.MarginBottom = 0.0;
        printSettings.MarginLeft = 0.0;
        printSettings.MarginRight = 0.0;

        var ok = await WebView.CoreWebView2.PrintToPdfAsync(dlg.FileName, printSettings);
        PostToWeb(new { action = "pdfExported", success = ok });
    }

    private void HandleExportDocx(string suggestedName, string html, string orientation = "portrait")
    {
        var dlg = new SaveFileDialog
        {
            Title = "Exporter en document Word (.docx)",
            FileName = SanitizeFileName(suggestedName),
            DefaultExt = ".docx",
            Filter = "Document Word (*.docx)|*.docx"
        };
        if (dlg.ShowDialog() != true) return;
        File.WriteAllBytes(dlg.FileName, DocxService.ExportDocx(html, orientation));
        PostToWeb(new { action = "fileSaved", path = dlg.FileName });
    }

    private void HandleExportPptx(string suggestedName, string slidesJson)
    {
        var dlg = new SaveFileDialog
        {
            Title = "Exporter en présentation PowerPoint (.pptx)",
            FileName = SanitizeFileName(suggestedName),
            DefaultExt = ".pptx",
            Filter = "Présentation PowerPoint (*.pptx)|*.pptx"
        };
        if (dlg.ShowDialog() != true) return;
        File.WriteAllBytes(dlg.FileName, DocxService.ExportPptx(slidesJson));
        PostToWeb(new { action = "fileSaved", path = dlg.FileName });
    }

    private void HandleExportXlsx(string suggestedName, string sheetsJson)
    {
        var dlg = new SaveFileDialog
        {
            Title = "Exporter en classeur Excel (.xlsx)",
            FileName = SanitizeFileName(suggestedName),
            DefaultExt = ".xlsx",
            Filter = "Classeur Excel (*.xlsx)|*.xlsx"
        };
        if (dlg.ShowDialog() != true) return;

        using var sheetsDoc = JsonDocument.Parse(sheetsJson);
        var sheetList = sheetsDoc.RootElement.EnumerateArray().ToList();
        if (sheetList.Count == 0) return;

        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, true))
        {
            var sbTypes = new StringBuilder();
            sbTypes.Append("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">");
            sbTypes.Append("<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>");
            sbTypes.Append("<Default Extension=\"xml\" ContentType=\"application/xml\"/>");
            sbTypes.Append("<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>");

            var sbWb = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?><workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets>");
            var sbWbRels = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">");

            for (int i = 0; i < sheetList.Count; i++)
            {
                int idx = i + 1;
                var sh = sheetList[i];
                var shName = sh.TryGetProperty("name", out var sn) ? sn.GetString() ?? $"Feuille {idx}" : $"Feuille {idx}";
                var escapedName = System.Security.SecurityElement.Escape(shName);
                sbTypes.Append($"<Override PartName=\"/xl/worksheets/sheet{idx}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>");
                sbWb.Append($"<sheet name=\"{escapedName}\" sheetId=\"{idx}\" r:id=\"rId{idx}\"/>");
                sbWbRels.Append($"<Relationship Id=\"rId{idx}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{idx}.xml\"/>");

                var rows = new SortedDictionary<int, List<(string Ref, string Raw, string Val)>>();
                if (sh.TryGetProperty("cells", out var cellsEl))
                {
                    foreach (var prop in cellsEl.EnumerateObject())
                    {
                        var cellRef = prop.Name;
                        var raw = prop.Value.GetString() ?? "";
                        var val = sh.TryGetProperty("evals", out var evEl) && evEl.TryGetProperty(cellRef, out var evVal)
                            ? evVal.GetString() ?? raw
                            : raw;
                        int rNum = int.TryParse(new string(cellRef.SkipWhile(char.IsLetter).ToArray()), out var rn) ? rn : 1;
                        if (!rows.ContainsKey(rNum)) rows[rNum] = new();
                        rows[rNum].Add((cellRef, raw, val));
                    }
                }

                var sbSheet = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>");
                foreach (var kv in rows)
                {
                    sbSheet.Append($"<row r=\"{kv.Key}\">");
                    foreach (var (cellRef, raw, val) in kv.Value.OrderBy(x => x.Ref.Length).ThenBy(x => x.Ref))
                    {
                        if (raw.StartsWith("="))
                        {
                            var fEsc = System.Security.SecurityElement.Escape(raw[1..]);
                            if (double.TryParse(val, NumberStyles.Any, CultureInfo.InvariantCulture, out _))
                                sbSheet.Append($"<c r=\"{cellRef}\"><f>{fEsc}</f><v>{val}</v></c>");
                            else
                                sbSheet.Append($"<c r=\"{cellRef}\" t=\"str\"><f>{fEsc}</f><v>{System.Security.SecurityElement.Escape(val)}</v></c>");
                        }
                        else if (double.TryParse(raw, NumberStyles.Any, CultureInfo.InvariantCulture, out _))
                        {
                            sbSheet.Append($"<c r=\"{cellRef}\"><v>{raw}</v></c>");
                        }
                        else
                        {
                            sbSheet.Append($"<c r=\"{cellRef}\" t=\"inlineStr\"><is><t>{System.Security.SecurityElement.Escape(raw)}</t></is></c>");
                        }
                    }
                    sbSheet.Append("</row>");
                }
                sbSheet.Append("</sheetData></worksheet>");
                WriteZipEntry(zip, $"xl/worksheets/sheet{idx}.xml", sbSheet.ToString());
            }

            sbTypes.Append("</Types>");
            sbWb.Append("</sheets></workbook>");
            sbWbRels.Append("</Relationships>");

            WriteZipEntry(zip, "[Content_Types].xml", sbTypes.ToString());
            WriteZipEntry(zip, "_rels/.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>");
            WriteZipEntry(zip, "xl/workbook.xml", sbWb.ToString());
            WriteZipEntry(zip, "xl/_rels/workbook.xml.rels", sbWbRels.ToString());
        }

        File.WriteAllBytes(dlg.FileName, ms.ToArray());
        PostToWeb(new { action = "fileSaved", path = dlg.FileName });
    }

    private void HandleImportXlsx(string path, string docName)
    {
        using var zip = ZipFile.OpenRead(path);
        var sharedStrings = new List<string>();
        var ssEntry = zip.GetEntry("xl/sharedStrings.xml");
        if (ssEntry != null)
        {
            using var s = ssEntry.Open();
            var xdoc = XDocument.Load(s);
            XNamespace ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
            foreach (var si in xdoc.Descendants(ns + "si"))
                sharedStrings.Add(string.Concat(si.Descendants(ns + "t").Select(t => t.Value)));
        }

        var sheetNames = new List<string>();
        var wbEntry = zip.GetEntry("xl/workbook.xml");
        if (wbEntry != null)
        {
            using var s = wbEntry.Open();
            var xdoc = XDocument.Load(s);
            XNamespace ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
            foreach (var sh in xdoc.Descendants(ns + "sheet"))
                sheetNames.Add(sh.Attribute("name")?.Value ?? "Feuille");
        }

        var sheetEntries = zip.Entries
            .Where(e => e.FullName.StartsWith("xl/worksheets/sheet", StringComparison.OrdinalIgnoreCase) && e.FullName.EndsWith(".xml", StringComparison.OrdinalIgnoreCase))
            .OrderBy(e => e.FullName.Length).ThenBy(e => e.FullName)
            .ToList();

        var parsedSheets = new List<object>();
        for (int i = 0; i < sheetEntries.Count; i++)
        {
            var cells = new Dictionary<string, string>();
            using var s = sheetEntries[i].Open();
            var xdoc = XDocument.Load(s);
            XNamespace ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
            foreach (var c in xdoc.Descendants(ns + "c"))
            {
                var rRef = c.Attribute("r")?.Value;
                if (string.IsNullOrEmpty(rRef)) continue;
                var f = c.Element(ns + "f")?.Value;
                if (!string.IsNullOrEmpty(f)) { cells[rRef] = "=" + f; continue; }
                var t = c.Attribute("t")?.Value;
                var v = c.Element(ns + "v")?.Value ?? "";
                if (t == "s" && int.TryParse(v, out int ssIdx) && ssIdx >= 0 && ssIdx < sharedStrings.Count)
                    cells[rRef] = sharedStrings[ssIdx];
                else if (t == "inlineStr")
                    cells[rRef] = c.Element(ns + "is")?.Element(ns + "t")?.Value ?? "";
                else if (!string.IsNullOrEmpty(v))
                    cells[rRef] = v;
            }
            parsedSheets.Add(new
            {
                name = i < sheetNames.Count ? sheetNames[i] : $"Feuille {i + 1}",
                cells
            });
        }

        PostToWeb(new { action = "xlsxOpened", name = docName, sheets = parsedSheets });
    }

    private static void WriteZipEntry(ZipArchive zip, string entryName, string content)
    {
        var entry = zip.CreateEntry(entryName, CompressionLevel.Optimal);
        using var sw = new StreamWriter(entry.Open(), new UTF8Encoding(false));
        sw.Write(content);
    }

    private static string SanitizeFileName(string name)
    {
        foreach (char c in Path.GetInvalidFileNameChars())
            name = name.Replace(c, '_');
        return string.IsNullOrWhiteSpace(name) ? "Document" : name.Trim();
    }

    private void PostToWeb(object payload)
    {
        var json = JsonSerializer.Serialize(payload);
        Dispatcher.InvokeAsync(() =>
        {
            if (WebView.CoreWebView2 != null)
                WebView.CoreWebView2.PostWebMessageAsJson(json);
        });
    }
}
