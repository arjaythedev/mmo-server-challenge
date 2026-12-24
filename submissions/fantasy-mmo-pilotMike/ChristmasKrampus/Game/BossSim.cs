using ChristmasKrampus.Contracts;

namespace ChristmasKrampus.Game;

/// <summary>Scalar cast phase on the one boss. Not an event queue.</summary>
internal static class BossCastPhase
{
    internal const byte Idle = 0;
    internal const byte Telegraph = 1;
    internal const byte Resolve = 2;
    internal const byte Recovery = 3;

    internal const ushort IdleTicks = 40;
    internal const ushort TelegraphTicks = 20;
    internal const ushort ResolveTicks = 1;
    internal const ushort RecoveryTicks = 19;
}

/// <summary>
/// The one boss. Position is the fixed period anchor from
/// <see cref="BossAnchors"/> (ADR-015), not a field here.
/// ADR-018: identity advances on defeat. At HP 0 the boss holds defeated for
/// <see cref="BossRoster.DefeatHoldTicks"/> ticks, then the next identity spawns:
/// three distinct trophy pieces summon Santa at the market anchor, Santa's
/// defeat swaps in Krampus, and Krampus's defeat resets the cycle to Grubnas.
/// HP is a scalar; <see cref="HpBand"/> is the 0–255 display for the frame.
/// </summary>
internal struct BossSim
{
    public byte PeriodIndex;
    public byte Phase;
    public byte CastId;
    /// <summary>Live telegraph shape. Krampus cycles 0–5; other bosses keep their own cast id.</summary>
    public byte CastPattern;
    public byte CastPhase;
    public short Aim;
    public ushort TicksLeft;
    public uint Hp;
    public byte HpBand;
    public bool Spawned;
    /// <summary>Distinct trophy pieces collected from periods 0–3 (bit per period).</summary>
    public byte PieceMask;
    /// <summary>Count of set bits in <see cref="PieceMask"/>, 0–4.</summary>
    public byte Pieces;
    public bool Defeated;
    public ushort DefeatTicksLeft;
    /// <summary>The defeat tick itself does not consume hold time (ADR-018: 30 ticks down).</summary>
    private bool _defeatTickPending;
    /// <summary>Bumped on every story-visible change (spawn or defeat) so sessions resync.</summary>
    public uint StateVersion;

    public void Sync(uint tick)
    {
        if (!Spawned)
        {
            Spawn(0, 0);
            TickCast(tick);
            return;
        }

        if (Defeated)
        {
            if (DefeatTicksLeft > 0)
            {
                if (_defeatTickPending)
                    _defeatTickPending = false;
                else
                    DefeatTicksLeft--;
                if (DefeatTicksLeft > 0)
                    return;
            }

            AdvanceAfterDefeat();
            TickCast(tick);
            return;
        }

        TickCast(tick);
    }

    /// <summary>Player bolt landed. Balance is unchanged; only the scalar HP drops.</summary>
    public void ApplyHit(uint damage)
    {
        if (Defeated)
            return;
        if (damage >= Hp)
            Hp = 0;
        else
            Hp -= damage;
        HpBand = BossRoster.ToHpBand(Hp);
        if (Hp == 0)
            EnterDefeated();
    }

    private void EnterDefeated()
    {
        Defeated = true;
        DefeatTicksLeft = BossRoster.DefeatHoldTicks;
        _defeatTickPending = true;
        CastPhase = BossCastPhase.Idle;
        Aim = 0;
        TicksLeft = BossCastPhase.IdleTicks;
        if (PeriodIndex < BossRoster.TrophyPeriodCount)
        {
            var bit = (byte)(1 << PeriodIndex);
            if ((PieceMask & bit) == 0)
            {
                PieceMask |= bit;
                Pieces = CountBits(PieceMask);
            }
        }

        StateVersion++;
    }

    private void AdvanceAfterDefeat()
    {
        if (PeriodIndex == BossRoster.SantaPeriod)
        {
            if (Phase == 0)
            {
                // Santa falls: Krampus takes his place at the same anchor.
                Spawn(BossRoster.SantaPeriod, 1);
                return;
            }

            // Krampus falls: the cycle resets.
            PieceMask = 0;
            Pieces = 0;
            Spawn(0, 0);
            return;
        }

        if (Pieces >= BossRoster.PiecesToSummonSanta)
        {
            Spawn(BossRoster.SantaPeriod, 0);
            return;
        }

        // Next trophy boss not yet collected; periods 0–3 are the trophy rows.
        var next = (byte)0;
        for (var p = 0; p < BossRoster.TrophyPeriodCount; p++)
        {
            if ((PieceMask & (1 << p)) == 0)
            {
                next = (byte)p;
                break;
            }
        }

        Spawn(next, 0);
    }

    private void Spawn(byte period, byte phase)
    {
        PeriodIndex = period;
        Phase = phase;
        CastId = BossRoster.CastId(period, phase);
        CastPattern = CastId;
        CastPhase = BossCastPhase.Idle;
        Aim = 0;
        TicksLeft = BossCastPhase.IdleTicks;
        Hp = BossRoster.MaxHp;
        HpBand = BossRoster.FullHpBand;
        Spawned = true;
        Defeated = false;
        DefeatTicksLeft = 0;
        _defeatTickPending = false;
        StateVersion++;
    }

    private static byte CountBits(byte value)
    {
        var n = 0;
        for (var i = 0; i < 8; i++)
        {
            if ((value & (1 << i)) != 0)
                n++;
        }

        return (byte)n;
    }

    private void TickCast(uint tick)
    {
        if (TicksLeft > 0)
            TicksLeft--;

        if (TicksLeft > 0)
            return;

        switch (CastPhase)
        {
            case BossCastPhase.Idle:
                CastPhase = BossCastPhase.Telegraph;
                Aim = TelegraphAim(tick);
                CastPattern = CastId == BossRoster.CastKrampus
                    ? BossOffense.KrampusPattern(tick)
                    : CastId;
                TicksLeft = BossCastPhase.TelegraphTicks;
                break;
            case BossCastPhase.Telegraph:
                CastPhase = BossCastPhase.Resolve;
                TicksLeft = BossCastPhase.ResolveTicks;
                break;
            case BossCastPhase.Resolve:
                // Fan-out PERSONAL to observers in 150 waits on the histogram budget (ADR-012).
                CastPhase = BossCastPhase.Recovery;
                TicksLeft = BossCastPhase.RecoveryTicks;
                break;
            default:
                CastPhase = BossCastPhase.Idle;
                Aim = 0;
                TicksLeft = BossCastPhase.IdleTicks;
                break;
        }
    }

    private static short TelegraphAim(uint tick)
    {
        // Slow sweep so the canvas cast bar / aim line reads without a content pack.
        return (short)((tick * 512) % 65536);
    }
}
