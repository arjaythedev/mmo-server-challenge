using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Disc world at 500 / 2,000 / 5,000 settled swarmers.
/// Prints phase milliseconds and bytes allocated per Step. Parallel.For stays
/// off the tick until interest + pack is a serious share of the 50 ms budget
/// and Step has stopped allocating.
/// </summary>
internal static class PhaseProbe
{
    public static void Run()
    {
        foreach (var swarmers in new[] { 500, 2_000, 5_000 })
        {
            var world = DiscWorldSetup.CreateSettled(swarmers);
            var tick = 20_000u;
            for (var i = 0; i < 10; i++)
            {
                world.TouchAll(tick);
                world.Step(tick++);
            }

            const int steps = 40;
            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();
            var beforeFirst = GC.GetAllocatedBytesForCurrentThread();
            world.TouchAll(tick);
            world.Step(tick++);
            var firstAlloc = GC.GetAllocatedBytesForCurrentThread() - beforeFirst;
            var before = GC.GetAllocatedBytesForCurrentThread();
            long drain = 0, grid = 0, interest = 0, pack = 0;
            var wallStart = Stopwatch.GetTimestamp();
            var pairs = 0;
            var records = 0;
            for (var i = 0; i < steps; i++)
            {
                world.TouchAll(tick);
                world.Step(tick++);
                drain += world.LastStep.DrainTicks;
                grid += world.LastStep.GridTicks;
                interest += world.LastStep.InterestTicks;
                pack += world.LastStep.PackTicks;
                pairs += world.LastStep.VisiblePairs;
                records += world.LastStep.StateRecords;
            }

            var wall = Stopwatch.GetTimestamp() - wallStart;
            var allocated = GC.GetAllocatedBytesForCurrentThread() - before;
            var freq = Stopwatch.Frequency;
            Console.WriteLine(
                $"swarmers={swarmers} steps={steps} " +
                $"step_ms={Ms(wall / steps, freq):F3} " +
                $"drain_ms={Ms(drain / steps, freq):F3} grid_ms={Ms(grid / steps, freq):F3} " +
                $"interest_ms={Ms(interest / steps, freq):F3} pack_ms={Ms(pack / steps, freq):F3} " +
                $"pairs={pairs / steps} records={records / steps} " +
                $"first_alloc_B={firstAlloc} alloc_B_per_step={allocated / steps}");
        }
    }

    private static double Ms(long ticks, long frequency) => ticks * 1000.0 / frequency;
}
