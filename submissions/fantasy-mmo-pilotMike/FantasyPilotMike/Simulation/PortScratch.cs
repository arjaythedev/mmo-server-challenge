using System.Runtime.CompilerServices;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Interest or pack buffers. Pack keeps one per port (frame bytes and reliable buckets).
/// Interest keeps one per fan-out worker (stamp and distance list).
/// A session is touched by only one interest scratch in a tick.
/// </summary>
internal sealed class PortScratch
{
    private const int InitialCapacity = 64;
    private const int ReliableBucketCount = 12;

    public List<float> Dist2 { get; } = new(64);

    /// <summary>
    /// Stripe keep hits, split as they are found: near, the rest of the stamp band,
    /// the unchecked middle, then the keep edge. One id store. No parallel distance list.
    /// </summary>
    internal ushort[] BandNear = new ushort[64];
    internal ushort[] BandStamp = new ushort[64];
    internal ushort[] BandMiddle = new ushort[64];
    internal ushort[] BandEdge = new ushort[64];
    internal int BandNearCount;
    internal int BandStampCount;
    internal int BandMiddleCount;
    internal int BandEdgeCount;
    /// <summary>
    /// Stripe keep hits staged in four band blocks (near, stamp, middle, edge) in
    /// encounter order. A block is <see cref="BandStride"/> entries wide; the walk
    /// appends to each block's count, so FillBands copies the blocks out in order
    /// without a partition pass.
    /// </summary>
    internal ushort[] BandStage = new ushort[4 * 2048];
    internal int BandStride = 2048;
    /// <summary>
    /// Near-tick membership tag, one byte per player id: <see cref="Gen"/> marks the
    /// held stamp band before the near scan, <c>Gen + 1</c> marks a near-scan hit.
    /// The tag cycles through 126 even generations instead of being cleared per
    /// observer, so it stays an L1-resident byte array rather than a 4-byte array.
    /// </summary>
    public byte[] Stamp = new byte[InitialCapacity];
    /// <summary>
    /// Stripe keep membership: one bit per player id, set for old visible ids and
    /// test-cleared by the scan. Bits left set after the scan are LEAVE ids, and the
    /// leave pass clears them, so the words start and end zeroed every observer.
    /// </summary>
    public ulong[] SeenBits = new ulong[(InitialCapacity + 63) >> 6];
    public int Gen;
    public List<byte> FrameScratch { get; } = new(256);
    public List<byte> Unreliable { get; } = new(512);
    public List<byte> TickEnd { get; } = new(32);
    public List<byte> Hotspot { get; } = new(32);
    public List<(int Offset, int Length)> Chunks { get; } = new(8);
    public List<int> Due { get; } = new(16);
    public List<byte[]>[] Buckets = CreateReliableBuckets();
    public GameMetrics.TickCounts Counts;
    public int Pairs;
    public int Records;
    public int MaxNseg;
    public int MaxReliable;

    /// <summary>Full-chunk rents this pack that missed the bucket and allocated. Reset at pack start.</summary>
    public int ReliableRentMisses;

    /// <summary>CPU time inside <c>BuildNearInterest</c> this phase, summed on this scratch.</summary>
    public long NearTicks;
    /// <summary>CPU time in the near 3×3 cell scan, summed on this scratch. Subset of <see cref="NearTicks"/>.</summary>
    public long NearCellTicks;
    /// <summary>CPU time in the held-id stamp and leave passes, summed on this scratch. Subset of <see cref="NearTicks"/>.</summary>
    public long NearHeldTicks;
    /// <summary>CPU time inside <c>BuildInterest</c> (stripe / far walk) this phase, summed on this scratch.</summary>
    public long FarTicks;
    public int StateMax;
    public int DgramMax;
    public int LastPackedNseg;
    public int VisHotCount;
    public int VisColdCount;
    public int VisHotMax;
    public int VisColdMax;
    public uint VisHotMaxTick;
    public uint VisColdMaxTick;
    public bool VisHotMaxStripe;
    public bool VisColdMaxStripe;
    public int VisNearMax;
    public int VisFarMax;
    public int VisHotNearMax;
    public int VisHotFarMax;
    public int BytesHotCount;
    public int BytesColdCount;
    public int BytesHotMax;
    public int BytesColdMax;
    public uint BytesHotMaxTick;
    public uint BytesColdMaxTick;
    public bool BytesHotMaxStripe;
    public bool BytesColdMaxStripe;
    public int VisEngagedCount;
    public int VisUnengagedCount;
    public int VisEngagedMax;
    public int VisUnengagedMax;
    public uint VisEngagedMaxTick;
    public uint VisUnengagedMaxTick;
    public bool VisEngagedMaxStripe;
    public bool VisUnengagedMaxStripe;
    public int BytesEngagedCount;
    public int BytesUnengagedCount;
    public int BytesEngagedMax;
    public int BytesUnengagedMax;
    public uint BytesEngagedMaxTick;
    public uint BytesUnengagedMaxTick;
    public bool BytesEngagedMaxStripe;
    public bool BytesUnengagedMaxStripe;
    public readonly int[] VisHot = new int[ObserverHist.VisUppers.Length];
    public readonly int[] VisCold = new int[ObserverHist.VisUppers.Length];
    public readonly int[] VisNear = new int[ObserverHist.VisUppers.Length];
    public readonly int[] VisFar = new int[ObserverHist.VisUppers.Length];
    public readonly int[] VisHotNear = new int[ObserverHist.VisUppers.Length];
    public readonly int[] VisHotFar = new int[ObserverHist.VisUppers.Length];
    public readonly int[] BytesHot = new int[ObserverHist.ByteUppers.Length];
    public readonly int[] BytesCold = new int[ObserverHist.ByteUppers.Length];
    public readonly int[] VisEngaged = new int[ObserverHist.VisUppers.Length];
    public readonly int[] VisUnengaged = new int[ObserverHist.VisUppers.Length];
    public readonly int[] BytesEngaged = new int[ObserverHist.ByteUppers.Length];
    public readonly int[] BytesUnengaged = new int[ObserverHist.ByteUppers.Length];

    internal void ResetBands()
    {
        BandNearCount = 0;
        BandStampCount = 0;
        BandMiddleCount = 0;
        BandEdgeCount = 0;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    internal static void Push(ref ushort[] buf, ref int count, ushort id)
    {
        var n = count;
        if ((uint)n < (uint)buf.Length)
        {
            buf[n] = id;
            count = n + 1;
            return;
        }

        Grow(ref buf, ref count, id);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void Grow(ref ushort[] buf, ref int count, ushort id)
    {
        var cap = buf.Length == 0 ? 16 : buf.Length * 2;
        Array.Resize(ref buf, cap);
        buf[count++] = id;
    }

    internal void BeginInterestProbe()
    {
        NearTicks = 0;
        NearCellTicks = 0;
        NearHeldTicks = 0;
        FarTicks = 0;
        StateMax = 0;
        VisHotCount = 0;
        VisColdCount = 0;
        VisHotMax = 0;
        VisColdMax = 0;
        VisHotMaxTick = 0;
        VisColdMaxTick = 0;
        VisHotMaxStripe = false;
        VisColdMaxStripe = false;
        VisNearMax = 0;
        VisFarMax = 0;
        VisHotNearMax = 0;
        VisHotFarMax = 0;
        VisEngagedCount = 0;
        VisUnengagedCount = 0;
        VisEngagedMax = 0;
        VisUnengagedMax = 0;
        VisEngagedMaxTick = 0;
        VisUnengagedMaxTick = 0;
        VisEngagedMaxStripe = false;
        VisUnengagedMaxStripe = false;
        Array.Clear(VisHot);
        Array.Clear(VisCold);
        Array.Clear(VisNear);
        Array.Clear(VisFar);
        Array.Clear(VisHotNear);
        Array.Clear(VisHotFar);
        Array.Clear(VisEngaged);
        Array.Clear(VisUnengaged);
    }

    internal void BeginPackProbe()
    {
        ReliableRentMisses = 0;
        DgramMax = 0;
        BytesHotCount = 0;
        BytesColdCount = 0;
        BytesHotMax = 0;
        BytesColdMax = 0;
        BytesHotMaxTick = 0;
        BytesColdMaxTick = 0;
        BytesHotMaxStripe = false;
        BytesColdMaxStripe = false;
        BytesEngagedCount = 0;
        BytesUnengagedCount = 0;
        BytesEngagedMax = 0;
        BytesUnengagedMax = 0;
        BytesEngagedMaxTick = 0;
        BytesUnengagedMaxTick = 0;
        BytesEngagedMaxStripe = false;
        BytesUnengagedMaxStripe = false;
        Array.Clear(BytesHot);
        Array.Clear(BytesCold);
        Array.Clear(BytesEngaged);
        Array.Clear(BytesUnengaged);
    }

    /// <summary>
    /// <paramref name="near"/> is the ≤50 count already on the session.
    /// Far is the rest of <paramref name="count"/>. <paramref name="stripe"/> is this observer's far tick.
    /// </summary>
    internal void NoteVisible(bool hotspot, bool engaged, int count, int near, uint tick, bool stripe)
    {
        if (near < 0)
            near = 0;
        else if (near > count)
            near = count;
        var far = count - near;

        var bucket = ObserverHist.Bucket(count, ObserverHist.VisUppers);
        var nearBucket = ObserverHist.Bucket(near, ObserverHist.VisUppers);
        var farBucket = ObserverHist.Bucket(far, ObserverHist.VisUppers);
        VisNear[nearBucket]++;
        VisFar[farBucket]++;
        if (near > VisNearMax)
            VisNearMax = near;
        if (far > VisFarMax)
            VisFarMax = far;

        if (hotspot)
        {
            VisHot[bucket]++;
            VisHotCount++;
            VisHotNear[nearBucket]++;
            VisHotFar[farBucket]++;
            if (near > VisHotNearMax)
                VisHotNearMax = near;
            if (far > VisHotFarMax)
                VisHotFarMax = far;
            Raise(ref VisHotMax, ref VisHotMaxTick, ref VisHotMaxStripe, count, tick, stripe);
        }
        else
        {
            VisCold[bucket]++;
            VisColdCount++;
            Raise(ref VisColdMax, ref VisColdMaxTick, ref VisColdMaxStripe, count, tick, stripe);
        }

        if (engaged)
        {
            VisEngaged[bucket]++;
            VisEngagedCount++;
            Raise(ref VisEngagedMax, ref VisEngagedMaxTick, ref VisEngagedMaxStripe, count, tick, stripe);
        }
        else
        {
            VisUnengaged[bucket]++;
            VisUnengagedCount++;
            Raise(ref VisUnengagedMax, ref VisUnengagedMaxTick, ref VisUnengagedMaxStripe, count, tick, stripe);
        }
    }

    internal void NotePacked(bool hotspot, bool engaged, int bytes, int nseg, uint tick, bool stripe)
    {
        var bucket = ObserverHist.Bucket(bytes, ObserverHist.ByteUppers);
        if (hotspot)
        {
            BytesHot[bucket]++;
            BytesHotCount++;
            Raise(ref BytesHotMax, ref BytesHotMaxTick, ref BytesHotMaxStripe, bytes, tick, stripe);
        }
        else
        {
            BytesCold[bucket]++;
            BytesColdCount++;
            Raise(ref BytesColdMax, ref BytesColdMaxTick, ref BytesColdMaxStripe, bytes, tick, stripe);
        }

        if (engaged)
        {
            BytesEngaged[bucket]++;
            BytesEngagedCount++;
            Raise(ref BytesEngagedMax, ref BytesEngagedMaxTick, ref BytesEngagedMaxStripe, bytes, tick, stripe);
        }
        else
        {
            BytesUnengaged[bucket]++;
            BytesUnengagedCount++;
            Raise(ref BytesUnengagedMax, ref BytesUnengagedMaxTick, ref BytesUnengagedMaxStripe, bytes, tick, stripe);
        }

        if (nseg > DgramMax)
            DgramMax = nseg;
    }

    private static void Raise(ref int max, ref uint tick, ref bool stripe, int value, uint atTick, bool atStripe)
    {
        if (value <= max)
            return;
        max = value;
        tick = atTick;
        stripe = atStripe;
    }

    internal static List<byte[]>[] CreateReliableBuckets()
    {
        var buckets = new List<byte[]>[ReliableBucketCount];
        for (var i = 0; i < buckets.Length; i++)
            buckets[i] = new List<byte[]>(16);
        return buckets;
    }

    internal static int ReliableClass(int length)
    {
        var cap = 16;
        var b = 0;
        while (cap < length && b < ReliableBucketCount - 1)
        {
            cap <<= 1;
            b++;
        }

        return b;
    }

    /// <summary>Byte length of the array <see cref="ReliableClass"/> rents for <paramref name="length"/>.</summary>
    internal static int CapacityFor(int length)
    {
        var cap = 16;
        var b = 0;
        while (cap < length && b < ReliableBucketCount - 1)
        {
            cap <<= 1;
            b++;
        }

        if (cap < length)
            cap = length;
        return cap;
    }

    /// <summary>Bucket for a chunk that fills <see cref="ProtocolConstants.ReliableGroupMaxBytes"/>.</summary>
    internal static readonly int FullChunkClass = ReliableClass(ProtocolConstants.ReliableGroupMaxBytes);

    /// <summary>Array size of <see cref="FullChunkClass"/>. A 1 300-byte chunk rents this, not a shared slab.</summary>
    internal static readonly int FullChunkCapacity = CapacityFor(ProtocolConstants.ReliableGroupMaxBytes);
}
