using System;
using System.IO;

// The desktop command chooses both paths. The web panel can only request an action.
internal static class LoginStartup
{
    const string Label = "拾火 · 登录 Windows 后进入省内存待机";
    const string Launcher = "Shihuo-Standby.exe";

    public static string Apply(string folder, string root, string action)
    {
        if (action != "status" && action != "enable" && action != "disable")
            throw new ArgumentException("Unknown login startup action");
        if (String.IsNullOrWhiteSpace(folder) || !Directory.Exists(folder))
            throw new DirectoryNotFoundException();

        string path = Path.Combine(folder, "Shihuo.lnk");
        string target = Path.Combine(root, Launcher);
        bool exists = File.Exists(path);
        if (!exists && action != "enable") return "off";
        if (exists && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            return "conflict";

        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        dynamic link = shell.CreateShortcut(path);
        if (exists) {
            if (link.Description != Label || !String.IsNullOrEmpty((string)link.Arguments) ||
                !String.Equals(Path.GetFileName((string)link.TargetPath), Launcher, StringComparison.OrdinalIgnoreCase))
                return "conflict";
            if (action == "disable") {
                File.Delete(path);
                return "off";
            }
            bool current = String.Equals((string)link.TargetPath, target, StringComparison.OrdinalIgnoreCase);
            if (current && File.Exists(target)) return "on";
            if (action == "status") return "moved";
        }
        if (!File.Exists(target)) return "missing";
        link.TargetPath = target;
        link.WorkingDirectory = root;
        link.Description = Label;
        link.Save();
        return Apply(folder, root, "status");
    }
}
