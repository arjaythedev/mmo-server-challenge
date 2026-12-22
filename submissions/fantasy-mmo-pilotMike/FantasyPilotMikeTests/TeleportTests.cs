using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeTests;

/// <summary>Demo TELEPORT: reliable empty frame moves the welcomed player to the town square.</summary>
public sealed class TeleportTests
{
    [Test]
    public void Teleport_MovesWelcomedPlayerToTown_AndStops()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Welcome(sessionId: 1);
        Assert.That(ctx.World.TrySetPosition(1, 1200f, 1800f), Is.True);

        ctx.Teleport(sessionId: 1, reliableSeq: 2);
        ctx.Step(2);

        Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(snap.X, Is.EqualTo(World.TownX));
            Assert.That(snap.Y, Is.EqualTo(World.TownY));
            Assert.That(snap.Dx, Is.EqualTo(0f));
            Assert.That(snap.Dy, Is.EqualTo(0f));
        }
    }
}
