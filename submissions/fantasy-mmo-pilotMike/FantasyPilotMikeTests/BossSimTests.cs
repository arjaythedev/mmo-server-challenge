using FantasyPilotMike.Game;

namespace FantasyPilotMikeTests;

public sealed class BossSimTests
{
    [Test]
    public void FirstSync_SpawnsGoblinKingAtFullBand()
    {
        var sim = new BossSim();
        sim.Sync(tick: 0, hotspotPeriod: 0);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.Spawned, Is.True);
            Assert.That(sim.PeriodIndex, Is.EqualTo(0));
            Assert.That(sim.Phase, Is.EqualTo(0));
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastGoblinKing));
            Assert.That(sim.CastPhase, Is.EqualTo(BossCastPhase.Idle));
            Assert.That(sim.Aim, Is.EqualTo(0));
            Assert.That(sim.TicksLeft, Is.EqualTo(0));
            Assert.That(sim.HpBand, Is.EqualTo(BossRoster.FullHpBand));
        }
    }

    [Test]
    public void PeriodBoundary_ReplacesIdentity_AndMidpointKeepsAim()
    {
        var sim = new BossSim();
        sim.Aim = 9;
        sim.TicksLeft = 4;
        sim.Sync(tick: 4800, hotspotPeriod: 4);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastSanta));
            Assert.That(sim.Phase, Is.EqualTo(0));
            Assert.That(sim.Aim, Is.EqualTo(0));
            Assert.That(sim.TicksLeft, Is.EqualTo(0));
        }

        sim.Aim = 9;
        sim.Sync(tick: 5400, hotspotPeriod: 4);
        Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastKrampus));
        Assert.That(sim.Phase, Is.EqualTo(1));
        Assert.That(sim.Aim, Is.EqualTo(0));

        sim.Aim = 3;
        sim.TicksLeft = 2;
        sim.Sync(tick: 5401, hotspotPeriod: 4);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastKrampus));
            Assert.That(sim.Aim, Is.EqualTo(3));
            Assert.That(sim.TicksLeft, Is.EqualTo(2));
        }

        sim.Sync(tick: 6000, hotspotPeriod: 5);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.PeriodIndex, Is.EqualTo(0));
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastGoblinKing));
            Assert.That(sim.Phase, Is.EqualTo(0));
            Assert.That(sim.Aim, Is.EqualTo(0));
            Assert.That(sim.Spawned, Is.True);
        }
    }
}
