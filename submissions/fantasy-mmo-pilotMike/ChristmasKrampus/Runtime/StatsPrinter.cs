using ChristmasKrampus.Simulation;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// KRAMPUS_STATS=1: one line every 5 s from a background thread (never the tick path). Counters are read racily.
/// <c>cpu_ms</c> is process user+system time (<see cref="Environment.CpuUsage"/>, the same as /proc/self/stat
/// utime+stime); <c>walloc</c> sums the workers' own <c>GC.GetAllocatedBytesForCurrentThread</c>, which
/// excludes this printer; <c>alloc</c> is the process-wide total.
/// </summary>
internal static class StatsPrinter
{
    public static void Start(Team team, ManualResetEventSlim stop)
    {
        var t = new Thread(() => Run(team, stop)) { IsBackground = true, Name = "krampus-stats" };
        t.Start();
    }

    private static void Run(Team team, ManualResetEventSlim stop)
    {
        var started = Environment.TickCount64;
        var players = team.World.Players;
        while (!stop.Wait(5000))
        {
            var welcomed = 0;
            var hw = Math.Min(team.World.HighWater, players.Cap);
            for (var i = 0; i < hw; i++)
            {
                if (players.State[i] == SlotState.Welcomed)
                    welcomed++;
            }

            long walloc = 0, tx = 0, txFail = 0, rx = 0, pool = 0;
            foreach (var w in team.Workers)
            {
                walloc += Volatile.Read(ref w.Stats.ThreadAllocatedBytes);
                tx += Volatile.Read(ref w.Stats.TxDatagrams);
                txFail += Volatile.Read(ref w.Stats.SendFailed);
                rx += Volatile.Read(ref w.Stats.RxDatagrams);
                pool += Volatile.Read(ref w.Stats.PoolAllocated);
            }

            var cpu = Environment.CpuUsage.TotalTime.TotalMilliseconds;
            Console.WriteLine(
                $"stats t={(Environment.TickCount64 - started) / 1000.0:F1} ticks={team.TicksRun} skipped={team.Clock.Skipped} "
                + $"players={welcomed} gc={GC.CollectionCount(0)}/{GC.CollectionCount(1)}/{GC.CollectionCount(2)} "
                + $"alloc={GC.GetTotalAllocatedBytes(false)} walloc={walloc} pool={pool} cpu_ms={cpu:F0} "
                + $"rx={rx} tx={tx} txfail={txFail}");
        }
    }
}
