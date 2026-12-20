using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Game;

/// <summary>
/// The five hotspot periods. One row is live at a time. Santa's second phase
/// is Krampus on the same row, not a sixth entity.
/// </summary>
internal static class BossRoster
{
    internal const int PeriodCount = 5;
    internal const byte SantaPeriod = 4;
    internal const int KrampusTick = ProtocolConstants.HotspotPeriodTicks / 2;
    internal const byte FullHpBand = 255;
    /// <summary>Scalar HP. The wire carries <see cref="ToHpBand"/> only.</summary>
    internal const uint MaxHp = 10_000;
    /// <summary>Damage from one accepted player bolt. Balance stays USE-only.</summary>
    internal const uint PlayerHitDamage = 100;

    internal const byte CastGoblinKing = 0;
    internal const byte CastArakokra = 1;
    internal const byte CastMedusa = 2;
    internal const byte CastInterim = 3;
    internal const byte CastSanta = 4;
    internal const byte CastKrampus = 5;

    internal static byte ToHpBand(uint hp)
    {
        if (hp == 0)
            return 0;
        if (hp >= MaxHp)
            return FullHpBand;
        return (byte)(hp * FullHpBand / MaxHp);
    }

    internal readonly record struct Row(
        byte Period,
        string Name,
        byte Phases,
        byte CastId,
        byte PhaseCastId,
        float Range);

    private static readonly Row[] Rows =
    [
        new(0, "Goblin King", 1, CastGoblinKing, CastGoblinKing, ProtocolConstants.EnterRadius),
        new(1, "Arakokra", 1, CastArakokra, CastArakokra, ProtocolConstants.EnterRadius),
        new(2, "Medusa", 1, CastMedusa, CastMedusa, ProtocolConstants.EnterRadius),
        new(3, "Interim", 1, CastInterim, CastInterim, ProtocolConstants.EnterRadius),
        new(4, "Santa", 2, CastSanta, CastKrampus, ProtocolConstants.EnterRadius),
    ];

    internal static ReadOnlySpan<Row> All => Rows;

    internal static byte CastId(byte periodIndex, byte phase)
    {
        var row = Rows[periodIndex];
        return phase == 0 ? row.CastId : row.PhaseCastId;
    }

    /// <summary>Period index for a tick (ADR-015: <c>tick / 1200 % 5</c>).</summary>
    internal static byte PeriodIndexAtTick(uint tick) =>
        (byte)((tick / (uint)ProtocolConstants.HotspotPeriodTicks) % PeriodCount);

    /// <summary>Fixed anchor for a period; Krampus shares period 4's anchor.</summary>
    internal static BossAnchors.Anchor AnchorAtTick(uint tick) =>
        BossAnchors.ForPeriod(PeriodIndexAtTick(tick));
}
