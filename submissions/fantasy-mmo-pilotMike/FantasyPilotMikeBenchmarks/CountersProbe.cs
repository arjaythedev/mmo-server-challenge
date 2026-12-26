using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Plan M2 gate parity: run settled Step under <c>dotnet-counters</c> (System.Runtime).
/// Invoked via <c>Program --counters-probe</c>.
/// </summary>
internal static class CountersProbe
{
    public static void Run(TimeSpan duration, int swarmers = 2_000)
    {
        var world = DiscWorldSetup.CreateSettled(swarmers);
        uint tick = 10_000;
        for (var i = 0; i < 64; i++)
        {
            world.TouchAll(tick);
            world.Step(tick++);
        }

        var pid = Environment.ProcessId;
        Console.WriteLine($"counters-probe PID={pid} swarmers={swarmers} duration={duration.TotalSeconds:0}s");
        Console.WriteLine(
            $"manual: dotnet-counters monitor --process-id {pid} --counters System.Runtime --refresh-interval 1");

        Process? counters = null;
        try
        {
            counters = Process.Start(new ProcessStartInfo
            {
                FileName = "dotnet-counters",
                Arguments =
                    $"monitor --process-id {pid} --counters System.Runtime --refresh-interval 1",
                UseShellExecute = false,
                RedirectStandardOutput = false,
                RedirectStandardError = false,
            });
        }
        catch (Exception ex)
        {
            Console.WriteLine($"dotnet-counters not started ({ex.Message}); continuing with GC totals only.");
        }

        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();
        var allocBefore = GC.GetTotalAllocatedBytes(precise: true);
        var sw = Stopwatch.StartNew();
        long steps = 0;
        long records = 0;
        while (sw.Elapsed < duration)
        {
            world.TouchAll(tick);
            world.Step(tick++);
            steps++;
            records += world.LastStep.StateRecords;
        }

        var allocAfter = GC.GetTotalAllocatedBytes(precise: true);
        sw.Stop();

        try
        {
            if (counters is { HasExited: false })
            {
                counters.Kill(entireProcessTree: true);
                counters.WaitForExit(2_000);
            }
        }
        catch
        {
            // ignore teardown races
        }

        var allocDelta = allocAfter - allocBefore;
        Console.WriteLine(
            $"steps={steps} elapsedMs={sw.ElapsedMilliseconds} " +
            $"avgStateRecords={records / Math.Max(1, steps)} " +
            $"visiblePairs={world.LastStep.VisiblePairs} maxNseg={world.LastStep.MaxNseg} " +
            $"processAllocBytes={allocDelta} (~{allocDelta / Math.Max(1, steps)} B/step process-wide)");
        Console.WriteLine(
            "Note: process-wide alloc includes counters IPC/console; prefer thread AllocProbe for Step-only.");
    }
}
