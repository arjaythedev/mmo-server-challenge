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
