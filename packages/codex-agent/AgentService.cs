using System;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Threading;

// LocalService can request a single pre-registered least-privilege task.
// No process in session 0 reads user profiles, tokens, or the vault.
internal sealed class AgentService : ServiceBase
{
    const string TaskName = "WebObsidianAgentSession";
    readonly object gate = new object();
    Timer timer;

    AgentService()
    {
        ServiceName = "WebObsidianAgent";
        CanStop = true;
        CanShutdown = true;
        AutoLog = false;
    }

    static void Release(object obj)
    {
        if (obj != null && Marshal.IsComObject(obj)) Marshal.FinalReleaseComObject(obj);
    }

    void CheckSession(object ignored)
    {
        lock (gate)
        {
            if (timer == null) return;
            dynamic scheduler = null, folder = null, task = null, instance = null;
            try
            {
                scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true));
                scheduler.Connect();
                folder = scheduler.GetFolder("\\");
                task = folder.GetTask(TaskName);
                // TASK_STATE_READY. No password is stored. The scheduler
                // resolves the logged-in owner of this task, never SYSTEM.
                if ((int)task.State == 3) instance = task.Run(null);
            }
            catch (COMException) { /* No user session or scheduler still starting. */ }
            finally
            {
                Release((object)instance);
                Release((object)task);
                Release((object)folder);
                Release((object)scheduler);
            }
        }
    }

    protected override void OnStart(string[] args)
    {
        lock (gate) timer = new Timer(CheckSession, null, 1500, 30000);
    }
    protected override void OnStop()
    {
        lock (gate)
        {
            if (timer != null) timer.Dispose();
            timer = null;
        }
    }
    protected override void OnShutdown() { OnStop(); }
    static void Main() { ServiceBase.Run(new AgentService()); }
}
