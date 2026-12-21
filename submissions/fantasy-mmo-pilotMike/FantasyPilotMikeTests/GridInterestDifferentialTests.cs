using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// Differential fixture: grid-ordered STATE records must emit the same per-tick
/// STATE id order, INFO ids, LEAVE ids, and visible list as the legacy InterestView
/// on the same randomized crowd.
/// </summary>
public sealed class GridInterestDifferentialTests
{
    [Test]
    public void RandomizedCrowd_GridStateMatchesLegacyInterestEveryTick()
    {
        var legacy = new WorldTestContext(seed: 424242);
        var grid = new WorldTestContext(seed: 424242);
        legacy.World.LegacyInterest = true;
        Assert.That(grid.World.LegacyInterest, Is.False);

        var rng = new Random(20261220);
        var sessions = new List<uint>();
        var moveSeq = new Dictionary<uint, uint>();
        uint nextSession = 1;
        uint tick = 0;
        PortBatch[]? legacyPublished = null;
        PortBatch[]? gridPublished = null;

        void CompareWorld()
        {
            Assert.That(grid.World.Sessions.Count, Is.EqualTo(legacy.World.Sessions.Count));
            foreach (var pair in legacy.World.BySession)
            {
                var sid = pair.Key;
                var slotL = pair.Value;
                Assert.That(grid.World.BySession.TryGetValue(sid, out var slotG), Is.True, $"session {sid}");
                var rL = legacy.World.Sessions[slotL];
                var rG = grid.World.Sessions[slotG];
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
                    idsL.Add(rL.StateIds[i]);
                var idsG = new List<uint>(rG.StateCount);
                for (var i = 0; i < rG.StateCount; i++)
                {
                    var pos = rG.StateGrid[i];
                    Assert.That(pos, Is.LessThan(grid.World.Soa.Items.Length));
                    idsG.Add(grid.World.Soa.GridId[pos]);
                }

                Assert.That(idsG, Is.EqualTo(idsL), $"state ids {sid} tick {tick}");
                Assert.That(grid.World.TryGetVisible(sid, out var visibleG), Is.EqualTo(legacy.World.TryGetVisible(sid, out _)));
                if (rG.Phase == SessionPhase.Welcomed)
                {
                    Assert.That(grid.World.TryGetVisible(sid, out var vG), Is.True);
                    Assert.That(vG.SequenceEqual(rL.Visible), Is.True, $"try visible {sid} tick {tick}");
                }
            }
        }

        void CompareFrames(PortBatch[] legacyBatches, PortBatch[] gridBatches)
        {
            foreach (var pair in legacy.World.BySession)
            {
                var sid = pair.Key;
                var fL = FramesFor(legacyBatches, sid);
                var fG = FramesFor(gridBatches, sid);
                Assert.That(StateIdsInOrder(fG), Is.EqualTo(StateIdsInOrder(fL)), $"wire STATE ids {sid} tick {tick}");
                Assert.That(InfoIds(fG), Is.EqualTo(InfoIds(fL)), $"wire INFO ids {sid} tick {tick}");
                Assert.That(LeaveIds(fG), Is.EqualTo(LeaveIds(fL)), $"wire LEAVE ids {sid} tick {tick}");
                Assert.That(
                    StatePayloads(fG),
                    Is.EqualTo(StatePayloads(fL)),
                    $"wire STATE payloads {sid} tick {tick}");
            }
        }

        PortBatch[] StepBoth(bool publish = false, bool take = false)
        {
            var legacyBatches = legacy.Step(tick);
            var gridBatches = grid.Step(tick);
            CompareWorld();
            CompareFrames(legacyBatches, gridBatches);
            if (publish)
            {
                foreach (var batch in legacyBatches)
                    batch.Publish();
                foreach (var batch in gridBatches)
                    batch.Publish();
                legacyPublished = legacyBatches;
                gridPublished = gridBatches;
            }
            else if (take)
            {
                if (legacyPublished is not null)
                {
                    foreach (var batch in legacyPublished)
                        batch.TryTake();
                }

                if (gridPublished is not null)
                {
                    foreach (var batch in gridPublished)
                        batch.TryTake();
                }

                legacyPublished = null;
                gridPublished = null;
            }

            if (tick % 7 == 0)
            {
                legacy.World.AckAllForBench(tick);
                grid.World.AckAllForBench(tick);
            }

            tick++;
            return legacyBatches;
        }

        void WelcomeNew()
        {
            var sid = nextSession++;
            legacy.Connect(sid);
            grid.Connect(sid);
            StepBoth();
            legacy.GameHello(sid, "P" + sid);
            grid.GameHello(sid, "P" + sid);
            sessions.Add(sid);
            moveSeq[sid] = 0;
            StepBoth();
        }

        void Place(uint sessionId, float x, float y)
        {
            Assert.That(legacy.World.TrySetPosition(sessionId, x, y), Is.True);
            Assert.That(grid.World.TrySetPosition(sessionId, x, y), Is.True);
        }

        const int initial = 36;
        for (var i = 0; i < initial; i++)
        {
            var sid = nextSession++;
            sessions.Add(sid);
            moveSeq[sid] = 0;
            legacy.Connect(sid);
            grid.Connect(sid);
        }

        StepBoth();
        foreach (var sid in sessions)
        {
            legacy.GameHello(sid, "P" + sid);
            grid.GameHello(sid, "P" + sid);
        }

        StepBoth();
        // Cluster most of the crowd near a few pads, leave a few far apart.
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
                grid.Bye(sid);
            }

            // Random MOVE directions for most of the crowd.
            foreach (var sid in sessions)
            {
                if (rng.Next(100) < 72)
                {
                    var dx = (float)(rng.NextDouble() * 2 - 1);
                    var dy = (float)(rng.NextDouble() * 2 - 1);
                    var seq = ++moveSeq[sid];
                    legacy.Move(sid, seq, dx, dy);
                    grid.Move(sid, seq, dx, dy);
                }
            }

            if (t == 12 || t == 44)
            {
                // Teleport (uses TrySetPosition, exercising the full held walk).
                var sid = sessions[rng.Next(sessions.Count)];
                var c = centers[rng.Next(centers.Length)];
                Place(sid, c.X + (float)(rng.NextDouble() * 500 - 250), c.Y + (float)(rng.NextDouble() * 500 - 250));
            }

            var publish = t % 5 == 2;
            var take = !publish && t % 13 == 6;
            StepBoth(publish, take);
        }

        Assert.That(legacy.World.NearFullWalks, Is.GreaterThan(0));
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
