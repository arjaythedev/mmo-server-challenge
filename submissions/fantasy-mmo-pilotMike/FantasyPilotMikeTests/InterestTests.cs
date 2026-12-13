using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-FarSkip, F-Leave, F-Info — Plan.md §12 interest fixtures.</summary>
public sealed class InterestTests
{
    [Test]
    public void F_FarSkip_NonStripeKeepsVisible_NoStateNoLeave()
    {
        var ctx = new WorldTestContext();
        var (observer, target, tick) = WelcomePair(ctx, observerSession: 10, targetSession: 11);

        Assert.That(ctx.World.TryGetSession(observer, out var obs), Is.True);
        var targetId = TargetPlayerId(ctx, target);

        using (Assert.EnterMultipleScope())
        {
            // Park out of AOI while aligning the stripe clock.
            Assert.That(ctx.World.TrySetPosition(observer, 100f, 100f), Is.True);
            Assert.That(ctx.World.TrySetPosition(target, 9000f, 9000f), Is.True);
        }

        tick = AlignStripe(ctx, observer, tick, obs.PlayerId, emitFar: true);

        using (Assert.EnterMultipleScope())
        {
            // Enter far band (100 units) on a stripe tick → STATE written.
            Assert.That(ctx.World.TrySetPosition(observer, 5000f, 5000f), Is.True);
            Assert.That(ctx.World.TrySetPosition(target, 5100f, 5000f), Is.True);
        }

        var enterBatches = ctx.Step(tick++);
        var enterFrames = FramesFor(enterBatches, observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(enterFrames), Does.Contain(targetId));
            Assert.That(ctx.World.TryGetVisible(observer, out var visibleAfterEnter), Is.True);
            Assert.That(visibleAfterEnter, Does.Contain(targetId));
        }


        // Advance to a non-stripe tick without leaving AOI.
        tick = AlignStripe(ctx, observer, tick, obs.PlayerId, emitFar: false);
        var skipBatches = ctx.Step(tick);
        var skipFrames = FramesFor(skipBatches, observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(skipFrames), Does.Not.Contain(targetId));
            Assert.That(skipFrames.Any(f => f.Opcode == Opcodes.Leave), Is.False);
            Assert.That(ctx.World.TryGetVisible(observer, out var visibleAfterSkip), Is.True);
            Assert.That(visibleAfterSkip, Does.Contain(targetId));
        }

    }

    [Test]
    public void F_Leave_BeyondKeepRadius_SameTick()
    {
        var ctx = new WorldTestContext();
        var (observer, target, tick) = WelcomePair(ctx, observerSession: 20, targetSession: 21);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TrySetPosition(observer, 5000f, 5000f), Is.True);
            Assert.That(ctx.World.TrySetPosition(target, 5050f, 5000f), Is.True);
        }

        ctx.Step(tick++);

        Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
        var targetId = TargetPlayerId(ctx, target);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(visible, Does.Contain(targetId));

            // Beyond keep radius (155).
            Assert.That(ctx.World.TrySetPosition(target, 5000f + 160f, 5000f), Is.True);
        }

        var batches = ctx.Step(tick);
        var frames = FramesFor(batches, observer);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(frames), Does.Not.Contain(targetId));
            Assert.That(LeaveIds(frames), Does.Contain(targetId));
            Assert.That(ctx.World.TryGetVisible(observer, out var after), Is.True);
            Assert.That(after, Does.Not.Contain(targetId));
        }

    }

    [Test]
    public void F_Info_BeforeFirstStateRecord()
    {
        var ctx = new WorldTestContext();
        var (observer, target, tick) = WelcomePair(ctx, observerSession: 30, targetSession: 31);

        using (Assert.EnterMultipleScope())
        {
            // Start far apart so target is not yet visible.
            Assert.That(ctx.World.TrySetPosition(observer, 100f, 100f), Is.True);
            Assert.That(ctx.World.TrySetPosition(target, 9000f, 9000f), Is.True);
        }

        ctx.Step(tick++);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetVisible(observer, out var empty), Is.True);
            Assert.That(empty, Is.Empty);

            // Enter near (≤50) so STATE always emits.
            Assert.That(ctx.World.TrySetPosition(target, 120f, 100f), Is.True);
        }

        var batches = ctx.Step(tick);
        var frames = FramesFor(batches, observer);
        var targetId = TargetPlayerId(ctx, target);

        var infoIdx = frames.FindIndex(f => f.Opcode == Opcodes.Info);
        var stateIdx = frames.FindIndex(f => f.Opcode == Opcodes.State);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(infoIdx, Is.GreaterThanOrEqualTo(0), "INFO missing");
            Assert.That(stateIdx, Is.GreaterThanOrEqualTo(0), "STATE missing");
        }

        Assert.That(infoIdx, Is.LessThan(stateIdx), "INFO must precede STATE");

        var infoId = BinaryPrimitives.ReadUInt32LittleEndian(frames[infoIdx].Payload);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(infoId, Is.EqualTo(targetId));
            Assert.That(StateIds(frames), Does.Contain(targetId));
        }

    }

    [Test]
    public void DatagramClass_SplitsReliableStateAndTickEnd()
    {
        var ctx = new WorldTestContext();
        var (observer, target, tick) = WelcomePair(ctx, observerSession: 40, targetSession: 41);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TrySetPosition(observer, 100f, 100f), Is.True);
            Assert.That(ctx.World.TrySetPosition(target, 9000f, 9000f), Is.True);
        }

        ctx.Step(tick++);
        ctx.World.AckAllForBench(tick);

        ctx.Step(tick++);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.LastStep.ReliableDatagrams, Is.Zero);
            Assert.That(ctx.World.LastStep.StateDatagrams, Is.Zero, "TICK_END-only is not STATE");
            Assert.That(ctx.World.LastStep.TickEndDatagrams, Is.EqualTo(2));
            Assert.That(ctx.World.LastStep.TickEndBytes, Is.GreaterThan(0));

            // Within near radius, so STATE is not waiting on a stripe tick. INFO is the due reliable chunk.
            Assert.That(ctx.World.TrySetPosition(target, 120f, 100f), Is.True);
        }

        ctx.Step(tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.LastStep.ReliableDatagrams, Is.GreaterThan(0));
            Assert.That(ctx.World.LastStep.StateDatagrams, Is.GreaterThan(0));
            Assert.That(ctx.World.LastStep.ReliableBytes, Is.GreaterThan(0));
            Assert.That(ctx.World.LastStep.StateBytes, Is.GreaterThan(0));
            Assert.That(ctx.World.LastStep.TickEndDatagrams, Is.Zero, "TICK_END rides the last STATE datagram");
        }

    }

    private static (uint Observer, uint Target, uint NextTick) WelcomePair(
        WorldTestContext ctx,
        uint observerSession,
        uint targetSession)
    {
        uint tick = 0;
        ctx.Connect(observerSession);
        ctx.Step(tick++);
        ctx.GameHello(observerSession, "Obs");
        ctx.Step(tick++);
        ctx.Ack(observerSession, ack: 2);

        ctx.Connect(targetSession);
        ctx.Step(tick++);
        ctx.GameHello(targetSession, "Tgt");
        ctx.Step(tick++);
        ctx.Ack(targetSession, ack: 2);
        ctx.Step(tick++);
        return (observerSession, targetSession, tick);
    }

    /// <summary>
    /// Step until <paramref name="tick"/> itself satisfies the stripe predicate, then return it
    /// without consuming that tick (caller Steps it).
    /// </summary>
    private static uint AlignStripe(
        WorldTestContext ctx,
        uint observerSession,
        uint tick,
        uint observerPlayerId,
        bool emitFar)
    {
        while (true)
        {
            var isStripe = (tick & 3) == (observerPlayerId & 3);
            if (isStripe == emitFar)
                return tick;
            ctx.Ack(observerSession, ack: 2);
            ctx.Step(tick++);
        }
    }

    private static uint TargetPlayerId(WorldTestContext ctx, uint sessionId)
    {
        Assert.That(ctx.World.TryGetSession(sessionId, out var snap), Is.True);
        return snap.PlayerId;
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
