using System.Buffers;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>One-shot alloc attribution for World.Step (run via Program --alloc-probe).</summary>
internal static class AllocProbe
{
    public static void Run()
    {
        foreach (var n in new[] { 500, 2_000 })
        {
            var world = DiscWorldSetup.CreateSettled(n);
            uint tick = 10_000;
            for (var i = 0; i < 256; i++)
            {
                world.TouchAll(tick);
                world.Step(tick++);
            }

            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();

            long sum = 0;
            long max = 0;
            var datagrams = 0;
            var nonzero = 0;
            const int iters = 64;
            for (var i = 0; i < iters; i++)
            {
                // Cross a hotspot period mid-run to prove coalesce is 0-alloc.
                if (i == 16)
                    world.TriggerHotspotJumpForBench();

                world.TouchAll(tick);
                var before = GC.GetAllocatedBytesForCurrentThread();
                var batches = world.Step(tick++);
                var after = GC.GetAllocatedBytesForCurrentThread();
                var delta = after - before;
                sum += delta;
                if (delta > max)
                    max = delta;
                if (delta > 0)
                {
                    nonzero++;
                    if (nonzero <= 8)
                    {
                        var dCount = 0;
                        foreach (var b in batches)
                            dCount += b.Datagrams.Count;
                        Console.WriteLine(
                            $"  alloc tick={tick - 1} delta={delta} datagrams={dCount} " +
                            $"pairs={world.VisiblePairsThisTick}");
                    }
                }

                foreach (var b in batches)
                    datagrams += b.Datagrams.Count;
            }

            Console.WriteLine(
                $"swarmers={n} avgAlloc={sum / iters} maxAlloc={max} nonzero={nonzero}/{iters} " +
                $"avgDatagrams={datagrams / iters} visiblePairs={world.VisiblePairsThisTick}");
        }

        foreach (var n in new[] { 100, 1_000, 4_000 })
        {
            var held = new byte[n][];
            for (var i = 0; i < n; i++)
                held[i] = ArrayPool<byte>.Shared.Rent(256);
            for (var i = 0; i < n; i++)
                ArrayPool<byte>.Shared.Return(held[i]);

            var before = GC.GetAllocatedBytesForCurrentThread();
            for (var i = 0; i < n; i++)
                held[i] = ArrayPool<byte>.Shared.Rent(256);
            var after = GC.GetAllocatedBytesForCurrentThread();
            Console.WriteLine($"ArrayPool rent {n}x256 after return-all: allocated={after - before}");
        }
    }
}
