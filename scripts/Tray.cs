using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("拾火")]
[assembly: System.Reflection.AssemblyProduct("拾火")]
[assembly: System.Reflection.AssemblyVersion("0.10.1.0")]

internal sealed class Tray : ApplicationContext
{
    Process node;
    readonly Timer retry = new Timer();
    readonly Timer watchdog = new Timer();
    int missingPulses;
    bool watchingNetwork;
    readonly ToolStripItem pause, resume;
    readonly ToolStripMenuItem issues = new ToolStripMenuItem("查看异常");
    readonly int[] delays = {2000,8000,30000};
    int failures;
    DateTime launched;
    bool ready;
    public Action<string,ToolTipIcon> Notify;
    readonly System.Collections.Generic.Dictionary<string,DateTime> alerts =
        new System.Collections.Generic.Dictionary<string,DateTime>();
    readonly NotifyIcon icon = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly Control dispatch = new Control();
    readonly ToolStripItem status;
    string summary = "", color = "orange";
    bool stopping, disposed;

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr handle);

    static Icon MakeIcon(Color tint)
    {
        using (var bitmap = new Bitmap(32,32))
        using (var g = Graphics.FromImage(bitmap))
        using (var path = new GraphicsPath())
        using (var brush = new SolidBrush(tint))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            path.AddBezier(12,1,26,8,19,14,26,9);
            path.AddBezier(26,9,36,24,24,31,16,31);
            path.AddBezier(16,31,5,31,0,21,7,11);
            path.AddBezier(7,11,10,21,16,10,12,1);
            g.FillPath(brush,path);
            g.FillEllipse(Brushes.LemonChiffon,11,18,10,12);
            IntPtr handle = bitmap.GetHicon();
            try { using (var borrowed = Icon.FromHandle(handle)) return (Icon)borrowed.Clone(); }
            finally { DestroyIcon(handle); }
        }
    }

    public Tray()
    {
        var launcher = typeof(Tray).Assembly.Location;
        bool standby = Path.GetFileNameWithoutExtension(launcher)
            .EndsWith("-Standby",StringComparison.OrdinalIgnoreCase);
        dispatch.CreateControl();
        status = menu.Items.Add("拾火 · 启动中");
        status.Enabled = false;
        menu.Items.Add("打开管理页",null,delegate { Send("wake"); });
        menu.Items.Add(new ToolStripSeparator());
        pause=menu.Items.Add("暂停全部定时",null,delegate { Send("pause"); });
        resume=menu.Items.Add("恢复定时",null,delegate { Send("resume"); });
        pause.Enabled=resume.Enabled=false;
        menu.Items.Add(issues);
        // Reuse fixed rows. No profile, names, chats or Edge access from the menu.
        for(int i=0;i<8;i++) issues.DropDownItems.Add("").Enabled=false;
        SetIssues("0000000",0,0);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出并停止调度",null,delegate { Send("exit"); });
        icon.ContextMenuStrip = menu;
        icon.Icon = MakeIcon(Color.FromArgb(255,120,24));
        Notify=delegate(string text,ToolTipIcon level) { icon.ShowBalloonTip(6000,"拾火 · 续火助手",text,level); };
        icon.MouseDoubleClick += delegate(object sender, MouseEventArgs e) {
            if (e.Button == MouseButtons.Left) Send("wake");
        };
        icon.BalloonTipClicked += delegate { Send("wake"); };
        retry.Tick += delegate {
            retry.Stop();
            if (stopping || disposed) return;
            try { Launch(true); }
            catch { Recover(); }
        };
        watchdog.Interval=15000;
        watchdog.Tick+=delegate { CheckHealth(); };
        Launch(standby);
    }

    // Only lifecycle codes are written here. Never log child output or arguments.
    void Record(string code)
    {
        try {
            string dir = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "Shihuo");
            Directory.CreateDirectory(dir);
            string file = Path.Combine(dir,"lifecycle.log");
            if (File.Exists(file) && new FileInfo(file).Length > 32768) File.WriteAllText(file,"");
            File.AppendAllText(file,DateTime.UtcNow.ToString("u")+" "+code+Environment.NewLine);
        } catch (Exception) { /* Diagnostics are optional. */ }
    }

    void Alert(string kind)
    {
        string text;
        switch (kind) {
            case "login": text = "相关账号已暂停。请在账号管理中切换到该账号，重新登录并验证恢复。"; break;
            case "stalled": text = "调度长时间无响应。若仍未恢复，拾火会自动重启调度进程。"; break;
            case "switch": text = "切换失败，已尝试重新打开原账号。请检查目标账号的浏览器资料。"; break;
            case "control": text = "定时开关未更新。请等待当前操作完成，检查后重试。"; break;
            case "restored": text = "配置已从本机备份恢复。计划已暂停，今天不会重复执行，请核对设置。"; break;
            case "backup": text = "计划备份未能更新。请检查本机磁盘和写入权限。"; break;
            case "failed": text = "任务未进入发送阶段。请查看执行记录，排查后再手动补发。"; break;
            case "offline": text = "暂时无法连接抖音，未发送。当天恢复联网后将自动重试。"; break;
            case "uncertain": text = "发送结果待核对，今天不会再次发送。请查看抖音聊天记录。"; break;
            case "storage": text = "本地记录写入失败，调度已停止。请检查磁盘并重启拾火。"; break;
            case "update": text = "发现新版。打开管理页查看 GitHub 更新说明。"; break;
            case "recovered": text = "调度进程已恢复，正在省内存待机。请核对中断时的执行记录。"; break;
            default: return;
        }
        DateTime last;
        if (alerts.TryGetValue(kind,out last) && (DateTime.UtcNow-last).TotalMinutes<5) return;
        alerts[kind]=DateTime.UtcNow;
        icon.Visible=true;
        try { Notify(text,
            kind=="update" || kind=="recovered" ? ToolTipIcon.Info : ToolTipIcon.Warning); }
        catch (Exception) { /* Notifications can be unavailable during sign-out. */ }
    }

    static string FormatTip(string heading, string body)
    {
        if (body.Length==0) return heading;
        if (heading.Length+1+body.Length>63)
            heading=heading.Contains("待机") ? "拾火 · 待机" : "拾火 · 面板";
        if (heading.Length+1+body.Length>63) heading="拾火";
        return heading+"\n"+body;
    }

    void UpdateTip()
    {
        string tip=FormatTip(status.Text,summary);
        if (icon.Text!=tip) icon.Text=tip;
    }

    void PaintFlame(string name)
    {
        if (color==name) return;
        Color tint;
        switch (name) {
            case "orange": tint=Color.FromArgb(255,120,24); break;
            case "green": tint=Color.FromArgb(13,173,105); break;
            case "red": tint=Color.FromArgb(229,33,61); break;
            case "gray": tint=Color.FromArgb(138,145,157); break;
            default: return;
        }
        var previous=icon.Icon;
        icon.Icon=MakeIcon(tint);
        color=name;
        previous.Dispose();
    }

    void SetIssues(string flags,int failed,int uncertain)
    {
        string[] messages={
            flags[4]=='1' ? "调度停止 · 请检查本机配置" : "",
            flags[3]=='1' ? "需重新登录 · 请打开管理页验证" : "",
            flags[2]=='1' ? "连接中断 · 等待重试" : "",
            flags[5]=='1' ? "备份写入异常 · 请检查磁盘" : "",
            flags[6]=='1' ? "已从备份恢复 · 请核对计划" : "",
            failed>0 ? "失败 "+failed+" 项 · 请检查执行记录" : "",
            uncertain>0 ? "待核对 "+uncertain+" 项 · 当天不重发" : ""
        };
        int shown=0;
        foreach(string item in messages) {
            if(item.Length==0) continue;
            var row=issues.DropDownItems[shown++];
            row.Text=item;
            row.Available=true;
        }
        issues.Text=shown>0 ? "查看异常" : "查看异常 · 暂无";
        if(shown==0) {
            var row=issues.DropDownItems[shown++];
            row.Text="暂无异常记录";
            row.Available=true;
        }
        for(int i=shown;i<issues.DropDownItems.Count;i++) issues.DropDownItems[i].Available=false;
    }

    void OnNetworkChange(object sender, NetworkAvailabilityEventArgs e)
    {
        if(e.IsAvailable) Post(delegate { if(watchingNetwork) Send("online"); });
    }

    void WatchNetwork(bool on)
    {
        if(watchingNetwork==on) return;
        try {
            if(on) NetworkChange.NetworkAvailabilityChanged+=OnNetworkChange;
            else NetworkChange.NetworkAvailabilityChanged-=OnNetworkChange;
            watchingNetwork=on;
        } catch { /* The timed retry path remains active. */ }
    }

    // Count actual timer ticks, not elapsed wall time. A sleep/resume or clock
    // adjustment cannot cause an immediate worker restart.
    void CheckHealth()
    {
        if(stopping || disposed || node==null || node.HasExited) return;
        if(++missingPulses==6) Alert("stalled");
        if(missingPulses<8) return;
        missingPulses=0;
        try {
            Record("worker-timeout");
            node.Kill(); // Only our child. The Exited handler owns bounded recovery.
        } catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { Alert("stalled"); }
    }

    void Receive(string line)
    {
        if (line=="pulse") { missingPulses=0; return; }
        if (line.StartsWith("controls:",StringComparison.Ordinal)) {
            var parts=line.Split(':');
            int failed,uncertain;
            if(parts.Length!=4 || parts[1].Length!=7 || parts[1].Trim('0','1').Length!=0 ||
                !int.TryParse(parts[2],out failed) || !int.TryParse(parts[3],out uncertain)) return;
            var flags=parts[1];
            pause.Enabled=flags[0]=='1';
            resume.Enabled=flags[1]=='1';
            SetIssues(flags,failed,uncertain);
            WatchNetwork(flags[2]=='1');
            return;
        }
        if (line == "panel" || line == "standby") {
            status.Text = line == "panel" ? "拾火 · 管理页已打开" : "拾火 · 省内存待机";
            UpdateTip();
            icon.Visible = true;
            Record(line);
            if (!ready && failures>0) Alert("recovered");
            ready=true;
        } else if (line.StartsWith("stats:",StringComparison.Ordinal)) {
            string[] fields=line.Split(new char[]{':'},3);
            if (fields.Length!=3 || fields[2].Length>60) return;
            summary=fields[2].Replace('|','\n');
            PaintFlame(fields[1]);
            UpdateTip();
        } else if (line=="panel-closed") Record("panel-closed");
        else if (line.StartsWith("alert:",StringComparison.Ordinal)) Alert(line.Substring(6));
    }

    void Recover()
    {
        watchdog.Stop();
        WatchNetwork(false);
        pause.Enabled=resume.Enabled=false;
        SetIssues("0000100",0,0);
        if (stopping || disposed) return;
        if (failures>=delays.Length) {
            Record("recovery-limit");
            icon.Visible=false;
            MessageBox.Show("调度连续异常，已停止恢复。请检查磁盘、程序文件和本地配置，然后重新启动拾火。",
                "拾火",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            ExitThread();
            return;
        }
        icon.Visible=true;
        summary="";
        PaintFlame("red");
        status.Text=icon.Text="拾火 · 正在恢复调度";
        retry.Interval=delays[failures++];
        retry.Start();
    }

    void Post(Action action)
    {
        try { dispatch.BeginInvoke((Action)delegate { if (!disposed) action(); }); }
        catch (InvalidOperationException) { /* The tray was already disposed. */ }
    }

    void Launch(bool standby)
    {
        string root = Path.GetDirectoryName(typeof(Tray).Assembly.Location);
        string bundled = Path.Combine(root, "runtime", "node.exe");
        ready=false;
        launched=DateTime.UtcNow;
        var child = new Process();
        node=child;
        child.StartInfo = new ProcessStartInfo {
            FileName = File.Exists(bundled) ? bundled : "node.exe",
            WorkingDirectory = root,
            StandardOutputEncoding = System.Text.Encoding.UTF8,
            Arguments = "src/main.js --tray" + (standby ? " --standby" : ""),
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
            if (e.Data!=null) Post(delegate { if (!stopping && node==child) Receive(e.Data); });
        };
        child.EnableRaisingEvents=true;
        child.Exited += delegate { Post(delegate {
            if (node!=child) return;
            if (stopping || (!ready && child.ExitCode==0)) {
                if (stopping) Record("exit-requested");
                icon.Visible=false;
                ExitThread();
                return;
            }
            if ((DateTime.UtcNow-launched).TotalMinutes>=10) failures=0;
            Record("worker-exit "+child.ExitCode);
            child.Dispose();
            node=null;
            Recover();
        }); };
        try { child.Start(); }
        catch { child.Dispose(); node=null; throw; }
        child.BeginErrorReadLine();
        child.BeginOutputReadLine();
        missingPulses=0;
        watchdog.Start();
    }

    void Send(string request)
    {
        if (stopping) return;
        if (node==null || node.HasExited) {
            if (request=="exit") {
                stopping=true;
                retry.Stop();
                Record("exit-requested");
                ExitThread();
            }
            return;
        }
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
            WatchNetwork(false);
            watchdog.Dispose();
            retry.Dispose();
            icon.Visible = false;
            var flame = icon.Icon;
            icon.Dispose();
            if (flame != null) flame.Dispose();
            menu.Dispose();
            dispatch.Dispose();
            if (node!=null) node.Dispose();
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
