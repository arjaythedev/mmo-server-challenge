using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// Differential fixture: the rewritten stripe keep walk must emit the same per-tick
/// visible order, STATE grid order, INFO ids, and LEAVE ids as the former walk on the
/// same randomized crowd, including distances sitting on the enter/band/keep radii
/// and observers on cell edges.
/// </summary>
public sealed class StripeDifferentialTests
{
    [Test]
    public void RandomizedCrowd_StripeMatchesLegacyInterestEveryTick()
    {
        var legacy = new WorldTestContext(seed: 424242);
        var current = new WorldTestContext(seed: 424242);
        legacy.World.LegacyStripe = true;
        Assert.That(current.World.LegacyStripe, Is.False);

        var rng = new Random(20261220);
        var sessions = new List<uint>();
        var moveSeq = new Dictionary<uint, uint>();
        uint nextSession = 1;
        uint tick = 0;
        PortBatch[]? legacyPublished = null;
        PortBatch[]? currentPublished = null;

        void CompareWorld()
        {
            Assert.That(current.World.Sessions.Count, Is.EqualTo(legacy.World.Sessions.Count));
            foreach (var pair in legacy.World.BySession)
            {
                var sid = pair.Key;
                var slotL = pair.Value;
                Assert.That(current.World.BySession.TryGetValue(sid, out var slotG), Is.True, $"session {sid}");
                var rL = legacy.World.Sessions[slotL];
                var rG = current.World.Sessions[slotG];
                using (Assert.EnterMultipleScope())
                {
                    Assert.That(rG.Phase, Is.EqualTo(rL.Phase), $"phase {sid} tick {tick}");
                    Assert.That(rG.Visible.SequenceEqual(rL.Visible), Is.True, $"visible {sid} tick {tick}");
                    Assert.That(rG.HeldStampCount, Is.EqualTo(rL.HeldStampCount), $"stamp band {sid} tick {tick}");
                    Assert.That(rG.HeldCoreCount, Is.EqualTo(rL.HeldCoreCount), $"core band {sid} tick {tick}");
                    Assert.That(rG.StateCount, Is.EqualTo(rL.StateCount), $"state count {sid} tick {tick}");
                    Assert.That(rG.StateNearCount, Is.EqualTo(rL.StateNearCount), $"near count {sid} tick {tick}");
                    Assert.That(rG.FarOwed, Is.EqualTo(rL.FarOwed), $"far owed {sid} tick {tick}");
                }

                var idsL = new List<uint>(rL.StateCount);
                for (var i = 0; i < rL.StateCount; i++)
                    idsL.Add(legacy.World.Soa.GridId[rL.StateGrid[i]]);
                var idsG = new List<uint>(rG.StateCount);
                for (var i = 0; i < rG.StateCount; i++)
                    idsG.Add(current.World.Soa.GridId[rG.StateGrid[i]]);

                Assert.That(idsG, Is.EqualTo(idsL), $"state ids {sid} tick {tick}");
                Assert.That(
                    rG.StateGrid.AsSpan(0, rG.StateCount).SequenceEqual(rL.StateGrid.AsSpan(0, rL.StateCount)),
                    Is.True,
                    $"state grid order {sid} tick {tick}");
            }
        }

        void CompareFrames(PortBatch[] legacyBatches, PortBatch[] currentBatches)
        {
            foreach (var pair in legacy.World.BySession)
            {
                var sid = pair.Key;
                var fL = FramesFor(legacyBatches, sid);
                var fG = FramesFor(currentBatches, sid);
                Assert.That(StateIdsInOrder(fG), Is.EqualTo(StateIdsInOrder(fL)), $"wire STATE ids {sid} tick {tick}");
                Assert.That(InfoIds(fG), Is.EqualTo(InfoIds(fL)), $"wire INFO ids {sid} tick {tick}");
                Assert.That(LeaveIds(fG), Is.EqualTo(LeaveIds(fL)), $"wire LEAVE ids {sid} tick {tick}");
                Assert.That(
                    StatePayloads(fG),
                    Is.EqualTo(StatePayloads(fL)),
                    $"wire STATE payloads {sid} tick {tick}");
            }
        }

        void StepBoth(bool publish = false, bool take = false)
        {
            var legacyBatches = legacy.Step(tick);
            var currentBatches = current.Step(tick);
            CompareWorld();
            CompareFrames(legacyBatches, currentBatches);
            if (publish)
            {
                foreach (var batch in legacyBatches)
                    batch.Publish();
                foreach (var batch in currentBatches)
                    batch.Publish();
                legacyPublished = legacyBatches;
                currentPublished = currentBatches;
            }
            else if (take)
            {
                if (legacyPublished is not null)
                {
                    foreach (var batch in legacyPublished)
                        batch.TryTake();
                }

                if (currentPublished is not null)
                {
                    foreach (var batch in currentPublished)
                        batch.TryTake();
                }

                legacyPublished = null;
                currentPublished = null;
            }

            if (tick % 7 == 0)
            {
                legacy.World.AckAllForBench(tick);
                current.World.AckAllForBench(tick);
            }

            tick++;
        }

        void WelcomeNew()
        {
            var sid = nextSession++;
            legacy.Connect(sid);
            current.Connect(sid);
            StepBoth();
            legacy.GameHello(sid, "P" + sid);
            current.GameHello(sid, "P" + sid);
            sessions.Add(sid);
            moveSeq[sid] = 0;
            StepBoth();
        }

        void Place(uint sessionId, float x, float y)
        {
            Assert.That(legacy.World.TrySetPosition(sessionId, x, y), Is.True);
            Assert.That(current.World.TrySetPosition(sessionId, x, y), Is.True);
        }

        const int initial = 36;
        for (var i = 0; i < initial; i++)
        {
            var sid = nextSession++;
            sessions.Add(sid);
            moveSeq[sid] = 0;
            legacy.Connect(sid);
            current.Connect(sid);
        }

        StepBoth();
        foreach (var sid in sessions)
        {
            legacy.GameHello(sid, "P" + sid);
            current.GameHello(sid, "P" + sid);
        }

        StepBoth();
        (float X, float Y)[] centers =
        {
            (2000f, 2000f), (5000f, 5000f), (8000f, 8000f), (1200f, 8500f), (8900f, 900f),
        };
        foreach (var sid in sessions)
        {
            var c = centers[rng.Next(centers.Length)];
            Place(sid, c.X + (float)(rng.NextDouble() * 320 - 160), c.Y + (float)(rng.NextDouble() * 320 - 160));
        }

        StepBoth();

        for (var t = 0; t < 90; t++)
        {
            if (t == 9 || t == 26 || t == 51)
                WelcomeNew();
            if (t == 18 || t == 33 || t == 57)
            {
                var sid = sessions[rng.Next(sessions.Count)];
                sessions.Remove(sid);
                legacy.Bye(sid);
                current.Bye(sid);
            }

            foreach (var sid in sessions)
            {
                if (rng.Next(100) < 72)
                {
                    var dx = (float)(rng.NextDouble() * 2 - 1);
                    var dy = (float)(rng.NextDouble() * 2 - 1);
                    var seq = ++moveSeq[sid];
                    legacy.Move(sid, seq, dx, dy);
                    current.Move(sid, seq, dx, dy);
                }
            }

            if (t == 12 || t == 44)
            {
                var sid = sessions[rng.Next(sessions.Count)];
                var c = centers[rng.Next(centers.Length)];
                Place(sid, c.X + (float)(rng.NextDouble() * 500 - 250), c.Y + (float)(rng.NextDouble() * 500 - 250));
            }

            var publish = t % 5 == 2;
            var take = !publish && t % 13 == 6;
            StepBoth(publish, take);
        }
    }

    [Test]
    public void BoundaryDistancesAndCellEdges_StripeMatchesLegacy()
    {
        var legacy = new WorldTestContext(seed: 99);
        var current = new WorldTestContext(seed: 99);
        legacy.World.LegacyStripe = true;

        uint tick = 0;
        var sessions = new List<uint>();
        const int observer = 1;
        legacy.Connect(observer);
        current.Connect(observer);
        sessions.Add(observer);
        for (uint s = 2; s <= 120; s++)
        {
            legacy.Connect(s);
            current.Connect(s);
            sessions.Add(s);
        }

        legacy.Step(tick);
        current.Step(tick);
        tick++;
        foreach (var s in sessions)
        {
            legacy.GameHello(s, "P" + s);
            current.GameHello(s, "P" + s);
        }

        legacy.Step(tick);
        current.Step(tick);
        tick++;

        float[] radii =
        {
            0f, 49.9f, 50f, 50.1f, 81.45f, 81.5f, 81.55f, 123.45f, 123.5f, 123.55f,
            149.9f, 150f, 150.1f, 154.9f, 155f, 155.1f, 155.2f,
        };
        float[] offsets = { 0f, 0.27f, 24.5f, 49.5f, 49.99f };
        var rng = new Random(20261221);

        foreach (var offset in offsets)
        {
            var ox = 5000f + offset;
            var oy = 5000f + offset;
            Assert.That(legacy.World.TrySetPosition(observer, ox, oy), Is.True);
            Assert.That(current.World.TrySetPosition(observer, ox, oy), Is.True);

            var index = 0;
            for (uint s = 2; s <= 120; s++)
            {
                var r = radii[index % radii.Length];
                var angle = (index * 2.399963f) + (float)(rng.NextDouble() * 0.05);
                var x = ox + MathF.Cos(angle) * r;
                var y = oy + MathF.Sin(angle) * r;
                Assert.That(legacy.World.TrySetPosition(s, x, y), Is.True);
                Assert.That(current.World.TrySetPosition(s, x, y), Is.True);
                index++;
            }

            for (var t = 0; t < 8; t++)
            {
                legacy.World.AckAllForBench(tick);
                current.World.AckAllForBench(tick);
                var legacyBatches = legacy.Step(tick);
                var currentBatches = current.Step(tick);

                foreach (var pair in legacy.World.BySession)
                {
                    var sid = pair.Key;
                    var rL = legacy.World.Sessions[pair.Value];
                    var rG = current.World.Sessions[current.World.BySession[sid]];
                    Assert.That(rG.Visible.SequenceEqual(rL.Visible), Is.True, $"visible {sid} tick {tick} offset {offset}");
                    Assert.That(rG.StateCount, Is.EqualTo(rL.StateCount), $"state count {sid} tick {tick} offset {offset}");
                    Assert.That(rG.StateNearCount, Is.EqualTo(rL.StateNearCount), $"near count {sid} tick {tick} offset {offset}");
                    Assert.That(rG.HeldStampCount, Is.EqualTo(rL.HeldStampCount), $"stamp band {sid} tick {tick} offset {offset}");
                    Assert.That(rG.HeldCoreCount, Is.EqualTo(rL.HeldCoreCount), $"core band {sid} tick {tick} offset {offset}");

                    var fL = FramesFor(legacyBatches, sid);
                    var fG = FramesFor(currentBatches, sid);
                    Assert.That(StateIdsInOrder(fG), Is.EqualTo(StateIdsInOrder(fL)), $"STATE ids {sid} tick {tick} offset {offset}");
                    Assert.That(InfoIds(fG), Is.EqualTo(InfoIds(fL)), $"INFO ids {sid} tick {tick} offset {offset}");
                    Assert.That(LeaveIds(fG), Is.EqualTo(LeaveIds(fL)), $"LEAVE ids {sid} tick {tick} offset {offset}");
                }

                tick++;
            }
        }
    }

    private static List<(byte Opcode, byte[] Payload)> FramesFor(PortBatch[] batches, uint sessionId)
    {
        var frames = new List<(byte, byte[])>();
        foreach (var batch in batches)
        {
            foreach (var datagram in batch.Datagrams)
            {
                Assert.That(
                    Wire.TryParseDataHeader(
                        datagram.Span, out var session, out _, out _, out _, out _, out _, out _, out _),
                    Is.True);
                if (session != sessionId)
                    continue;
                frames.AddRange(FrameInspector.ExtractGameFrames(datagram.Span));
            }
        }

        return frames;
    }

    private static List<uint> StateIdsInOrder(List<(byte Opcode, byte[] Payload)> frames)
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

    private static List<byte[]> StatePayloads(List<(byte Opcode, byte[] Payload)> frames)
    {
        var payloads = new List<byte[]>();
        foreach (var (op, payload) in frames)
        {
            if (op == Opcodes.State)
                payloads.Add(payload);
        }

        return payloads;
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
}
