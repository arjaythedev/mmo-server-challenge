using System.Diagnostics;
using ChristmasKrampus.Runtime;

namespace ChristmasKrampusTests;

public class RuntimeTests
{
    [Test]
    public void BarrierWithOneParticipantIsNoOp()
    {
        var b = new WorkerBarrier(1);
        for (var i = 0; i < 1000; i++)
            b.SignalAndWait();
        Assert.That(b.Phase, Is.EqualTo(0));
    }

    [Test]
    public void BarrierKeepsWorkersInLockstep()
    {
        const int n = 4;
        const int rounds = 20_000;
        var b = new WorkerBarrier(n);
        var counters = new int[n];
        var failures = 0;
        var threads = new Thread[n];
        for (var w = 0; w < n; w++)
        {
            var me = w;
            threads[w] = new Thread(() =>
            {
                for (var r = 0; r < rounds; r++)
                {
                    Volatile.Write(ref counters[me], r + 1);
                    b.SignalAndWait();
                    // Everyone has finished round r before anyone starts round r + 1.
                    for (var o = 0; o < n; o++)
                    {
                        var c = Volatile.Read(ref counters[o]);
                        if (c < r + 1 || c > r + 2)
                            Interlocked.Increment(ref failures);
                    }

                    b.SignalAndWait();
                }
            });
        }

        foreach (var t in threads)
            t.Start();
        foreach (var t in threads)
            Assert.That(t.Join(TimeSpan.FromSeconds(60)), Is.True);
        Assert.That(failures, Is.EqualTo(0));
        Assert.That(b.Phase, Is.EqualTo(2 * rounds));
    }

    [Test]
    public void ClockSkipsOnlyPastCatchup()
    {
        var clock = new TickClock(1);
        clock.Start(0);
        var interval = Stopwatch.Frequency / 20;
        // On time: next.
        Assert.That(clock.Advance(5, clock.Deadline(6) - 1), Is.EqualTo(6u));
        // One interval late: still next (K = 1).
        Assert.That(clock.Advance(5, clock.Deadline(6) + interval), Is.EqualTo(6u));
        // More than one interval late: jump to the elapsed tick.
        Assert.That(clock.Advance(5, clock.Deadline(9) + 1), Is.EqualTo(9u));
        Assert.That(clock.Skipped, Is.EqualTo(3));
    }

    [Test]
    public void ClockNeverSkipsWithCatchupZero()
    {
        var clock = new TickClock(0);
        clock.Start(0);
        Assert.That(clock.Advance(5, clock.Deadline(100)), Is.EqualTo(6u));
        Assert.That(clock.Skipped, Is.EqualTo(0));
    }

    [Test]
    public void PortsAreOwnedModuloWorkers()
    {
        var config = new KrampusConfig { Workers = 3 };
        var team = new Team(config, 3);
        Assert.That(team.Workers[0].Ports, Is.EqualTo(new[] { 0, 3, 6, 9, 12, 15 }));
        Assert.That(team.Workers[1].Ports, Is.EqualTo(new[] { 1, 4, 7, 10, 13 }));
        Assert.That(team.Workers[2].Ports, Is.EqualTo(new[] { 2, 5, 8, 11, 14 }));
    }

    [Test]
    public void TeamTicksAndStops()
    {
        var config = new KrampusConfig { Workers = 2, Pin = false };
        var team = new Team(config, 2);
        var p2 = 0;
        team.Phase2 = _ => Interlocked.Increment(ref p2);
        team.Start();
        Thread.Sleep(220);
        team.Stop(TimeSpan.FromSeconds(2));
        Assert.That(team.TicksRun, Is.InRange(3, 8));
        Assert.That(p2, Is.EqualTo(team.TicksRun));
    }

    [Test]
    public void SpreadOrderPutsOneWorkerPerCoreFirst()
    {
        int[] all = [0, 1, 2, 3, 4, 5, 6, 7];
        // EC2 style: n pairs with n + 4.
        Assert.That(CpuAffinity.SpreadOrder(all, c => $"{c % 4},{c % 4 + 4}"), Is.EqualTo(new[] { 0, 1, 2, 3, 4, 5, 6, 7 }));
        // Adjacent siblings: 2k pairs with 2k + 1 (range syntax).
        Assert.That(CpuAffinity.SpreadOrder(all, c => $"{c & ~1}-{c | 1}"), Is.EqualTo(new[] { 0, 2, 4, 6, 1, 3, 5, 7 }));
        // No SMT (the local box): the allowed set as is; unreadable topology too.
        Assert.That(CpuAffinity.SpreadOrder([4, 5, 6, 7], c => $"{c}"), Is.EqualTo(new[] { 4, 5, 6, 7 }));
        Assert.That(CpuAffinity.SpreadOrder([4, 5, 6, 7], _ => "?"), Is.EqualTo(new[] { 4, 5, 6, 7 }));
        // A sibling outside the allowed set is ignored.
        Assert.That(CpuAffinity.SpreadOrder([4, 5, 12], c => c is 4 or 12 ? "4,12" : "5,13"), Is.EqualTo(new[] { 4, 5, 12 }));
    }

    [Test]
    public void WorkersWrapOverAllowedCpusWhenOversubscribed()
    {
        var team = new Team(new KrampusConfig { Workers = 8, CpuMap = [4, 5, 6, 7] }, 8);
        Assert.That(team.WorkerCpus, Is.EqualTo(new[] { 4, 5, 6, 7, 4, 5, 6, 7 }));
        Assert.That(team.Oversubscribed, Is.True);
        Assert.That(team.TopologyLine(), Does.Contain("workers 8").And.Contain("w7:7").And.Contain("cpu4:["));
    }

    [Test]
    public void ConfigParsesEnvironment()
    {
        var env = new Dictionary<string, string>
        {
            ["PORT"] = "7100",
            ["HOTSPOT_SEED"] = "18446744073709551615",
            ["KRAMPUS_WORKERS"] = "1",
            ["KRAMPUS_PIN"] = "0",
            ["KRAMPUS_CPU_MAP"] = "0,2,4,6",
            ["TICK_CATCHUP"] = "0",
            ["KEEP_RADIUS"] = "150",
        };
        var c = KrampusConfig.FromLookup(k => env.GetValueOrDefault(k));
        Assert.That(c.Port, Is.EqualTo(7100));
        Assert.That(c.HotspotSeed, Is.EqualTo(ulong.MaxValue));
        Assert.That(c.Workers, Is.EqualTo(1));
        Assert.That(c.Pin, Is.False);
        Assert.That(c.CpuMap, Is.EqualTo(new[] { 0, 2, 4, 6 }));
        Assert.That(c.TickCatchup, Is.EqualTo(0));
        Assert.That(c.KeepRadius, Is.EqualTo(150f));
        Assert.That(c.TerrainPath, Is.Null);
    }
}
