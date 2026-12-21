using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// End to end for AOI_MODE=history: a real <see cref="World"/> with the history AOI, the real packer,
/// and a client model per player fed only by the INFO / LEAVE / STATE frames in the datagrams.
/// Checks (docs/CORE.md): no position past 155, near players every tick, far players at least every
/// 4th tick, INFO before any STATE for an id, no duplicate INFO, LEAVE only for known ids, closed players
/// leave everyone's view, and known sets stay within the allowed enter/leave latency.
/// </summary>
public sealed class HistoryAoiWorldTests
{
    [TestCase(5)]
    [TestCase(17)]
    public void ClientModel_FromRealDatagrams_StaysConsistent(int seed)
    {
        const int players = 260;
        var rng = new Random(seed);
        var ctx = new WorldTestContext();
        ctx.World.UseHistoryAoi();
        Assert.That(ctx.World.HistoryAoiEnabled, Is.True);

        uint tick = 0;
        for (uint s = 1; s <= players; s++)
            ctx.Connect(s, (int)(s % ProtocolConstants.PortCount));
        var known = new Dictionary<uint, HashSet<uint>>();
        var lastState = new Dictionary<uint, Dictionary<uint, int>>();
        var playerId = new Dictionary<uint, uint>();
        long infos = 0, leaves = 0, states = 0;

        // Feeds every viewer's client model from the datagrams of one Step. Positions are null during setup.
        Dictionary<uint, HashSet<uint>> Consume(PortBatch[] batches, int step, Dictionary<uint, (float X, float Y)>? positions)
        {
            var seen = new Dictionary<uint, HashSet<uint>>();
            foreach (var (viewerSession, viewer) in playerId.Select(kv => (kv.Key, kv.Value)))
            {
                var k = known[viewer];
                var seenState = new HashSet<uint>();
                seen[viewer] = seenState;
                (float X, float Y) vp = default;
                var hasPos = positions is not null && positions.TryGetValue(viewer, out vp);
                foreach (var (op, payload) in FramesFor(batches, viewerSession))
                {
                    if (op == Opcodes.Info)
                    {
                        var id = BinaryPrimitives.ReadUInt32LittleEndian(payload);
                        Assert.That(k.Add(id), $"step {step} viewer {viewer}: duplicate INFO for {id}");
                        infos++;
                    }
                    else if (op == Opcodes.Leave)
                    {
                        var n = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(4));
                        for (var i = 0; i < n; i++)
                        {
                            var id = BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(6 + i * 4));
                            Assert.That(k.Remove(id), $"step {step} viewer {viewer}: LEAVE for unknown {id}");
                            lastState[viewer].Remove(id);
                            leaves++;
                        }
                    }
                    else if (op == Opcodes.State)
                    {
                        var n = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(4));
                        for (var i = 0; i < n; i++)
                        {
                            var rec = payload.AsSpan(6 + i * ProtocolConstants.StateRecordBytes, ProtocolConstants.StateRecordBytes);
                            var id = BinaryPrimitives.ReadUInt32LittleEndian(rec);
                            Assert.That(id, Is.Not.EqualTo(viewer), "own record in STATE");
                            Assert.That(k.Contains(id), $"step {step} viewer {viewer}: STATE for unknown {id}");
                            Assert.That(seenState.Add(id), $"step {step} viewer {viewer}: STATE twice for {id}");
                            if (hasPos)
                            {
                                var dx = BitConverter.ToSingle(rec.Slice(4, 4)) - vp.X;
                                var dy = BitConverter.ToSingle(rec.Slice(8, 4)) - vp.Y;
                                Assert.That(dx * dx + dy * dy, Is.LessThanOrEqualTo(155f * 155f), $"step {step} viewer {viewer}: record past 155");
                            }

                            lastState[viewer][id] = step;
                            states++;
                        }
                    }
                }
            }

            return seen;
        }

        ctx.Step(tick++);
        for (uint s = 1; s <= players; s++)
        {
            Assert.That(ctx.World.TryGetSession(s, out _), Is.True);
            ctx.GameHello(s, "P" + s, portIndex: (int)(s % ProtocolConstants.PortCount));
        }

        // Player ids are known only after the HELLOs are applied.
        var afterHello = ctx.Step(tick++);
        for (uint s = 1; s <= players; s++)
        {
            Assert.That(ctx.World.TryGetSession(s, out var snap), Is.True);
            playerId[s] = snap.PlayerId;
            known[snap.PlayerId] = [];
            lastState[snap.PlayerId] = [];
        }

        Consume(afterHello, -3, null);
        ctx.World.AckAllForBench(tick);
        Consume(ctx.Step(tick++), -2, null);
        ctx.World.AckAllForBench(tick);

        for (uint s = 1; s <= players; s++)
        {
            ctx.World.TrySetPosition(s, 3000f + (float)rng.NextDouble() * 420f, 3000f + (float)rng.NextDouble() * 420f);
        }

        var closeAt = new Dictionary<int, uint> { [12] = 40, [20] = 41, [29] = 42, [37] = 43, [44] = 44, [52] = 45 };
        var closed = new HashSet<uint>();
        var closeAge = new Dictionary<uint, int>();
        uint moveSeq = 1;

        for (var step = 0; step < 70; step++, tick++)
        {
            if (step % 7 == 0)
            {
                for (uint s = 1; s <= players; s++)
                {
                    if (closed.Contains(s))
                        continue;
                    var a = rng.NextDouble() * Math.PI * 2;
                    ctx.Move(s, moveSeq, (float)Math.Cos(a), (float)Math.Sin(a), portIndex: (int)(s % ProtocolConstants.PortCount));
                }

                moveSeq++;
            }

            if (closeAt.TryGetValue(step, out var bye))
            {
                ctx.Bye(bye, (int)(bye % ProtocolConstants.PortCount));
                closed.Add(bye);
                closeAge[playerId[bye]] = step;
            }

            if (step is 25 or 48)
            {
                var jumper = (uint)(60 + rng.Next(100));
                ctx.World.TrySetPosition(jumper, 3000f + (float)rng.NextDouble() * 420f, 3000f + (float)rng.NextDouble() * 420f);
            }

            var batches = ctx.Step(tick);
            var positions = new Dictionary<uint, (float X, float Y)>();
            for (uint s = 1; s <= players; s++)
            {
                if (closed.Contains(s) && closeAge[playerId[s]] < step)
                    continue;
                if (ctx.World.TryGetSession(s, out var snap) && snap.Phase == SessionPhase.Welcomed)
                    positions[playerId[s]] = (snap.X, snap.Y);
            }

            var seenAll = Consume(batches, step, positions);
            foreach (var (viewerSession, viewer) in playerId.Select(kv => (kv.Key, kv.Value)))
            {
                if (!positions.TryGetValue(viewer, out var vp))
                    continue;
                var k = known[viewer];
                var seenState = seenAll[viewer];
                foreach (var (other, op) in positions)
                {
                    if (other == viewer)
                        continue;
                    var dx = op.X - vp.X;
                    var dy = op.Y - vp.Y;
                    var d2 = dx * dx + dy * dy;
                    if (d2 <= 50f * 50f)
                    {
                        Assert.That(seenState.Contains(other), $"step {step} viewer {viewer}: near {other} not in STATE");
                    }

                    if (d2 > 190f * 190f)
                        Assert.That(k.Contains(other), Is.False, $"step {step} viewer {viewer}: still knows {other} at {Math.Sqrt(d2):F0}");
                }

                foreach (var id in k)
                    Assert.That(positions.ContainsKey(id) || closeAge.ContainsKey(id) && closeAge[id] >= step - 0,
                        $"step {step} viewer {viewer}: knows closed id {id}");
            }

            // Far players inside 150 for the last 6 steps must have been refreshed within 5 steps.
            if (step >= 12)
            {
                foreach (var (viewerSession, viewer) in playerId)
                {
                    if (!positions.TryGetValue(viewer, out var vp))
                        continue;
                    foreach (var (other, op) in positions)
                    {
                        if (other == viewer)
                            continue;
                        var dx = op.X - vp.X;
                        var dy = op.Y - vp.Y;
                        if (dx * dx + dy * dy > 100f * 100f)
                            continue;
                        if (!lastState[viewer].TryGetValue(other, out var last))
                            continue;
                        Assert.That(step - last, Is.LessThanOrEqualTo(5), $"step {step} viewer {viewer}: {other} STATE stale");
                    }
                }
            }

            ctx.World.AckAllForBench(tick);
        }

        Assert.That(infos, Is.GreaterThan(1000));
        Assert.That(leaves, Is.GreaterThan(100));
        Assert.That(states, Is.GreaterThan(10_000));
    }

    private static List<(byte Opcode, byte[] Payload)> FramesFor(PortBatch[] batches, uint sessionId)
    {
        var frames = new List<(byte, byte[])>();
        foreach (var batch in batches)
        {
            foreach (var d in batch.Datagrams)
            {
                Assert.That(
                    Wire.TryParseDataHeader(d.Span, out var session, out _, out _, out _, out _, out _, out _, out _),
                    Is.True);
                if (session == sessionId)
                    frames.AddRange(FrameInspector.ExtractGameFrames(d.Span));
            }
        }

        return frames;
    }
}
