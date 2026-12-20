using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Game;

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
/// A period boundary or the Krampus midpoint replaces the identity in place.
/// HP is a scalar; <see cref="HpBand"/> is the 0–255 display for the frame.
/// </summary>
internal struct BossSim
{
    public byte PeriodIndex;
    public byte Phase;
    public byte CastId;
    public byte CastPhase;
    public short Aim;
    public ushort TicksLeft;
    public uint Hp;
    public byte HpBand;
    public bool Spawned;

    public void Sync(uint tick, ulong hotspotPeriod)
    {
        var index = (byte)(hotspotPeriod % (ulong)BossRoster.PeriodCount);
        var phase = (byte)(index == BossRoster.SantaPeriod
            && tick % (uint)ProtocolConstants.HotspotPeriodTicks >= BossRoster.KrampusTick
            ? 1
            : 0);
        if (!Spawned || index != PeriodIndex || phase != Phase)
        {
            CastPhase = BossCastPhase.Idle;
            Aim = 0;
            TicksLeft = BossCastPhase.IdleTicks;
            Hp = BossRoster.MaxHp;
            HpBand = BossRoster.FullHpBand;
            Spawned = true;
        }

        PeriodIndex = index;
        Phase = phase;
        CastId = BossRoster.CastId(index, phase);
        TickCast(tick);
    }

    /// <summary>Player bolt landed. Balance is unchanged; only the scalar HP drops.</summary>
    public void ApplyHit(uint damage)
    {
        if (damage >= Hp)
            Hp = 0;
        else
            Hp -= damage;
        HpBand = BossRoster.ToHpBand(Hp);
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
