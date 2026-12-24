using ChristmasKrampus.Contracts;

namespace ChristmasKrampus.Game;

/// <summary>
/// The five boss rows. One is live at a time. Santa's second phase is Krampus
/// on the same row, not a sixth entity. Identity advances on defeat (ADR-018),
/// not on the hotspot clock.
/// </summary>
internal static class BossRoster
{
    internal const int PeriodCount = 5;
    internal const byte SantaPeriod = 4;
    internal const byte FullHpBand = 255;
    /// <summary>
    /// Scalar HP. The wire carries <see cref="ToHpBand"/> only.
    /// Demo pacing: ten player bolts drop a boss (was 10_000 / 100 hits).
    /// </summary>
    internal const uint MaxHp = 1_000;
    /// <summary>Damage from one accepted player bolt. Balance stays USE-only.</summary>
    internal const uint PlayerHitDamage = 100;
    /// <summary>Ticks a player stays stunned after a boss resolve hit (~1 s).</summary>
    internal const ushort StunTicks = 20;
    /// <summary>Distinct trophy pieces (periods 0–3) needed to summon Santa (ADR-018).</summary>
    internal const byte PiecesToSummonSanta = 3;
    /// <summary>Trophy bosses occupy periods 0–3; Santa/Krampus is period 4.</summary>
    internal const byte TrophyPeriodCount = 4;
    /// <summary>Ticks the defeated boss stays down (HP band 0) before the next spawn.</summary>
    internal const ushort DefeatHoldTicks = 30;

    internal const byte CastGoblinKing = 0;
    internal const byte CastArakokra = 1;
    internal const byte CastMedusa = 2;
    internal const byte CastTannenbaum = 3;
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
        new(0, "Grubnas the Goblin King", 1, CastGoblinKing, CastGoblinKing, ProtocolConstants.EnterRadius),
        new(1, "Arakokra", 1, CastArakokra, CastArakokra, ProtocolConstants.EnterRadius),
        new(2, "Medusa", 1, CastMedusa, CastMedusa, ProtocolConstants.EnterRadius),
        new(3, "The Tannenbaum", 1, CastTannenbaum, CastTannenbaum, ProtocolConstants.EnterRadius),
        new(4, "Santa", 2, CastSanta, CastKrampus, ProtocolConstants.EnterRadius),
    ];

    internal static ReadOnlySpan<Row> All => Rows;

    internal static byte CastId(byte periodIndex, byte phase)
    {
        var row = Rows[periodIndex];
        return phase == 0 ? row.CastId : row.PhaseCastId;
    }
}
