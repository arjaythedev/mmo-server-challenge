using ChristmasKrampus.Contracts;
using ChristmasKrampus.Sessions;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Transport;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// One pinned worker (PLAN.md §3.1). Worker <c>w</c> of <c>N</c> owns UDP port indices <c>p</c> with
/// <c>p % N == w</c> and player slots <c>w + N*k</c>. Everything it mutates in P1, P3 and P4 is its own;
/// shared tables are read only after the barrier that publishes them. At N = 1 this is the whole server.
/// Split over partial files: ingress and sessions (Worker.Ingress.cs), simulation inputs (Worker.Sim.cs),
/// snapshot build and send (Worker.Send.cs).
/// </summary>
public sealed partial class Worker
{
    internal static readonly uint TimeoutTicks =
        (uint)(ProtocolConstants.SessionTimeoutMs / ProtocolConstants.TickIntervalMs);

    private readonly World _world;
    private readonly PlayerTable _players;
    private readonly int _n;

    /// <summary>Endpoint to slot, per owned port (null for ports of other workers).</summary>
    private readonly Dictionary<EndpointId, int>?[] _byEndpoint;

    /// <summary>Own slots with a session (any phase), per owned port, swap-remove.</summary>
    private readonly int[]?[] _portSlots;
    private readonly int[] _portSlotCount;

    /// <summary>Free own slots (<c>w + N*k</c>), lowest on top.</summary>
    private readonly Stack<int> _freeSlots;

    /// <summary>Own slots in <see cref="SlotState.Closing"/> waiting for their LEAVE fan-out to finish.</summary>
    private readonly ValueList<int> _closing;

    /// <summary>Chunk buffers reserved beyond one per own slot.</summary>
    internal const int PoolMargin = 1024;

    /// <summary>Own slots whose game HELLO was applied this tick; P2 spawns them (in slot order).</summary>
    internal readonly ValueList<int> Joins;

    private readonly RecvVectors _recv = new();
    internal readonly ChunkPool Pool = new();

    public Worker(Team team, int index)
    {
        Team = team;
        Index = index;
        _world = team.World;
        _players = _world.Players;
        _n = team.WorkerCount;
        var ports = new List<int>();
        for (var p = 0; p < ProtocolConstants.PortCount; p++)
        {
            if (p % _n == index)
                ports.Add(p);
        }

        Ports = ports.ToArray();
        _byEndpoint = new Dictionary<EndpointId, int>?[ProtocolConstants.PortCount];
        _portSlots = new int[]?[ProtocolConstants.PortCount];
        _portSlotCount = new int[ProtocolConstants.PortCount];
        var ownCap = (_players.Cap - index + _n - 1) / _n;
        foreach (var p in Ports)
        {
            _byEndpoint[p] = new Dictionary<EndpointId, int>(Math.Max(16, ownCap / Ports.Length));
            // Every own slot could sit on one port; sized once so joins never grow the list.
            _portSlots[p] = new int[Math.Max(64, ownCap)];
        }

        _freeSlots = new Stack<int>(ownCap);
        for (var k = ownCap - 1; k >= 0; k--)
            _freeSlots.Push(index + _n * k);
        // Reliable chunk buffers: one per own slot plus a burst margin, so steady play never allocates.
        Pool.Reserve(ownCap + PoolMargin);
        Joins = new ValueList<int>(Math.Max(64, ownCap));
        _closing = new ValueList<int>(Math.Max(64, ownCap));
        UseRng = new SplitMix64(_world.Config.HotspotSeed ^ UseSeedXor ^ (ulong)index);
        Stats = new WorkerStats();
    }

    /// <summary>Same xor as the old server's USE generator (any RNG is legal for USE).</summary>
    internal const ulong UseSeedXor = 0x0F0F_F0F0_A5C3_3C5AUL;

    public Team Team { get; }

    /// <summary>Worker index <c>w</c>.</summary>
    public int Index { get; }

    /// <summary>Port indices this worker owns (<c>p % N == w</c>).</summary>
    public int[] Ports { get; }

    /// <summary>USE outcome generator for this worker's players.</summary>
    internal SplitMix64 UseRng;

    public WorkerStats Stats { get; }

    /// <summary>Own sessions currently on <paramref name="port"/> (any phase).</summary>
    internal ReadOnlySpan<int> PortSlots(int port) => _portSlots[port].AsSpan(0, _portSlotCount[port]);

    /// <summary>P1: ingress on own sockets, handshake, parse, apply inputs, step own players, publish X/Y.</summary>
    public void Phase1(uint tick)
    {
        FreeFinishedClosers();
        _unixNow = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        PollIngress(tick);
        ApplyOwnInputs(tick);
    }

    /// <summary>P3: per own viewer, reliable frames, then STATE(T), then TICK_END(T), built and sent inline.</summary>
    public void Phase3(uint tick)
    {
        BuildAndSend(tick);
    }

    /// <summary>P4: housekeeping on own sessions (stripe residues of closers, counters).</summary>
    public void Phase4(uint tick)
    {
        var bit = (byte)(1 << (int)(tick & 3));
        for (var i = 0; i < _closing.Count; i++)
        {
            var s = _world.Sessions[_closing.Items[i]]!;
            s.CloseResidues &= (byte)~bit;
        }

        Stats.ThreadAllocatedBytes = GC.GetAllocatedBytesForCurrentThread();
        Stats.PoolAllocated = Pool.Allocated;
    }
}

/// <summary>
/// Per-worker counters. Written only by the owning worker; read racily by the stats printer. Padded at both
/// ends so two workers' counters never share a cache line (the objects are allocated back to back at startup).
/// </summary>
public sealed class WorkerStats
{
#pragma warning disable CS0169, IDE0051 // padding
    private long _padA0, _padA1, _padA2, _padA3, _padA4, _padA5, _padA6, _padA7;
#pragma warning restore CS0169, IDE0051
    public long Ticks;
    public long RxDatagrams;
    public long RxBytes;
    public long TxDatagrams;
    public long TxBytes;
    public long SendFailed;
    public long Connects;
    public long Closes;
    public long Timeouts;
    public long Malformed;
    public long Welcomes;
    public long SlotCapRefused;

    // Segment-fill counters (K4 analysis). Written by the owning worker in P3, read racily by the stats printer.
    /// <summary>Trains sent (one per viewer per tick).</summary>
    public long FillTrains;
    /// <summary>Segments (datagrams) in those trains and their bytes, zero padding included.</summary>
    public long FillSegs, FillBytes;
    /// <summary>Bytes by kind: reliable chunk bytes (with their 6-byte headers), STATE frames, zero pad of closed segments.</summary>
    public long FillRelBytes, FillStateBytes, FillPadBytes;
    /// <summary>Trains by segment count (index 1..7, 8 = eight or more).</summary>
    public readonly long[] FillSegHist = new long[9];
    /// <summary>Last (shortest) segment of each train by fill, ten buckets of 10 % of 1,395 B.</summary>
    public readonly long[] FillLastHist = new long[10];
    /// <summary><c>GC.GetAllocatedBytesForCurrentThread</c> of the worker thread at the end of its last tick.</summary>
    public long ThreadAllocatedBytes;
    /// <summary>1,400-byte chunk buffers this worker's pool has ever allocated (reserve included).</summary>
    public long PoolAllocated;

    // Phase timing (Stopwatch ticks). Sums accumulate; *Max are reset by the stats printer (racy, by design).
    public long P1Sum, P1Max;
    /// <summary>Wait at barrier A (P1 done to all P1 done).</summary>
    public long WaitASum, WaitAMax;
    /// <summary>Wait at barrier B, minus this worker's own P2 (worker 0): mostly worker 0's P2 for the others.</summary>
    public long WaitBSum, WaitBMax;
    public long P2Sum;
    public long P3Sum, P3Max;
    public long P4Sum, P4Max;
    /// <summary>P1 start to P4 end, barrier waits included.</summary>
    public long TickSum, TickMax;
    /// <summary>P3 of the last tick (worker 0 reads every worker's after the start barrier).</summary>
    public long LastP3;

    /// <summary>Bucket upper bounds in ms of <see cref="TickHist"/>; the last bucket is open.</summary>
    public static readonly double[] HistBoundsMs = [1, 2, 5, 10, 20, 35, 50];

    private static readonly long[] HistBounds = HistBoundsMs.Select(ms => (long)(ms * System.Diagnostics.Stopwatch.Frequency / 1000)).ToArray();

    /// <summary>Tick time histogram (<see cref="HistBoundsMs"/>), offset 8 so it shares no line with its array header neighbours.</summary>
    public readonly long[] TickHist = new long[HistPad + 8 + HistPad];

    public const int HistPad = 8;

    internal void RecordTick(long p1, long waitA, long waitB, long p2, long p3, long p4, long tick)
    {
        P1Sum += p1;
        if (p1 > P1Max)
            P1Max = p1;
        WaitASum += waitA;
        if (waitA > WaitAMax)
            WaitAMax = waitA;
        WaitBSum += waitB;
        if (waitB > WaitBMax)
            WaitBMax = waitB;
        P2Sum += p2;
        P3Sum += p3;
        if (p3 > P3Max)
            P3Max = p3;
        LastP3 = p3;
        P4Sum += p4;
        if (p4 > P4Max)
            P4Max = p4;
        TickSum += tick;
        if (tick > TickMax)
            TickMax = tick;
        var b = 0;
        while (b < HistBounds.Length && tick > HistBounds[b])
            b++;
        TickHist[HistPad + b]++;
        Ticks++;
    }
#pragma warning disable CS0169, IDE0051 // padding
    private long _padB0, _padB1, _padB2, _padB3, _padB4, _padB5, _padB6, _padB7;
#pragma warning restore CS0169, IDE0051
}
