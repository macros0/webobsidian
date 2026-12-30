using System;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;

// Compiled as a Windows GUI executable. No shell is created, even when
// Windows Terminal is the default console host.
internal static class SessionHost
{
    static int Main(string[] args)
    {
        try
        {
            bool managed = args.Length == 5 && args[4] == "--service";
            if ((!managed && args.Length != 4) || args[2] != "run") return 2;
            string node = Path.GetFullPath(args[0]);
            string script = Path.GetFullPath(args[1]);
            string state = Path.GetFullPath(args[3]);
            if (Path.GetFileName(node) != "node.exe" || !File.Exists(node) ||
                !File.Exists(script) || state.Contains("\"") || script.Contains("\"")) return 2;
            string name = Path.GetFileName(script);
            if (name == "supervisor.mjs")
            {
                if (!File.Exists(Path.Combine(state, "supervisor.dpapi"))) return 3;
            }
            else if (managed || name != "agent.mjs" || !File.Exists(state)) return 3;

            var start = new ProcessStartInfo {
                FileName = node,
                Arguments = "\"" + script + "\" run \"" + state + "\"" + (managed ? " --service" : ""),
                WorkingDirectory = Path.GetDirectoryName(script),
                UseShellExecute = false,
                RedirectStandardInput = managed,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            using (var service = managed ? new ServiceController("WebObsidianAgent") : null)
            {
                if (managed && service.Status != ServiceControllerStatus.Running) return 4;
                using (var child = Process.Start(start))
                {
                    if (managed)
                    {
                        while (!child.WaitForExit(1500))
                        {
                            service.Refresh();
                            if (service.Status == ServiceControllerStatus.Running) continue;
                            // EOF tells the supervisor to drain both schedulers.
                            child.StandardInput.Close();
                            break;
                        }
                    }
                    child.WaitForExit();
                    return child.ExitCode;
                }
            }
        }
        catch (Exception) { return 1; }
    }
}
