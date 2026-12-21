using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-Hello: UDP HELLO allocates nothing in World; game HELLO welcomes with HOTSPOT before TICK_END.</summary>
public sealed class HelloTests
{
    [Test]
    public void ConnectAlone_CreatesConnectedRow_NotInSnapshot()
    {
        var ctx = new WorldTestContext();
        ctx.Connect(sessionId: 7);

        var batches = ctx.Step(0);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.SessionCount, Is.EqualTo(1));
            Assert.That(ctx.World.WelcomedCount, Is.Zero);
            Assert.That(ctx.World.TryGetSession(7, out var snap), Is.True);
            Assert.That(snap.Phase, Is.EqualTo(SessionPhase.Connected));
            Assert.That(batches.Sum(b => b.Datagrams.Count), Is.Zero);
        }

    }

    [Test]
    public void GameHello_EmitsWelcomeHotspotThenTickEnd()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Connect(sessionId: 9);
        ctx.Step(0);
        ctx.GameHello(9, "Ada");

        var batches = ctx.Step(1);
        var datagrams = batches.SelectMany(b => b.Datagrams).ToList();
        Assert.That(datagrams, Has.Count.EqualTo(1));

        var frames = FrameInspector.ExtractGameFrames(datagrams[0].Span);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(
                    FrameInspector.HasOpcodeInOrder(frames, Opcodes.Welcome, Opcodes.Hotspot, Opcodes.Story, Opcodes.TickEnd),
                    Is.True,
                    $"frame order: {string.Join(',', frames.Select(f => f.Opcode.ToString("X2")))}");
            Assert.That(frames.Any(f => f.Opcode == Opcodes.State), Is.False);

            Assert.That(ctx.World.TryGetSession(9, out var snap), Is.True);
            Assert.That(snap.Phase, Is.EqualTo(SessionPhase.Welcomed));
            Assert.That(snap.Name, Is.EqualTo("Ada"));
            Assert.That(snap.X, Is.GreaterThanOrEqualTo(0f).And.LessThanOrEqualTo(ProtocolConstants.WorldSize));
            Assert.That(snap.Y, Is.GreaterThanOrEqualTo(0f).And.LessThanOrEqualTo(ProtocolConstants.WorldSize));
        }

    }

    [Test]
    public void GameHello_PastUshortPlayerId_ClosesWithoutWelcoming()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.World.Sessions.NextPlayerId = SessionRow.MaxPlayerId;
        ctx.Connect(sessionId: 1);
        ctx.Connect(sessionId: 2);
        ctx.Step(0);
        ctx.GameHello(1, "Last");
        ctx.GameHello(2, "Past");

        ctx.Step(1);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var last), Is.True);
            Assert.That(last.Phase, Is.EqualTo(SessionPhase.Welcomed));
            Assert.That(last.PlayerId, Is.EqualTo(SessionRow.MaxPlayerId));
            Assert.That(ctx.World.TryGetSession(2, out _), Is.False);
            Assert.That(ctx.World.WelcomedCount, Is.EqualTo(1));
            Assert.That(ctx.World.Sessions.NextPlayerId, Is.EqualTo(SessionRow.MaxPlayerId + 1));
        }
    }
}
