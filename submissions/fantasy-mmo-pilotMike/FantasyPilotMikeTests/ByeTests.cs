using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-Bye: BYE, silence, and malformed core drop close the session and LEAVE observers.</summary>
public sealed class ByeTests
{
    [Test]
    public void Bye_ProducesLeaveForObserver_AndNoFurtherFramesForLeaver()
    {
        var ctx = new WorldTestContext();
        var tick = WelcomeBoth(ctx, leaver: 1, observer: 2);

        ctx.Bye(1);
        var batches = ctx.Step(tick);
        var bySession = IndexBySession(batches);

        Assert.That(bySession.ContainsKey(1), Is.False, "leaver must not receive frames");
        Assert.That(bySession.ContainsKey(2), Is.True);
        var observerFrames = FrameInspector.ExtractGameFrames(bySession[2]);
        Assert.That(observerFrames.Any(f => f.Opcode == Opcodes.Leave), Is.True);
        Assert.That(ctx.World.TryGetSession(1, out _), Is.False);
    }

    [Test]
    public void SilenceForFiveSeconds_ClosesWelcomedSession()
    {
        var ctx = new WorldTestContext();
        var tick = WelcomeBoth(ctx, leaver: 3, observer: 4);
        var leaverLastActivity = tick - 1;

        // Keep the observer alive with acks; let session 3 go silent for 100 ticks (5 s).
        PortBatch[]? batches = null;
        for (var t = tick; t <= leaverLastActivity + 100; t++)
        {
            ctx.Ack(4, ack: 2);
            batches = ctx.Step(t);
        }

        Assert.That(ctx.World.TryGetSession(3, out _), Is.False);
        Assert.That(ctx.World.TryGetSession(4, out _), Is.True);
        var observerFrames = FrameInspector.ExtractGameFrames(
            IndexBySession(batches!)[4]);
        Assert.That(observerFrames.Any(f => f.Opcode == Opcodes.Leave), Is.True);
    }

    [Test]
    public void Malformed_ClosesSession_WithLeaveForObserver()
    {
        var ctx = new WorldTestContext();
        var tick = WelcomeBoth(ctx, leaver: 5, observer: 6);

        ctx.Malformed(5);
        var batches = ctx.Step(tick);
        Assert.That(IndexBySession(batches).ContainsKey(5), Is.False);
        var frames = FrameInspector.ExtractGameFrames(IndexBySession(batches)[6]);
        Assert.That(frames.Any(f => f.Opcode == Opcodes.Leave), Is.True);
    }

    /// <summary>Returns the next tick to use after both players are welcomed and acked.</summary>
    private static uint WelcomeBoth(WorldTestContext ctx, uint leaver, uint observer)
    {
        uint tick = 0;
        ctx.Connect(leaver);
        ctx.Step(tick++);
        ctx.GameHello(leaver, "A");
        ctx.Step(tick++);
        ctx.Ack(leaver, ack: 2);

        ctx.Connect(observer);
        ctx.Step(tick++);
        ctx.GameHello(observer, "B");
        ctx.Step(tick++);
        ctx.Ack(observer, ack: 2);
        ctx.Step(tick++);
        return tick;
    }

    private static Dictionary<uint, byte[]> IndexBySession(PortBatch[] batches)
    {
        var map = new Dictionary<uint, byte[]>();
        foreach (var batch in batches)
        {
            foreach (var d in batch.Datagrams)
            {
                Assert.That(Wire.TryParseDataHeader(d.Bytes, out var session, out _, out _, out _, out _, out _, out _, out _), Is.True);
                map[session] = d.Bytes;
            }
        }

        return map;
    }
}
