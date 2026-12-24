using ChristmasKrampus.Transport;

namespace ChristmasKrampus.Sessions;

/// <summary>
/// Cold per-session state, private to the worker that owns the slot (PLAN.md §3.5). Ported from the old
/// <c>SessionRow</c> minus cross-thread lanes. One object per slot, created on first use and reused.
/// </summary>
internal sealed class Session
{
    public Session(int slot, int knownWords)
    {
        Slot = slot;
        View.Known = new ulong[knownWords];
    }

    /// <summary>Visibility state of this session as a viewer (the known-slot bitset).</summary>
    public Visibility.ViewerState View;

    public readonly int Slot;

    // Transport identity.
    public int PortIndex;
    /// <summary>Index in the owning worker's per-port slot list (swap-remove).</summary>
    public int PortListIndex;
    public uint SessionId;
    public ulong Nonce;
    public EndpointId Endpoint;

    // Lifecycle.
    public uint ConnectedTick;
    public uint LastActivityTick;
    /// <summary>Residues <c>tick &amp; 3</c> still owed a stripe walk after close (bit per residue).</summary>
    public byte CloseResidues;
    /// <summary>Drop requested outside P1 (reliable backlog in P3); applied at the next P1 so the grid stays consistent.</summary>
    public bool PendingClose;

    // Reliable in (client -> server). Sequence numbers start at 1.
    public uint RecvNext = 1;
    public readonly OooBuffer Ooo = new();

    // Parked inputs for this tick (applied after ingress, in contract order).
    public bool HelloParked;
    public readonly byte[] HelloName = new byte[256];
    public int HelloNameLength;
    public bool HasMove;
    public uint MoveSeq;
    public float MoveDx;
    public float MoveDy;
    public readonly ValueList<byte> ParkedLayers = new(2);
    public readonly ValueList<uint> ParkedUses = new(2);
    public readonly ValueList<short> ParkedCasts = new(2);
    /// <summary>Demo TELEPORT parked this tick. Applied before MOVE so a same-tick walk still steps from town.</summary>
    public bool ParkedTeleport;

    /// <summary>REJECT / RESULT / PERSONAL frames produced this tick, in order. They lead the reliable prefix after WELCOME/HOTSPOT/STORY.</summary>
    public readonly ByteBuffer Reply = new(64);

    // Reliable out (server -> client).
    public uint SendNext = 1;
    public uint PeerAck;
    public readonly OutQueue Out = new();

    // Game state.
    public bool NeedsWelcome;
    public bool NeedsHotspot;
    /// <summary>ADR-018: send the reliable STORY frame this tick.</summary>
    public bool NeedsStory;
    public ulong Balance;
    public uint NextUseTick;
    public uint NextCastTick;
    /// <summary>Inclusive tick through which movement is ignored after a boss hit. 0 = not stunned.</summary>
    public uint StunUntilTick;

    /// <summary>Reset for a new connection on this slot. Buffers are kept.</summary>
    public void Reset(ChunkPool pool)
    {
        PortIndex = 0;
        PortListIndex = -1;
        SessionId = 0;
        Nonce = 0;
        Endpoint = default;
        ConnectedTick = 0;
        LastActivityTick = 0;
        CloseResidues = 0;
        PendingClose = false;
        RecvNext = 1;
        Ooo.Clear(pool);
        HelloParked = false;
        HelloNameLength = 0;
        HasMove = false;
        MoveSeq = 0;
        MoveDx = 0;
        MoveDy = 0;
        ParkedLayers.Clear();
        ParkedUses.Clear();
        ParkedCasts.Clear();
        ParkedTeleport = false;
        Reply.Clear();
        SendNext = 1;
        PeerAck = 0;
        Out.Clear(pool);
        NeedsWelcome = false;
        NeedsHotspot = false;
        NeedsStory = false;
        Balance = 0;
        NextUseTick = 0;
        NextCastTick = 0;
        StunUntilTick = 0;
    }
}
