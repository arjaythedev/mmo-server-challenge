using FantasyPilotMike.Game;

namespace FantasyPilotMikeTests;

public sealed class BossSimTests
{
    [Test]
    public void FirstSync_SpawnsGrubnasAtFullHp_AndStartsIdleCountdown()
    {
        var sim = new BossSim();
        sim.Sync(tick: 0);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.Spawned, Is.True);
            Assert.That(sim.Defeated, Is.False);
            Assert.That(sim.PeriodIndex, Is.EqualTo(0));
            Assert.That(sim.Phase, Is.EqualTo(0));
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastGoblinKing));
            Assert.That(sim.CastPhase, Is.EqualTo(BossCastPhase.Idle));
            Assert.That(sim.Aim, Is.EqualTo(0));
            Assert.That(sim.TicksLeft, Is.EqualTo(BossCastPhase.IdleTicks - 1));
            Assert.That(sim.Hp, Is.EqualTo(BossRoster.MaxHp));
            Assert.That(sim.HpBand, Is.EqualTo(BossRoster.FullHpBand));
            Assert.That(sim.Pieces, Is.EqualTo(0));
            Assert.That(sim.PieceMask, Is.EqualTo(0));
        }
    }

    [Test]
    public void Defeat_HoldsForHoldTicks_ThenSpawnsNextTrophyBoss_WithPieceCreditedOnce()
    {
        var sim = new BossSim();
        sim.Sync(0);
        sim.ApplyHit(BossRoster.MaxHp);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.Defeated, Is.True);
            Assert.That(sim.Hp, Is.EqualTo(0u));
            Assert.That(sim.HpBand, Is.EqualTo(0));
            Assert.That(sim.Pieces, Is.EqualTo(1));
            Assert.That(sim.PieceMask, Is.EqualTo(1));
            Assert.That(sim.DefeatTicksLeft, Is.EqualTo(BossRoster.DefeatHoldTicks));
        }

        var versionAfterDefeat = sim.StateVersion;
        // Extra hits while defeated do not damage or credit pieces again.
        sim.ApplyHit(BossRoster.PlayerHitDamage);
        Assert.That(sim.Pieces, Is.EqualTo(1));
        Assert.That(sim.StateVersion, Is.EqualTo(versionAfterDefeat));

        // Defeat tick consumes no hold time.
        sim.Sync(0);
        Assert.That(sim.Defeated, Is.True);
        Assert.That(sim.DefeatTicksLeft, Is.EqualTo(BossRoster.DefeatHoldTicks));

        for (uint i = 1; i < BossRoster.DefeatHoldTicks; i++)
            sim.Sync(i);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.Defeated, Is.True);
            Assert.That(sim.PeriodIndex, Is.EqualTo(0));
            Assert.That(sim.DefeatTicksLeft, Is.EqualTo(1));
        }

        sim.Sync(BossRoster.DefeatHoldTicks);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.Defeated, Is.False);
            Assert.That(sim.PeriodIndex, Is.EqualTo(1));
            Assert.That(sim.Phase, Is.EqualTo(0));
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastArakokra));
            Assert.That(sim.Aim, Is.EqualTo(0));
            Assert.That(sim.CastPhase, Is.EqualTo(BossCastPhase.Idle));
            Assert.That(sim.Hp, Is.EqualTo(BossRoster.MaxHp));
            Assert.That(sim.HpBand, Is.EqualTo(BossRoster.FullHpBand));
            Assert.That(sim.Pieces, Is.EqualTo(1));
            Assert.That(sim.StateVersion, Is.GreaterThan(versionAfterDefeat));
        }
    }

    [Test]
    public void ThreeDistinctPieces_SummonSanta_SantaFallsToKrampus_KrampusFallsResetToGrubnas()
    {
        var sim = new BossSim();
        sim.Sync(0);
        DefeatAndAdvance(ref sim, tickBase: 100);
        Assert.That(sim.PeriodIndex, Is.EqualTo(1));

        DefeatAndAdvance(ref sim, tickBase: 200);
        Assert.That(sim.PeriodIndex, Is.EqualTo(2));
        Assert.That(sim.Pieces, Is.EqualTo(2));

        DefeatAndAdvance(ref sim, tickBase: 300);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.PeriodIndex, Is.EqualTo(BossRoster.SantaPeriod));
            Assert.That(sim.Phase, Is.EqualTo(0));
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastSanta));
            Assert.That(sim.Pieces, Is.EqualTo(3));
            Assert.That(sim.Defeated, Is.False);
        }

        // Santa falls: Krampus at the same anchor, no extra piece.
        DefeatAndAdvance(ref sim, tickBase: 400);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.PeriodIndex, Is.EqualTo(BossRoster.SantaPeriod));
            Assert.That(sim.Phase, Is.EqualTo(1));
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastKrampus));
            Assert.That(sim.Pieces, Is.EqualTo(3));
        }

        // Krampus falls: the cycle resets to Grubnas with zero pieces.
        DefeatAndAdvance(ref sim, tickBase: 500);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.PeriodIndex, Is.EqualTo(0));
            Assert.That(sim.Phase, Is.EqualTo(0));
            Assert.That(sim.CastId, Is.EqualTo(BossRoster.CastGoblinKing));
            Assert.That(sim.Pieces, Is.EqualTo(0));
            Assert.That(sim.PieceMask, Is.EqualTo(0));
            Assert.That(sim.Hp, Is.EqualTo(BossRoster.MaxHp));
        }
    }

    [Test]
    public void TickCast_AdvancesIdleToTelegraph()
    {
        var sim = new BossSim();
        sim.Sync(tick: 0);
        for (uint t = 1; t < BossCastPhase.IdleTicks; t++)
            sim.Sync(t);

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
        sim.Sync(0);
        sim.ApplyHit(BossRoster.MaxHp + 50);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(sim.Hp, Is.EqualTo(0u));
            Assert.That(sim.HpBand, Is.EqualTo(0));
            Assert.That(sim.Defeated, Is.True);
        }
    }

    [Test]
    public void ToHpBand_ScalesTo255()
    {
        Assert.That(BossRoster.ToHpBand(BossRoster.MaxHp), Is.EqualTo(255));
        Assert.That(BossRoster.ToHpBand(0), Is.EqualTo(0));
        Assert.That(BossRoster.ToHpBand(BossRoster.MaxHp / 2), Is.EqualTo(127));
    }

    private static void DefeatAndAdvance(ref BossSim sim, uint tickBase)
    {
        sim.ApplyHit(BossRoster.MaxHp);
        Assert.That(sim.Defeated, Is.True);
        sim.Sync(tickBase);
        for (uint i = 1; i <= BossRoster.DefeatHoldTicks; i++)
            sim.Sync(tickBase + i);
    }
}
