using System.Diagnostics;
using ChristmasKrampus.Contracts;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Visibility;

namespace ChristmasKrampusTests;

/// <summary>
/// K3 micro-benchmark (Stopwatch, single thread): interest CPU per viewer-tick of the K3 engine vs v0 (K1) on a
/// 15k world shaped like K0's 15k measurement (visibility-findings.md §1: hot viewers ~1,350 visible, ~150 near;
/// all viewers mean ~270 visible, ~37 near). Run in Release:
/// <c>dotnet test -c Release --filter "FullyQualifiedName~VisibilityBench"</c>.
/// </summary>
[Explicit("micro-benchmark; run on demand in Release")]
[Category("Bench")]
public class VisibilityBench
{
    private const int Players = 15_000;
    private const int Hot = 3_300;
    private const int Chasers = 2_000;
    private const float Hx = 5_000f, Hy = 5_000f, HotR = 200f;
    private const int Warmup = 12;
    private const int Measured = 80;

    private sealed class Acc
    {
        public long Ticks, Calls, StripeTicks, StripeCalls, HotTicks, HotCalls, HotStripeTicks, HotStripeCalls, Records, Allocated;

        public void Add(bool stripe, bool hot, long dt)
        {
            Ticks += dt;
            Calls++;
            if (stripe)
            {
                StripeTicks += dt;
                StripeCalls++;
            }

            if (hot)
            {
                HotTicks += dt;
                HotCalls++;
                if (stripe)
                {
                    HotStripeTicks += dt;
                    HotStripeCalls++;
                }
            }
        }

        private static double Us(long t, long n) => n == 0 ? 0 : t * 1e6 / Stopwatch.Frequency / n;

        public string Line(string name) =>
            $"{name,-4} all {Us(Ticks, Calls),7:F3} us/viewer-tick | near-only tick {Us(Ticks - StripeTicks, Calls - StripeCalls),7:F3} | " +
            $"stripe tick {Us(StripeTicks, StripeCalls),7:F3} | hot near-only {Us(HotTicks - HotStripeTicks, HotCalls - HotStripeCalls),7:F3} | " +
            $"hot stripe {Us(HotStripeTicks, HotStripeCalls),7:F3} | ms per tick (all 15k viewers) {Ticks * 1e3 / Stopwatch.Frequency / (Calls / (double)Players),6:F2} | " +
            $"records/viewer-tick {Records / (double)Calls:F1} | allocated {Allocated} B";
    }

    [TestCase(40_000, 155f)]
    [TestCase(40_000, 150f)]
    public void Hotspot15k_K3VsV0(int cap, float keep)
    {
        var vw = new VisWorld(cap, keep, 4242);
        var rng = vw.Rng;
        var p = vw.P;
        for (var s = 0; s < Players; s++)
        {
            float x, y;
            if (s % (Players / Hot) == 0 && s / (Players / Hot) < Hot)
            {
                var a = rng.NextSingle() * MathF.PI * 2;
                var r = HotR * MathF.Sqrt(rng.NextSingle());
                (x, y) = (Hx + r * MathF.Cos(a), Hy + r * MathF.Sin(a));
            }
            else if (s % 7 == 3 && s % (Players / Hot) != 0)
            {
                var a = rng.NextSingle() * MathF.PI * 2;
                var r = HotR + 1_300f * rng.NextSingle();
                (x, y) = (Hx + r * MathF.Cos(a), Hy + r * MathF.Sin(a));
            }
            else
            {
                (x, y) = (rng.NextSingle() * ProtocolConstants.WorldSize, rng.NextSingle() * ProtocolConstants.WorldSize);
            }

            vw.Spawn(s, x, y);
        }

        var hotSlot = new bool[Players];
        var engines = new IVisibility[] { new GridVisibility(vw.World), new GridVisibilityV0(vw.World) };
        var names = new[] { "K3", "v0" };
        var known = new ulong[2][][];
        for (var e = 0; e < 2; e++)
            known[e] = Enumerable.Range(0, Players).Select(_ => new ulong[GridVisibility.Words(cap)]).ToArray();
        var dst = new byte[cap * ProtocolConstants.StateRecordBytes];
        var info = new int[cap];
        var leave = new uint[cap];
        var acc = new[] { new Acc(), new Acc() };
        var bytesOf = new int[2][];
        bytesOf[0] = new int[Players];
        bytesOf[1] = new int[Players];
        long visHot = 0, nearHot = 0, hotViewerTicks = 0, vis = 0, near = 0, mismatches = 0;

        for (var t = 0; t < Warmup + Measured; t++)
        {
            vw.Tick = (uint)t;
            // Hot players wander inside the disk, chasers walk in, the rest random-walk.
            for (var s = 0; s < Players; s++)
            {
                var dx = p.X[s] - Hx;
                var dy = p.Y[s] - Hy;
                hotSlot[s] = dx * dx + dy * dy <= HotR * HotR;
            }

            vw.Move();
            for (var s = 0; s < Players; s++)
            {
                var dx = Hx - p.X[s];
                var dy = Hy - p.Y[s];
                var d = MathF.Sqrt(dx * dx + dy * dy);
                if (d > HotR && (hotSlot[s] || s % 7 == 3))
                {
                    p.X[s] += dx / d * 2f; // bounded pull back toward the disk (step stays <= 7 units)
                    p.Y[s] += dy / d * 2f;
                }
            }

            vw.BuildGrid();
            var measure = t >= Warmup;
            for (var e0 = 0; e0 < 2; e0++)
            {
                var e = (t & 1) == 0 ? e0 : 1 - e0; // alternate which engine runs first
                var eng = engines[e];
                var a = acc[e];
                var tick = (uint)t;
                var alloc0 = GC.GetAllocatedBytesForCurrentThread();
                for (var v = 0; v < Players; v++)
                {
                    var vs = new ViewerState { Known = known[e][v], InfoSlots = info, LeaveIds = leave };
                    var stripe = (tick & 3) == (p.Id[v] & 3);
                    var t0 = Stopwatch.GetTimestamp();
                    var bytes = eng.Build(v, tick, dst, ref vs);
                    var t1 = Stopwatch.GetTimestamp();
                    bytesOf[e][v] = bytes;
                    if (!measure)
                        continue;
                    a.Add(stripe, hotSlot[v], t1 - t0);
                    a.Records += bytes / ProtocolConstants.StateRecordBytes;
                    if (e == 0 && stripe)
                    {
                        var n = bytes / ProtocolConstants.StateRecordBytes;
                        vis += n;
                        near += vs.NearCount;
                        if (hotSlot[v])
                        {
                            visHot += n;
                            nearHot += vs.NearCount;
                            hotViewerTicks++;
                        }
                    }
                }

                if (measure)
                    a.Allocated += GC.GetAllocatedBytesForCurrentThread() - alloc0;
            }

            for (var v = 0; v < Players; v++)
                if (bytesOf[0][v] != bytesOf[1][v])
                    mismatches++;
        }

        var stripeViewerTicks = acc[0].StripeCalls;
        TestContext.Out.WriteLine($"world: {Players} players, cap {cap}, keep {keep}, hotspot disk r={HotR} with {Hot} players at start, " +
            $"{Measured} measured ticks after {Warmup} warmup, single thread, Release={!Debugger.IsAttached && IsRelease()}");
        TestContext.Out.WriteLine($"shape (stripe ticks): visible mean all {vis / (double)stripeViewerTicks:F1}, near mean all {near / (double)stripeViewerTicks:F1}; " +
            $"hot viewers {hotViewerTicks / (double)(Measured / 4):F0} per stripe-tick-set, visible mean hot {visHot / (double)hotViewerTicks:F1}, near mean hot {nearHot / (double)hotViewerTicks:F1}");
        TestContext.Out.WriteLine(acc[0].Line(names[0]));
        TestContext.Out.WriteLine(acc[1].Line(names[1]));
        Assert.That(mismatches, Is.Zero, "K3 and v0 disagree on output size");
        
        Assert.That(acc[0].Allocated, Is.Zero, "K3 allocated in the measured loop");
    }

    private static bool IsRelease()
    {
#if DEBUG
        return false;
#else
        return true;
#endif
    }
}
