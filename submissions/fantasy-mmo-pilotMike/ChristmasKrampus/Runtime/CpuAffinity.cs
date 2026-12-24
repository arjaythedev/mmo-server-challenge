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

    /// <summary>
    /// Default pin order over <paramref name="allowed"/>: one CPU per physical core first (cores in order of their
    /// lowest allowed CPU), then each core's second sibling, and so on. So workers 0..cores-1 never share a core,
    /// whatever the sibling numbering (n/n+4 on EC2 or 2k/2k+1). Without SMT this is <paramref name="allowed"/> itself.
    /// <paramref name="siblings"/> gives a CPU's <c>thread_siblings_list</c> ("4,12", "0-1", or "?").
    /// </summary>
    public static int[] SpreadOrder(int[] allowed, Func<int, string> siblings)
    {
        var allowedSet = new HashSet<int>(allowed);
        var seen = new HashSet<int>();
        var cores = new List<List<int>>();
        foreach (var cpu in allowed.Order())
        {
            if (seen.Contains(cpu))
                continue;
            var group = ParseCpuList(siblings(cpu)).Where(allowedSet.Contains).Order().ToList();
            if (!group.Contains(cpu))
                group = [cpu];
            foreach (var c in group)
                seen.Add(c);
            cores.Add(group);
        }

        var order = new List<int>(allowed.Length);
        for (var rank = 0; order.Count < allowedSet.Count; rank++)
        {
            foreach (var core in cores)
            {
                if (rank < core.Count)
                    order.Add(core[rank]);
            }
        }

        return order.ToArray();
    }

    /// <summary>Linux cpu list ("0,4", "0-3,8", ""), empty when unparsable.</summary>
    internal static List<int> ParseCpuList(string text)
    {
        var list = new List<int>();
        foreach (var part in text.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var dash = part.IndexOf('-');
            if (dash < 0)
            {
                if (int.TryParse(part, out var one))
                    list.Add(one);
                continue;
            }

            if (int.TryParse(part.AsSpan(0, dash), out var lo) && int.TryParse(part.AsSpan(dash + 1), out var hi) && hi >= lo && hi - lo < 1024)
            {
                for (var c = lo; c <= hi; c++)
                    list.Add(c);
            }
        }

        return list;
    }

    [LibraryImport("libc", SetLastError = true)]
    private static unsafe partial int sched_setaffinity(int pid, nuint cpusetsize, ulong* mask);

    [LibraryImport("libc", SetLastError = true)]
    private static unsafe partial int sched_getaffinity(int pid, nuint cpusetsize, ulong* mask);
}
