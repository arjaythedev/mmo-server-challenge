using System.Net;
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
    public ulong Balance;
    public uint NextUseTick;
    public uint NextCastTick;
    public byte Unlocked = TerrainMap.OpenFreeMask;
    public Dictionary<uint, PendingBody> Ooo { get; } = new(8);
    public List<byte> ParkedLayers { get; } = new(2);
    public List<uint> ParkedUses { get; } = new(2);
    public List<short> ParkedCasts { get; } = new(2);
    public List<byte> PendingReply { get; } = new(32);
    public List<uint> Visible = new(16);
    /// <summary>Previous visible-id buffer. Swapped with <see cref="Visible"/> after each scan.</summary>
    public List<uint> VisibleScratch = new(16);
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
    public List<uint> PendingInfoIds { get; } = new(8);
    public List<uint> PendingLeaveIds { get; } = new(8);
    public uint[] StateIds = Array.Empty<uint>();
    public float[] StateX = Array.Empty<float>();
    public float[] StateY = Array.Empty<float>();
    public byte[] StateFlags = Array.Empty<byte>();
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
}
