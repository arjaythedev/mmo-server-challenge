using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// F-SnapshotOmit: a handed-off batch makes the next step pack reliable and TICK_END only.
/// A step that never hands off still packs STATE.
/// </summary>
public sealed class SnapshotOmitTests
{
    [Test]
    public void F_SnapshotOmit_InFlightDropsStateUntilRelease()
    {
        var ctx = new WorldTestContext();
        uint tick = 0;
        ctx.Connect(1);
        ctx.Connect(2);
        ctx.Step(tick++);
        ctx.GameHello(1, "Ada");
        ctx.GameHello(2, "Bob");
        ctx.Step(tick++);

        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 5010f, 5000f), Is.True);

        var published = ctx.Step(tick++);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(OpcodesOf(published, 1), Does.Contain(Opcodes.State));
            Assert.That(ctx.World.SnapshotOmitThisTick, Is.Zero);
            Assert.That(ctx.World.StateDatagramsThisTick, Is.GreaterThan(0));
        }

        var held = published[0];
        held.HandOff();
        ctx.Layer(1, reliableSeq: 2, layer: 1);

        var omitted = ctx.Step(tick++);
        var omittedOps = OpcodesOf(omitted, 1);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(omittedOps, Does.Contain(Opcodes.Reject));
            Assert.That(omittedOps, Does.Contain(Opcodes.TickEnd));
            Assert.That(omittedOps, Does.Not.Contain(Opcodes.State));
            Assert.That(OpcodesOf(omitted, 2), Does.Not.Contain(Opcodes.State));
            Assert.That(ctx.World.SnapshotOmitThisTick, Is.EqualTo(1));
            Assert.That(ctx.World.StateDatagramsThisTick, Is.Zero);
            Assert.That(ctx.World.StateRecordsThisTick, Is.GreaterThan(0));
        }

        held.Release();
        var restored = ctx.Step(tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(OpcodesOf(restored, 1), Does.Contain(Opcodes.State));
            Assert.That(ctx.World.SnapshotOmitThisTick, Is.Zero);
            Assert.That(ctx.World.StateDatagramsThisTick, Is.GreaterThan(0));
        }
    }

    private static List<byte> OpcodesOf(PortBatch[] batches, uint sessionId)
    {
        var opcodes = new List<byte>();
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
                foreach (var frame in FrameInspector.ExtractGameFrames(datagram.Span))
                    opcodes.Add(frame.Opcode);
            }
        }

        return opcodes;
    }
}
