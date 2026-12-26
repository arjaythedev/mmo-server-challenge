using System.Net;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Terrain;
using FantasyPilotMike.Transport;

namespace FantasyPilotMike.Simulation;

/// <summary>Cold session metadata (AoS). Hot position/direction lives in <see cref="HotSoA"/>.</summary>
internal sealed class SessionRow
{
    public required uint SessionId;
    public uint PlayerId;
    public required int PortIndex;
    public required IPEndPoint Endpoint;
    public SessionPhase Phase;
    public string Name = "";
    public uint LastActivityTick;
    public uint ConnectedTick;
    public uint WelcomeTick;
    public uint RecvNext = 1;
    public uint SendNext = 1;
    public uint PeerAck;
    public bool Closing;
    public bool ParkedHello;
    public string ParkedHelloName = "";
    public bool NeedsWelcome;
    public bool NeedsHotspot;
    /// <summary>ADR-018: send the reliable STORY frame this tick.</summary>
    public bool NeedsStory;
    public ulong Balance;
    public uint NextUseTick;
    public uint NextCastTick;
    public byte Unlocked = TerrainMap.OpenFreeMask;
    public Dictionary<uint, PendingBody> Ooo { get; } = new(8);
    public List<byte> ParkedLayers { get; } = new(2);
    public List<uint> ParkedUses { get; } = new(2);
    public List<short> ParkedCasts { get; } = new(2);
    public bool ParkedTeleport;
    public List<byte> PendingReply { get; } = new(32);
    public List<ushort> Visible = new(16);
    /// <summary>Previous visible-id buffer. Swapped with <see cref="Visible"/> after each scan.</summary>
    public List<ushort> VisibleScratch = new(16);
    /// <summary>
    /// <see cref="Visible"/> prefix stamped on near ticks. The last partition put these ids
    /// inside the radius that can still walk into 50 before the next stripe.
    /// Negative means the list is not partitioned.
    /// </summary>
    public int HeldStampCount = -1;
    /// <summary>
    /// First <see cref="Visible"/> index of the keep-edge tail.
    /// <c>[HeldStampCount, HeldCoreCount)</c> is retained with no per-id leave test.
    /// </summary>
    public int HeldCoreCount = -1;
    /// <summary>Index of the first unacked outbound slot. Ack advances this; it does not shift the tail.</summary>
    public int OutboundHead;
    /// <summary>History AOI: ids told on off-survey ticks since this viewer's last survey. Usually empty.</summary>
    public List<ushort> NearJoined { get; } = new(0);
    public List<ushort> PendingInfoIds { get; } = new(8);
    public List<ushort> PendingLeaveIds { get; } = new(8);
    /// <summary>
    /// Grid positions of this tick's STATE records, in emitted order.
    /// Pack copies the 13-byte record at <c>gridPos * StateRecordBytes</c> directly.
    /// </summary>
    public ushort[] StateGrid = Array.Empty<ushort>();
    public int StateCount;
    /// <summary>Leading <see cref="StateCount"/> entries that are inside 50 units. Far records follow.</summary>
    public int StateNearCount;
    /// <summary>A stripe's far <c>STATE</c> has not been claimed yet. Later ticks repay it.</summary>
    public bool FarOwed;
    /// <summary>Latest batch generation that copied this viewer's far <c>STATE</c>. Zero if none.</summary>
    public long FarPackedGeneration;
    /// <summary>
    /// The far-bearing generation before <see cref="FarPackedGeneration"/>.
    /// A claim often lands during the repay tick, after <see cref="FarPackedGeneration"/> has
    /// already moved, so the previous generation is still enough to retire the debt.
    /// </summary>
    public long FarPriorGeneration;
    public List<OutboundReliable> Outbound { get; } = new();
    /// <summary>Index of the HOTSPOT-only outbound slot for coalesce, or -1.</summary>
    public int HotspotOutboundIndex = -1;

    /// <summary>
    /// Ids a later cohort can add before these buffers have to double on the tick that admits them.
    /// A ramp step adds 500 players, and a hotspot observer can see most of that wave.
    /// </summary>
    internal const int JoinSlack = 1024;

    /// <summary>Sparse views stay small. They never meet a join of <see cref="JoinSlack"/> ids.</summary>
    internal const int JoinSlackMinCount = 256;

    /// <summary>Largest player id the visible lists can store. The wire id stays <c>u32</c>.</summary>
    internal const uint MaxPlayerId = ushort.MaxValue;

    /// <summary>
    /// New buffer bytes reserved on one healthy tick. The 12 000 miss doubled crowded lists in the
    /// same second. A megabyte a tick pays that during the previous step.
    /// Join slack spends this first. Reliable bodies and datagram slots use what is left.
    /// Each stored id is <see cref="ushort"/>, so this budget covers twice as many ids as a <c>uint</c> list.
    /// </summary>
    internal const int JoinSlackBudgetBytes = 1024 * 1024;

    /// <summary>
    /// Longest <c>INFO</c> frame: <c>u16</c> length, opcode, <c>u32</c> id, <c>u8</c> count, 16-byte name.
    /// </summary>
    internal const int InfoFrameMaxBytes = 24;

    /// <summary>Players a ramp step adds. A hotspot observer can be told about that whole wave.</summary>
    internal const int RampJoinPlayers = 500;

    /// <summary>
    /// Fat seconds in one join before acks return the first wave's bodies.
    /// The 13 500 cliff allocated on the late-0 second and again on the next.
    /// </summary>
    internal const int ReliableReserveWaves = 2;

    /// <summary>
    /// Free full-size reliable bodies kept per welcomed session.
    /// One wave is <see cref="RampJoinPlayers"/> max-length <c>INFO</c> frames packed into 1 300-byte chunks.
    /// </summary>
    internal const int ReliableReserveChunksPerSession = 20;

    /// <summary>Chunks needed to carry <paramref name="players"/> frames of <paramref name="frameBytes"/>.</summary>
    internal static int ChunksPerWave(int players, int frameBytes) =>
        (players * frameBytes + ProtocolConstants.ReliableGroupMaxBytes - 1)
        / ProtocolConstants.ReliableGroupMaxBytes;

    /// <summary>
    /// Bytes of a new buffer that would leave <paramref name="count"/> plus one join of slack.
    /// Zero when the view is sparse or the slack is already there.
    /// </summary>
    internal static int JoinSlackBytes(int count, int capacity)
    {
        if (count < JoinSlackMinCount)
            return 0;
        var need = count + JoinSlack;
        if (capacity >= need)
            return 0;
        var cap = capacity < 16 ? 16 : capacity;
        while (cap < need)
        {
            if (cap > int.MaxValue / 2)
                return 0;
            cap *= 2;
        }

        return cap * sizeof(ushort);
    }

    /// <summary>
    /// Reserve join slack on <paramref name="ids"/> for <paramref name="count"/> ids.
    /// Returns false when the new buffer does not fit in <paramref name="budget"/>;
    /// the list is unchanged and the caller should retry this session next tick.
    /// </summary>
    internal static bool TryReserve(List<ushort> ids, int count, ref int budget)
    {
        var bytes = JoinSlackBytes(count, ids.Capacity);
        if (bytes == 0)
            return true;
        if (bytes > budget)
            return false;
        ids.Capacity = bytes / sizeof(ushort);
        budget -= bytes;
        return true;
    }

    /// <inheritdoc cref="TryReserve(List{ushort}, int, ref int)"/>
    internal static bool TryReserveState(ref ushort[] ids, int count, ref int budget)
    {
        var bytes = JoinSlackBytes(count, ids.Length);
        if (bytes == 0)
            return true;
        if (bytes > budget)
            return false;
        Array.Resize(ref ids, bytes / sizeof(ushort));
        budget -= bytes;
        return true;
    }
}
