using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// F-SnapshotOmit: a handed-off batch still packs near STATE, and far STATE on a stripe tick.
/// The 255-datagram cap drops far records before near records.
/// </summary>
public sealed class SnapshotOmitTests
{
    // These fixtures count reliable, STATE and TICK_END datagrams separately.
    [SetUp]
    public void SplitDatagrams() => FantasyPilotMike.Simulation.SnapshotPacker.MergeReliable = false;

    [TearDown]
    public void RestoreMerge() => FantasyPilotMike.Simulation.SnapshotPacker.MergeReliable = true;

    [Test]
    public void F_SnapshotOmit_InFlightKeepsNearStateUntilRelease()
    {
        var ctx = new WorldTestContext();
        var (tick, _) = WelcomeTwo(ctx);

        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 5010f, 5000f), Is.True);
        var nearId = PlayerId(ctx, 2);

        var published = ctx.Step(tick++);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(published, 1)), Does.Contain(nearId));
            Assert.That(ctx.World.LastStep.SnapshotOmit, Is.Zero);
            Assert.That(ctx.World.LastStep.StateDatagrams, Is.GreaterThan(0));
        }

        var held = published[0];
        held.HandOff();
        ctx.Layer(1, reliableSeq: 2, layer: 1);

        var kept = ctx.Step(tick++);
        var keptOps = OpcodesOf(kept, 1);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(keptOps, Does.Contain(Opcodes.Reject));
            Assert.That(keptOps, Does.Contain(Opcodes.TickEnd));
            Assert.That(StateIds(FramesFor(kept, 1)), Does.Contain(nearId));
            Assert.That(StateIds(FramesFor(kept, 2)), Does.Contain(PlayerId(ctx, 1)));
            Assert.That(ctx.World.LastStep.SnapshotOmit, Is.Zero);
            Assert.That(ctx.World.LastStep.StateDatagrams, Is.GreaterThan(0));
            Assert.That(ctx.World.LastStep.StateRecords, Is.GreaterThan(0));
        }

        held.Release();
        var restored = ctx.Step(tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(restored, 1)), Does.Contain(nearId));
            Assert.That(ctx.World.LastStep.SnapshotOmit, Is.Zero);
            Assert.That(ctx.World.LastStep.StateDatagrams, Is.GreaterThan(0));
        }
    }

    [Test]
    public void F_SnapshotOmit_HeldStripeStillPacksFarState()
    {
        var ctx = new WorldTestContext();
        var (tick, observerId) = WelcomeTwo(ctx);
        Assert.That(ctx.World.TrySetPosition(1, 100f, 100f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 9000f, 9000f), Is.True);

        var held = ctx.Step(tick++)[0];
        held.HandOff();
        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 5100f, 5000f), Is.True);
        while ((tick & 3) != (observerId & 3))
            ctx.Step(tick++);

        var stripe = ctx.Step(tick);
        var farId = PlayerId(ctx, 2);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(stripe, 1)), Does.Contain(farId));
            Assert.That(ctx.World.TryGetVisible(1, out var visible), Is.True);
            Assert.That(visible, Does.Contain((ushort)farId));
            Assert.That(ctx.World.LastStep.SnapshotOmit, Is.Zero);
            Assert.That(ctx.World.LastStep.StateDatagrams, Is.GreaterThan(0));
        }
    }

    [Test]
    public void F_SnapshotOmit_NonStripeKeepsFarVisible_NoStateNoLeave()
    {
        var ctx = new WorldTestContext();
        var (tick, observerId) = WelcomeTwo(ctx);
        var farId = EnterFar(ctx, ref tick, observerId);

        tick = AlignStripe(ctx, tick, observerId, emitFar: false);
        var skip = ctx.Step(tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(skip, 1)), Does.Not.Contain(farId));
            Assert.That(FramesFor(skip, 1).Any(f => f.Opcode == Opcodes.Leave), Is.False);
            Assert.That(ctx.World.TryGetVisible(1, out var visible), Is.True);
            Assert.That(visible, Does.Contain((ushort)farId));
            Assert.That(ctx.World.LastStep.SnapshotOmit, Is.Zero);
        }
    }

    [Test]
    public void F_SnapshotOmit_HeldNonStripeKeepsFarVisible_NoStateNoLeave()
    {
        var ctx = new WorldTestContext();
        var (tick, observerId) = WelcomeTwo(ctx);
        var farId = EnterFar(ctx, ref tick, observerId);

        tick = AlignStripe(ctx, tick, observerId, emitFar: false);
        var held = ctx.Step(tick++)[0];
        held.HandOff();
        while ((tick & 3) == (observerId & 3))
            ctx.Step(tick++);

        var skip = ctx.Step(tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(skip, 1)), Does.Not.Contain(farId));
            Assert.That(FramesFor(skip, 1).Any(f => f.Opcode == Opcodes.Leave), Is.False);
            Assert.That(ctx.World.TryGetVisible(1, out var visible), Is.True);
            Assert.That(visible, Does.Contain((ushort)farId));
            Assert.That(ctx.World.LastStep.SnapshotOmit, Is.Zero);
        }
    }

    [Test]
    public void F_SnapshotOmit_NonStripeLeave_WhenPastKeep()
    {
        var ctx = new WorldTestContext();
        var (tick, observerId) = WelcomeTwo(ctx);
        var farId = EnterFar(ctx, ref tick, observerId);

        tick = AlignStripe(ctx, tick, observerId, emitFar: false);
        Assert.That(ctx.World.TrySetPosition(2, 5000f + 160f, 5000f), Is.True);
        var left = ctx.Step(tick);
        var frames = FramesFor(left, 1);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(frames), Does.Not.Contain(farId));
            Assert.That(LeaveIds(frames), Does.Contain(farId));
            Assert.That(ctx.World.TryGetVisible(1, out var visible), Is.True);
            Assert.That(visible, Does.Not.Contain((ushort)farId));
        }
    }

    [Test]
    public void F_SnapshotOmit_NonStripeLeave_WhenSessionCloses()
    {
        var ctx = new WorldTestContext();
        var (tick, observerId) = WelcomeTwo(ctx);
        var farId = EnterFar(ctx, ref tick, observerId);

        tick = AlignStripe(ctx, tick, observerId, emitFar: false);
        ctx.Bye(2);
        var left = ctx.Step(tick);
        var frames = FramesFor(left, 1);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(frames), Does.Not.Contain(farId));
            Assert.That(LeaveIds(frames), Does.Contain(farId));
            Assert.That(ctx.World.TryGetSession(2, out _), Is.False);
            Assert.That(ctx.World.TryGetVisible(1, out var visible), Is.True);
            Assert.That(visible, Does.Not.Contain((ushort)farId));
        }
    }

    [Test]
    public void F_SnapshotOmit_CapDropsFarRecordsBeforeNear()
    {
        var budget = Wire.DataPayloadBudget(0, hasReliable: false);
        var withEnd = (budget - 21 - 9) / ProtocolConstants.StateRecordBytes;
        var farCount = withEnd;
        var sessions = (uint)(farCount + 2);

        var ctx = new WorldTestContext(unboundedReliable: true);
        uint tick = 0;
        for (uint s = 1; s <= sessions; s++)
            ctx.Connect(s);
        ctx.Step(tick++);
        for (uint s = 1; s <= sessions; s++)
            ctx.GameHello(s, "P");
        ctx.Step(tick++);

        Assert.That(ctx.World.TryGetSession(1, out var observer), Is.True);
        var observerId = observer.PlayerId;
        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 5010f, 5000f), Is.True);
        var nearId = PlayerId(ctx, 2);
        var farIds = new List<uint>(farCount);
        for (uint s = 3; s <= sessions; s++)
        {
            Assert.That(ctx.World.TrySetPosition(s, 5100f, 5000f), Is.True);
            farIds.Add(PlayerId(ctx, s));
        }

        tick = AlignStripe(ctx, tick, observerId, emitFar: true);
        ctx.Step(tick++);
        ctx.World.AckAllForBench(tick);
        tick = AlignStripe(ctx, tick, observerId, emitFar: true);

        var frame = new List<byte>();
        Wire.AppendReject(frame, Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed);
        Assert.That(ProtocolConstants.ReliableGroupMaxBytes % frame.Count, Is.Zero);
        var perChunk = ProtocolConstants.ReliableGroupMaxBytes / frame.Count;
        var layers = (ProtocolConstants.MaxDatagramsPerTick - 1) * perChunk;
        uint seq = 2;
        for (var i = 0; i < layers; i++)
            ctx.Layer(1, seq++, layer: 1);

        var capped = ctx.Step(tick);
        var stateIds = StateIds(FramesFor(capped, 1));
        var packedFar = 0;
        foreach (var id in stateIds)
        {
            if (farIds.Contains(id))
                packedFar++;
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.LastStep.SnapshotOmit, Is.EqualTo(1));
            Assert.That(stateIds, Does.Contain(nearId));
            Assert.That(packedFar, Is.LessThan(farCount));
            Assert.That(packedFar, Is.GreaterThan(0));
            Assert.That(DatagramCount(capped, 1), Is.LessThanOrEqualTo(ProtocolConstants.MaxDatagramsPerTick));
        }
    }

    private static uint EnterFar(WorldTestContext ctx, ref uint tick, uint observerId)
    {
        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 5100f, 5000f), Is.True);
        tick = AlignStripe(ctx, tick, observerId, emitFar: true);
        var entered = ctx.Step(tick++);
        var farId = PlayerId(ctx, 2);
        Assert.That(StateIds(FramesFor(entered, 1)), Does.Contain(farId));
        return farId;
    }

    private static (uint Tick, uint ObserverId) WelcomeTwo(WorldTestContext ctx)
    {
        uint tick = 0;
        ctx.Connect(1);
        ctx.Connect(2);
        ctx.Step(tick++);
        ctx.GameHello(1, "Ada");
        ctx.GameHello(2, "Bob");
        ctx.Step(tick++);
        Assert.That(ctx.World.TryGetSession(1, out var observer), Is.True);
        return (tick, observer.PlayerId);
    }

    private static uint AlignStripe(WorldTestContext ctx, uint tick, uint observerPlayerId, bool emitFar)
    {
        while (((tick & 3) == (observerPlayerId & 3)) != emitFar)
            ctx.Step(tick++);
        return tick;
    }

    private static uint PlayerId(WorldTestContext ctx, uint sessionId)
    {
        Assert.That(ctx.World.TryGetSession(sessionId, out var snap), Is.True);
        return snap.PlayerId;
    }

    private static int DatagramCount(PortBatch[] batches, uint sessionId)
    {
        var count = 0;
        foreach (var batch in batches)
        {
            foreach (var datagram in batch.Datagrams)
            {
                Assert.That(
                    Wire.TryParseDataHeader(
                        datagram.Span, out var session, out _, out _, out _, out _, out _, out _, out _),
                    Is.True);
                if (session == sessionId)
                    count++;
            }
        }

        return count;
    }

    private static List<byte> OpcodesOf(PortBatch[] batches, uint sessionId)
    {
        var opcodes = new List<byte>();
        foreach (var frame in FramesFor(batches, sessionId))
            opcodes.Add(frame.Opcode);
        return opcodes;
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
