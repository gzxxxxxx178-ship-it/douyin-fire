using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("拾火")]
[assembly: System.Reflection.AssemblyProduct("拾火")]
[assembly: System.Reflection.AssemblyVersion("0.3.2.0")]

internal sealed class Tray : ApplicationContext
{
    readonly Process node = new Process();
    readonly NotifyIcon icon = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly Control dispatch = new Control();
    readonly ToolStripItem status;
    bool stopping, disposed;

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr handle);

    static Icon MakeIcon()
    {
        using (var bitmap = new Bitmap(32,32))
        using (var g = Graphics.FromImage(bitmap))
        using (var path = new GraphicsPath())
        using (var orange = new SolidBrush(Color.FromArgb(255,95,43)))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            path.AddBezier(12,1,26,8,19,14,26,9);
            path.AddBezier(26,9,36,24,24,31,16,31);
            path.AddBezier(16,31,5,31,0,21,7,11);
            path.AddBezier(7,11,10,21,16,10,12,1);
            g.FillPath(orange,path);
            g.FillEllipse(Brushes.LemonChiffon,11,18,10,12);
            IntPtr handle = bitmap.GetHicon();
            try { using (var borrowed = Icon.FromHandle(handle)) return (Icon)borrowed.Clone(); }
            finally { DestroyIcon(handle); }
        }
    }

    public Tray()
    {
        var launcher = typeof(Tray).Assembly.Location;
        var root = Path.GetDirectoryName(launcher);
        var bundled = Path.Combine(root, "runtime", "node.exe");
        bool standby = Path.GetFileNameWithoutExtension(launcher)
            .EndsWith("-Standby",StringComparison.OrdinalIgnoreCase);
        node.StartInfo = new ProcessStartInfo {
            FileName = File.Exists(bundled) ? bundled : "node.exe",
            WorkingDirectory = root,
            Arguments = "src/main.js --tray" + (standby ? " --standby" : ""),
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        dispatch.CreateControl();
        status = menu.Items.Add("拾火 · 启动中");
        status.Enabled = false;
        menu.Items.Add("打开管理页",null,delegate { Send("wake"); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出并停止调度",null,delegate { Send("exit"); });
        icon.ContextMenuStrip = menu;
        icon.Icon = MakeIcon();
        icon.MouseDoubleClick += delegate(object sender, MouseEventArgs e) {
            if (e.Button == MouseButtons.Left) Send("wake");
        };
        node.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
            if (e.Data == "panel" || e.Data == "standby")
                dispatch.BeginInvoke((Action)delegate {
                    if (stopping) return;
                    status.Text = icon.Text = e.Data == "panel" ? "拾火 · 管理页已打开" : "拾火 · 省内存待机";
                    icon.Visible = true;
                });
        };
        node.EnableRaisingEvents = true;
        node.Exited += delegate {
            dispatch.BeginInvoke((Action)delegate {
                icon.Visible = false;
                if (node.ExitCode != 0 && !stopping) ShowFailure();
                ExitThread();
            });
        };
        node.Start();
        node.BeginErrorReadLine();
        node.BeginOutputReadLine();
    }

    void Send(string request)
    {
        if (stopping || node.HasExited) return;
        try {
            node.StandardInput.WriteLine(request);
            if (request == "exit") {
                stopping = true;
                icon.Text = status.Text = "拾火 · 正在退出";
                menu.Enabled = false;
            }
        } catch (IOException) { /* Exited handles a closed pipe. */ }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !disposed) {
            disposed = true;
            icon.Visible = false;
            var flame = icon.Icon;
            icon.Dispose();
            if (flame != null) flame.Dispose();
            menu.Dispose();
            dispatch.Dispose();
            node.Dispose();
        }
        base.Dispose(disposing);
    }

    static void ShowFailure()
    {
        MessageBox.Show("拾火无法运行。请检查是否完整解压、Edge 是否可用及本机数据目录是否可写。源码版请先双击启动拾火.cmd 安装依赖。",
            "拾火",MessageBoxButtons.OK,MessageBoxIcon.Warning);
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--login-startup") {
            try {
                string folder = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
                string root = Path.GetDirectoryName(typeof(Tray).Assembly.Location);
                Console.WriteLine(LoginStartup.Apply(folder, root, args[1]));
                return 0;
            } catch (Exception) { return 1; }
        }
        try {
            Application.EnableVisualStyles();
            using (var app = new Tray()) Application.Run(app);
            return 0;
        } catch (Exception) {
            ShowFailure();
            return 1;
        }
    }
}
