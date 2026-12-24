using System.Runtime.InteropServices;

namespace ChristmasKrampus.Runtime;

/// <summary>Linux <c>sched_setaffinity</c> for the calling thread. Startup only.</summary>
internal static partial class CpuAffinity
{
    /// <summary>Pin the calling thread to <paramref name="cpu"/>. Returns false (and leaves it unpinned) on failure.</summary>
    public static unsafe bool PinCurrentThread(int cpu)
    {
        if (!OperatingSystem.IsLinux() || cpu < 0 || cpu >= 1024)
            return false;
        var mask = stackalloc ulong[16]; // cpu_set_t, 1024 bits
        for (var i = 0; i < 16; i++)
            mask[i] = 0;
        mask[cpu >> 6] = 1UL << (cpu & 63);
        return sched_setaffinity(0, 128, mask) == 0;
    }

    /// <summary>CPUs this process may run on (the harness's taskset), lowest first.</summary>
    public static unsafe int[] AllowedCpus()
    {
        if (!OperatingSystem.IsLinux())
            return Enumerable.Range(0, Environment.ProcessorCount).ToArray();
        var mask = stackalloc ulong[16];
        if (sched_getaffinity(0, 128, mask) != 0)
            return Enumerable.Range(0, Environment.ProcessorCount).ToArray();
        var cpus = new List<int>();
        for (var cpu = 0; cpu < 1024; cpu++)
        {
            if ((mask[cpu >> 6] & (1UL << (cpu & 63))) != 0)
                cpus.Add(cpu);
        }

        return cpus.ToArray();
    }

    /// <summary>
    /// <c>/sys/devices/system/cpu/cpuN/topology/thread_siblings_list</c> (e.g. <c>4,12</c> on an SMT box), or "?"
    /// when it cannot be read.
    /// </summary>
    public static string ThreadSiblings(int cpu)
    {
        try
        {
            var path = $"/sys/devices/system/cpu/cpu{cpu}/topology/thread_siblings_list";
            return File.Exists(path) ? File.ReadAllText(path).Trim() : "?";
        }
        catch (IOException)
        {
            return "?";
        }
        catch (UnauthorizedAccessException)
        {
            return "?";
        }
    }

    [LibraryImport("libc", SetLastError = true)]
    private static unsafe partial int sched_setaffinity(int pid, nuint cpusetsize, ulong* mask);

    [LibraryImport("libc", SetLastError = true)]
    private static unsafe partial int sched_getaffinity(int pid, nuint cpusetsize, ulong* mask);
}
