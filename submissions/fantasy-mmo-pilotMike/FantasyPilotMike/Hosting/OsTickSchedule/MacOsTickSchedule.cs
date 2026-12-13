using System.Runtime.InteropServices;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting.TickSchedule;

namespace FantasyPilotMike.Hosting.OsTickSchedule;

public sealed class MacOsTickSchedule : IOsTickSchedule
{
    private int _tickSchedulingApplied;
    private int _tickSchedulingLogged;
    
    public bool TickScheduleApplied => _tickSchedulingApplied != 0;
    
    /// <summary>
    /// Interactive QoS does not stop timer coalescing for a background launch:
    /// <c>Sleep(50)</c> returns about 125 ms, the clock catch-up publishes two
    /// snapshots back to back, and the slot drops the one egress has not taken.
    /// A preemptible time constraint keeps that sleep on the 50 ms grid.
    /// </summary>
    /// <returns>Whether an application was performed</returns>
    public void ApplyTickScheduling()
    {
        var qos = pthread_set_qos_class_self_np(QosClassUserInteractive, relativePriority: 0);
        var constraint = TryApplyTimeConstraint();
        
        if (constraint == 0) _tickSchedulingApplied = 1;

        if (constraint == 0 || _tickSchedulingLogged == 0)
        {
            _tickSchedulingLogged = 1;
            Console.WriteLine($"tick scheduling qos={qos} time_constraint={constraint}");
        }
    }

    private static int TryApplyTimeConstraint()
    {
        if (mach_timebase_info(out var scale) != 0 || scale.Denom == 0)
            return -1;

        var policy = new TimeConstraintPolicy
        {
            Period = MillisecondsToAbsolute(ProtocolConstants.TickIntervalMs, scale),
            Computation = MillisecondsToAbsolute(40, scale),
            Constraint = MillisecondsToAbsolute(48, scale),
            Preemptible = 1,
        };
        return thread_policy_set(
            pthread_mach_thread_np(pthread_self()),
            ThreadTimeConstraintPolicy,
            ref policy,
            ThreadTimeConstraintPolicyCount);
    }
    
    private const int QosClassUserInteractive = 0x21;
    private const int ThreadTimeConstraintPolicy = 2;
    private const uint ThreadTimeConstraintPolicyCount = 4;

    private static uint MillisecondsToAbsolute(int milliseconds, MachTimebase scale) =>
        (uint)((ulong)milliseconds * 1_000_000UL * scale.Denom / scale.Numer);

    [StructLayout(LayoutKind.Sequential)]
    private struct MachTimebase
    {
        public uint Numer;
        public uint Denom;
    }
    
    [StructLayout(LayoutKind.Sequential)]
    private struct TimeConstraintPolicy
    {
        public uint Period;
        public uint Computation;
        public uint Constraint;
        public int Preemptible;
    }
    
    [DllImport("/usr/lib/libSystem.dylib", EntryPoint = "pthread_set_qos_class_self_np")]
    private static extern int pthread_set_qos_class_self_np(int qosClass, int relativePriority);
    
    [DllImport("/usr/lib/libSystem.dylib")]
    private static extern IntPtr pthread_self();

    [DllImport("/usr/lib/libSystem.dylib")]
    private static extern uint pthread_mach_thread_np(IntPtr thread);

    [DllImport("/usr/lib/libSystem.dylib")]
    private static extern int mach_timebase_info(out MachTimebase scale);

    [DllImport("/usr/lib/libSystem.dylib")]
    private static extern int thread_policy_set(
        uint thread,
        int flavor,
        ref TimeConstraintPolicy policy,
        uint count);
}