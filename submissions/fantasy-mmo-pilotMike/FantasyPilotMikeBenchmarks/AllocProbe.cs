using System.Buffers;
using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>One-shot alloc attribution for World.Step (run via Program --alloc-probe).</summary>
internal static class AllocProbe
{
    public static void Run()
    {
        // §6 table: 800 settled ≈ 2,000 bots; 2,000 settled ≈ 5,000 bots.
        foreach (var n in new[] { 800, 2_000 })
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
            long records = 0;
            var sw = Stopwatch.StartNew();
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
                records += world.LastStep.StateRecords;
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
                            $"pairs={world.LastStep.VisiblePairs} stateRecords={world.LastStep.StateRecords}");
                    }
                }

                foreach (var b in batches)
                    datagrams += b.Datagrams.Count;
            }

            sw.Stop();
            var avgRecords = records / iters;
            var nsPerRecord = avgRecords > 0
                ? sw.Elapsed.TotalNanoseconds / iters / avgRecords
                : 0;
            Console.WriteLine(
                $"swarmers={n} avgAlloc={sum / iters} maxAlloc={max} nonzero={nonzero}/{iters} " +
                $"avgDatagrams={datagrams / iters} visiblePairs={world.LastStep.VisiblePairs} " +
                $"avgStateRecords={avgRecords} nsPerRecord≈{nsPerRecord:F1} " +
                $"maxNseg={world.LastStep.MaxNseg}");
        }

        // Segmentation + reliable-chunk smoke (must stay 0-alloc after warm paths).
        {
            var near = DiscWorldSetup.CreateNearCrowd(120);
            uint tick = 20_000;
            near.TouchAll(tick);
            var before = GC.GetAllocatedBytesForCurrentThread();
            near.Step(tick);
            var after = GC.GetAllocatedBytesForCurrentThread();
            Console.WriteLine(
                $"nearCrowd120 alloc={after - before} maxNseg={near.LastStep.MaxNseg} " +
                $"stateRecords={near.LastStep.StateRecords}");
        }

        {
            var burst = DiscWorldSetup.CreateInfoBurstCrowd(160);
            uint tick = 30_000;
            burst.TryClearVisible(1);
            burst.TouchAll(tick);
            var before = GC.GetAllocatedBytesForCurrentThread();
            burst.Step(tick);
            var after = GC.GetAllocatedBytesForCurrentThread();
            Console.WriteLine(
                $"infoBurst160 alloc={after - before} maxReliableChunks={burst.LastStep.MaxReliableChunks}");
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
