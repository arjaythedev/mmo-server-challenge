using System.Buffers.Binary;
using ChristmasKrampus.Contracts;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Visibility;

namespace ChristmasKrampusTests;

/// <summary>
/// K3.4: for random worlds, the engine's visible sets equal a brute-force reference, and the protocol rules hold
/// independently of the reference: ≤ 50 always present each tick, 49–148 present within 4 ticks (the bot's rule),
/// nothing beyond the keep radius, INFO before the first record, LEAVE only for told players, hysteresis.
/// Also: the engine's output is byte-for-byte the output of v0 (K1), so the golden datagram tests stay valid.
/// </summary>
public class VisibilityPropertyTests
{
    private const int Worlds = 200;
    private const int Ticks = 24;
    private const int Cap = 1024;
    private const int Width = ProtocolConstants.StateRecordBytes;

    private sealed class Counts
    {
        public long ViewerTicks, Records, NearChecks, FarChecks, BeyondChecks, Infos, Leaves, BandKeeps, BandRejects,
            ReferenceCompares, V0Compares;
    }

    [Test]
    public void RandomWorlds_MatchBruteForceAndRules()
    {
        var c = new Counts();
        for (var w = 0; w < Worlds; w++)
            RunWorld(1_000 + w, c);

        TestContext.Out.WriteLine(
            $"worlds {Worlds} (seeds 1000..{1000 + Worlds - 1}) ticks {Ticks}: viewer-ticks {c.ViewerTicks}, records {c.Records}, " +
            $"near-present checks {c.NearChecks}, within-4-ticks checks {c.FarChecks}, beyond-keep checks {c.BeyondChecks}, " +
            $"infos {c.Infos}, leaves {c.Leaves}, band keeps {c.BandKeeps}, band rejects {c.BandRejects}, " +
            $"reference set compares {c.ReferenceCompares}, v0 byte compares {c.V0Compares}");
        Assert.That(c.BandKeeps, Is.GreaterThan(0), "hysteresis band never exercised");
        Assert.That(c.BandRejects, Is.GreaterThan(0), "hysteresis band never exercised");
        Assert.That(c.Leaves, Is.GreaterThan(0));
        Assert.That(c.FarChecks, Is.GreaterThan(0));
    }

    private static void RunWorld(int seed, Counts c)
    {
        var rng0 = new Random(seed);
        var keep = rng0.Next(3) == 0 ? 150f : 155f;
        var vw = new VisWorld(Cap, keep, seed);
        var rng = vw.Rng;
        var p = vw.P;
        var engine = new GridVisibility(vw.World);
        var v0 = new GridVisibilityV0(vw.World);
        var knownNew = vw.NewKnownSet();
        var knownV0 = vw.NewKnownSet();
        var knownRef = new bool[Cap][];
        var told = new bool[Cap][];
        var lastRecord = new int[Cap][];
        for (var i = 0; i < Cap; i++)
        {
            knownRef[i] = new bool[Cap];
            told[i] = new bool[Cap];
            lastRecord[i] = new int[Cap];
        }

        // Layout: a dense cluster (sometimes in a map corner or on an edge), plus a sparse spread; some slot gaps.
        var n = rng.Next(20, 340);
        var mode = rng.Next(4);
        float cx = mode switch { 0 => 30f, 1 => ProtocolConstants.WorldSize - 20f, _ => 2_000f + rng.NextSingle() * 6_000f };
        float cy = mode switch { 0 => 30f, 1 => 5_000f, _ => 2_000f + rng.NextSingle() * 6_000f };
        var spread = 15f + rng.NextSingle() * 250f;
        for (var i = 0; i < n; i++)
        {
            var slot = rng.Next(8) == 0 ? i * 2 + 1 : i * 2; // gaps in the slot space
            if (slot >= Cap || p.State[slot] != SlotState.Free)
                continue;
            float x, y;
            if (rng.Next(5) == 0)
            {
                x = cx + (rng.NextSingle() - 0.5f) * 1_200f;
                y = cy + (rng.NextSingle() - 0.5f) * 1_200f;
            }
            else
            {
                x = cx + Gauss(rng) * spread;
                y = cy + Gauss(rng) * spread;
            }

            vw.Spawn(slot, x, y);
        }

        // Positions of the last 5 ticks per slot, for the bot's "≤ 148 for 5 ticks" pair filter.
        var hx = new float[5][];
        var hy = new float[5][];
        var hid = new uint[5][];
        for (var i = 0; i < 5; i++)
        {
            hx[i] = new float[Cap];
            hy[i] = new float[Cap];
            hid[i] = new uint[Cap];
        }

        var dst = new byte[Cap * Width];
        var dstV0 = new byte[Cap * Width];
        var info = new int[Cap];
        var infoV0 = new int[Cap];
        var leave = new uint[Cap];
        var leaveV0 = new uint[Cap];
        var toward = rng.Next(2) == 0;

        for (var t = 0; t < Ticks; t++)
        {
            vw.Tick = (uint)(seed * 7 + t); // arbitrary tick phase per world
            var tick = vw.Tick;
            foreach (var freed in vw.FreeFinished().ToList())
                _ = freed;
            // Joins into free slots (fresh id, known cleared as OnWelcomed does), closes of random players.
            for (var j = 0; j < 3; j++)
            {
                var slot = rng.Next(Math.Min(Cap, 2 * n + 8));
                if (p.State[slot] == SlotState.Free && rng.Next(2) == 0)
                {
                    vw.Spawn(slot, cx + Gauss(rng) * spread, cy + Gauss(rng) * spread);
                    Array.Clear(knownNew[slot]);
                    Array.Clear(knownV0[slot]);
                    Array.Clear(knownRef[slot]);
                    Array.Clear(told[slot]);
                    Array.Clear(lastRecord[slot]);
                }
                else if (p.State[slot] == SlotState.Welcomed && rng.Next(3) == 0)
                {
                    vw.Close(slot);
                }
            }

            if (toward && t > 4)
                vw.MoveToward(cx, cy, 10f);
            else
                vw.Move();
            vw.BuildGrid();

            var h = t % 5;
            for (var s = 0; s < Cap; s++)
            {
                var live = s < vw.World.HighWater && p.State[s] == SlotState.Welcomed;
                hid[h][s] = live ? p.Id[s] : 0;
                hx[h][s] = p.X[s];
                hy[h][s] = p.Y[s];
            }

            var hw = vw.World.HighWater;
            for (var v = 0; v < hw; v++)
            {
                if (p.State[v] != SlotState.Welcomed)
                    continue;
                c.ViewerTicks++;
                var vs = new ViewerState { Known = knownNew[v], InfoSlots = info, LeaveIds = leave };
                var bytes = engine.Build(v, tick, dst, ref vs);
                var v0s = new ViewerState { Known = knownV0[v], InfoSlots = infoV0, LeaveIds = leaveV0 };
                var bytesV0 = v0.Build(v, tick, dstV0, ref v0s);

                // Byte-for-byte equal to v0 (records, near count, INFO order, LEAVE order).
                Assert.That(bytes, Is.EqualTo(bytesV0), $"seed {seed} tick {tick} viewer {v}: bytes");
                Assert.That(dst.AsSpan(0, bytes).SequenceEqual(dstV0.AsSpan(0, bytesV0)), Is.True, $"seed {seed} viewer {v}: record bytes");
                Assert.That(vs.NearCount, Is.EqualTo(v0s.NearCount));
                Assert.That(info.AsSpan(0, vs.InfoCount).SequenceEqual(infoV0.AsSpan(0, v0s.InfoCount)), Is.True, "info");
                Assert.That(leave.AsSpan(0, vs.LeaveCount).SequenceEqual(leaveV0.AsSpan(0, v0s.LeaveCount)), Is.True, "leave");
                c.V0Compares++;

                CheckViewer(c, vw, v, tick, keep, dst, bytes, vs, knownRef[v], told[v], lastRecord[v], hx, hy, hid, t);
            }
        }
    }

    private static void CheckViewer(Counts c, VisWorld vw, int v, uint tick, float keep, byte[] dst, int bytes,
        ViewerState vs, bool[] knownRef, bool[] told, int[] lastRecord, float[][] hx, float[][] hy, uint[][] hid, int t)
    {
        var p = vw.P;
        var hw = vw.World.HighWater;
        var stripe = (tick & 3) == (p.Id[v] & 3);
        var sx = p.X[v];
        var sy = p.Y[v];
        var keepR2 = keep * keep;
        const float enterR2 = ProtocolConstants.EnterRadius * ProtocolConstants.EnterRadius;
        const float nearR2 = ProtocolConstants.NearRadius * ProtocolConstants.NearRadius;

        // Reference (brute force over every slot).
        var refRecords = new HashSet<int>();
        var refNear = new HashSet<int>();
        for (var j = 0; j < hw; j++)
        {
            if (j == v || p.State[j] != SlotState.Welcomed)
                continue;
            var dx = p.X[j] - sx;
            var dy = p.Y[j] - sy;
            var d2 = dx * dx + dy * dy;
            if (d2 <= nearR2)
                refNear.Add(j);
            if (stripe && (d2 <= enterR2 || (knownRef[j] && d2 <= keepR2)))
            {
                refRecords.Add(j);
                if (d2 > enterR2)
                    c.BandKeeps++;
            }
            else if (stripe && d2 <= keepR2 && d2 > enterR2)
            {
                c.BandRejects++;
            }
        }

        if (!stripe)
            refRecords.UnionWith(refNear);
        var refInfo = refRecords.Where(j => !knownRef[j]).ToHashSet();
        var refLeave = new HashSet<uint>();
        if (stripe)
        {
            for (var j = 0; j < Cap; j++)
            {
                if (knownRef[j] && !refRecords.Contains(j))
                    refLeave.Add(p.Id[j]);
            }

            Array.Clear(knownRef);
        }

        foreach (var j in refRecords)
            knownRef[j] = true;

        // The engine's output, decoded.
        var bySlot = new Dictionary<uint, int>();
        for (var j = 0; j < hw; j++)
        {
            if (p.State[j] == SlotState.Welcomed)
                bySlot[p.Id[j]] = j;
        }

        var count = bytes / Width;
        Assert.That(bytes % Width, Is.Zero);
        var got = new HashSet<int>();
        for (var r = 0; r < count; r++)
        {
            var rec = dst.AsSpan(r * Width, Width);
            var id = BinaryPrimitives.ReadUInt32LittleEndian(rec);
            var x = BinaryPrimitives.ReadSingleLittleEndian(rec[4..]);
            var y = BinaryPrimitives.ReadSingleLittleEndian(rec[8..]);
            var slot = bySlot.TryGetValue(id, out var sl) ? sl : -1;
            Assert.That(slot, Is.GreaterThanOrEqualTo(0), $"record for unknown id {id}");
            Assert.That(x, Is.EqualTo(p.X[slot]));
            Assert.That(y, Is.EqualTo(p.Y[slot]));
            Assert.That(got.Add(slot), Is.True, "duplicate record");
            var d = Math.Sqrt((double)(x - sx) * (x - sx) + (double)(y - sy) * (y - sy));
            Assert.That(d, Is.LessThanOrEqualTo(keep + 1e-3), "record beyond the keep radius");
            c.BeyondChecks++;
            Assert.That(r < vs.NearCount ? d <= 50.001 : d > 49.999, Is.True, "near records first");
            lastRecord[slot] = t + 1;
        }

        c.Records += count;
        Assert.That(got.SetEquals(refRecords), Is.True, $"tick {tick} viewer {v}: visible set differs from brute force");
        Assert.That(vs.NearCount, Is.EqualTo(refNear.Count));
        var infos = vs.InfoSlots.AsSpan(0, vs.InfoCount).ToArray();
        Assert.That(infos.ToHashSet().SetEquals(refInfo), Is.True, "INFO set differs");
        Assert.That(infos.Distinct().Count(), Is.EqualTo(infos.Length));
        var leaves = vs.LeaveIds.AsSpan(0, vs.LeaveCount).ToArray();
        Assert.That(leaves.ToHashSet().SetEquals(refLeave), Is.True, "LEAVE set differs");
        Assert.That(leaves.Distinct().Count(), Is.EqualTo(leaves.Length));
        if (!stripe)
            Assert.That(leaves, Is.Empty, "LEAVE only on the stripe");
        c.ReferenceCompares++;

        // Protocol rules, independent of the reference's formulation.
        // INFO before STATE: told[] tracks what the client has been told (by slot; ids are never reused).
        foreach (var leaveId in leaves)
        {
            var found = false;
            for (var j = 0; j < Cap; j++)
            {
                if (told[j] && p.Id[j] == leaveId)
                {
                    told[j] = false;
                    found = true;
                }
            }

            Assert.That(found, Is.True, $"LEAVE for id {leaveId} that was never told");
            c.Leaves++;
        }

        foreach (var j in infos)
        {
            Assert.That(told[j], Is.False, "INFO twice without LEAVE");
            told[j] = true;
            c.Infos++;
        }

        foreach (var j in got)
            Assert.That(told[j], Is.True, "record before INFO");

        for (var j = 0; j < hw; j++)
        {
            if (j == v || p.State[j] != SlotState.Welcomed)
                continue;
            var dx = (double)p.X[j] - sx;
            var dy = (double)p.Y[j] - sy;
            var d = Math.Sqrt(dx * dx + dy * dy);
            if (d <= 49.99)
            {
                Assert.That(got.Contains(j), Is.True, "player within 50 missing this tick");
                c.NearChecks++;
            }

            // Bot rule: a pair within 148 at each of the last 5 ticks must have a record in the last 4 ticks.
            if (t >= 4 && d <= 148 && Within148For5Ticks(hx, hy, hid, v, j, p))
            {
                Assert.That(lastRecord[j], Is.GreaterThanOrEqualTo(t - 2), $"tick {tick}: 49-148 pair without a record in 4 ticks");
                c.FarChecks++;
            }
        }
    }

    private static bool Within148For5Ticks(float[][] hx, float[][] hy, uint[][] hid, int v, int j, PlayerTable p)
    {
        for (var i = 0; i < 5; i++)
        {
            if (hid[i][v] != p.Id[v] || hid[i][j] != p.Id[j])
                return false;
            var dx = (double)hx[i][j] - hx[i][v];
            var dy = (double)hy[i][j] - hy[i][v];
            if (dx * dx + dy * dy > 148.0 * 148.0)
                return false;
        }

        return true;
    }

    /// <summary>Every slot welcomed (grid Live == cap) in a tight cluster: the buffers' exact bounds, vs v0.</summary>
    [TestCase(150f)]
    [TestCase(155f)]
    public void FullCapDenseCluster_EqualsV0_AndAllocatesNothing(float keep)
    {
        const int cap = 2048;
        var vw = new VisWorld(cap, keep, 77);
        for (var s = 0; s < cap; s++)
            vw.Spawn(s, 9_900f + vw.Rng.NextSingle() * 100f, 9_850f + vw.Rng.NextSingle() * 150f); // map corner
        var engine = new GridVisibility(vw.World);
        var v0 = new GridVisibilityV0(vw.World);
        var kn = vw.NewKnownSet();
        var k0 = vw.NewKnownSet();
        var dst = new byte[cap * Width];
        var dst0 = new byte[cap * Width];
        var info = new int[cap];
        var info0 = new int[cap];
        var leave = new uint[cap];
        var leave0 = new uint[cap];
        long allocated = 0, records = 0;
        for (var t = 0; t < 16; t++)
        {
            vw.Tick = (uint)t;
            vw.Move();
            vw.BuildGrid();
            Assert.That(vw.World.Grid.Live, Is.EqualTo(cap));
            for (var v = 0; v < cap; v++)
            {
                var vs = new ViewerState { Known = kn[v], InfoSlots = info, LeaveIds = leave };
                var before = GC.GetAllocatedBytesForCurrentThread();
                var n = engine.Build(v, (uint)t, dst, ref vs);
                if (t >= 8)
                    allocated += GC.GetAllocatedBytesForCurrentThread() - before;
                records += n / Width;
                if (t < 4)
                    continue; // v0 joins from tick 4 (state copied below); allocation is measured from tick 8, after warmup
                var vs0 = new ViewerState { Known = k0[v], InfoSlots = info0, LeaveIds = leave0 };
                var n0 = v0.Build(v, (uint)t, dst0, ref vs0);
                Assert.That(n, Is.EqualTo(n0));
                Assert.That(dst.AsSpan(0, n).SequenceEqual(dst0.AsSpan(0, n0)), Is.True);
                Assert.That(info.AsSpan(0, vs.InfoCount).SequenceEqual(info0.AsSpan(0, vs0.InfoCount)), Is.True);
                Assert.That(leave.AsSpan(0, vs.LeaveCount).SequenceEqual(leave0.AsSpan(0, vs0.LeaveCount)), Is.True);
            }

            if (t == 3)
            {
                // v0 starts from the K3 engine's known sets so both continue from the same state.
                for (var v = 0; v < cap; v++)
                    kn[v].AsSpan(0, GridVisibilityV0.Words(cap)).CopyTo(k0[v]);
            }
        }

        Assert.That(records / 16.0 / cap, Is.GreaterThan(cap / 4.0), "the cluster should be mostly mutually visible");
        Assert.That(allocated, Is.Zero, "Build allocated");
    }

    /// <summary>Viewers with no one near and far-away players: no records, no INFO, no LEAVE; LEAVE once on departure.</summary>
    [Test]
    public void LeaveOnceWhenPairSeparates_AndNoRecordsBeyondKeep()
    {
        var vw = new VisWorld(64, 155f, 3);
        vw.Spawn(0, 1_000f, 1_000f);
        vw.Spawn(1, 1_100f, 1_000f); // 100 apart: far tier
        var engine = new GridVisibility(vw.World);
        var kn = vw.NewKnownSet();
        var dst = new byte[64 * Width];
        var info = new int[64];
        var leave = new uint[64];
        var infos = 0;
        var leaves = 0;
        for (var t = 0; t < 60; t++)
        {
            vw.Tick = (uint)t;
            vw.P.X[1] = 1_100f + 5f * t; // walks away 5 units per tick
            vw.BuildGrid();
            var vs = new ViewerState { Known = kn[0], InfoSlots = info, LeaveIds = leave };
            var n = engine.Build(0, (uint)t, dst, ref vs);
            infos += vs.InfoCount;
            leaves += vs.LeaveCount;
            var d = vw.P.X[1] - 1_000f;
            if (n > 0)
                Assert.That(d, Is.LessThanOrEqualTo(155f));
            if (d > 155f + 20f)
                Assert.That(kn[0][0] & 2UL, Is.Zero, "still known well past the keep radius");
        }

        Assert.That(infos, Is.EqualTo(1));
        Assert.That(leaves, Is.EqualTo(1));
    }

    private static float Gauss(Random r) =>
        (float)(Math.Sqrt(-2 * Math.Log(1 - r.NextDouble())) * Math.Cos(2 * Math.PI * r.NextDouble()));
}
