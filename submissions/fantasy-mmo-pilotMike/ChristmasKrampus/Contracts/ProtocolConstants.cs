namespace ChristmasKrampus.Contracts;

/// <summary>
/// Frozen core numbers. Source of truth is <c>data/core.json</c> plus PROTOCOL.md.
/// </summary>
public static class ProtocolConstants
{
    public const int WorldSize = 10_000;
    public const int TickHz = 20;
    public const int TickIntervalMs = 50;
    public const float SpeedUnitsPerSecond = 100f;
    public const float StepUnits = 5f;

    public const float EnterRadius = 150f;
    public const float KeepRadius = 155f;
    public const float NearRadius = 50f;
    public const int FarIntervalTicks = 4;

    public const int StateRecordBytes = 13;
    public const int DatagramMaxBytes = 1_400;
    public const int DataHeaderBytes = 21;
    public const int ReliableGroupMaxBytes = 1_300;
    /// <summary>Ids in one LEAVE frame. <c>9 + 4n</c> stays within <see cref="ReliableGroupMaxBytes"/>.</summary>
    public const int LeaveMaxIds = (ReliableGroupMaxBytes - 9) / 4;
    public const int MaxDatagramsPerTick = 255;

    public const int PortCount = 16;
    public const int HotspotPeriodTicks = 1_200;
    public const float HotspotRadius = 200f;
    public const float HotspotMargin = 500f;
    public const float HotspotJump = 3_000f;
    public const int UseCooldownTicks = 20;
    public const int UseReplyTicks = 2;
    /// <summary>Player cast cooldown. At most one cast per 10 ticks (ADR-011).</summary>
    public const int CastCooldownTicks = 10;
    public const byte RejectUseTooSoon = 15;
    public const byte RejectLayerNotAllowed = 16;
    public const byte RejectLayerLocked = 17;

    public const int SessionTimeoutMs = 5_000;
    public const int ReliableResendTicks = 5;
    public const int MaxUnackedReliableBytes = 512 * 1024;

    public const float DirectionEpsilon = 1e-6f;
}
