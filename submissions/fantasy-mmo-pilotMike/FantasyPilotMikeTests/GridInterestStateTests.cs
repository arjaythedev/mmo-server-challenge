using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// Randomized crowd check for the grid-ordered STATE path: every tick's STATE ids
/// must be the grid positions' ids in order, the record bytes must match each
/// player's current x/y/flags, the near prefix must be the ≤50 ids, and Visible /
/// INFO / LEAVE must stay consistent while the crowd moves, joins, leaves, and
/// teleports.
/// </summary>
public sealed class GridInterestStateTests
{
    [Test]
    public void RandomizedCrowd_StateGridMatchesVisibleOrderAndWireRecords()
    {
        var ctx = new WorldTestContext(seed: 424242);
        var rng = new Random(20261220);
        var sessions = new List<uint>();
        var moveSeq = new Dictionary<uint, uint>();
        uint nextSession = 1;
        uint tick = 0;

        (float X, float Y)[] centers =
        {
            (2000f, 2000f), (5000f, 5000f), (8000f, 8000f), (1200f, 8500f), (8900f, 900f),
        };

        void Place(uint sessionId, float x, float y)
        {
            Assert.That(ctx.World.TrySetPosition(sessionId, x, y), Is.True);
        }

        void ValidateTick(PortBatch[] batches, uint steppedTick)
        {
            var framesBySession = new Dictionary<uint, List<(byte Opcode, byte[] Payload)>>();
            foreach (var pair in ctx.World.BySession)
                framesBySession[pair.Key] = FramesFor(batches, pair.Key);

            var live = 0;
            for (var i = 0; i < ctx.World.Sessions.Count; i++)
            {
                if (ctx.World.Sessions[i].Phase == SessionPhase.Welcomed)
                    live++;
            }

            foreach (var pair in ctx.World.BySession)
            {
                var sid = pair.Key;
                var slot = pair.Value;
                var row = ctx.World.Sessions[slot];
                if (row.Phase != SessionPhase.Welcomed)
                    continue;

                var liveIds = new HashSet<ushort>(row.Visible.Count);
                foreach (var id in row.Visible)
                    Assert.That(liveIds.Add(id), Is.True, $"duplicate visible id {id} session {sid} tick {steppedTick}");

                var stateIds = new List<uint>(row.StateCount);
                for (var i = 0; i < row.StateCount; i++)
                {
                    var pos = row.StateGrid[i];
                    Assert.That(pos, Is.LessThan(live), $"grid pos {pos} >= live {live} session {sid} tick {steppedTick}");
                    var id = ctx.World.Soa.GridId[pos];
                    Assert.That(ctx.World.Soa.GridNarrow[pos], Is.EqualTo((ushort)id));
                    Assert.That((uint)id, Is.LessThan((uint)ctx.World.SlotOf.Length));
                    var targetSlot = ctx.World.SlotOf[id];
                    Assert.That((uint)targetSlot, Is.LessThan((uint)ctx.World.Sessions.Count));
                    Assert.That(ctx.World.Sessions[targetSlot].PlayerId, Is.EqualTo(id));
                    Assert.That(ctx.World.Spatial.GridPos[targetSlot], Is.EqualTo(pos));
                    stateIds.Add(id);
                }

                Assert.That(stateIds.Distinct().Count(), Is.EqualTo(stateIds.Count),
                    $"duplicate state id session {sid} tick {steppedTick}");
                foreach (var id in stateIds)
                    Assert.That(liveIds.Contains((ushort)id), Is.True,
                        $"state id {id} not visible session {sid} tick {steppedTick}");

                var sx = ctx.World.Soa.X[slot];
                var sy = ctx.World.Soa.Y[slot];
                Assert.That(row.StateNearCount, Is.InRange(0, row.StateCount));
                for (var i = 0; i < row.StateCount; i++)
                {
                    var id = (int)stateIds[i];
                    var targetSlot = ctx.World.SlotOf[(uint)id];
                    var dx = ctx.World.Soa.X[targetSlot] - sx;
                    var dy = ctx.World.Soa.Y[targetSlot] - sy;
                    var d2 = dx * dx + dy * dy;
                    if (i < row.StateNearCount)
                        Assert.That(d2, Is.LessThanOrEqualTo(InterestView.NearR2 + 1f),
                            $"near prefix id {id} d2={d2} session {sid} tick {steppedTick}");
                    else
                        Assert.That(d2, Is.GreaterThan(InterestView.NearR2 - 1f),
                            $"far tail id {id} d2={d2} session {sid} tick {steppedTick}");
                }

                if ((steppedTick & 3) == (row.PlayerId & 3))
                {
                    Assert.That(row.StateCount, Is.EqualTo(row.Visible.Count), $"stripe count session {sid} tick {steppedTick}");
                    Assert.That(stateIds.Select(id => (ushort)id).ToArray(), Is.EqualTo(row.Visible.ToArray()),
                        $"stripe state order session {sid} tick {steppedTick}");
                }

                var frames = framesBySession[sid];
                var wireState = StateRecords(frames);
                using (Assert.EnterMultipleScope())
                {
                    Assert.That(wireState.Count, Is.GreaterThanOrEqualTo(row.StateCount), $"wire state count session {sid} tick {steppedTick}");
                    for (var i = 0; i < row.StateCount; i++)
                    {
                        var rec = wireState[i];
                        var id = stateIds[i];
                        var targetSlot = ctx.World.SlotOf[id];
                        Assert.That(rec.Id, Is.EqualTo(id), $"wire id session {sid} tick {steppedTick}");
                        Assert.That(rec.X, Is.EqualTo(ctx.World.Soa.X[targetSlot]), $"wire x session {sid} tick {steppedTick}");
                        Assert.That(rec.Y, Is.EqualTo(ctx.World.Soa.Y[targetSlot]), $"wire y session {sid} tick {steppedTick}");
                        Assert.That(rec.Flags, Is.EqualTo(ctx.World.Soa.Flags[targetSlot]), $"wire flags session {sid} tick {steppedTick}");
                    }
                }

                var infoIds = InfoIds(frames);
                var leaveIds = LeaveIds(frames);
                foreach (var id in infoIds)
                    Assert.That(liveIds.Contains((ushort)id), Is.True, $"INFO id {id} not visible session {sid} tick {steppedTick}");
                foreach (var id in leaveIds)
                    Assert.That(liveIds.Contains((ushort)id), Is.False, $"LEAVE id {id} still visible session {sid} tick {steppedTick}");
            }
        }

        void StepAndValidate()
        {
            // Ack every tick so this tick's snapshot carries only its own INFO/LEAVE,
            // with no resends of stale reliable chunks from earlier ticks.
            ctx.World.AckAllForBench(tick);
            var batches = ctx.Step(tick);
            ValidateTick(batches, tick);
            tick++;
        }

        void WelcomeNew()
        {
            var sid = nextSession++;
            ctx.Connect(sid);
            StepAndValidate();
            ctx.GameHello(sid, "P" + sid);
            sessions.Add(sid);
            moveSeq[sid] = 0;
            StepAndValidate();
        }

        const int initial = 36;
        for (var i = 0; i < initial; i++)
        {
            var sid = nextSession++;
            sessions.Add(sid);
            moveSeq[sid] = 0;
            ctx.Connect(sid);
        }

        StepAndValidate();
        foreach (var sid in sessions)
            ctx.GameHello(sid, "P" + sid);
        StepAndValidate();

        foreach (var sid in sessions)
        {
            var c = centers[rng.Next(centers.Length)];
            Place(sid, c.X + (float)(rng.NextDouble() * 320 - 160), c.Y + (float)(rng.NextDouble() * 320 - 160));
        }

        StepAndValidate();

        for (var t = 0; t < 60; t++)
        {
            if (t == 9 || t == 26 || t == 51)
                WelcomeNew();
            if (t == 18 || t == 33 || t == 57)
            {
                var sid = sessions[rng.Next(sessions.Count)];
                sessions.Remove(sid);
                ctx.Bye(sid);
            }

            foreach (var sid in sessions)
            {
                if (rng.Next(100) < 72)
                {
                    var dx = (float)(rng.NextDouble() * 2 - 1);
                    var dy = (float)(rng.NextDouble() * 2 - 1);
                    var seq = ++moveSeq[sid];
                    ctx.Move(sid, seq, dx, dy);
                }
            }

            if (t == 12 || t == 44)
            {
                var sid = sessions[rng.Next(sessions.Count)];
                var c = centers[rng.Next(centers.Length)];
                Place(sid, c.X + (float)(rng.NextDouble() * 500 - 250), c.Y + (float)(rng.NextDouble() * 500 - 250));
            }

            StepAndValidate();
        }

        Assert.That(ctx.World.NearFullWalks, Is.GreaterThan(0));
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

    private static List<(uint Id, float X, float Y, byte Flags)> StateRecords(
        List<(byte Opcode, byte[] Payload)> frames)
    {
        var records = new List<(uint, float, float, byte)>();
        foreach (var (op, payload) in frames)
        {
            if (op != Opcodes.State)
                continue;
            var n = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(4));
            var o = 6;
            for (var i = 0; i < n; i++)
            {
                var rec = payload.AsSpan(o, ProtocolConstants.StateRecordBytes);
                records.Add((
                    BinaryPrimitives.ReadUInt32LittleEndian(rec),
                    BinaryPrimitives.ReadSingleLittleEndian(rec.Slice(4)),
                    BinaryPrimitives.ReadSingleLittleEndian(rec.Slice(8)),
                    rec[12]));
                o += ProtocolConstants.StateRecordBytes;
            }
        }

        return records;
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
