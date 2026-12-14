using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Game;

/// <summary>Idle until the aimed-cast loop writes a phase.</summary>
internal static class BossCastPhase
{
    internal const byte Idle = 0;
}

/// <summary>
/// The one boss. Position is the hotspot, not a field here.
/// A period boundary or the Krampus midpoint replaces the identity in place.
/// </summary>
internal struct BossSim
{
    public byte PeriodIndex;
    public byte Phase;
    public byte CastId;
    public byte CastPhase;
    public short Aim;
    public ushort TicksLeft;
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
            TicksLeft = 0;
            HpBand = BossRoster.FullHpBand;
            Spawned = true;
        }

        PeriodIndex = index;
        Phase = phase;
        CastId = BossRoster.CastId(index, phase);
    }
}
