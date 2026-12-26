using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-FarSkip, F-Leave, F-Info — Plan.md §12 interest fixtures.</summary>
public sealed class InterestTests
{
    // These fixtures count reliable, STATE and TICK_END datagrams separately.
    [SetUp]
    public void SplitDatagrams() => FantasyPilotMike.Simulation.SnapshotPacker.MergeReliable = false;

    [TearDown]
    public void RestoreMerge() => FantasyPilotMike.Simulation.SnapshotPacker.MergeReliable = true;

    [Test]
    public void NearState_CopiesOneEncodedRecord_ToEveryObserver()
    {
        var ctx = new WorldTestContext();
        uint tick = 0;
        var (left, next) = WelcomeOne(ctx, session: 30, tick);
        tick = next;
        var (right, nextRight) = WelcomeOne(ctx, session: 31, tick);
        tick = nextRight;
        var (target, nextTarget) = WelcomeOne(ctx, session: 32, tick);
        tick = nextTarget;

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TrySetPosition(left, 5000f, 5000f), Is.True);
            Assert.That(ctx.World.TrySetPosition(right, 5010f, 5000f), Is.True);
            Assert.That(ctx.World.TrySetPosition(target, 5020f, 5000f), Is.True);
        }

        var batches = ctx.Step(tick);
        Assert.That(ctx.World.TryGetSession(target, out var snap), Is.True);
        var targetId = snap.PlayerId;
        Span<byte> expected = stackalloc byte[ProtocolConstants.StateRecordBytes];
        Wire.WriteStateRecord(expected, targetId, snap.X, snap.Y, flags: 0);

        var leftRecord = StateRecord(FramesFor(batches, left), targetId);
        var rightRecord = StateRecord(FramesFor(batches, right), targetId);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(leftRecord, Is.EqualTo(expected.ToArray()));
            Assert.That(rightRecord, Is.EqualTo(expected.ToArray()));
        }
    }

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
            Assert.That(visibleAfterEnter, Does.Contain((ushort)targetId));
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
            Assert.That(visibleAfterSkip, Does.Contain((ushort)targetId));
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
            Assert.That(visible, Does.Contain((ushort)targetId));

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
            Assert.That(after, Does.Not.Contain((ushort)targetId));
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
        var expectedInfo = new List<byte>();
        Wire.AppendInfo(expectedInfo, targetId, "Tgt");
        using (Assert.EnterMultipleScope())
        {
            Assert.That(infoId, Is.EqualTo(targetId));
            Assert.That(frames[infoIdx].Payload, Is.EqualTo(expectedInfo.Skip(3).ToArray()));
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

    [Test]
    public void NearBand_MiddleId_StaysVisible_WhileMovingApart()
    {
        var middle = (MathF.Sqrt(InterestView.StampR2) + MathF.Sqrt(InterestView.CoreR2)) * 0.5f;
        var (ctx, observer, target, targetId, tick) = StripeApart(middle);

        ctx.Move(observer, moveSeq: 1, dx: -1f, dy: 0f);
        ctx.Move(target, moveSeq: 1, dx: 1f, dy: 0f);
        for (var n = 0; n < 3; n++)
        {
            var frames = FramesFor(ctx.Step(tick++), observer);
            AssertHeldFar(ctx, observer, targetId, frames);
            Assert.That(Distance(ctx, observer, target), Is.LessThanOrEqualTo(ProtocolConstants.KeepRadius));
        }
    }

    [Test]
    public void NearBand_FarOwedMiddle_RepaysIntoStateIds()
    {
        var middle = (MathF.Sqrt(InterestView.StampR2) + MathF.Sqrt(InterestView.CoreR2)) * 0.5f;
        var (ctx, observer, target, targetId, tick) = StripeApart(middle);
        Assert.That(ctx.World.TryGetSession(observer, out var obs), Is.True);
        var observerId = obs.PlayerId;

        // Next stripe: publish and leave unclaimed so FarOwed sticks into the near tick.
        while ((tick & 3) != (observerId & 3))
        {
            ctx.Ack(observer, ack: 2);
            ctx.Step(tick++);
        }

        var stripe = ctx.Step(tick++);
        Assert.That(StateIds(FramesFor(stripe, observer)), Does.Contain(targetId));
        Assert.That(stripe[0].Publish(), Is.True);

        var row = Row(ctx, observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(row.FarOwed, Is.True);
            Assert.That(row.HeldCoreCount, Is.GreaterThan(row.HeldStampCount));
            Assert.That(
                row.Visible.Skip(row.HeldStampCount).Take(row.HeldCoreCount - row.HeldStampCount),
                Does.Contain((ushort)targetId));
        }

        var middleLen = row.HeldCoreCount - row.HeldStampCount;
        while ((tick & 3) == (observerId & 3))
        {
            ctx.Ack(observer, ack: 2);
            ctx.Step(tick++);
        }

        var repay = ctx.Step(tick);
        row = Row(ctx, observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(repay, observer)), Does.Contain(targetId));
            Assert.That(row.StateCount, Is.GreaterThanOrEqualTo(middleLen));
            var stateIds = new List<uint>(row.StateCount);
            for (var i = 0; i < row.StateCount; i++)
                stateIds.Add(ctx.World.Soa.GridId[row.StateGrid[i]]);
            Assert.That(stateIds, Does.Contain(targetId));
            Assert.That(LeaveIds(FramesFor(repay, observer)), Does.Not.Contain(targetId));
            Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
            Assert.That(CountOf(visible, targetId), Is.EqualTo(1));
        }
    }

    [Test]
    public void NearBand_EdgeId_LeavesOnTheNonStripeItCrossesKeep()
    {
        var edge = MathF.Max(MathF.Sqrt(InterestView.CoreR2) + 1f, ProtocolConstants.KeepRadius - 19f);
        var (ctx, observer, target, targetId, tick) = StripeApart(edge);

        ctx.Move(observer, moveSeq: 1, dx: -1f, dy: 0f);
        ctx.Move(target, moveSeq: 1, dx: 1f, dy: 0f);

        var stillInside = FramesFor(ctx.Step(tick++), observer);
        AssertHeldFar(ctx, observer, targetId, stillInside);
        Assert.That(Distance(ctx, observer, target), Is.LessThanOrEqualTo(ProtocolConstants.KeepRadius));

        var crossed = FramesFor(ctx.Step(tick), observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(Distance(ctx, observer, target), Is.GreaterThan(ProtocolConstants.KeepRadius));
            Assert.That(LeaveIds(crossed), Does.Contain(targetId));
            Assert.That(StateIds(crossed), Does.Not.Contain(targetId));
            Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
            Assert.That(CountOf(visible, targetId), Is.Zero);
        }
    }

    [Test]
    public void NearBand_StampId_EntersNearWithoutSecondInfo()
    {
        var stampDist = MathF.Min(80f, MathF.Sqrt(InterestView.StampR2));
        var (ctx, observer, target, targetId, tick) = StripeApart(stampDist);

        ctx.Move(observer, moveSeq: 1, dx: 1f, dy: 0f);
        ctx.Move(target, moveSeq: 1, dx: -1f, dy: 0f);
        var sawNear = false;
        for (var n = 0; n < 3; n++)
        {
            var frames = FramesFor(ctx.Step(tick++), observer);
            var insideNear = Distance(ctx, observer, target) <= ProtocolConstants.NearRadius;
            if (insideNear)
                sawNear = true;
            using (Assert.EnterMultipleScope())
            {
                Assert.That(InfoIds(frames), Does.Not.Contain(targetId));
                Assert.That(LeaveIds(frames), Does.Not.Contain(targetId));
                Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
                Assert.That(CountOf(visible, targetId), Is.EqualTo(1));
                if (insideNear)
                    Assert.That(StateIds(frames), Does.Contain(targetId));
                else
                    Assert.That(StateIds(frames), Does.Not.Contain(targetId));
            }
        }

        Assert.That(sawNear, Is.True);
    }

    [Test]
    public void NearBand_ClosingMiddleId_LeavesOnNonStripe()
    {
        var middle = (MathF.Sqrt(InterestView.StampR2) + MathF.Sqrt(InterestView.CoreR2)) * 0.5f;
        var (ctx, observer, target, targetId, tick) = StripeApart(middle);
        var fullWalks = ctx.World.NearFullWalks;

        ctx.Bye(target);
        var frames = FramesFor(ctx.Step(tick++), observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(LeaveIds(frames), Does.Contain(targetId));
            Assert.That(StateIds(frames), Does.Not.Contain(targetId));
            Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
            Assert.That(CountOf(visible, targetId), Is.Zero);
            Assert.That(ctx.World.TryGetSession(target, out _), Is.False);
            Assert.That(ctx.World.NearFullWalks, Is.EqualTo(fullWalks));
        }

        // The removal used to force a full held walk on the following tick.
        ctx.Ack(observer, ack: 2);
        var after = FramesFor(ctx.Step(tick), observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(LeaveIds(after), Does.Not.Contain(targetId));
            Assert.That(ctx.World.NearFullWalks, Is.EqualTo(fullWalks));
        }
    }

    [Test]
    public void NearBand_ClosingStampAndMiddle_LeaveTogether_OtherMiddleStays()
    {
        var stampDist = MathF.Min(80f, MathF.Sqrt(InterestView.StampR2));
        var middle = (MathF.Sqrt(InterestView.StampR2) + MathF.Sqrt(InterestView.CoreR2)) * 0.5f;
        var ctx = new WorldTestContext();
        var (observer, tick) = WelcomeOne(ctx, 80, 0);
        tick = WelcomeOne(ctx, 81, tick).NextTick;
        tick = WelcomeOne(ctx, 82, tick).NextTick;
        tick = WelcomeOne(ctx, 83, tick).NextTick;
        Assert.That(ctx.World.TryGetSession(observer, out var obs), Is.True);

        ctx.World.TrySetPosition(observer, 100f, 100f);
        ctx.World.TrySetPosition(81, 9000f, 9000f);
        ctx.World.TrySetPosition(82, 9000f, 9100f);
        ctx.World.TrySetPosition(83, 9000f, 9200f);
        tick = AlignStripe(ctx, observer, tick, obs.PlayerId, emitFar: true);
        ctx.World.TrySetPosition(observer, 5000f, 5000f);
        ctx.World.TrySetPosition(81, 5000f + stampDist, 5000f);
        ctx.World.TrySetPosition(82, 5000f + middle, 5000f);
        ctx.World.TrySetPosition(83, 5000f, 5000f + middle);
        var enter = FramesFor(ctx.Step(tick++), observer);
        var stampId = TargetPlayerId(ctx, 81);
        var closingMiddleId = TargetPlayerId(ctx, 82);
        var stayingId = TargetPlayerId(ctx, 83);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(enter), Does.Contain(stampId));
            Assert.That(StateIds(enter), Does.Contain(closingMiddleId));
            Assert.That(StateIds(enter), Does.Contain(stayingId));
        }

        var fullWalks = ctx.World.NearFullWalks;
        ctx.Bye(81);
        ctx.Bye(82);
        var frames = FramesFor(ctx.Step(tick++), observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(LeaveIds(frames), Does.Contain(stampId));
            Assert.That(LeaveIds(frames), Does.Contain(closingMiddleId));
            Assert.That(LeaveIds(frames), Does.Not.Contain(stayingId));
            Assert.That(StateIds(frames), Does.Not.Contain(stampId));
            Assert.That(StateIds(frames), Does.Not.Contain(closingMiddleId));
            Assert.That(StateIds(frames), Does.Not.Contain(stayingId));
            Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
            Assert.That(CountOf(visible, stampId), Is.Zero);
            Assert.That(CountOf(visible, closingMiddleId), Is.Zero);
            Assert.That(CountOf(visible, stayingId), Is.EqualTo(1));
            Assert.That(ctx.World.NearFullWalks, Is.EqualTo(fullWalks));
        }

        ctx.Ack(observer, ack: 2);
        ctx.Ack(83, ack: 2);
        var next = FramesFor(ctx.Step(tick), observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(LeaveIds(next), Does.Not.Contain(stayingId));
            Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
            Assert.That(CountOf(visible, stayingId), Is.EqualTo(1));
            Assert.That(ctx.World.NearFullWalks, Is.EqualTo(fullWalks));
        }
    }

    [Test]
    public void NoteVisible_NearFarBuckets_MaxKeepsTheRaiser()
    {
        var scratch = new PortScratch();
        scratch.BeginInterestProbe();
        scratch.NoteVisible(hotspot: true, engaged: false, count: 10, near: 9, tick: 3, stripe: true);
        scratch.NoteVisible(hotspot: true, engaged: false, count: 10, near: 1, tick: 9, stripe: false);
        scratch.NoteVisible(hotspot: false, engaged: false, count: 4, near: 0, tick: 7, stripe: false);
        scratch.NoteVisible(hotspot: true, engaged: false, count: 2, near: -1, tick: 1, stripe: false);
        scratch.NoteVisible(hotspot: true, engaged: false, count: 2, near: 5, tick: 1, stripe: true);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(scratch.VisHotMax, Is.EqualTo(10));
            Assert.That(scratch.VisHotMaxTick, Is.EqualTo(3u));
            Assert.That(scratch.VisHotMaxStripe, Is.True);
            Assert.That(scratch.VisColdMax, Is.EqualTo(4));
            Assert.That(scratch.VisColdMaxTick, Is.EqualTo(7u));
            Assert.That(scratch.VisColdMaxStripe, Is.False);
            Assert.That(scratch.VisNearMax, Is.EqualTo(9));
            Assert.That(scratch.VisFarMax, Is.EqualTo(9));
            Assert.That(scratch.VisHotNearMax, Is.EqualTo(9));
            Assert.That(scratch.VisHotFarMax, Is.EqualTo(9));
            Assert.That(scratch.VisHot[1], Is.EqualTo(2));
            Assert.That(scratch.VisCold[0], Is.EqualTo(1));
            Assert.That(scratch.VisNear[1], Is.EqualTo(1));
            Assert.That(scratch.VisFar[1], Is.EqualTo(1));
            Assert.That(scratch.VisHotNear[1], Is.EqualTo(1));
            Assert.That(scratch.VisHotNear[0], Is.EqualTo(3));
            Assert.That(scratch.VisHotFar[0], Is.EqualTo(3));
            Assert.That(scratch.VisHotFar[1], Is.EqualTo(1));
        }
    }

    [Test]
    public void NotePacked_LowerCount_DoesNotReplaceMaxTick()
    {
        var scratch = new PortScratch();
        scratch.BeginPackProbe();
        scratch.NotePacked(hotspot: true, engaged: false, bytes: 100, nseg: 1, tick: 4, stripe: false);
        scratch.NotePacked(hotspot: true, engaged: false, bytes: 50, nseg: 1, tick: 5, stripe: true);
        scratch.NotePacked(hotspot: false, engaged: false, bytes: 40, nseg: 1, tick: 6, stripe: true);
        scratch.NotePacked(hotspot: true, engaged: false, bytes: 200, nseg: 2, tick: 8, stripe: true);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(scratch.BytesHotMax, Is.EqualTo(200));
            Assert.That(scratch.BytesHotMaxTick, Is.EqualTo(8u));
            Assert.That(scratch.BytesHotMaxStripe, Is.True);
            Assert.That(scratch.BytesColdMax, Is.EqualTo(40));
            Assert.That(scratch.BytesColdMaxTick, Is.EqualTo(6u));
            Assert.That(scratch.BytesColdMaxStripe, Is.True);
            Assert.That(scratch.DgramMax, Is.EqualTo(2));
        }
    }

    [Test]
    public void AbsorbProbe_EqualMax_KeepsEarlierTick()
    {
        var stats = new StepStats();
        var first = new PortScratch();
        first.BeginInterestProbe();
        first.BeginPackProbe();
        first.NoteVisible(hotspot: true, engaged: false, count: 10, near: 4, tick: 3, stripe: true);
        first.NotePacked(hotspot: true, engaged: false, bytes: 80, nseg: 1, tick: 3, stripe: true);
        stats.AbsorbProbe(first);

        var tied = new PortScratch();
        tied.BeginInterestProbe();
        tied.BeginPackProbe();
        tied.NoteVisible(hotspot: true, engaged: false, count: 10, near: 1, tick: 9, stripe: false);
        tied.NotePacked(hotspot: true, engaged: false, bytes: 80, nseg: 1, tick: 9, stripe: false);
        stats.AbsorbProbe(tied);

        var raised = new PortScratch();
        raised.BeginInterestProbe();
        raised.NoteVisible(hotspot: false, engaged: false, count: 11, near: 0, tick: 12, stripe: false);
        stats.AbsorbProbe(raised);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(stats.VisHotMax, Is.EqualTo(10));
            Assert.That(stats.VisHotMaxTick, Is.EqualTo(3u));
            Assert.That(stats.VisHotMaxStripe, Is.True);
            Assert.That(stats.BytesHotMaxTick, Is.EqualTo(3u));
            Assert.That(stats.BytesHotMaxStripe, Is.True);
            Assert.That(stats.VisNearMax, Is.EqualTo(4));
            Assert.That(stats.VisFarMax, Is.EqualTo(11));
            Assert.That(stats.VisColdMax, Is.EqualTo(11));
            Assert.That(stats.VisColdMaxTick, Is.EqualTo(12u));
            Assert.That(stats.VisColdMaxStripe, Is.False);
        }
    }

    [Test]
    public void NoteVisible_EngagedSplit_IsSeparateFromHotspot()
    {
        var scratch = new PortScratch();
        scratch.BeginInterestProbe();
        scratch.BeginPackProbe();
        scratch.NoteVisible(hotspot: true, engaged: false, count: 10, near: 4, tick: 3, stripe: true);
        scratch.NotePacked(hotspot: true, engaged: false, bytes: 100, nseg: 1, tick: 3, stripe: true);
        scratch.NoteVisible(hotspot: true, engaged: true, count: 20, near: 6, tick: 8, stripe: false);
        scratch.NotePacked(hotspot: true, engaged: true, bytes: 200, nseg: 2, tick: 8, stripe: false);

        var stats = new StepStats();
        stats.AbsorbProbe(scratch);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(scratch.VisHotCount, Is.EqualTo(2));
            Assert.That(scratch.VisEngagedCount, Is.EqualTo(1));
            Assert.That(scratch.VisUnengagedCount, Is.EqualTo(1));
            Assert.That(scratch.VisEngagedMax, Is.EqualTo(20));
            Assert.That(scratch.VisEngagedMaxTick, Is.EqualTo(8u));
            Assert.That(scratch.VisEngagedMaxStripe, Is.False);
            Assert.That(scratch.VisUnengagedMax, Is.EqualTo(10));
            Assert.That(scratch.VisUnengagedMaxTick, Is.EqualTo(3u));
            Assert.That(scratch.VisUnengagedMaxStripe, Is.True);
            Assert.That(scratch.VisEngaged[2], Is.EqualTo(1));
            Assert.That(scratch.VisUnengaged[1], Is.EqualTo(1));
            Assert.That(scratch.VisHot[1], Is.EqualTo(1));
            Assert.That(scratch.VisHot[2], Is.EqualTo(1));
            Assert.That(scratch.BytesHotCount, Is.EqualTo(2));
            Assert.That(scratch.BytesEngagedCount, Is.EqualTo(1));
            Assert.That(scratch.BytesUnengagedCount, Is.EqualTo(1));
            Assert.That(scratch.BytesEngagedMax, Is.EqualTo(200));
            Assert.That(scratch.BytesEngagedMaxTick, Is.EqualTo(8u));
            Assert.That(scratch.BytesEngagedMaxStripe, Is.False);
            Assert.That(scratch.BytesUnengagedMax, Is.EqualTo(100));
            Assert.That(scratch.BytesUnengagedMaxTick, Is.EqualTo(3u));
            Assert.That(scratch.BytesEngaged[2], Is.EqualTo(1));
            Assert.That(scratch.BytesUnengaged[1], Is.EqualTo(1));
            Assert.That(stats.VisEngagedMax, Is.EqualTo(20));
            Assert.That(stats.VisEngagedMaxTick, Is.EqualTo(8u));
            Assert.That(stats.BytesEngagedMax, Is.EqualTo(200));
            Assert.That(stats.BytesUnengagedMax, Is.EqualTo(100));
            Assert.That(stats.VisEngaged[2], Is.EqualTo(1));
            Assert.That(stats.VisUnengaged[1], Is.EqualTo(1));
            Assert.That(stats.BytesEngaged[2], Is.EqualTo(1));
            Assert.That(stats.BytesUnengaged[1], Is.EqualTo(1));
        }
    }

    [Test]
    public void NearFarCounts_StripeAndFollowingNearTick_MatchVisibleMinusStateNear()
    {
        var ctx = new WorldTestContext();
        uint tick = 0;
        const uint observer = 90;
        const uint nearSession = 91;
        const uint farSession = 92;
        foreach (var id in new uint[] { observer, nearSession, farSession })
        {
            ctx.Connect(id);
            ctx.Step(tick++);
            ctx.GameHello(id, "P" + id);
            ctx.Step(tick++);
            ctx.Ack(id, ack: 2);
            ctx.Step(tick++);
        }

        Assert.That(ctx.World.TryGetSession(observer, out var obs), Is.True);
        var hx = (float)ctx.World.Hotspot.X;
        var hy = (float)ctx.World.Hotspot.Y;
        ctx.World.TrySetPosition(observer, 100f, 100f);
        ctx.World.TrySetPosition(nearSession, 9000f, 9000f);
        ctx.World.TrySetPosition(farSession, 9100f, 9000f);
        tick = AlignStripe(ctx, observer, tick, obs.PlayerId, emitFar: true);
        ctx.World.TrySetPosition(observer, hx, hy);
        ctx.World.TrySetPosition(nearSession, hx + 20f, hy);
        ctx.World.TrySetPosition(farSession, hx + 100f, hy);

        void AckAll()
        {
            ctx.Ack(observer, ack: 2);
            ctx.Ack(nearSession, ack: 2);
            ctx.Ack(farSession, ack: 2);
        }

        AckAll();
        var stripeTick = tick;
        var stripeFrames = FramesFor(ctx.Step(tick++), observer);
        var nearId = TargetPlayerId(ctx, nearSession);
        var farId = TargetPlayerId(ctx, farSession);
        var stripeRow = Row(ctx, observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(stripeFrames), Does.Contain(nearId));
            Assert.That(StateIds(stripeFrames), Does.Contain(farId));
            Assert.That(stripeRow.StateNearCount, Is.EqualTo(1));
            Assert.That(stripeRow.Visible.Count - stripeRow.StateNearCount, Is.EqualTo(1));
            Assert.That(ctx.World.LastStep.VisNearMax, Is.EqualTo(1));
            Assert.That(ctx.World.LastStep.VisFarMax, Is.EqualTo(1));
            Assert.That(ctx.World.LastStep.VisHotNearMax, Is.EqualTo(1));
            Assert.That(ctx.World.LastStep.VisHotFarMax, Is.EqualTo(1));
            Assert.That(ctx.World.LastStep.VisHotMax, Is.EqualTo(2));
            Assert.That(ctx.World.LastStep.VisColdMax, Is.Zero);
            Assert.That(ctx.World.LastStep.VisHotMaxTick, Is.EqualTo(stripeTick));
            Assert.That(ctx.World.LastStep.VisHotMaxStripe, Is.True);
            Assert.That(ctx.World.LastStep.BytesHotMaxTick, Is.EqualTo(stripeTick));
            Assert.That(ctx.World.LastStep.BytesHotMaxStripe, Is.True);
        }

        tick = AlignStripe(ctx, observer, tick, obs.PlayerId, emitFar: false);
        AckAll();
        var nearTick = tick;
        ctx.Step(tick);
        var nearRow = Row(ctx, observer);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(nearRow.StateNearCount, Is.EqualTo(1));
            Assert.That(nearRow.Visible.Count - nearRow.StateNearCount, Is.EqualTo(1));
            Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
            Assert.That(visible, Does.Contain((ushort)nearId));
            Assert.That(visible, Does.Contain((ushort)farId));
            Assert.That(ctx.World.LastStep.VisHotMaxTick, Is.EqualTo(nearTick));
            Assert.That(ctx.World.LastStep.VisHotMaxStripe, Is.False);
        }
    }

    private static SessionRow Row(WorldTestContext ctx, uint sessionId)
    {
        Assert.That(ctx.World.BySession.TryGetValue(sessionId, out var slot), Is.True);
        return ctx.World.Sessions[slot];
    }

    private static (WorldTestContext Ctx, uint Observer, uint Target, uint TargetId, uint NextTick) StripeApart(
        float distance)
    {
        var ctx = new WorldTestContext();
        var (observer, target, tick) = WelcomePair(ctx, observerSession: 70, targetSession: 71);
        Assert.That(ctx.World.TryGetSession(observer, out var obs), Is.True);
        ctx.World.TrySetPosition(observer, 100f, 100f);
        ctx.World.TrySetPosition(target, 9000f, 9000f);
        tick = AlignStripe(ctx, observer, tick, obs.PlayerId, emitFar: true);
        ctx.World.TrySetPosition(observer, 5000f, 5000f);
        ctx.World.TrySetPosition(target, 5000f + distance, 5000f);
        var enter = FramesFor(ctx.Step(tick++), observer);
        var targetId = TargetPlayerId(ctx, target);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(enter), Does.Contain(targetId));
            Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
            Assert.That(CountOf(visible, targetId), Is.EqualTo(1));
        }

        return (ctx, observer, target, targetId, tick);
    }

    private static void AssertHeldFar(
        WorldTestContext ctx,
        uint observer,
        uint targetId,
        List<(byte Opcode, byte[] Payload)> frames)
    {
        using (Assert.EnterMultipleScope())
        {
            Assert.That(InfoIds(frames), Does.Not.Contain(targetId));
            Assert.That(LeaveIds(frames), Does.Not.Contain(targetId));
            Assert.That(StateIds(frames), Does.Not.Contain(targetId));
            Assert.That(ctx.World.TryGetVisible(observer, out var visible), Is.True);
            Assert.That(CountOf(visible, targetId), Is.EqualTo(1));
        }
    }

    private static int CountOf(IReadOnlyList<ushort> ids, uint id)
    {
        var narrow = (ushort)id;
        var n = 0;
        for (var i = 0; i < ids.Count; i++)
        {
            if (ids[i] == narrow)
                n++;
        }

        return n;
    }

    private static float Distance(WorldTestContext ctx, uint observer, uint target)
    {
        Assert.That(ctx.World.TryGetSession(observer, out var obs), Is.True);
        Assert.That(ctx.World.TryGetSession(target, out var tgt), Is.True);
        var dx = tgt.X - obs.X;
        var dy = tgt.Y - obs.Y;
        return MathF.Sqrt(dx * dx + dy * dy);
    }

    private static List<uint> InfoIds(List<(byte Opcode, byte[] Payload)> frames)
    {
        var ids = new List<uint>();
        foreach (var (op, payload) in frames)
        {
            if (op != Opcodes.Info || payload.Length < 4)
                continue;
            ids.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload));
        }

        return ids;
    }

    private static (uint Session, uint NextTick) WelcomeOne(WorldTestContext ctx, uint session, uint tick)
    {
        ctx.Connect(session);
        ctx.Step(tick++);
        ctx.GameHello(session, "P" + session);
        ctx.Step(tick++);
        ctx.Ack(session, ack: 2);
        ctx.Step(tick++);
        return (session, tick);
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

    private static byte[] StateRecord(List<(byte Opcode, byte[] Payload)> frames, uint id)
    {
        foreach (var (op, payload) in frames)
        {
            if (op != Opcodes.State)
                continue;
            var n = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(4));
            var o = 6;
            for (var i = 0; i < n; i++)
            {
                var rec = payload.AsSpan(o, ProtocolConstants.StateRecordBytes);
                if (BinaryPrimitives.ReadUInt32LittleEndian(rec) == id)
                    return rec.ToArray();
                o += ProtocolConstants.StateRecordBytes;
            }
        }

        Assert.Fail($"No STATE record for player {id}.");
        return [];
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
