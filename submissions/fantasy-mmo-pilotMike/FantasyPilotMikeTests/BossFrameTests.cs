using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Game;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

public sealed class BossFrameTests
{
    [Test]
    public void AppendBossFrame_IsElevenBytes_AndRoundTripsAim()
    {
        var buf = new List<byte>();
        Wire.AppendBossFrame(buf, periodIndex: 4, phase: 1, castId: BossRoster.CastKrampus, aim: -1200, ticksLeft: 7, hpBand: 200);

        Assert.That(buf, Has.Count.EqualTo(Wire.BossFrameBytes));
        var frames = new List<(byte op, byte[] payload)>();
        Assert.That(Wire.ForEachFrame(buf.ToArray(), (op, payload) =>
        {
            frames.Add((op, payload.ToArray()));
            return true;
        }), Is.True);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(frames, Has.Count.EqualTo(1));
            Assert.That(frames[0].op, Is.EqualTo(Opcodes.Boss));
            Assert.That(frames[0].payload, Has.Length.EqualTo(8));
            Assert.That(frames[0].payload[0], Is.EqualTo(4));
            Assert.That(frames[0].payload[1], Is.EqualTo(1));
            Assert.That(frames[0].payload[2], Is.EqualTo(BossRoster.CastKrampus));
            Assert.That(BinaryPrimitives.ReadInt16LittleEndian(frames[0].payload.AsSpan(3)), Is.EqualTo((short)-1200));
            Assert.That(BinaryPrimitives.ReadUInt16LittleEndian(frames[0].payload.AsSpan(5)), Is.EqualTo(7));
            Assert.That(frames[0].payload[7], Is.EqualTo(200));
        }
    }

    [Test]
    public void BossTail_ReservesRoomWithoutDroppingStateRecords()
    {
        var budget = Wire.DataPayloadBudget(0, hasReliable: false);
        var count = SnapshotPacker.MaxStateRecords(budget - SnapshotPacker.TickEndFrameBytes);
        Span<int> perSeg = stackalloc int[4];
        var planned = SnapshotPacker.PlanStateSegments(count, perSeg, Wire.BossFrameBytes);
        var sum = 0;
        for (var i = 0; i < planned; i++)
            sum += perSeg[i];

        using (Assert.EnterMultipleScope())
        {
            Assert.That(sum, Is.EqualTo(count));
            Assert.That(SnapshotPacker.SegmentsFor(count), Is.EqualTo(1));
            Assert.That(SnapshotPacker.SegmentsFor(count, Wire.BossFrameBytes), Is.EqualTo(planned));
            Assert.That(Wire.BossFrameBytes, Is.LessThanOrEqualTo(25));
        }
    }

    [Test]
    public void StepAfterDefeatHold_ReplacesTheLiveIdentity()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Step(0);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.Hotspot.Period, Is.EqualTo(0ul));
            Assert.That(ctx.World.Boss.CastId, Is.EqualTo(BossRoster.CastGoblinKing));
        }

        // ADR-018: identity advances on defeat, not on the hotspot clock.
        ctx.World.Boss.ApplyHit(BossRoster.MaxHp);
        ctx.Step(1);
        Assert.That(ctx.World.Boss.Defeated, Is.True);
        Assert.That(ctx.World.Boss.CastId, Is.EqualTo(BossRoster.CastGoblinKing));

        for (uint t = 2; t <= BossRoster.DefeatHoldTicks; t++)
            ctx.Step(t);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.Boss.Defeated, Is.True);
            Assert.That(ctx.World.Boss.PeriodIndex, Is.EqualTo(0));
        }

        ctx.Step(BossRoster.DefeatHoldTicks + 1);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.Boss.PeriodIndex, Is.EqualTo(1));
            Assert.That(ctx.World.Boss.Phase, Is.EqualTo(0));
            Assert.That(ctx.World.Boss.CastId, Is.EqualTo(BossRoster.CastArakokra));
            Assert.That(ctx.World.Boss.HpBand, Is.EqualTo(BossRoster.FullHpBand));
        }
    }

    [Test]
    public void ObserverInside150_GetsBossFrameBeforeTickEnd_StateFlagsStayClear()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Connect(1, portIndex: 0);
        ctx.Connect(2, portIndex: 1);
        ctx.Step(0);
        ctx.GameHello(1, "Ada", portIndex: 0);
        ctx.GameHello(2, "Bea", portIndex: 1);
        ctx.Step(1);

        var anchor = BossAnchors.ForPeriod(0);
        Assert.That(ctx.World.TrySetPosition(1, anchor.X, anchor.Y), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, anchor.X + 10f, anchor.Y), Is.True);

        var batches = ctx.Step(2);
        AssertPackedBoss(batches[0], expectBoss: true, expectState: true, castId: BossRoster.CastGoblinKing);
        AssertPackedBoss(batches[1], expectBoss: true, expectState: true, castId: BossRoster.CastGoblinKing);
    }

    [Test]
    public void ObserverAtKeepRadius_GetsNoBossFrame_AndEngagedBitStaysClear()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Welcome(1);
        var anchor = BossAnchors.ForPeriod(0);
        Assert.That(ctx.World.TrySetPosition(1, anchor.X + ProtocolConstants.KeepRadius, anchor.Y), Is.True);
        Assert.That(CastGeometry.InRange(anchor.X + ProtocolConstants.KeepRadius, anchor.Y, anchor.X, anchor.Y), Is.False);

        var batches = ctx.Step(2);
        AssertPackedBoss(batches[0], expectBoss: false, expectState: false, castId: 0);
    }

    [Test]
    public void ObserverOutsideTheMargin_GetsNoBossFrame()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Welcome(1);
        Assert.That(ctx.World.TrySetPosition(1, 0f, 0f), Is.True);
        var batches = ctx.Step(2);
        AssertPackedBoss(batches[0], expectBoss: false, expectState: false, castId: 0);
    }

    private static void AssertPackedBoss(PortBatch batch, bool expectBoss, bool expectState, byte castId)
    {
        Assert.That(batch.Datagrams, Is.Not.Empty);
        for (var i = 0; i < batch.Datagrams.Count - 1; i++)
        {
            var earlier = FrameInspector.ExtractGameFrames(batch.Datagrams[i].Span);
            Assert.That(earlier.Any(f => f.Opcode is Opcodes.Boss or Opcodes.TickEnd), Is.False);
        }

        var frames = FrameInspector.ExtractGameFrames(batch.Datagrams[^1].Span);
        var bossAt = frames.FindIndex(f => f.Opcode == Opcodes.Boss);
        var endAt = frames.FindIndex(f => f.Opcode == Opcodes.TickEnd);
        Assert.That(endAt, Is.EqualTo(frames.Count - 1));

        var tickEnd = frames[endAt].Payload;
        var engaged = (tickEnd[16] & PlayerFlags.Engaged) != 0;
        if (!expectBoss)
        {
            using (Assert.EnterMultipleScope())
            {
                Assert.That(bossAt, Is.EqualTo(-1));
                Assert.That(engaged, Is.False);
            }

            return;
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(bossAt, Is.EqualTo(endAt - 1));
            Assert.That(engaged, Is.True);
            Assert.That(frames[bossAt].Payload, Has.Length.EqualTo(8));
            Assert.That(frames[bossAt].Payload[0], Is.EqualTo(0));
            Assert.That(frames[bossAt].Payload[1], Is.EqualTo(0));
            Assert.That(frames[bossAt].Payload[2], Is.EqualTo(castId));
            // Early idle: aim stays 0; ticksLeft is the idle countdown, not forever-zero.
            Assert.That(BinaryPrimitives.ReadInt16LittleEndian(frames[bossAt].Payload.AsSpan(3)), Is.EqualTo(0));
            Assert.That(BinaryPrimitives.ReadUInt16LittleEndian(frames[bossAt].Payload.AsSpan(5)), Is.GreaterThan(0));
            Assert.That(frames[bossAt].Payload[7], Is.EqualTo(BossRoster.FullHpBand));
        }

        var state = frames.Where(f => f.Opcode == Opcodes.State).ToArray();
        if (!expectState)
        {
            Assert.That(state, Is.Empty);
            return;
        }

        Assert.That(state, Is.Not.Empty);
        foreach (var frame in state)
        {
            var n = BinaryPrimitives.ReadUInt16LittleEndian(frame.Payload.AsSpan(4));
            Assert.That(n, Is.GreaterThan(0));
            for (var i = 0; i < n; i++)
                Assert.That(frame.Payload[6 + i * ProtocolConstants.StateRecordBytes + 12], Is.EqualTo(0));
        }
    }
}
