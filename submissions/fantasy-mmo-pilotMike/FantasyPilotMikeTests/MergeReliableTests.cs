using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// A reliable chunk and the first STATE records share one datagram when they fit.
/// Fewer datagrams per tick; every reliable frame still precedes STATE in seg order.
/// </summary>
public sealed class MergeReliableTests
{
    [TearDown]
    public void RestoreMerge() => SnapshotPacker.MergeReliable = true;

    [TestCase(true, 1)]
    [TestCase(false, 2)]
    public void ReliableChunkAndState_ShareOneDatagram(bool merge, int expectedDatagrams)
    {
        SnapshotPacker.MergeReliable = merge;
        var ctx = new WorldTestContext();
        uint tick = 0;
        ctx.Connect(40);
        ctx.Step(tick++);
        ctx.GameHello(40, "Obs");
        ctx.Step(tick++);
        ctx.Ack(40, ack: 2);
        ctx.Connect(41);
        ctx.Step(tick++);
        ctx.GameHello(41, "Tgt");
        ctx.Step(tick++);
        ctx.Ack(41, ack: 2);
        ctx.Step(tick++);
        Assert.That(ctx.World.TrySetPosition(40, 100f, 100f), Is.True);
        Assert.That(ctx.World.TrySetPosition(41, 9000f, 9000f), Is.True);
        ctx.Step(tick++);
        ctx.World.AckAllForBench(tick);
        ctx.Step(tick++);

        // Target walks into near range: INFO (reliable) and its STATE record land on one tick.
        Assert.That(ctx.World.TrySetPosition(41, 120f, 100f), Is.True);
        var batches = ctx.Step(tick);

        var frames = new List<byte>();
        var datagrams = 0;
        var maxNseg = 0;
        foreach (var batch in batches)
        {
            foreach (var d in batch.Datagrams)
            {
                Assert.That(
                    Wire.TryParseDataHeader(d.Span, out var session, out _, out _, out _, out _, out var nseg, out _, out _),
                    Is.True);
                if (session != 40)
                    continue;
                datagrams++;
                maxNseg = Math.Max(maxNseg, nseg);
                foreach (var (op, _) in FrameInspector.ExtractGameFrames(d.Span))
                    frames.Add(op);
            }
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(datagrams, Is.EqualTo(expectedDatagrams));
            Assert.That(maxNseg, Is.EqualTo(expectedDatagrams));
            Assert.That(frames, Does.Contain(Opcodes.State));
            Assert.That(frames, Does.Contain(Opcodes.Info));
            Assert.That(frames.IndexOf(Opcodes.Info), Is.LessThan(frames.IndexOf(Opcodes.State)));
            Assert.That(frames[^1], Is.EqualTo(Opcodes.TickEnd));
        }
    }
}
