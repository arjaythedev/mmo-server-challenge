using FantasyPilotMike.Game;

namespace FantasyPilotMikeTests;

public sealed class BossSimTests
{
    [Test]
    public void FirstSync_SpawnsGoblinKingAtFullHp_AndStartsIdleCountdown()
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
            Assert.That(sim.TicksLeft, Is.EqualTo(BossCastPhase.IdleTicks - 1));
            Assert.That(sim.Hp, Is.EqualTo(BossRoster.MaxHp));
            Assert.That(sim.HpBand, Is.EqualTo(BossRoster.FullHpBand));
        }
    }

    [Test]
    public void PeriodBoundary_ReplacesIdentity_AndResetsHp()
    {
        var sim = new BossSim();
        sim.Sync(tick: 0, hotspotPeriod: 0);
        sim.ApplyHit(BossRoster.PlayerHitDamage);
        Assert.That(sim.Hp, Is.LessThan(BossRoster.MaxHp));

        sim.Aim = 9;
        sim.TicksLeft = 4;
        sim.Sync(tick: 4800, hotspotPeriod: 4);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastSanta));
            Assert.That(sim.Phase, Is.EqualTo(0));
            Assert.That(sim.Aim, Is.EqualTo(0));
            Assert.That(sim.CastPhase, Is.EqualTo(BossCastPhase.Idle));
            Assert.That(sim.Hp, Is.EqualTo(BossRoster.MaxHp));
            Assert.That(sim.HpBand, Is.EqualTo(BossRoster.FullHpBand));
        }

        sim.Sync(tick: 5400, hotspotPeriod: 4);
        Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastKrampus));
        Assert.That(sim.Phase, Is.EqualTo(1));

        sim.Aim = 3;
        sim.TicksLeft = 2;
        sim.Sync(tick: 5401, hotspotPeriod: 4);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastKrampus));
            Assert.That(sim.Aim, Is.EqualTo(3));
            Assert.That(sim.TicksLeft, Is.EqualTo(1));
        }

        sim.Sync(tick: 6000, hotspotPeriod: 5);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.PeriodIndex, Is.EqualTo(0));
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastGoblinKing));
            Assert.That(sim.Phase, Is.EqualTo(0));
            Assert.That(sim.Aim, Is.EqualTo(0));
            Assert.That(sim.Spawned, Is.True);
            Assert.That(sim.Hp, Is.EqualTo(BossRoster.MaxHp));
        }
    }

    [Test]
    public void TickCast_AdvancesIdleToTelegraph()
    {
        var sim = new BossSim();
        sim.Sync(tick: 0, hotspotPeriod: 0);
        for (uint t = 1; t < BossCastPhase.IdleTicks; t++)
            sim.Sync(t, hotspotPeriod: 0);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.CastPhase, Is.EqualTo(BossCastPhase.Telegraph));
            Assert.That(sim.TicksLeft, Is.EqualTo(BossCastPhase.TelegraphTicks));
        }
    }

    [Test]
    public void ApplyHit_UpdatesBandWithoutGoingBelowZero()
    {
        var sim = new BossSim();
        sim.Sync(0, 0);
        sim.ApplyHit(BossRoster.MaxHp + 50);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.Hp, Is.EqualTo(0u));
            Assert.That(sim.HpBand, Is.EqualTo(0));
        }
    }

    [Test]
    public void ToHpBand_ScalesTo255()
    {
        Assert.That(BossRoster.ToHpBand(BossRoster.MaxHp), Is.EqualTo(255));
        Assert.That(BossRoster.ToHpBand(0), Is.EqualTo(0));
        Assert.That(BossRoster.ToHpBand(BossRoster.MaxHp / 2), Is.EqualTo(127));
    }
}
