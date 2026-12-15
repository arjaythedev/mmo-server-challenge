using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// An unsent publish is replaced. A take starts the resend clock.
/// A replaced far stripe is repaid on the next tick, then omitted once that repay is taken.
/// </summary>
public sealed class EgressSlotTests
{
    [Test]
    public void PublishWithoutTake_RepacksReliable_AndReplacesTheUnsentBatch()
    {
        var ctx = new WorldTestContext();
        ctx.Connect(sessionId: 9);
        ctx.Step(0);
        ctx.GameHello(9, "Ada");

        var firstTick = 1u;
        var first = ctx.Step(firstTick);
        var firstBatch = first[0];
        var firstCopy = firstBatch.Datagrams[0].Span.ToArray();
        uint seq;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(TryReadReliableSeq(firstBatch.Datagrams[0].Span, out seq), Is.True);
            Assert.That(seq, Is.EqualTo(1u));
            Assert.That(firstBatch.Publish(), Is.True);
        }

        ctx.Layer(9, reliableSeq: 2, layer: 1);
        var second = ctx.Step(firstTick + 1);
        var secondBatch = second[0];
        Assert.That(secondBatch.Publish(), Is.True);

        var secondReliable = second.SelectMany(b => b.Datagrams).Where(d => HasReliableGroup(d.Span)).ToList();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(secondReliable, Is.Not.Empty);
            Assert.That(secondReliable.Any(d => TryReadReliableSeq(d.Span, out var packed) && packed == seq), Is.True);
            Assert.That(
                second.SelectMany(b => b.Datagrams).SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
                    .Any(f => f.Opcode == Opcodes.Reject),
                Is.True);
            Assert.That(firstBatch.Datagrams[0].Span.ToArray(), Is.EqualTo(firstCopy));
            Assert.That(secondBatch.Datagrams[0].Span.ToArray(), Is.Not.EqualTo(firstCopy));
            Assert.That(firstBatch.TryTake(), Is.False);
            Assert.That(secondBatch.TryTake(), Is.True);
        }
    }

    [Test]
    public void ClaimOfTheStripe_AfterARepayIsPacked_OmitsFarOnTheNextTick()
    {
        var ctx = new WorldTestContext();
        uint tick = 0;
        ctx.Connect(1);
        ctx.Connect(2);
        ctx.Step(tick++);
        ctx.GameHello(1, "Ada");
        ctx.GameHello(2, "Bob");
        ctx.Step(tick++);
        Assert.That(ctx.World.TryGetSession(1, out var observer), Is.True);
        var observerId = observer.PlayerId;

        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 5100f, 5000f), Is.True);
        var farId = PlayerId(ctx, 2);
        while ((tick & 3) != (observerId & 3))
            ctx.Step(tick++);

        var stripe = ctx.Step(tick++);
        var stripeBatch = stripe[0];
        Assert.That(StateIds(FramesFor(stripe, 1)), Does.Contain(farId));
        Assert.That(stripeBatch.Publish(), Is.True);

        while ((tick & 3) == (observerId & 3))
            ctx.Step(tick++);
        var repay = ctx.Step(tick++);
        var repayBatch = repay[0];
        Assert.That(StateIds(FramesFor(repay, 1)), Does.Contain(farId));

        // The stripe is taken after the repay is packed, and before that repay is published.
        // Step reuses the batch array, so the stripe object has to be kept across that step.
        using (Assert.EnterMultipleScope())
        {
            Assert.That(stripeBatch.TryTake(), Is.True);
            Assert.That(repayBatch.Publish(), Is.True);
        }

        while ((tick & 3) == (observerId & 3))
            ctx.Step(tick++);
        var after = ctx.Step(tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(after, 1)), Does.Not.Contain(farId));
            Assert.That(FramesFor(after, 1).Any(f => f.Opcode == Opcodes.Leave), Is.False);
            Assert.That(ctx.World.TryGetVisible(1, out var visible), Is.True);
            Assert.That(visible, Does.Contain((ushort)farId));
        }
    }

    [Test]
    public void Take_StartsResendClock_ReliableReturnsOnTheFifthTick()
    {
        var ctx = new WorldTestContext();
        ctx.Connect(sessionId: 9);
        ctx.Step(0);
        ctx.GameHello(9, "Ada");

        var sendTick = 1u;
        var first = ctx.Step(sendTick);
        var batch = first[0];
        Assert.That(TryReadReliableSeq(batch.Datagrams[0].Span, out var seq), Is.True);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(batch.Publish(), Is.True);
            Assert.That(batch.TryTake(), Is.True);
        }

        for (uint t = 1; t < ProtocolConstants.ReliableResendTicks; t++)
        {
            var mid = ctx.Step(sendTick + t);
            var midRel = mid.SelectMany(b => b.Datagrams).Where(d => HasReliableGroup(d.Span)).ToList();
            Assert.That(midRel, Is.Empty, $"unexpected reliable at tick {sendTick + t}");
        }

        var later = ctx.Step(sendTick + (uint)ProtocolConstants.ReliableResendTicks);
        var resent = later.SelectMany(b => b.Datagrams).Where(d => HasReliableGroup(d.Span)).ToList();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(resent, Has.Count.EqualTo(1));
            Assert.That(TryReadReliableSeq(resent[0].Span, out var resentSeq), Is.True);
            Assert.That(resentSeq, Is.EqualTo(seq));
        }
    }

    [Test]
    public void PublishedStripe_IsRepaidOnTheNextTick_ThenOmittedAfterTake()
    {
        var ctx = new WorldTestContext();
        uint tick = 0;
        ctx.Connect(1);
        ctx.Connect(2);
        ctx.Step(tick++);
        ctx.GameHello(1, "Ada");
        ctx.GameHello(2, "Bob");
        ctx.Step(tick++);
        Assert.That(ctx.World.TryGetSession(1, out var observer), Is.True);
        var observerId = observer.PlayerId;

        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 5100f, 5000f), Is.True);
        var farId = PlayerId(ctx, 2);
        while ((tick & 3) != (observerId & 3))
            ctx.Step(tick++);

        var stripe = ctx.Step(tick++);
        Assert.That(StateIds(FramesFor(stripe, 1)), Does.Contain(farId));
        Assert.That(stripe[0].Publish(), Is.True);

        while ((tick & 3) == (observerId & 3))
            ctx.Step(tick++);
        var repaid = ctx.Step(tick++);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(repaid, 1)), Does.Contain(farId));
            Assert.That(FramesFor(repaid, 1).Any(f => f.Opcode == Opcodes.Leave), Is.False);
            Assert.That(repaid[0].Publish(), Is.True);
            Assert.That(repaid[0].TryTake(), Is.True);
        }

        while ((tick & 3) == (observerId & 3))
            ctx.Step(tick++);
        var after = ctx.Step(tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(after, 1)), Does.Not.Contain(farId));
            Assert.That(FramesFor(after, 1).Any(f => f.Opcode == Opcodes.Leave), Is.False);
            Assert.That(ctx.World.TryGetVisible(1, out var visible), Is.True);
            Assert.That(visible, Does.Contain((ushort)farId));
        }
    }

    [Test]
    public void ClaimedStripe_IsOmittedOnTheNextNearTick()
    {
        var ctx = new WorldTestContext();
        uint tick = 0;
        ctx.Connect(1);
        ctx.Connect(2);
        ctx.Step(tick++);
        ctx.GameHello(1, "Ada");
        ctx.GameHello(2, "Bob");
        ctx.Step(tick++);
        Assert.That(ctx.World.TryGetSession(1, out var observer), Is.True);
        var observerId = observer.PlayerId;

        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 5100f, 5000f), Is.True);
        var farId = PlayerId(ctx, 2);
        while ((tick & 3) != (observerId & 3))
            ctx.Step(tick++);

        var stripe = ctx.Step(tick++);
        var stripeBatch = stripe[0];
        Assert.That(StateIds(FramesFor(stripe, 1)), Does.Contain(farId));
        Assert.That(stripeBatch.Publish(), Is.True);
        Assert.That(stripeBatch.TryTake(), Is.True);

        while ((tick & 3) == (observerId & 3))
            ctx.Step(tick++);
        var near = ctx.Step(tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(StateIds(FramesFor(near, 1)), Does.Not.Contain(farId));
            Assert.That(FramesFor(near, 1).Any(f => f.Opcode == Opcodes.Leave), Is.False);
            Assert.That(ctx.World.TryGetVisible(1, out var visible), Is.True);
            Assert.That(visible, Does.Contain((ushort)farId));
        }
    }

    private static uint PlayerId(WorldTestContext ctx, uint sessionId)
    {
        Assert.That(ctx.World.TryGetSession(sessionId, out var snap), Is.True);
        return snap.PlayerId;
    }

    private static bool HasReliableGroup(ReadOnlySpan<byte> datagram)
    {
        if (!Wire.TryParseDataHeader(
                datagram, out _, out _, out _, out _, out _, out _, out var nrel, out _))
            return false;
        return nrel > 0;
    }

    private static bool TryReadReliableSeq(ReadOnlySpan<byte> datagram, out uint seq)
    {
        seq = 0;
        if (!Wire.TryParseDataHeader(
                datagram, out _, out _, out _, out _, out _, out _, out var nrel, out var offset))
            return false;
        if (nrel == 0 || offset + 4 > datagram.Length)
            return false;
        seq = BinaryPrimitives.ReadUInt32LittleEndian(datagram.Slice(offset));
        return true;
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
}
