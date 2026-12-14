using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Per-port interest and pack buffers. Sixteen of these run together;
/// a session is only touched by the scratch of its own port.
/// </summary>
internal sealed class PortScratch
{
    private const int InitialCapacity = 64;
    private const int ReliableBucketCount = 12;

    public List<float> Dist2 { get; } = new(64);
    public List<uint> Touched { get; } = new(64);
    public int[] Stamp = new int[InitialCapacity];
    public int Gen = 2;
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

    /// <summary>CPU time inside <c>BuildNearInterest</c> this phase, summed on this port.</summary>
    public long NearTicks;
    /// <summary>CPU time in the near 3×3 cell scan, summed on this port. Subset of <see cref="NearTicks"/>.</summary>
    public long NearCellTicks;
    /// <summary>CPU time in the held-id stamp and leave passes, summed on this port. Subset of <see cref="NearTicks"/>.</summary>
    public long NearHeldTicks;
    /// <summary>CPU time inside <c>BuildInterest</c> (stripe / far walk) this phase, summed on this port.</summary>
    public long FarTicks;
    public int StateMax;
    public int DgramMax;
    public int LastPackedNseg;
    public int VisHotCount;
    public int VisColdCount;
    public int VisHotMax;
    public int VisColdMax;
    public int BytesHotCount;
    public int BytesColdCount;
    public int BytesHotMax;
    public int BytesColdMax;
    public readonly int[] VisHot = new int[ObserverHist.VisUppers.Length];
    public readonly int[] VisCold = new int[ObserverHist.VisUppers.Length];
    public readonly int[] BytesHot = new int[ObserverHist.ByteUppers.Length];
    public readonly int[] BytesCold = new int[ObserverHist.ByteUppers.Length];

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
        Array.Clear(VisHot);
        Array.Clear(VisCold);
    }

    internal void BeginPackProbe()
    {
        DgramMax = 0;
        BytesHotCount = 0;
        BytesColdCount = 0;
        BytesHotMax = 0;
        BytesColdMax = 0;
        Array.Clear(BytesHot);
        Array.Clear(BytesCold);
    }

    internal void NoteVisible(bool hotspot, int count)
    {
        var bucket = ObserverHist.Bucket(count, ObserverHist.VisUppers);
        if (hotspot)
        {
            VisHot[bucket]++;
            VisHotCount++;
            if (count > VisHotMax)
                VisHotMax = count;
        }
        else
        {
            VisCold[bucket]++;
            VisColdCount++;
            if (count > VisColdMax)
                VisColdMax = count;
        }
    }

    internal void NotePacked(bool hotspot, int bytes, int nseg)
    {
        var bucket = ObserverHist.Bucket(bytes, ObserverHist.ByteUppers);
        if (hotspot)
        {
            BytesHot[bucket]++;
            BytesHotCount++;
            if (bytes > BytesHotMax)
                BytesHotMax = bytes;
        }
        else
        {
            BytesCold[bucket]++;
            BytesColdCount++;
            if (bytes > BytesColdMax)
                BytesColdMax = bytes;
        }

        if (nseg > DgramMax)
            DgramMax = nseg;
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
}
