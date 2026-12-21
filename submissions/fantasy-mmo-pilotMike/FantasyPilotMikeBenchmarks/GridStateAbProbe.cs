using System.Buffers.Binary;
using System.Diagnostics;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// A/B probe: legacy id-indexed STATE (gather from the id table) vs grid-ordered STATE
/// (13-byte records copied from grid storage). Same settled disc, same seed, same tick
/// sequence. Checks both paths emit identical per-tick STATE/INFO/LEAVE and visible
/// lists, then alternates timed blocks over both worlds so CPU frequency drift hits
/// both paths equally.
/// </summary>
internal static class GridStateAbProbe
{
    public static void Run(int[] swarmerCounts, int rounds = 3, int steps = 30)
    {
        foreach (var swarmers in swarmerCounts)
        {
            var legacyWorld = DiscWorldSetup.CreateSettled(swarmers);
            legacyWorld.LegacyInterest = true;
            var gridWorld = DiscWorldSetup.CreateSettled(swarmers);
            gridWorld.LegacyInterest = false;
            var legacyTick = 20_000u;
            var gridTick = 20_000u;

            for (var i = 0; i < 16; i++)
            {
                legacyWorld.TouchAll(legacyTick);
                legacyWorld.Step(legacyTick++);
                gridWorld.TouchAll(gridTick);
                gridWorld.Step(gridTick++);
            }

            var legacySamples = new List<(double Step, double Interest, double Pack, double Far, double Near)>();
            var gridSamples = new List<(double Step, double Interest, double Pack, double Far, double Near)>();
            for (var round = 0; round < rounds; round++)
            {
                var a = Time(legacyWorld, ref legacyTick, steps);
                var b = Time(gridWorld, ref gridTick, steps);
                legacySamples.Add(a);
                gridSamples.Add(b);
            }

            var freq = Stopwatch.Frequency;
            Print(swarmers, "legacy", legacySamples);
            Print(swarmers, "grid", gridSamples);
        }
    }

    private static (double Step, double Interest, double Pack, double Far, double Near) Time(World world, ref uint tick, int steps)
    {
        long wall = 0, interest = 0, pack = 0, far = 0, near = 0;
        for (var i = 0; i < steps; i++)
        {
            var before = Stopwatch.GetTimestamp();
            world.TouchAll(tick);
            world.Step(tick++);
            wall += Stopwatch.GetTimestamp() - before;
            interest += world.LastStep.InterestTicks;
            pack += world.LastStep.PackTicks;
            for (var w = 0; w < world.Packer.InterestWorkers.Length; w++)
            {
                far += world.Packer.InterestWorkers[w].FarTicks;
                near += world.Packer.InterestWorkers[w].NearTicks;
            }
        }

        return (Ms(wall, steps), Ms(interest, steps), Ms(pack, steps), Ms(far, steps), Ms(near, steps));
    }

    private static double Ms(long ticks, int steps)
    {
        var perStep = ticks / (double)steps;
        return perStep * 1000.0 / Stopwatch.Frequency;
    }

    private static void Print(int swarmers, string path, List<(double Step, double Interest, double Pack, double Far, double Near)> samples)
    {
        double Med(Func<(double Step, double Interest, double Pack, double Far, double Near), double> pick)
        {
            var values = samples.Select(pick).OrderBy(x => x).ToList();
            return values[values.Count / 2];
        }

        Console.WriteLine(
            $"grid_ab swarmers={swarmers} path={path} rounds={samples.Count} " +
            $"step_ms={Med(s => s.Step):F3} interest_ms={Med(s => s.Interest):F3} " +
            $"pack_ms={Med(s => s.Pack):F3} far_cpu_ms={Med(s => s.Far):F3} near_cpu_ms={Med(s => s.Near):F3}");
    }

    /// <summary>Differential check on the settled disc: same wire STATE/INFO/LEAVE and Visible.</summary>
    public static void Check(int swarmers, int ticks)
    {
        var legacy = DiscWorldSetup.CreateSettled(swarmers);
        var grid = DiscWorldSetup.CreateSettled(swarmers);
        legacy.LegacyInterest = true;
        var tick = 20_000u;
        for (var i = 0; i < ticks; i++)
        {
            legacy.TouchAll(tick);
            grid.TouchAll(tick);
            var a = legacy.Step(tick);
            var b = grid.Step(tick);
            tick++;
            foreach (var pair in legacy.BySession)
            {
                var slotL = pair.Value;
                var slotG = grid.BySession[pair.Key];
                if (!legacy.Sessions[slotL].Visible.SequenceEqual(grid.Sessions[slotG].Visible))
                    throw new InvalidOperationException($"visible mismatch session={pair.Key} tick={tick - 1}");
                var fL = FramesFor(a, pair.Key);
                var fG = FramesFor(b, pair.Key);
                if (!StateIds(fL).SequenceEqual(StateIds(fG)))
                    throw new InvalidOperationException($"STATE id order mismatch session={pair.Key} tick={tick - 1}");
                if (!InfoIds(fL).SequenceEqual(InfoIds(fG)))
                    throw new InvalidOperationException($"INFO mismatch session={pair.Key} tick={tick - 1}");
                if (!LeaveIds(fL).SequenceEqual(LeaveIds(fG)))
                    throw new InvalidOperationException($"LEAVE mismatch session={pair.Key} tick={tick - 1}");
            }
        }

        Console.WriteLine($"grid_ab_check swarmers={swarmers} ticks={ticks} ok");
    }

    private static List<(byte Opcode, byte[] Payload)> FramesFor(PortBatch[] batches, uint sessionId)
    {
        var frames = new List<(byte, byte[])>();
        foreach (var batch in batches)
        {
            foreach (var d in batch.Datagrams)
            {
                if (!Wire.TryParseDataHeader(
                        d.Span, out var session, out _, out _, out _, out _, out _, out _, out _))
                    continue;
                if (session != sessionId)
                    continue;
                frames.AddRange(FrameInspector.ExtractGameFrames(d.Span));
            }
        }

        return frames;
    }

    private static List<uint> StateIds(List<(byte Opcode, byte[] Payload)> frames)
    {
        var ids = new List<uint>();
        foreach (var (op, payload) in frames)
        {
            if (op != Opcodes.State)
                continue;
            var n = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(4));
            var o = 6;
            for (var i = 0; i < n; i++)
            {
                ids.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(o)));
                o += ProtocolConstants.StateRecordBytes;
            }
        }

        return ids;
    }

    private static List<uint> InfoIds(List<(byte Opcode, byte[] Payload)> frames)
    {
        var ids = new List<uint>();
        foreach (var (op, payload) in frames)
        {
            if (op == Opcodes.Info && payload.Length >= 4)
                ids.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload));
        }

        return ids;
    }

    private static List<uint> LeaveIds(List<(byte Opcode, byte[] Payload)> frames)
    {
        var ids = new List<uint>();
        foreach (var (op, payload) in frames)
        {
            if (op != Opcodes.Leave)
                continue;
            var n = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(4));
            var o = 6;
            for (var i = 0; i < n; i++)
            {
                ids.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(o)));
                o += 4;
            }
        }

        return ids;
    }

    /// <summary>Isolate STATE frame writing on a real settled disc: grid spans vs id-indexed gather.</summary>
    public static void BenchPack(int swarmers, int iterations = 2000)
    {
        var world = DiscWorldSetup.CreateSettled(swarmers);
        world.LegacyInterest = false;
        var tick = 20_000u;
        for (var i = 0; i < 6; i++)
        {
            world.TouchAll(tick);
            world.Step(tick++);
        }

        // Pick the session with the largest STATE list on a recent tick.
        var maxSlot = -1;
        var maxCount = 0;
        for (var i = 0; i < world.Sessions.Count; i++)
        {
            var row = world.Sessions[i];
            if (row.Phase != SessionPhase.Welcomed)
                continue;
            if (row.StateCount > maxCount)
            {
                maxCount = row.StateCount;
                maxSlot = i;
            }
        }

        var big = world.Sessions[maxSlot];
        var grid = big.StateGrid.AsSpan(0, big.StateCount).ToArray();
        var records = world.Spatial.Records;
        var ids = new ushort[big.StateCount];
        var idTable = new byte[((int)maxId(world) + 1) * 13];
        for (var i = 0; i < grid.Length; i++)
        {
            var pos = grid[i];
            var id = world.Soa.GridId[pos];
            ids[i] = (ushort)id;
            var rec = records.AsSpan(pos * 13, 13);
            rec.CopyTo(idTable.AsSpan((int)id * 13, 13));
        }

        var runs = 0;
        for (var i = 0; i < grid.Length; i++)
        {
            if (i == 0 || grid[i] != grid[i - 1] + 1)
                runs++;
        }

        const int chunk = 107;
        var count = Math.Min(chunk, grid.Length);
        var dest = new byte[1400];
        var scratch = new List<byte>(1400);
        var take = Math.Min(chunk, ids.Length);
        // Direct grid-position copy variant (no run detection).
        var direct = new byte[grid.Length * 13];
        for (var i = 0; i < grid.Length; i++)
            records.AsSpan(grid[i] * 13, 13).CopyTo(direct.AsSpan(i * 13, 13));

        long TimeGridRuns()
        {
            var t0 = Stopwatch.GetTimestamp();
            for (var it = 0; it < iterations; it++)
                Wire.WriteStateFrame(dest, tick, grid, records, 0, count);
            return Stopwatch.GetTimestamp() - t0;
        }

        long TimeLegacy()
        {
            var t0 = Stopwatch.GetTimestamp();
            for (var it = 0; it < iterations; it++)
            {
                scratch.Clear();
                Wire.AppendEncodedState(scratch, tick, ids, idTable, 0, take);
            }

            return Stopwatch.GetTimestamp() - t0;
        }

        long TimeDirect()
        {
            var t0 = Stopwatch.GetTimestamp();
            for (var it = 0; it < iterations; it++)
            {
                direct.AsSpan(0, count * 13).CopyTo(dest.AsSpan(9, count * 13));
                Wire.WriteU16(dest, (ushort)(7 + count * 13));
                dest[2] = Opcodes.State;
                Wire.WriteU32(dest.AsSpan(3, 4), tick);
                Wire.WriteU16(dest.AsSpan(7, 2), (ushort)count);
            }

            return Stopwatch.GetTimestamp() - t0;
        }

        // Warmup tiered JIT.
        TimeGridRuns();
        TimeLegacy();
        TimeDirect();
        var freq = Stopwatch.Frequency;
        var totals = new long[3];
        for (var rep = 0; rep < 7; rep++)
        {
            totals[0] += TimeGridRuns();
            totals[1] += TimeLegacy();
            totals[2] += TimeDirect();
        }

        var parts =
            $"grid_runs_ms={totals[0] * 1000.0 / freq / (7 * iterations):F4} " +
            $"legacy_gather_ms={totals[1] * 1000.0 / freq / (7 * iterations):F4} " +
            $"grid_direct_ms={totals[2] * 1000.0 / freq / (7 * iterations):F4}";
        Console.WriteLine(
            $"grid_pack_ab swarmers={swarmers} maxRecords={grid.Length} runs={runs} " +
            $"{parts}");
    }

    private static uint maxId(World world)
    {
        var max = 0u;
        for (var i = 0; i < world.Sessions.Count; i++)
        {
            if (world.Sessions[i].Phase == SessionPhase.Welcomed && world.Soa.PlayerId[i] > max)
                max = world.Soa.PlayerId[i];
        }

        return max;
    }
}
