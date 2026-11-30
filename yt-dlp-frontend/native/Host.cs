using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

internal static class Host
{
    private const int MaxRequestLength = 64 * 1024;
    private const string ProgressPrefix = "yt-dlp-frontend:progress:";
    private const string FilePrefix = "yt-dlp-frontend:file:";
    private const string FormatsPrefix = "yt-dlp-frontend:formats:";
    private static readonly Stream Input = Console.OpenStandardInput();
    private static readonly Stream Output = Console.OpenStandardOutput();
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    public sealed class Request
    {
        public string action { get; set; }
        public string folder { get; set; }
        public string url { get; set; }
        public int? height { get; set; }
        public XCookie[] xCookies { get; set; }
    }

    public sealed class VideoFormat
    {
        public int? height { get; set; }
        public string vcodec { get; set; }
    }

    public sealed class XCookie
    {
        public string name { get; set; }
        public string value { get; set; }
        public string domain { get; set; }
        public string path { get; set; }
        public bool hostOnly { get; set; }
        public long expires { get; set; }
    }

    public sealed class Tools
    {
        public string YtDlp { get; set; }
        public string Ffmpeg { get; set; }
        public string Deno { get; set; }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            var request = ReadRequest();
            if (request == null)
                throw new InvalidDataException("リクエストがありません。");
            if (request.action == "pick-folder")
            {
                var folderPath = FolderPicker.Show(request.folder, DownloadsFolder(), args.Length > 0);
                Send(folderPath == null
                    ? (object)new { type = "cancelled" }
                    : new { type = "folder", folder = folderPath });
                return 0;
            }
            var listFormats = request.action == "formats" || request.action == "formats-x";
            var useXSession = request.action == "download-x" || request.action == "formats-x";
            if (!listFormats && !useXSession && request.action != "check" && request.action != "download")
                throw new InvalidDataException("ローカル連携に対応していない操作です。");

            var config = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tools.json");
            var tools = Json.Deserialize<Tools>(File.ReadAllText(config, Encoding.UTF8));
            RequireExecutable("yt-dlp", tools.YtDlp);
            RequireExecutable("ffmpeg", tools.Ffmpeg);
            RequireExecutable("deno", tools.Deno);
            var defaultFolder = DownloadsFolder();
            if (request.action == "check")
            {
                Send(new { type = "ready", defaultFolder, qualitySelection = true });
                return 0;
            }

            Uri uri;
            if (string.IsNullOrWhiteSpace(request.url) ||
                !Uri.TryCreate(request.url, UriKind.Absolute, out uri) ||
                (uri.Scheme != "https" && uri.Scheme != "http") ||
                !string.IsNullOrEmpty(uri.UserInfo))
                throw new InvalidDataException("http または https の URL を入力してください。");

            if (useXSession && (uri.Scheme != "https" || !uri.IsDefaultPort ||
                !Regex.IsMatch(uri.Host, @"^(?:(?:www|m|mobile)\.)?(?:x|twitter)\.com$") ||
                !Regex.IsMatch(uri.AbsolutePath,
                    @"^/(?:[a-z0-9_]+/status|i/web/status|statuses)/[0-9]+(?:/(?:video|photo)/[0-9]+)?/?$",
                    RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)))
                throw new InvalidDataException("X のログイン情報は X の投稿 URL にだけ使えます。");

            if (listFormats)
                return RunOperation(tools, AppDomain.CurrentDomain.BaseDirectory, request, useXSession, listFormats);
            if (request.height.HasValue && (request.height < 1 || request.height > 65535))
                throw new InvalidDataException("一覧からダウンロードする画質を選んでください。");

            var folder = ResolveFolder(request.folder, defaultFolder);
            using (var mutex = FolderMutex(folder))
            {
                try
                {
                    if (!mutex.WaitOne(0))
                        throw new IOException("このフォルダーへのダウンロードが進行中です。完了後にもう一度お試しください。");
                }
                catch (AbandonedMutexException)
                {
                    // The previous host exited unexpectedly and the lock is now held.
                }
                try
                {
                    Directory.CreateDirectory(folder);
                    return RunOperation(tools, folder, request, useXSession, listFormats);
                }
                finally
                {
                    mutex.ReleaseMutex();
                }
            }
        }
        catch (Exception error)
        {
            Send(new { type = "error", message = "ローカル連携でエラーが発生しました。\n" + error.Message });
            return 1;
        }
    }

    private static Request ReadRequest()
    {
        var reader = new BinaryReader(Input);
        var length = reader.ReadUInt32();
        if (length == 0 || length > MaxRequestLength)
            throw new InvalidDataException("リクエストのサイズが範囲外です。");
        var bytes = reader.ReadBytes((int)length);
        if (bytes.Length != length) throw new EndOfStreamException();
        return Json.Deserialize<Request>(Encoding.UTF8.GetString(bytes));
    }

    private static void Send(object payload)
    {
        try
        {
            var bytes = Encoding.UTF8.GetBytes(Json.Serialize(payload));
            var writer = new BinaryWriter(Output);
            writer.Write(bytes.Length);
            writer.Write(bytes);
            writer.Flush();
        }
        catch (IOException)
        {
            // The browser disconnected.
        }
    }

    private static void RequireExecutable(string name, string path)
    {
        if (string.IsNullOrEmpty(path) || !Path.IsPathRooted(path) || !File.Exists(path))
            throw new FileNotFoundException(name + " が見つかりません。setup.ps1 を実行し直してください。");
    }

    private static string ResolveFolder(string input, string defaultFolder)
    {
        if (string.IsNullOrWhiteSpace(input)) return defaultFolder;
        var folder = input.Trim().Replace('/', '\\');
        var absolute = Regex.IsMatch(folder, @"^(?:[a-z]:\\|\\\\[^\\.?][^\\]*\\[^\\]+)", RegexOptions.IgnoreCase);
        if (!absolute) throw new InvalidDataException("保存先には Windows の絶対パスを指定してください。");
        return Path.GetFullPath(folder);
    }

    private static Mutex FolderMutex(string folder)
    {
        using (var sha256 = SHA256.Create())
        {
            var normalized = folder.TrimEnd('\\').ToUpperInvariant();
            var hash = BitConverter.ToString(sha256.ComputeHash(Encoding.UTF8.GetBytes(normalized)));
            return new Mutex(false, "Local\\yt-dlp-frontend-" + hash);
        }
    }

    [DllImport("shell32.dll")]
    private static extern int SHGetKnownFolderPath(
        [MarshalAs(UnmanagedType.LPStruct)] Guid folderId, uint flags, IntPtr token, out IntPtr path);

    private static string DownloadsFolder()
    {
        var downloads = new Guid("374DE290-123F-4565-9164-39C4925E467B");
        IntPtr path;
        // KF_FLAG_DONT_VERIFY also returns the configured path before it is created.
        int result = SHGetKnownFolderPath(downloads, 0x4000, IntPtr.Zero, out path);
        try
        {
            return result == 0 && path != IntPtr.Zero
                ? Marshal.PtrToStringUni(path)
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
        }
        finally
        {
            Marshal.FreeCoTaskMem(path);
        }
    }

    private static int RunOperation(Tools tools, string folder, Request request, bool useXSession, bool listFormats)
    {
        var cookieFile = useXSession ? WriteXCookies(request.xCookies) : null;
        string message;
        int[] heights = null;
        int exitCode;
        try
        {
            exitCode = listFormats
                ? InspectFormats(tools, folder, request.url, cookieFile, out heights, out message)
                : Download(tools, folder, request, cookieFile, out message);
        }
        finally
        {
            if (cookieFile != null) File.Delete(cookieFile);
        }
        if (listFormats && exitCode == 0)
        {
            Send(new { type = "formats", heights });
            return 0;
        }
        if (useXSession)
            foreach (var cookie in request.xCookies) message = message.Replace(cookie.value, "[非表示]");
        Send(new { type = exitCode == 0 ? "complete" : "error", message });
        return exitCode;
    }

    private static string WriteXCookies(XCookie[] cookies)
    {
        if (cookies == null || cookies.Length < 2 || cookies.Length > 4 ||
            !cookies.All(IsValidXCookie) ||
            !cookies.Any(cookie => cookie.name == "auth_token") ||
            !cookies.Any(cookie => cookie.name == "ct0"))
            throw new InvalidDataException("X のログイン情報を読み込めませんでした。");

        var file = Path.Combine(Path.GetTempPath(), "yt-dlp-x-" + Path.GetRandomFileName());
        var security = new FileSecurity();
        security.SetAccessRuleProtection(true, false);
        using (var identity = WindowsIdentity.GetCurrent())
            security.AddAccessRule(new FileSystemAccessRule(
                identity.User, FileSystemRights.FullControl, AccessControlType.Allow));

        bool created = false;
        try
        {
            using (var stream = new FileStream(file, FileMode.CreateNew, FileSystemRights.Write,
                FileShare.None, 4096, FileOptions.None, security))
            {
                created = true;
                using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
                {
                    writer.WriteLine("# Netscape HTTP Cookie File");
                    foreach (var cookie in cookies)
                        writer.WriteLine(string.Join("\t", new[] {
                            cookie.domain, cookie.hostOnly ? "FALSE" : "TRUE", cookie.path, "TRUE",
                            cookie.expires.ToString(CultureInfo.InvariantCulture), cookie.name, cookie.value
                        }));
                }
            }
            return file;
        }
        catch
        {
            if (created) File.Delete(file);
            throw;
        }
    }

    private static bool IsValidXCookie(XCookie cookie)
    {
        return cookie != null &&
            (cookie.name == "auth_token" || cookie.name == "ct0") &&
            cookie.domain != null && Regex.IsMatch(cookie.domain, @"^\.?(?:api\.)?x\.com\z") &&
            cookie.hostOnly != cookie.domain.StartsWith(".", StringComparison.Ordinal) &&
            cookie.path != null && Regex.IsMatch(cookie.path, @"^/[\x21-\x7e]{0,511}\z") &&
            cookie.value != null && Regex.IsMatch(cookie.value, @"^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}\z") &&
            cookie.expires >= 0;
    }

    private static List<string> CommonArguments(Tools tools, string cookieFile)
    {
        var arguments = new List<string>
        {
            "--ignore-config", "--no-playlist", "--playlist-items", "1",
            "--no-colors", "--encoding", "utf-8",
            "--ffmpeg-location", tools.Ffmpeg, "--js-runtimes", "deno:" + tools.Deno,
            "--format-sort-force", "--format-sort", "res"
        };
        if (cookieFile != null) arguments.AddRange(new[] { "--no-plugin-dirs", "--cookies", cookieFile });
        return arguments;
    }

    private static int InspectFormats(Tools tools, string folder, string url, string cookieFile,
        out int[] heights, out string message)
    {
        var arguments = CommonArguments(tools, cookieFile);
        arguments.AddRange(new[] {
            "--simulate", "--no-check-formats", "--format", "bv*/ba",
            // Generic HLS normally opens a rendition to check live status, which the list does not use.
            "--extractor-args", "generic:is_live=false",
            "--socket-timeout", "10", "--retries", "1", "--extractor-retries", "1",
            "--print", FormatsPrefix + "%(formats.:.{height,vcodec})j", "--", url
        });
        string data = null;
        string details;
        int exitCode = RunProcess(tools, folder, arguments, line =>
        {
            if (data == null && line.StartsWith(FormatsPrefix, StringComparison.Ordinal))
                data = line.Substring(FormatsPrefix.Length);
        }, null, out details);
        heights = new int[0];
        if (exitCode != 0)
        {
            message = "yt-dlp で画質を取得できませんでした。" + details;
            return exitCode;
        }
        if (!string.IsNullOrEmpty(data) && data != "NA" && data != "null")
        {
            var formats = Json.Deserialize<VideoFormat[]>(data);
            heights = formats.Where(format => format != null && format.height > 0 &&
                    format.height <= 65535 && format.vcodec != "none")
                .Select(format => format.height.Value).Distinct().OrderByDescending(height => height).ToArray();
        }
        message = "";
        return 0;
    }

    private static int Download(Tools tools, string folder, Request request, string cookieFile, out string message)
    {
        var arguments = CommonArguments(tools, cookieFile);
        arguments.AddRange(new[] {
            "--no-simulate", "--windows-filenames",
            "--no-overwrites", "--paths", ".", "--newline", "--progress", "--progress-delta", "0.5",
            "--progress-template", "download:" + ProgressPrefix + "%(progress._percent_str)s  %(progress._speed_str)s  ETA %(progress._eta_str)s",
            "--print", "after_move:" + FilePrefix + "%(filepath)j"
        });
        if (request.height.HasValue)
        {
            var height = request.height.Value.ToString(CultureInfo.InvariantCulture);
            var filter = "[height=" + height + "]";
            arguments.AddRange(new[] {
                "--format", "bv*" + filter + "+ba/b" + filter + "/bv" + filter,
                "--output", "%(title)s [%(id)s] [" + height + "p].%(ext)s"
            });
        }
        arguments.AddRange(new[] { "--", request.url });
        var fileCount = 0;
        string details;
        int exitCode = RunProcess(tools, folder, arguments, line =>
        {
            if (line.StartsWith(ProgressPrefix, StringComparison.Ordinal))
            {
                Send(new { type = "progress", message = line.Substring(ProgressPrefix.Length).Trim() });
            }
            else if (line.StartsWith(FilePrefix, StringComparison.Ordinal))
            {
                var file = new JavaScriptSerializer().Deserialize<string>(line.Substring(FilePrefix.Length));
                if (string.IsNullOrEmpty(file)) return;
                var path = Path.GetFullPath(Path.Combine(folder, file));
                if (!File.Exists(path)) return;
                fileCount++;
                Send(new { type = "file", path });
            }
        }, () => Send(new { type = "started", folder }), out details);
        if (exitCode == 0 && fileCount > 0)
        {
            message = "ダウンロードが完了しました。";
            return 0;
        }
        message = (exitCode == 0
            ? "保存したファイルを確認できませんでした。"
            : "yt-dlp でダウンロードできませんでした（終了コード " + exitCode + "）。") + details;
        return exitCode == 0 ? 1 : exitCode;
    }

    private static int RunProcess(Tools tools, string folder, List<string> arguments, Action<string> output,
        Action started, out string details)
    {
        var info = new ProcessStartInfo
        {
            FileName = tools.YtDlp,
            Arguments = string.Join(" ", arguments.Select(QuoteArgument)),
            WorkingDirectory = folder,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        info.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
        using (var process = new Process { StartInfo = info })
        {
            var recentErrors = new Queue<string>();
            process.OutputDataReceived += (sender, line) =>
            {
                if (line.Data != null) output(line.Data);
            };
            process.ErrorDataReceived += (sender, line) =>
            {
                if (string.IsNullOrWhiteSpace(line.Data)) return;
                if (recentErrors.Count == 8) recentErrors.Dequeue();
                recentErrors.Enqueue(line.Data.Substring(0, Math.Min(1500, line.Data.Length)));
            };
            process.Start();
            process.StandardInput.Close();
            if (started != null) started();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();

            var connection = new Thread(() =>
            {
                try
                {
                    while (Input.ReadByte() != -1) { }
                }
                catch (IOException) { }
                try { process.Kill(); }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
            }) { IsBackground = true };
            connection.Start();
            process.WaitForExit();

            details = recentErrors.Count == 0 ? "" : "\n" + string.Join("\n", recentErrors);
            return process.ExitCode;
        }
    }

    // Win32 uses backslashes before quotes (including the enclosing quote) as escapes.
    private static string QuoteArgument(string value)
    {
        var escaped = Regex.Replace(value, @"(\\*)""", "$1$1\\\"");
        escaped = Regex.Replace(escaped, @"(\\+)$", "$1$1");
        return "\"" + escaped + "\"";
    }
}
